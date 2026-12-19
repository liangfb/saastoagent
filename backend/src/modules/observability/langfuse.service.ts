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
    return this.config.get<string>('LANGFUSE_BASE_URL') ?? this.config.get<string>('LANGFUSE_HOST');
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
      this.provider = new BasicTracerProvider({ spanProcessors: [this.processor] });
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
      end: () => root.end(),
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
        return {
          end: (r) => {
            generation.update(defined({ output: r.output, usageDetails: toUsageDetails(r.usage) }));
            generation.end();
          },
        };
      },
      span: (s) => {
        const tool = root.startObservation(
          s.name,
          defined({
            input: s.input,
            output: s.output,
            metadata: s.metadata,
            level: s.level,
            statusMessage: s.statusMessage,
          }),
          { asType: 'tool' },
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
  // HTTP-level Trace querying (used by Observability controller)
  // ============================================================

  async listTraces(params: { page?: number; pageSize?: number } = {}) {
    if (!this.provider) return { items: [], total: 0 };
    const host = this.baseUrl();
    const publicKey = this.config.get<string>('LANGFUSE_PUBLIC_KEY');
    const secretKey = this.config.get<string>('LANGFUSE_SECRET_KEY');
    if (!host || !publicKey || !secretKey) return { items: [], total: 0 };
    const url = new URL('/api/public/traces', host);
    if (params.page) url.searchParams.set('page', String(params.page));
    if (params.pageSize) url.searchParams.set('limit', String(params.pageSize));
    try {
      const auth = Buffer.from(`${publicKey}:${secretKey}`).toString('base64');
      const res = await fetch(url.toString(), {
        headers: { Authorization: `Basic ${auth}` },
      });
      if (!res.ok) return { items: [], total: 0 };
      const payload = (await res.json()) as any;
      const base = host.replace(/\/$/, '');
      // Each trace carries an htmlPath (/project/<id>/traces/<id>) from Langfuse;
      // join it to the base URL so the UI can deep-link straight to the trace.
      const items = ((payload.data ?? []) as Record<string, unknown>[]).map((t) => ({
        ...t,
        langfuseUrl: typeof t.htmlPath === 'string' ? `${base}${t.htmlPath}` : null,
      }));
      return {
        items,
        total: payload.meta?.totalItems ?? payload.meta?.total ?? 0,
      };
    } catch (err) {
      this.logger.warn(`Langfuse list traces failed: ${(err as Error).message}`);
      return { items: [], total: 0 };
    }
  }

  async getTrace(id: string): Promise<unknown | null> {
    const host = this.baseUrl();
    const publicKey = this.config.get<string>('LANGFUSE_PUBLIC_KEY');
    const secretKey = this.config.get<string>('LANGFUSE_SECRET_KEY');
    if (!host || !publicKey || !secretKey) return null;
    try {
      const auth = Buffer.from(`${publicKey}:${secretKey}`).toString('base64');
      const res = await fetch(`${host}/api/public/traces/${id}`, {
        headers: { Authorization: `Basic ${auth}` },
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (err) {
      this.logger.warn(`Langfuse get trace failed: ${(err as Error).message}`);
      return null;
    }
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
