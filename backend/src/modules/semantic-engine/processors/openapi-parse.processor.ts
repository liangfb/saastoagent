import { Processor, WorkerHost, InjectQueue } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import SwaggerParser from '@apidevtools/swagger-parser';
import { AsyncTaskStatus, type Prisma } from '@prisma/client';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { AsyncTasksService } from '../../async-tasks/async-tasks.service';
import { componentSchemaNames, toStorableSchema } from './schema-utils';

interface ParseJobData {
  sourceId: string;
  taskId: string;
}

/**
 * Parses an OpenAPI/Swagger spec fetched from OpenapiSource.sourceUrl,
 * extracts endpoints + parameters into DB, then enqueues semantic enhancement.
 */
@Processor('openapi-parse')
export class OpenapiParseProcessor extends WorkerHost {
  private readonly logger = new Logger(OpenapiParseProcessor.name);

  constructor(
    private prisma: PrismaService,
    private asyncTasks: AsyncTasksService,
    @InjectQueue('semantic-enhance') private enhanceQueue: Queue,
  ) {
    super();
  }

  async process(job: Job<ParseJobData>): Promise<void> {
    const { sourceId, taskId } = job.data;
    this.logger.log(`Parsing OpenAPI source ${sourceId}`);

    try {
      await this.asyncTasks.updateProgress(taskId, {
        status: AsyncTaskStatus.running,
        progress: 5,
      });

      const source = await this.prisma.openapiSource.findUnique({ where: { id: sourceId } });
      if (!source) throw new Error(`OpenAPI source ${sourceId} not found`);

      // Manual sources carry the spec inline (no fetch — production specs are
      // often auth-gated or disabled). URL/file sources always re-fetch so an
      // edited URL is picked up rather than reusing a previously stored spec.
      let rawApi: any;
      let api: any;
      // Dereference (not just bundle) so tools see the real request/response
      // shapes instead of dangling `#/components/...` $refs. Recursive schemas
      // become object cycles here; toStorableSchema() cuts them before storing.
      const deref = (spec: any) => SwaggerParser.dereference(spec) as Promise<any>;
      if (source.sourceType === 'manual' && source.rawSpec) {
        rawApi = JSON.parse(JSON.stringify(source.rawSpec));
        api = await deref(JSON.parse(JSON.stringify(source.rawSpec)));
      } else if (source.sourceUrl) {
        rawApi = (await SwaggerParser.parse(source.sourceUrl)) as any;
        api = await deref(source.sourceUrl);
      } else if (source.rawSpec) {
        rawApi = JSON.parse(JSON.stringify(source.rawSpec));
        api = await deref(JSON.parse(JSON.stringify(source.rawSpec)));
      } else {
        throw new Error('Source has neither stored spec nor sourceUrl');
      }
      await this.asyncTasks.updateProgress(taskId, { progress: 30 });

      // Endpoints are upserted by (source, path, method) — not deleted and
      // recreated — so their ids stay stable across Regenerate: MCP tools keep
      // their endpoint link (and therefore their agent bindings), and the
      // semantic description history is kept (enhancement adds a new version).
      const seenEndpointIds: string[] = [];

      const schemaNames = componentSchemaNames(api);
      const storable = (schema: unknown) =>
        (schema == null ? null : toStorableSchema(schema, schemaNames)) as Prisma.InputJsonValue;
      const paths = api.paths ?? {};
      const methods = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head'];
      const existingIds = new Set(
        (
          await this.prisma.endpoint.findMany({
            where: { openapiSourceId: sourceId },
            select: { id: true },
          })
        ).map((e) => e.id),
      );
      const operations: Array<{ path: string; method: string; op: any }> = [];
      for (const [path, pathItem] of Object.entries<any>(paths)) {
        for (const method of methods) {
          if (pathItem?.[method]) operations.push({ path, method, op: pathItem[method] });
        }
      }
      if (operations.length === 0 && existingIds.size > 0) {
        // Most likely a bad fetch (wrong URL, error page): deleting every
        // endpoint would drop all tools and bindings.
        throw new Error(
          `The spec has no operations; keeping the ${existingIds.size} existing endpoints. Check the spec source.`,
        );
      }
      let created = 0;
      let updated = 0;

      for (const { path, method, op } of operations) {
        const requestBody = op.requestBody?.content?.['application/json']?.schema ?? null;
        const responseBody =
          op.responses?.['200']?.content?.['application/json']?.schema ??
          op.responses?.['201']?.content?.['application/json']?.schema ??
          null;

        const httpMethod = method.toUpperCase();
        const fields = {
          operationId: op.operationId ?? null,
          summary: op.summary ?? null,
          originalDescription: op.description ?? null,
          requestSchema: storable(requestBody),
          responseSchema: storable(responseBody),
        };
        const parameters = Array.isArray(op.parameters) ? op.parameters : [];
        // Endpoint + its parameters in one transaction, so a concurrent
        // generate run never sees an endpoint with its parameters missing.
        const endpointId = await this.prisma.$transaction(async (tx) => {
          const endpoint = await tx.endpoint.upsert({
            where: {
              openapiSourceId_path_httpMethod: { openapiSourceId: sourceId, path, httpMethod },
            },
            create: { openapiSourceId: sourceId, path, httpMethod, ...fields },
            update: fields,
          });
          await tx.endpointParameter.deleteMany({ where: { endpointId: endpoint.id } });
          for (const param of parameters) {
            await tx.endpointParameter.create({
              data: {
                endpointId: endpoint.id,
                name: param.name,
                location: param.in,
                dataType: param.schema?.type ?? null,
                required: Boolean(param.required),
                originalDescription: param.description ?? null,
                schemaDetail: storable(param.schema),
              },
            });
          }
          return endpoint.id;
        });
        seenEndpointIds.push(endpointId);
        if (existingIds.has(endpointId)) updated++;
        else created++;
      }

      // Only operations that disappeared from the spec are removed.
      const removed = await this.prisma.endpoint.deleteMany({
        where: { openapiSourceId: sourceId, id: { notIn: seenEndpointIds } },
      });

      await this.prisma.openapiSource.update({
        where: { id: sourceId },
        data: {
          parseStatus: 'parsed',
          specVersion: api.openapi ?? api.swagger ?? null,
          rawSpec: rawApi as Prisma.InputJsonValue,
        },
      });

      await this.asyncTasks.updateProgress(taskId, {
        status: AsyncTaskStatus.completed,
        progress: 100,
        result: {
          endpointsCreated: created,
          endpointsUpdated: updated,
          endpointsRemoved: removed.count,
        } as Prisma.InputJsonValue,
      });

      this.logger.log(
        `Parsed source ${sourceId}: ${created} endpoints created, ${updated} updated, ${removed.count} removed; enqueuing enhancement`,
      );

      const enhanceTask = await this.asyncTasks.create({
        taskType: 'semantic_enhance' as any,
        referenceId: sourceId,
      });
      const job2 = await this.enhanceQueue.add('enhance', {
        sourceId,
        taskId: enhanceTask.id,
      });
      await this.prisma.asyncTask.update({
        where: { id: enhanceTask.id },
        data: { bullmqJobId: String(job2.id) },
      });
    } catch (err: any) {
      this.logger.error(`Parse failed for ${sourceId}: ${err.message}`, err.stack);
      await this.prisma.openapiSource.update({
        where: { id: sourceId },
        data: { parseStatus: 'failed' },
      });
      await this.asyncTasks.updateProgress(taskId, {
        status: AsyncTaskStatus.failed,
        errorMessage: err.message,
      });
      throw err;
    }
  }
}
