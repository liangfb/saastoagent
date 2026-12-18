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

function makeProcessor() {
  const created: any[] = [];
  const prisma = {
    openapiSource: {
      findUnique: jest.fn(async () => ({ id: 'src1', sourceType: 'manual', rawSpec: SPEC, sourceUrl: null })),
      update: jest.fn(async () => undefined),
    },
    endpoint: {
      deleteMany: jest.fn(async () => undefined),
      create: jest.fn(async ({ data }: any) => { created.push(data); return { id: `ep${created.length}` }; }),
    },
    endpointParameter: { create: jest.fn(async () => undefined) },
    asyncTask: { update: jest.fn(async () => undefined) },
  };
  const asyncTasks = { updateProgress: jest.fn(async () => undefined), create: jest.fn(async () => ({ id: 't2' })) };
  const queue = { add: jest.fn(async () => ({ id: 'job2' })) };
  const proc = new OpenapiParseProcessor(prisma as any, asyncTasks as any, queue as any);
  return { proc, created, prisma };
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
});
