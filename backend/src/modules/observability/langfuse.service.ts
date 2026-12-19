import { Inject, Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { TraceFlags, type Attributes, type SpanContext } from '@opentelemetry/api';
import { BasicTracerProvider, type SpanExporter } from '@opentelemetry/sdk-trace-base';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import {
  LangfuseOtelSpanAttributes,
  setLangfuseTracerProvider,
  startObservation,
  type LangfuseAgent,
} from '@langfuse/tracing';

export interface TraceStart {
  id?: string;
  name: string;
  userId?: string;
  sessionId?: string;
  input?: unknown;
  metadata?: Record<string, unknown>;
  tags?: string[];
}

export interface GenerationStart {
  name: string;
  model?: string;
  modelParameters?: Record<string, unknown>;
  input?: unknown;
  metadata?: Record<string, unknown>;
}

export type ObservationLevel = 'DEBUG' | 'DEFAULT' | 'WARNING' | 'ERROR';

export interface SpanStart {
  name: string;
  /** When the work started (tool spans are recorded after the call finished). */
  startTime?: Date;
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown>;
  level?: ObservationLevel;
  statusMessage?: string;
}

export interface TraceUpdate {
  output?: unknown;
  metadata?: Record<string, unknown>;
  level?: ObservationLevel;
  statusMessage?: string;
}

/** One agent turn. Children may be added after `end()` (late tool callbacks). */
export interface TraceHandle {
  id?: string;
  update(update: TraceUpdate): TraceHandle;
  end(): void;
  generation(start: GenerationStart): { end(result: { output?: unknown; usage?: unknown }): void };
  span(start: SpanStart): { end(): void };
}

/** Injection token for a custom span exporter (tests use an in-memory one). */
export const LANGFUSE_SPAN_EXPORTER = Symbol('LANGFUSE_SPAN_EXPORTER');

/** Traces tab: how far back to look, and how many (possibly empty) pages to follow. */
const TRACE_WINDOW_MS = 30 * 24 * 3600 * 1000;
const MAX_TRACE_PAGES = 5;

/** 32-hex trace id → the UUID form used in audit logs and error messages. */
function toUuid(hex: string): string {
  return /^[0-9a-f]{32}$/.test(hex)
    ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    : hex;
}

/** Longest attribute value (serialized input/output/metadata) sent to Langfuse. */
const MAX_ATTRIBUTE_LENGTH = 64 * 1024;

/** Name of the root observation of an agent turn (see SessionsService). */
export const AGENT_TRACE_NAME = 'session.agent';

/** Row of the Traces tab (mirrors `Trace` in frontend/src/types/api.ts). */
export interface TraceSummary {
  id: string;
  name: string;
  sessionId: string | null;
  status: string;
  duration: number | null;
  createdAt: string;
  langfuseUrl: string | null;
}

/** Our trace ids are UUIDs; without dashes they are valid 32-hex OTel trace ids. */
export function toLangfuseTraceId(id?: string): string | undefined {
  if (!id) return undefined;
  const hex = id.replace(/-/g, '').toLowerCase();
  return /^[0-9a-f]{32}$/.test(hex) && !/^0+$/.test(hex) ? hex : undefined;
}

/** AI SDK usage (`promptTokens`… or `inputTokens`…) → Langfuse usage details. */
export function toUsageDetails(usage: unknown): Record<string, number> | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const u = usage as Record<string, unknown>;
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = u[k];
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    }
    return undefined;
  };
  const out: Record<string, number> = {};
  const input = pick('promptTokens', 'inputTokens');
  const output = pick('completionTokens', 'outputTokens');
  const total = pick('totalTokens');
  if (input !== undefined) out.input = input;
  if (output !== undefined) out.output = output;
  if (total !== undefined) out.total = total;
  return Object.keys(out).length > 0 ? out : undefined;
}

const defined = <T extends Record<string, unknown>>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/**
 * Langfuse integration (Langfuse Cloud or self-hosted), SDK v6 over OpenTelemetry.
 *
 * Spans go through a private tracer provider that only Langfuse uses, so other
 * OpenTelemetry instrumentation in the process is never exported here. Without
 * LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY this is a noop.
 */
@Injectable()
export class LangfuseService implements OnModuleDestroy {
  private readonly logger = new Logger(LangfuseService.name);
  private readonly processor: LangfuseSpanProcessor | null;
  private readonly provider: BasicTracerProvider | null;

  /** Resolve the Langfuse base URL: LANGFUSE_BASE_URL preferred, LANGFUSE_HOST fallback. */
  private baseUrl(): string | undefined {
    const url =
      this.config.get<string>('LANGFUSE_BASE_URL') ?? this.config.get<string>('LANGFUSE_HOST');
    return url?.replace(/\/+$/, '');
  }

