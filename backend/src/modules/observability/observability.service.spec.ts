import { ObservabilityService } from './observability.service';

describe('ObservabilityService logs', () => {
  it('filters actions by prefix', async () => {
    const prisma = { auditLog: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) } };
    const service = new ObservabilityService(prisma as any, { listTraces: jest.fn(), getTrace: jest.fn() } as any);
    await service.findAllLogs({ action: 'policy' });
    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ action: { startsWith: 'policy' } }) }),
    );
  });

  it('lists audit logs with scalar and JSON detail filters', async () => {
    const createdAt = new Date('2026-06-25T00:00:00.000Z');
    const prisma = {
      auditLog: {
        findMany: jest.fn(async () => [
          {
            id: 1n,
            level: 'info',
            action: 'tool.call.succeeded',
            resourceType: 'mcp_tool',
            resourceId: '11111111-1111-1111-1111-111111111111',
            userId: 'u1',
            traceId: 'trace-1',
            details: { status: 'succeeded', toolName: 'list_orders' },
            createdAt,
          },
        ]),
        count: jest.fn(async () => 1),
      },
    };
    const service = new ObservabilityService(
      prisma as any,
      { listTraces: jest.fn(), getTrace: jest.fn() } as any,
    );

    const result = await service.findAllLogs({
      page: '2',
      pageSize: '10',
      action: 'tool.call.succeeded',
      resourceType: 'mcp_tool',
      traceId: 'trace-1',
      status: 'succeeded',
      toolName: 'list_orders',
    });

    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 10,
        take: 10,
        where: {
          action: { startsWith: 'tool.call.succeeded' },
          resourceType: 'mcp_tool',
          traceId: 'trace-1',
          AND: [
            { details: { path: ['status'], equals: 'succeeded' } },
            { details: { path: ['toolName'], equals: 'list_orders' } },
          ],
        },
      }),
    );
    expect(result.items[0]).toEqual(
      expect.objectContaining({
        id: '1',
        action: 'tool.call.succeeded',
        status: 'succeeded',
        toolName: 'list_orders',
        timestamp: createdAt.toISOString(),
      }),
    );
  });
});

describe('ObservabilityService traces', () => {
  it('returns the latest traces as page 1 (Langfuse v2 is cursor-paged, no page jumps)', async () => {
    const listTraces = jest.fn(async () => ({ items: [{ id: 't1' }], total: 1 }));
    const service = new ObservabilityService({} as any, { listTraces, getTrace: jest.fn() } as any);
    const result: any = await service.findAllTraces({ page: '3', pageSize: '10' });
    expect(listTraces).toHaveBeenCalledWith({ pageSize: 10 });
    expect(result).toMatchObject({ items: [{ id: 't1' }], total: 1, page: 1, pageSize: 10 });
  });
});
