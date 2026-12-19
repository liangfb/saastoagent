import { InMemorySpanExporter, type ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { LangfuseService, toLangfuseTraceId, toUsageDetails } from './langfuse.service';

function configWith(values: Record<string, string | undefined>) {
  return { get: (k: string) => values[k] };
}

const KEYS = {
  LANGFUSE_PUBLIC_KEY: 'pk',
  LANGFUSE_SECRET_KEY: 'sk',
  LANGFUSE_BASE_URL: 'https://lf',
};
const TRACE_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const TRACE_HEX = 'aaaaaaaabbbb4ccc8dddeeeeeeeeeeee';

describe('LangfuseService tracing (SDK v6 / OpenTelemetry)', () => {
  let exporter: InMemorySpanExporter;
  let svc: LangfuseService;
  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    svc = new LangfuseService(configWith(KEYS) as any, exporter);
  });
  afterEach(async () => {
    await svc.onModuleDestroy();
  });

  const exported = async () => {
    await svc.flush();
    return exporter.getFinishedSpans();
  };
  const byName = (spans: ReadableSpan[], name: string) => spans.find((s) => s.name === name)!;

  function runTurn() {
    const trace = svc.startTrace({
      id: TRACE_UUID,
      name: 'session.agent',
      userId: 'u1',
      sessionId: 's1',
      input: { content: 'hello' },
      metadata: { agentId: 'a1' },
      tags: ['agent-network'],
    });
    const gen = trace.generation({ name: 'Sales.generate', model: 'bedrock:m', input: 'hello' });
    trace
      .span({ name: 'tool.list_orders', output: { items: 1 }, metadata: { durationMs: 12 } })
      .end();
    trace
      .span({
        name: 'tool.create_order',
        metadata: { durationMs: 5 },
        level: 'ERROR',
        statusMessage: 'denied',
      })
      .end();
    gen.end({ output: 'hi', usage: { promptTokens: 3, completionTokens: 5, totalTokens: 8 } });
    trace.update({ output: 'hi' });
    return trace;
  }

  it('exports a trace whose root carries user, session, name and tags and uses our trace id', async () => {
    runTurn().end();
    const spans = await exported();
    const root = byName(spans, 'session.agent');
    expect(root.spanContext().traceId).toBe(TRACE_HEX);
    expect(root.attributes).toMatchObject({
      'user.id': 'u1',
      'session.id': 's1',
      'langfuse.trace.name': 'session.agent',
      'langfuse.observation.type': 'agent',
    });
    expect(root.attributes['langfuse.trace.tags']).toEqual(['agent-network']);
    expect(String(root.attributes['langfuse.observation.output'])).toContain('hi');
  });

  it('records the generation with model and usage, and tools as tool observations', async () => {
    runTurn().end();
    const spans = await exported();
    const gen = byName(spans, 'Sales.generate');
    expect(gen.attributes).toMatchObject({
      'langfuse.observation.type': 'generation',
      'langfuse.observation.model.name': 'bedrock:m',
    });
    expect(JSON.parse(String(gen.attributes['langfuse.observation.usage_details']))).toEqual({
      input: 3,
      output: 5,
      total: 8,
    });
    const ok = byName(spans, 'tool.list_orders');
    const failed = byName(spans, 'tool.create_order');
    expect(ok.attributes['langfuse.observation.type']).toBe('tool');
    expect(failed.attributes).toMatchObject({
      'langfuse.observation.level': 'ERROR',
      'langfuse.observation.status_message': 'denied',
    });
    for (const child of [gen, ok, failed]) {
      expect(child.spanContext().traceId).toBe(TRACE_HEX);
      expect(child.attributes).toMatchObject({
        'user.id': 'u1',
        'session.id': 's1',
        'langfuse.trace.name': 'session.agent',
      });
    }
  });

  it('exports a tool span that arrives after the root ended', async () => {
    const trace = svc.startTrace({
      id: TRACE_UUID,
      name: 'session.agent',
      userId: 'u1',
      sessionId: 's1',
    });
    trace.end();
    trace.span({ name: 'tool.late', metadata: { durationMs: 1 } }).end();
    const late = byName(await exported(), 'tool.late');
    expect(late.spanContext().traceId).toBe(TRACE_HEX);
  });

  it('still traces when the id is not a UUID', async () => {
    const trace = svc.startTrace({ id: 'not-a-uuid', name: 'session.agent' });
    trace.end();
    const root = byName(await exported(), 'session.agent');
    expect(root.spanContext().traceId).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('LangfuseService without credentials', () => {
  it('stays a noop', async () => {
    const svc = new LangfuseService(configWith({}) as any);
    expect(svc.isEnabled()).toBe(false);
    const t = svc.startTrace({ name: 'x' });
    t.generation({ name: 'g' }).end({ output: 'o' });
    t.span({ name: 's' }).end();
    t.update({ output: 'o' }).end();
    await expect(svc.flush()).resolves.toBeUndefined();
    await expect(svc.onModuleDestroy()).resolves.toBeUndefined();
  });
});

describe('trace id and usage mapping', () => {
  it('turns a UUID into a 32-hex Langfuse trace id', () => {
    expect(toLangfuseTraceId(TRACE_UUID)).toBe(TRACE_HEX);
    expect(toLangfuseTraceId('AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE')).toBe(TRACE_HEX);
    expect(toLangfuseTraceId('not-a-uuid')).toBeUndefined();
    expect(toLangfuseTraceId(undefined)).toBeUndefined();
  });

  it('maps AI SDK usage to Langfuse usage details, dropping non-numbers', () => {
    expect(toUsageDetails({ promptTokens: 3, completionTokens: 5, totalTokens: 8 })).toEqual({
      input: 3,
      output: 5,
      total: 8,
    });
    expect(toUsageDetails({ inputTokens: 2, outputTokens: 1 })).toEqual({ input: 2, output: 1 });
    expect(toUsageDetails({ promptTokens: 'x', totalTokens: NaN })).toBeUndefined();
    expect(toUsageDetails(undefined)).toBeUndefined();
    expect(toUsageDetails(null)).toBeUndefined();
  });
});

describe('LangfuseService trace queries', () => {
  it('listTraces hits the Langfuse REST API with Basic auth', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ id: 't1' }], meta: { totalItems: 5 } }),
    });
    (global as any).fetch = fetchMock;
    const svc = new LangfuseService(
      configWith({
        LANGFUSE_PUBLIC_KEY: 'pk',
        LANGFUSE_SECRET_KEY: 'sk',
        LANGFUSE_BASE_URL: 'http://langfuse',
      }) as any,
    );
    const result = await svc.listTraces({ page: 2, pageSize: 10 });
    expect(result.total).toBe(5);
    expect(result.items).toEqual([{ id: 't1', langfuseUrl: null }]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/api/public/traces');
    expect(String(url)).toContain('page=2');
    expect(String(url)).toContain('limit=10');
    expect((init as any).headers.Authorization).toMatch(/^Basic /);
  });

  it('listTraces enriches items with a langfuseUrl from htmlPath', async () => {
    (global as any).fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        data: [
          { id: 't1', htmlPath: '/project/p1/traces/t1' },
          { id: 't2', htmlPath: null },
        ],
        meta: { totalItems: 2 },
      }),
    });
    const svc = new LangfuseService(
      configWith({
        LANGFUSE_PUBLIC_KEY: 'pk',
        LANGFUSE_SECRET_KEY: 'sk',
        LANGFUSE_BASE_URL: 'http://langfuse/',
      }) as any,
    );
    const result = await svc.listTraces();
    expect(result.items[0]).toMatchObject({
      id: 't1',
      langfuseUrl: 'http://langfuse/project/p1/traces/t1',
    });
    expect(result.items[1]).toMatchObject({ id: 't2', langfuseUrl: null });
  });

  it('listTraces returns empty result when unreachable', async () => {
    (global as any).fetch = jest.fn().mockRejectedValue(new Error('down'));
    const svc = new LangfuseService(
      configWith({
        LANGFUSE_PUBLIC_KEY: 'pk',
        LANGFUSE_SECRET_KEY: 'sk',
        LANGFUSE_BASE_URL: 'http://langfuse',
      }) as any,
    );
    await expect(svc.listTraces()).resolves.toEqual({ items: [], total: 0 });
  });
});
