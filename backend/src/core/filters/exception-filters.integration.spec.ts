import { BadRequestException, Controller, Get, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma } from '@prisma/client';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { HttpExceptionFilter } from './http-exception.filter';
import { PrismaExceptionFilter } from './prisma-exception.filter';

@Controller('t')
class ThrowingController {
  @Get('unknown') unknown() { throw new Error('boom: secret internals'); }
  @Get('http') http() { throw new BadRequestException('bad'); }
  @Get('prisma') prisma() {
    throw new Prisma.PrismaClientKnownRequestError('not found', { code: 'P2025', clientVersion: 'test' });
  }
}

describe('global exception filters (same registration order as main.ts)', () => {
  let app: INestApplication;
  let base: string;
  const get = async (path: string) => {
    const res = await fetch(base + path);
    return { status: res.status, body: await res.json() };
  };
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [ThrowingController] }).compile();
    app = mod.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter(), new HttpExceptionFilter(), new PrismaExceptionFilter());
    await app.listen(0, '127.0.0.1');
    base = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  });
  afterAll(() => app.close());

  it('wraps unknown errors as { code: 500, message: "Internal server error", data: null }', async () => {
    const res = await get('/t/unknown');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ code: 500, message: 'Internal server error', data: null });
    expect(JSON.stringify(res.body)).not.toContain('boom');
  });

  it('keeps HttpException formatting', async () => {
    const res = await get('/t/http');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: 400, message: 'bad', data: null });
  });

  it('keeps Prisma formatting', async () => {
    const res = await get('/t/prisma');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ code: 404, message: 'Record not found', data: null });
  });
});