  constructor(
    private readonly config: ConfigService,
    @Optional() @Inject(LANGFUSE_SPAN_EXPORTER) exporter?: SpanExporter,
  ) {
    const publicKey = config.get<string>('LANGFUSE_PUBLIC_KEY');
    const secretKey = config.get<string>('LANGFUSE_SECRET_KEY');
    const baseUrl = this.baseUrl();
    if (publicKey && secretKey) {
      this.processor = new LangfuseSpanProcessor(
        defined({ publicKey, secretKey, baseUrl, exporter }) as ConstructorParameters<
          typeof LangfuseSpanProcessor
        >[0],
      );
      this.provider = new BasicTracerProvider({
        spanProcessors: [this.processor],
        // One huge tool result must not push a whole export batch over the
        // server's request limit.
        spanLimits: { attributeValueLengthLimit: MAX_ATTRIBUTE_LENGTH },
      });
      setLangfuseTracerProvider(this.provider);
      this.logger.log(`Langfuse enabled (baseUrl=${baseUrl ?? 'cloud default'})`);
    } else {
      this.processor = null;
      this.provider = null;
      this.logger.log('Langfuse disabled (missing credentials) — using noop tracer');
    }
  }

  isEnabled(): boolean {
    return this.provider !== null;
  }

  startTrace(input: TraceStart): TraceHandle {
    if (!this.provider) return noopTrace();
    const traceId = toLangfuseTraceId(input.id);
    // Continue "our" trace id (also stored on audit logs) by giving the root a
    // remote parent in that trace.
    const parentSpanContext: SpanContext | undefined = traceId
      ? {
          traceId,
          spanId: randomBytes(8).toString('hex'),
          traceFlags: TraceFlags.SAMPLED,
          isRemote: true,
        }
      : undefined;
    // Trace-level attributes go on every span: Langfuse filters/aggregates per
    // observation, and tool spans are created in callbacks outside any OTel context.
    const traceAttributes: Attributes = defined({
      [LangfuseOtelSpanAttributes.TRACE_NAME]: input.name,
      [LangfuseOtelSpanAttributes.TRACE_USER_ID]: input.userId,
      [LangfuseOtelSpanAttributes.TRACE_SESSION_ID]: input.sessionId,
      [LangfuseOtelSpanAttributes.TRACE_TAGS]: input.tags?.length ? input.tags : undefined,
    }) as Attributes;
    const root = startObservation(
      input.name,
      defined({ input: input.input, metadata: input.metadata }),
      { asType: 'agent', ...(parentSpanContext && { parentSpanContext }) },
    );
    root.otelSpan.setAttributes(traceAttributes);
    return this.handle(root, traceAttributes);
  }

  private handle(root: LangfuseAgent, traceAttributes: Attributes): TraceHandle {
    // Children still open when the trace ends (the agent threw mid-generation)
    // are closed as errors: OTel only exports ended spans, and the processor
    // would otherwise keep tracking them forever.
    const open = new Set<{
      update(a: { level?: ObservationLevel; statusMessage?: string }): unknown;
      end(): void;
    }>();
    const handle: TraceHandle = {
      id: root.traceId,
      update: (u) => {
        root.update(
          defined({
            output: u.output,
            metadata: u.metadata,
            level: u.level,
            statusMessage: u.statusMessage,
          }),
        );
        return handle;
      },
      end: () => {
        for (const child of open) {
          child.update({
            level: 'ERROR',
            statusMessage: 'not completed: the agent run ended first',
          });
          child.end();
        }
        open.clear();
        root.end();
      },
      generation: (g) => {
        const generation = root.startObservation(
          g.name,
          defined({
            model: g.model,
            modelParameters: g.modelParameters as Record<string, string | number> | undefined,
            input: g.input,
            metadata: g.metadata,
          }),
          { asType: 'generation' },
        );
        generation.otelSpan.setAttributes(traceAttributes);
        open.add(generation);
        return {
          end: (r) => {
            if (!open.delete(generation)) return;
            generation.update(defined({ output: r.output, usageDetails: toUsageDetails(r.usage) }));
            generation.end();
          },
        };
      },
      span: (s) => {
        // Top-level startObservation with the root as explicit parent: unlike
        // root.startObservation it accepts a start time, so the tool's real
        // duration shows in Langfuse (spans are recorded after the call).
        const tool = startObservation(
          s.name,
          defined({
            input: s.input,
            output: s.output,
            metadata: s.metadata,
            level: s.level,
            statusMessage: s.statusMessage,
          }),
          {
            asType: 'tool',
            parentSpanContext: root.otelSpan.spanContext(),
            ...(s.startTime && { startTime: s.startTime }),
          },
        );
        tool.otelSpan.setAttributes(traceAttributes);
        return { end: () => tool.end() };
      },
    };
    return handle;
  }

  /** Exports buffered spans now. Never throws. */
  async flush(): Promise<void> {
    if (!this.processor) return;
    try {
      await this.processor.forceFlush();
    } catch (err) {
      this.logger.warn(`Langfuse flush failed: ${(err as Error).message}`);
    }
  }

