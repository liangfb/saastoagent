import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { AsyncTaskStatus, UsageType, type LlmConfig, type Prisma } from '@prisma/client';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { AsyncTasksService } from '../../async-tasks/async-tasks.service';
import { LlmConfigService } from '../../llm-config/llm-config.service';
import { LlmClientService } from '../../shared/llm-client.service';
import { McpServerDeployer } from '../k8s/mcp-server-deployer';
import type { ToolManifest } from '../k8s/manifest-builder';
import { buildMcpServerSlug } from '../k8s/slug';
import {
  buildInputSchema,
  buildParameterMapping,
  extractUpstreamBaseUrl,
  k8sNamespace,
  loadCredentialSecret,
  mcpRuntimeImage,
} from '../k8s/manifest-helpers';

interface GenerateJobData {
  sourceId: string;
  taskId: string;
}

/**
 * Builds an McpServer + McpTool[] from an OpenapiSource's endpoints and their
 * latest SemanticDescription. Tool schemas are JSON Schema generated from
 * endpoint parameters + request body.
 */
@Processor('mcp-generate')
export class McpGenerateProcessor extends WorkerHost {
  private readonly logger = new Logger(McpGenerateProcessor.name);

  constructor(
    private prisma: PrismaService,
    private asyncTasks: AsyncTasksService,
    private llmConfigService: LlmConfigService,
    private llmClient: LlmClientService,
    private deployer: McpServerDeployer,
  ) {
    super();
  }

