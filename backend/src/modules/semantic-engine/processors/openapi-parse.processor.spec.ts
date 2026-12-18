import { OpenapiParseProcessor } from './openapi-parse.processor';

const SPEC = {
  openapi: '3.0.3',
  info: { title: 'Sales', version: '1' },
  paths: {
    '/orders': {
      post: {
        operationId: 'create_order',
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/OrderCreate' } } } },
        responses: { '201': { description: 'created' } },
      },
    },
    '/categories': {
      post: {
        operationId: 'create_category',
        requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Category' } } } },
        responses: { '201': { description: 'created' } },
      },
    },
  },
  components: {
    schemas: {
      OrderCreate: {
        type: 'object',
        required: ['customer_id', 'line_items'],
        properties: {
          customer_id: { type: 'string' },
          line_items: { type: 'array', items: { $ref: '#/components/schemas/LineItem' } },
        },
      },
      LineItem: { type: 'object', properties: { sku: { type: 'string' }, quantity: { type: 'integer' } } },
      Category: { type: 'object', properties: { name: { type: 'string' }, parent: { $ref: '#/components/schemas/Category' } } },
    },
  },
};

function makeProcessor(opts: { spec?: unknown; existing?: string[]; removed?: number } = {}) {
  const created: any[] = [];
  const writes: string[] = []; // endpoint/parameter writes, tagged with whether they ran in a transaction
  let inTx = false;
  const prisma: any = {
    openapiSource: {
      findUnique: jest.fn(async () => ({ id: 'src1', sourceType: 'manual', rawSpec: opts.spec ?? SPEC, sourceUrl: null })),
      update: jest.fn(async () => undefined),
    },
    endpoint: {
      findMany: jest.fn(async () => (opts.existing ?? []).map((id) => ({ id }))),
      deleteMany: jest.fn(async () => ({ count: opts.removed ?? 0 })),
      // stable id per path+method, like the DB unique constraint
      upsert: jest.fn(async ({ where, create }: any) => {
        writes.push(`upsert:${inTx}`);
        created.push(create);
        const k = where.openapiSourceId_path_httpMethod;
        return { id: `ep:${k.httpMethod}:${k.path}` };
      }),
    },
    endpointParameter: {
      create: jest.fn(async () => { writes.push(`param:${inTx}`); }),
      createMany: jest.fn(async () => { writes.push(`param:${inTx}`); }),
      deleteMany: jest.fn(async () => { writes.push(`paramDelete:${inTx}`); }),
    },
    asyncTask: { update: jest.fn(async () => undefined) },
    $transaction: jest.fn(async (fn: (tx: any) => Promise<unknown>) => {
      inTx = true;
      try { return await fn(prisma); } finally { inTx = false; }
    }),
  };
  const asyncTasks = { updateProgress: jest.fn(async () => undefined), create: jest.fn(async () => ({ id: 't2' })) };
  const queue = { add: jest.fn(async () => ({ id: 'job2' })) };
  const proc = new OpenapiParseProcessor(prisma as any, asyncTasks as any, queue as any);
  return { proc, created, prisma, writes, asyncTasks };
}

describe('OpenapiParseProcessor', () => {
  it('stores a fully dereferenced request schema', async () => {
    const { proc, created } = makeProcessor();
    await proc.process({ data: { sourceId: 'src1', taskId: 't1' } } as any);
    const order = created.find((d) => d.operationId === 'create_order');
    const json = JSON.stringify(order.requestSchema);
    expect(json).not.toContain('$ref');
    expect(order.requestSchema.required).toEqual(['customer_id', 'line_items']);
    expect(order.requestSchema.properties.line_items.items.properties.sku).toEqual({ type: 'string' });
  });

  it('upserts endpoints by source, path and method instead of recreating them', async () => {
    const { proc, prisma } = makeProcessor();
    await proc.process({ data: { sourceId: 'src1', taskId: 't1' } } as any);
    expect(prisma.endpoint.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { openapiSourceId_path_httpMethod: { openapiSourceId: 'src1', path: '/orders', httpMethod: 'POST' } },
      }),
    );
    for (const call of prisma.endpoint.deleteMany.mock.calls as any[]) {
      expect(call[0].where).toHaveProperty('id'); // never a blanket delete of the whole source
    }
  });

  it('deletes endpoints that left the spec', async () => {
    const { proc, prisma } = makeProcessor();
    await proc.process({ data: { sourceId: 'src1', taskId: 't1' } } as any);
    expect(prisma.endpoint.deleteMany).toHaveBeenCalledWith({
      where: { openapiSourceId: 'src1', id: { notIn: ['ep:POST:/orders', 'ep:POST:/categories'] } },
    });
  });

  it("replaces each endpoint's parameters", async () => {
    const { proc, prisma } = makeProcessor();
    await proc.process({ data: { sourceId: 'src1', taskId: 't1' } } as any);
    expect(prisma.endpointParameter.deleteMany).toHaveBeenCalledWith({ where: { endpointId: 'ep:POST:/orders' } });
  });

  it('keeps circular $ref instead of throwing', async () => {
    const { proc, created, prisma } = makeProcessor();
    await expect(proc.process({ data: { sourceId: 'src1', taskId: 't1' } } as any)).resolves.toBeUndefined();
    const category = created.find((d) => d.operationId === 'create_category');
    expect(category.requestSchema.properties.name).toEqual({ type: 'string' });
    expect(category.requestSchema.properties.parent).toEqual({
      type: 'object',
      description: 'Recursive reference to Category (not expanded)',
    });
    expect(() => JSON.stringify(category.requestSchema)).not.toThrow();
    expect(prisma.openapiSource.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ parseStatus: 'parsed' }) }));
  });

  it('writes each endpoint and its parameters in one transaction', async () => {
    const { proc, prisma, writes } = makeProcessor();
    await proc.process({ data: { sourceId: 'src1', taskId: 't1' } } as any);
    expect(prisma.$transaction).toHaveBeenCalledTimes(2); // one per operation
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.filter((w) => w.endsWith(':false'))).toEqual([]);
  });

  it('refuses a spec with no operations instead of deleting every existing endpoint', async () => {
    const { proc, prisma } = makeProcessor({
      spec: { openapi: '3.0.3', info: { title: 'Sales', version: '1' }, paths: {} },
      existing: ['e1', 'e2'],
    });
    await expect(proc.process({ data: { sourceId: 'src1', taskId: 't1' } } as any)).rejects.toThrow(/no operations/i);
    expect(prisma.endpoint.deleteMany).not.toHaveBeenCalled();
  });

  it('reports created, updated and removed endpoints', async () => {
    const { proc, asyncTasks } = makeProcessor({ existing: ['ep:POST:/orders', 'old-1', 'old-2'], removed: 2 });
    await proc.process({ data: { sourceId: 'src1', taskId: 't1' } } as any);
    const done = (asyncTasks.updateProgress.mock.calls as any[]).map((c) => c[1]).find((d) => d.status === 'completed');
    expect(done.result).toEqual({ endpointsCreated: 1, endpointsUpdated: 1, endpointsRemoved: 2 });
  });
});