  async onModuleDestroy() {
    if (!this.provider) return;
    await this.provider
      .shutdown()
      .catch((err) => this.logger.warn(`Langfuse shutdown failed: ${(err as Error).message}`));
    setLangfuseTracerProvider(null);
  }

  // ============================================================
  // Trace queries (Observability → Traces tab), Langfuse v2 observations API
  // ============================================================

  private projectId: Promise<string | null> | null = null;

  private authHeader(): string {
    const publicKey = this.config.get<string>('LANGFUSE_PUBLIC_KEY');
    const secretKey = this.config.get<string>('LANGFUSE_SECRET_KEY');
    return `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString('base64')}`;
  }

  private apiBase(): string {
    return (this.baseUrl() ?? 'https://cloud.langfuse.com').replace(/\/$/, '');
  }

  private async getJson(path: string, params: Record<string, string> = {}): Promise<any | null> {
    try {
      const url = new URL(`${this.apiBase()}${path}`);
      for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
      const res = await fetch(url.toString(), {
        headers: { Authorization: this.authHeader() },
      });
      if (!res.ok) {
        this.logger.warn(`Langfuse ${path} answered ${res.status}`);
        return null;
      }
      return await res.json();
    } catch (err) {
      this.logger.warn(`Langfuse ${path} failed: ${(err as Error).message}`);
      return null;
    }
  }

  /** The project the API keys belong to (for deep links); resolved once. */
  private resolveProjectId(): Promise<string | null> {
    if (!this.projectId) {
      this.projectId = this.getJson('/api/public/projects').then((body) => {
        const id = body?.data?.[0]?.id;
        if (typeof id === 'string') return id;
        this.projectId = null; // retry next time
        return null;
      });
    }
    return this.projectId;
  }

  /** Latest agent turns (root observations named `session.agent`), newest first. */
  async listTraces(
    params: { pageSize?: number } = {},
  ): Promise<{ items: TraceSummary[]; total: number }> {
    if (!this.provider) return { items: [], total: 0 };
    const limit = Math.min(Math.max(params.pageSize ?? 20, 1), 100);
    const [rows, projectId] = await Promise.all([
      this.recentAgentRoots(limit),
      this.resolveProjectId(),
    ]);
    if (!rows) return { items: [], total: 0 };
    const base = this.apiBase();
    const items: TraceSummary[] = rows.map((o) => ({
      id: toUuid(String(o.traceId)),
      name: String(o.traceName ?? o.name ?? AGENT_TRACE_NAME),
      sessionId: o.sessionId ?? null,
      status: o.level === 'ERROR' ? 'error' : 'ok',
      duration: typeof o.latency === 'number' ? Math.round(o.latency * 1000) : null,
      createdAt: String(o.startTime),
      langfuseUrl: projectId ? `${base}/project/${projectId}/traces/${o.traceId}` : null,
    }));
    return { items, total: items.length };
  }

  /**
   * v2 pages may hold fewer items than asked — even none — while a cursor
   * remains, so follow it (bounded) within a recent window.
   */
  private async recentAgentRoots(limit: number): Promise<Record<string, any>[] | null> {
    const rows: Record<string, any>[] = [];
    const params: Record<string, string> = {
      name: AGENT_TRACE_NAME,
      fields: 'core,basic,metrics,trace_context',
      limit: String(limit),
      fromStartTime: new Date(Date.now() - TRACE_WINDOW_MS).toISOString(),
    };
    for (let page = 0; page < MAX_TRACE_PAGES && rows.length < limit; page++) {
      const body = await this.getJson('/api/public/v2/observations', params);
      if (!body) return page === 0 ? null : rows;
      rows.push(
        ...((body.data ?? []) as Record<string, any>[]).filter(
          (o) => typeof o.traceId === 'string' && o.traceId,
        ),
      );
      const cursor = body.meta?.cursor;
      if (typeof cursor !== 'string' || !cursor) break;
      params.cursor = cursor;
    }
    return rows.slice(0, limit);
  }

  /** All observations of one trace; accepts our UUID trace id or the 32-hex form. */
  async getTrace(id: string): Promise<{ id: string; observations: unknown[] } | null> {
    if (!this.provider) return null;
    const traceId = toLangfuseTraceId(id) ?? id;
    const body = await this.getJson('/api/public/v2/observations', {
      traceId,
      fields: 'core,basic,io,metrics',
      limit: '100',
    });
    const observations = (body?.data ?? []) as unknown[];
    return observations.length > 0 ? { id: traceId, observations } : null;
  }
}

function noopTrace(): TraceHandle {
  const handle: TraceHandle = {
    id: undefined,
    update: () => handle,
    end: () => undefined,
    generation: () => ({ end: () => undefined }),
    span: () => ({ end: () => undefined }),
  };
  return handle;
}