  async process(job: Job<GenerateJobData>): Promise<void> {
    const { sourceId, taskId } = job.data;

    try {
      await this.asyncTasks.updateProgress(taskId, {
        status: AsyncTaskStatus.running,
        progress: 5,
      });

      const source = await this.prisma.openapiSource.findUnique({
        where: { id: sourceId },
      });
      if (!source) throw new Error(`OpenAPI source ${sourceId} not found`);

      const endpoints = await this.prisma.endpoint.findMany({
        where: { openapiSourceId: sourceId },
        include: {
          parameters: true,
          semanticDescriptions: { orderBy: { enhancementVersion: 'desc' }, take: 1 },
        },
      });

      if (endpoints.length === 0) {
        throw new Error('No endpoints to generate MCP tools from');
      }

      // Reconcile in place instead of delete + recreate: the MCP server and its
      // tools keep their ids, so agent bindings, policy scopes (mcpToolIds),
      // per-tool enable flags and the server's endpoint URL survive Regenerate.
      const servers = await this.prisma.mcpServer.findMany({
        where: { openapiSourceId: sourceId },
        orderBy: { createdAt: 'desc' },
        include: { tools: true },
      });
      const [current, ...stale] = servers;
      for (const old of stale) {
        // Legacy duplicates: keep only the newest server for the source.
        await this.deployer.destroy({ mcpServerId: old.id, namespace: k8sNamespace() });
        await this.prisma.mcpServer.delete({ where: { id: old.id } });
      }

      const llmConfig = await this.llmConfigService
        .findConfigByUsageType(UsageType.semantic_enhancement)
        .catch(() => null);

      const generationConfig = {
        generatedAt: new Date().toISOString(),
        endpointCount: endpoints.length,
      } as Prisma.InputJsonValue;
      let server: { id: string; name: string };
      if (current) {
        server = current;
        await this.prisma.mcpServer.update({
          where: { id: current.id },
          data: { status: 'generating', generationConfig },
        });
      } else {
        const fallbackServerName = this.sanitizeToolName(`${source.name}_mcp`);
        const serverName =
          (await this.generateServerName(llmConfig, source.name)) || fallbackServerName;
        server = await this.prisma.mcpServer.create({
          data: {
            openapiSourceId: sourceId,
            name: serverName,
            status: 'generating',
            generationConfig,
          },
        });
      }
      const serverName = server.name;

      await this.asyncTasks.updateProgress(taskId, { progress: 20 });

      // Prefer the stored base URL (set for manual specs / explicit override),
      // falling back to deriving it from the sourceUrl.
      const serverBaseUrl = source.baseUrl ?? extractUpstreamBaseUrl(source.sourceUrl);

      const endpointIds = new Set(endpoints.map((e) => e.id));
      const existingTools = current?.tools ?? [];
      const toolByEndpoint = new Map(
        existingTools
          .filter((t) => t.endpointId && endpointIds.has(t.endpointId))
          .map((t) => [t.endpointId!, t]),
      );
      const removedToolIds = existingTools
        .filter((t) => !t.endpointId || !endpointIds.has(t.endpointId))
        .map((t) => t.id);
      if (removedToolIds.length > 0) {
        // The operation left the spec: its tool (and bindings to it) go too.
        await this.prisma.mcpTool.deleteMany({ where: { id: { in: removedToolIds } } });
      }
      const usedNames = new Set<string>([...toolByEndpoint.values()].map((t) => t.toolName));

      let toolsCreated = 0;
      let toolsUpdated = 0;
      const toolManifests: ToolManifest[] = [];

      for (const endpoint of endpoints) {
        const semantic = endpoint.semanticDescriptions[0];
        const inputSchema = buildInputSchema(endpoint.parameters, endpoint.requestSchema);
        const outputSchema = (endpoint.responseSchema ?? null) as Prisma.InputJsonValue;
        const existingTool = toolByEndpoint.get(endpoint.id);

        let toolName: string;
        let enabled: boolean;
        let description: string;
        if (existingTool) {
          // Keep id, name and enable flag; refresh what the spec/semantics drive.
          toolName = existingTool.toolName;
          enabled = existingTool.enabledInMcp;
          description = semantic
            ? `${semantic.enhancedSummary}\n\n${semantic.enhancedDescription}`
            : endpoint.summary || endpoint.originalDescription || toolName;
          await this.prisma.mcpTool.update({
            where: { id: existingTool.id },
            data: {
              toolDescription: description,
              inputSchema: inputSchema as Prisma.InputJsonValue,
              outputSchema,
            },
          });
          toolsUpdated++;
        } else {
          const rawFallback =
            endpoint.operationId || `${endpoint.httpMethod.toLowerCase()}_${endpoint.path}`;
          const fallbackName = this.sanitizeToolName(rawFallback);
          const llmName = await this.generateToolName(llmConfig, endpoint, semantic);
          toolName = this.uniquify(llmName || fallbackName, usedNames);
          enabled = true;
          description = semantic
            ? `${semantic.enhancedSummary}\n\n${semantic.enhancedDescription}`
            : endpoint.summary || endpoint.originalDescription || toolName;
          await this.prisma.mcpTool.create({
            data: {
              mcpServerId: server.id,
              endpointId: endpoint.id,
              toolName,
              toolDescription: description,
              inputSchema: inputSchema as Prisma.InputJsonValue,
              outputSchema,
              enabledInMcp: true,
            },
          });
          toolsCreated++;
        }

        if (enabled) {
          toolManifests.push({
            toolName,
            description,
            method: endpoint.httpMethod as ToolManifest['method'],
            path: endpoint.path,
            inputSchema,
            outputSchema: (endpoint.responseSchema ?? null) as Record<string, unknown> | null,
            parameterMapping: buildParameterMapping(endpoint.parameters, endpoint.requestSchema),
          });
        }
      }
      const toolCount = toolManifests.length;

      // Deploy updates the existing resources in place (the pod template's
      // config-hash rolls the pods). Only when the K8s name changes (source
      // renamed) are the old resources removed first, so nothing is orphaned.
      const previousDeployment = (current?.serverConfig as { k8s?: { deployment?: string } } | null)
        ?.k8s?.deployment;
      if (
        current &&
        previousDeployment &&
        previousDeployment !== buildMcpServerSlug(source.name, server.id)
      ) {
        await this.deployer.destroy({ mcpServerId: server.id, namespace: k8sNamespace() });
      }

      const credentialSecret = await loadCredentialSecret(this.prisma, source.credentialId);

      try {
        const deployResult = await this.deployer.deploy({
          mcpServerId: server.id,
          openapiSourceId: sourceId,
          sourceName: source.name,
          serverName,
          upstreamBaseUrl: serverBaseUrl ?? '',
          containerImage: mcpRuntimeImage(),
          namespace: k8sNamespace(),
          tools: toolManifests,
          credentialSecret,
        });

        await this.prisma.mcpServer.update({
          where: { id: server.id },
          data: {
            status: 'running',
            serverConfig: {
              transport: 'streamable-http',
              upstreamBaseUrl: serverBaseUrl,
              endpointUrl: deployResult.endpointUrl,
              containerImage: mcpRuntimeImage(),
              k8s: deployResult.k8s,
              toolCount,
              lastDeployedAt: new Date().toISOString(),
              toolsConfigDirty: false,
            } as Prisma.InputJsonValue,
          },
        });
      } catch (err: any) {
        await this.prisma.mcpServer.update({
          where: { id: server.id },
          data: {
            status: 'failed',
            errorMessage: err?.message ?? String(err),
          },
        });
        throw err;
      }

      await this.asyncTasks.updateProgress(taskId, {
        status: AsyncTaskStatus.completed,
        progress: 100,
        result: {
          mcpServerId: server.id,
          toolsGenerated: toolCount,
          toolsCreated,
          toolsUpdated,
          toolsRemoved: removedToolIds.length,
        } as Prisma.InputJsonValue,
      });

      this.logger.log(
        `Generated MCP server ${server.id}: ${toolsUpdated} tools kept, ${toolsCreated} created, ${removedToolIds.length} removed`,
      );
    } catch (err: any) {
      this.logger.error(`MCP generation failed for source ${sourceId}: ${err.message}`, err.stack);
      await this.asyncTasks.updateProgress(taskId, {
        status: AsyncTaskStatus.failed,
        errorMessage: err.message,
      });
      throw err;
    }
  }

