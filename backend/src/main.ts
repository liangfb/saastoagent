import { NestFactory } from '@nestjs/core';
import { Logger } from 'nestjs-pino';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { ResponseTransformInterceptor } from './core/interceptors/response-transform.interceptor';
import { HttpExceptionFilter } from './core/filters/http-exception.filter';
import { AllExceptionsFilter } from './core/filters/all-exceptions.filter';
import { PrismaExceptionFilter } from './core/filters/prisma-exception.filter';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  // On SIGTERM (rolling deploys) close BullMQ workers first so a terminating
  // pod stops picking up jobs that the new version should process.
  app.enableShutdownHooks();

  // Pino logger
  app.useLogger(app.get(Logger));

  // Global prefix
  app.setGlobalPrefix('api/v1');

  // Global interceptors
  // Request logging comes from nestjs-pino's pino-http (autoLogging: method, url,
  // status, responseTime); a second LoggingInterceptor logged every request twice.
  app.useGlobalInterceptors(new ResponseTransformInterceptor());

  // Global exception filters
  // AllExceptionsFilter first: Nest tries global filters in reverse order, so the
  // specific HTTP / Prisma filters still handle their own exceptions.
  app.useGlobalFilters(new AllExceptionsFilter(), new HttpExceptionFilter(), new PrismaExceptionFilter());

  // CORS: defaults to allowing ALL origins when CORS_ORIGINS is unset/empty
  // (origin: true reflects the request origin — equivalent to allow-all, and
  // unlike a literal "*" it stays compatible with credentials: true). Set
  // CORS_ORIGINS to a comma-separated allowlist to lock it down in production.
  const corsOrigins = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.enableCors({
    origin: corsOrigins.length > 0 ? corsOrigins : true,
    credentials: true,
  });

  // Swagger
  const config = new DocumentBuilder()
    .setTitle('Agentic Service Mesh')
    .setDescription('SaaS to Agentic transformation platform API')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  // Health check (outside global prefix)
  const httpAdapter = app.getHttpAdapter();
  httpAdapter.get('/health', (_req: any, res: any) => {
    res.json({ code: 0, message: 'success', data: { status: 'ok' } });
  });

  const port = process.env.PORT || 8000;
  await app.listen(port);
}
bootstrap();
