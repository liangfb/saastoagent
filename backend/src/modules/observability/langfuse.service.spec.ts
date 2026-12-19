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

describe('LangfuseService trace queries (v2 observations)', () => {
  const TRACE = 'aaaaaaaabbbb4ccc8dddeeeeeeeeeeee';
  const observation = {
    id: 'o1',
    traceId: TRACE,
    name: 'session.agent',
    traceName: 'session.agent',
    sessionId: 's1',
    startTime: '2026-12-19T01:00:00.000Z',
    latency: 1.5,
    level: 'DEFAULT',
  };
  const json = (status: number, body: unknown) => ({
    ok: status < 400,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  function routeFetch(routes: Record<string, () => unknown>) {
    const fetchMock = jest.fn(async (url: string) => {
      const key = Object.keys(routes).find((k) => String(url).includes(k));
      return key ? routes[key]() : json(404, {});
    });
    (global as any).fetch = fetchMock;
    return fetchMock;
  }
  let svc: LangfuseService;
  beforeEach(() => {
    svc = new LangfuseService(configWith(KEYS) as any, new InMemorySpanExporter());
  });
  afterEach(async () => {
    await svc.onModuleDestroy();
    jest.restoreAllMocks();
  });

  it('lists recent agent traces from v2 observations with deep links', async () => {
    const fetchMock = routeFetch({
      '/api/public/projects': () => json(200, { data: [{ id: 'p1' }] }),
      '/api/public/v2/observations': () => json(200, { data: [observation], meta: {} }),
    });
    const result = await svc.listTraces({ pageSize: 20 });
    expect(result).toEqual({
      items: [
        {
          id: TRACE,
          name: 'session.agent',
          sessionId: 's1',
          status: 'ok',
          duration: 1500,
          createdAt: '2026-12-19T01:00:00.000Z',
          langfuseUrl: `https://lf/project/p1/traces/${TRACE}`,
        },
      ],
      total: 1,
    });
    const obsCall = fetchMock.mock.calls.find((c: any[]) =>
      String(c[0]).includes('/v2/observations'),
    ) as any[];
    const url = new URL(String(obsCall[0]));
    expect(url.searchParams.get('name')).toBe('session.agent');
    expect(url.searchParams.get('fields')).toBe('core,basic,metrics,trace_context');
    expect(url.searchParams.get('limit')).toBe('20');
    expect(obsCall[1].headers.Authorization).toBe(
      'Basic ' + Buffer.from('pk:sk').toString('base64'),
    );
    // project id is resolved once
    await svc.listTraces({ pageSize: 20 });
    expect(
      fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes('/api/public/projects')),
    ).toHaveLength(1);
  });

  it('marks traces whose root failed', async () => {
    routeFetch({
      '/api/public/projects': () => json(200, { data: [{ id: 'p1' }] }),
      '/api/public/v2/observations': () =>
        json(200, { data: [{ ...observation, level: 'ERROR', latency: null }] }),
    });
    const [item] = (await svc.listTraces({ pageSize: 20 })).items;
    expect(item).toMatchObject({ status: 'error', duration: null });
  });

  it('returns no traces and warns when Langfuse answers an error', async () => {
    const warn = jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => undefined);
    routeFetch({
      '/api/public/projects': () => json(200, { data: [{ id: 'p1' }] }),
      '/api/public/v2/observations': () => json(410, { error: 'LANGFUSE_V3_API_REMOVED' }),
    });
    await expect(svc.listTraces({ pageSize: 20 })).resolves.toEqual({ items: [], total: 0 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('410'));
  });

  it('leaves the deep link empty when the project cannot be resolved', async () => {
    jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => undefined);
    routeFetch({
      '/api/public/projects': () => json(500, {}),
      '/api/public/v2/observations': () => json(200, { data: [observation] }),
    });
    const [item] = (await svc.listTraces({ pageSize: 20 })).items;
    expect(item.langfuseUrl).toBeNull();
  });

  it('getTrace returns the observations of one trace', async () => {
    const fetchMock = routeFetch({
      '/api/public/v2/observations': () =>
        json(200, { data: [observation, { ...observation, id: 'o2', name: 'tool.x' }] }),
    });
    const trace = await svc.getTrace('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
    expect(trace).toEqual({
      id: TRACE,
      observations: [observation, { ...observation, id: 'o2', name: 'tool.x' }],
    });
    expect(new URL(String((fetchMock.mock.calls[0] as any[])[0])).searchParams.get('traceId')).toBe(
      TRACE,
    );
  });

  it('getTrace is null for an unknown trace', async () => {
    routeFetch({ '/api/public/v2/observations': () => json(200, { data: [] }) });
    await expect(svc.getTrace('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')).resolves.toBeNull();
  });

  it('does not call Langfuse when disabled', async () => {
    const fetchMock = routeFetch({});
    const disabled = new LangfuseService(configWith({}) as any);
    await expect(disabled.listTraces({ pageSize: 20 })).resolves.toEqual({ items: [], total: 0 });
    await expect(disabled.getTrace('x')).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