  private sanitizeToolName(raw: string): string {
    return raw
      .replace(/[{}]/g, '')
      .replace(/[^a-zA-Z0-9_]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '')
      .toLowerCase()
      .slice(0, 40);
  }

  private uniquify(base: string, used: Set<string>): string {
    let candidate = base || 'tool';
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
    let i = 2;
    while (used.has(`${candidate}_${i}`)) i++;
    const result = `${candidate}_${i}`;
    used.add(result);
    return result;
  }

  private async generateToolName(
    llmConfig: LlmConfig | null,
    endpoint: any,
    semantic: any,
  ): Promise<string | null> {
    if (!llmConfig) return null;
    const prompt = [
      `HTTP: ${endpoint.httpMethod} ${endpoint.path}`,
      endpoint.operationId ? `operationId: ${endpoint.operationId}` : '',
      semantic?.enhancedSummary
        ? `Summary: ${semantic.enhancedSummary}`
        : endpoint.summary
          ? `Summary: ${endpoint.summary}`
          : '',
    ]
      .filter(Boolean)
      .join('\n');
    const system = [
      'You name MCP tools. Output ONE snake_case identifier only — no prose, no quotes, no explanation.',
      'Rules: verb-first, 2-4 words, <=32 chars, lowercase letters/digits/underscore only.',
      'Focus on the business action; DROP path prefixes like api, v1, rest, endpoint, handler, method names.',
      'Examples:',
      '  POST /api/v1/journal_entries  "Record a journal entry" -> create_journal_entry',
      '  GET  /api/v1/accounts_payable "AR/AP aging report"      -> list_accounts_payable',
      '  GET  /api/v1/orders/{id}      "Get order details"       -> get_order',
    ].join('\n');
    try {
      const res = await this.llmClient.generateWithConfig(llmConfig, prompt, system);
      const cleaned = this.sanitizeToolName(res.text.split('\n')[0] ?? '');
      return cleaned || null;
    } catch (err: any) {
      this.logger.warn(`LLM tool naming failed, using fallback: ${err.message}`);
      return null;
    }
  }

  private async generateServerName(
    llmConfig: LlmConfig | null,
    sourceName: string,
  ): Promise<string | null> {
    if (!llmConfig) return null;
    const system = [
      'You name MCP servers. Output ONE snake_case identifier only — no prose, no quotes.',
      'Rules: 2-3 words, <=32 chars, lowercase letters/digits/underscore only; end with _mcp.',
      'Capture the business domain; drop filler words like "mock", "service", "api".',
      'Examples:',
      '  "Mock ERP Finance"    -> finance_mcp',
      '  "Sales Order API"     -> sales_order_mcp',
      '  "Product Catalog v2"  -> product_catalog_mcp',
    ].join('\n');
    try {
      const res = await this.llmClient.generateWithConfig(
        llmConfig,
        `Source name: ${sourceName}`,
        system,
      );
      let cleaned = this.sanitizeToolName(res.text.split('\n')[0] ?? '');
      if (cleaned && !cleaned.endsWith('_mcp')) cleaned = `${cleaned}_mcp`.slice(0, 40);
      return cleaned || null;
    } catch (err: any) {
      this.logger.warn(`LLM server naming failed, using fallback: ${err.message}`);
      return null;
    }
  }
}
