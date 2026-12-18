jest.mock('@kubernetes/client-node', () => ({
  KubeConfig: jest.fn().mockImplementation(() => ({
    loadFromCluster: jest.fn(),
    loadFromDefault: jest.fn(),
    makeApiClient: jest.fn().mockReturnValue({}),
  })),
  CoreV1Api: jest.fn(),
  AppsV1Api: jest.fn(),
}));

import { McpGenerateProcessor } from './mcp-generate.processor';
import { buildMcpServerSlug } from '../k8s/slug';

const ep = (id: string, path: string, operationId: string) => ({
  id, path, httpMethod: 'GET', operationId, summary: null, originalDescription: null,
  requestSchema: null, responseSchema: null, parameters: [], semanticDescriptions: [],
});
const tool = (id: string, endpointId: string | null, toolName: string, enabledInMcp = true) => ({
  id, endpointId, toolName, enabledInMcp, toolDescription: 'old', inputSchema: {}, outputSchema: null,
});

function setup(opts: { endpoints: any[]; servers: any[] }) {
  const order: string[] = [];
  const prisma = {
    openapiSource: { findUnique: jest.fn(async () => ({ id: 'src1', name: 'Finance', sourceUrl: 'http://mock-erp-finance:9005/openapi.json', baseUrl: null, credentialId: null })) },
    endpoint: { findMany: jest.fn(async () => opts.endpoints) },
    mcpServer: {
      findMany: jest.fn(async () => opts.servers),
      create: jest.fn(async ({ data }: any) => ({ id: 'new-server', ...data })),
      update: jest.fn(async () => undefined),
      delete: jest.fn(async ({ where }: any) => { order.push(`delete:${where.id}`); }),
      deleteMany: jest.fn(async () => undefined),
    },
    mcpTool: {
      update: jest.fn(async ({ where, data }: any) => ({ id: where.id, ...data })),
      create: jest.fn(async ({ data }: any) => ({ id: `created-${data.toolName}`, ...data })),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
  };
  const asyncTasks = { updateProgress: jest.fn(async () => undefined) };
  const llmConfigService = { findConfigByUsageType: jest.fn(async () => { throw new Error('none'); }) };
  const deployer = {
    destroy: jest.fn(async ({ mcpServerId }: any) => { order.push(`destroy:${mcpServerId}`); }),
    deploy: jest.fn(async (input: any) => {
      order.push(`deploy:${input.mcpServerId}`);
      const slug = buildMcpServerSlug(input.sourceName, input.mcpServerId);
      return { slug, endpointUrl: `http://${slug}/mcp`, k8s: { deployment: slug, service: slug, configMap: slug, secret: null } };
    }),
  };
  const proc = new McpGenerateProcessor(prisma as any, asyncTasks as any, llmConfigService as any, {} as any, deployer as any);
  const run = () => proc.process({ data: { sourceId: 'src1', taskId: 't1' } } as any);
  return { prisma, deployer, run, order };
}

const server = (id: string, tools: any[], deployment?: string, createdAt = '2026-12-01T00:00:00Z') => ({
  id, name: 'finance_mcp', createdAt: new Date(createdAt), tools,
  serverConfig: { k8s: { deployment: deployment ?? buildMcpServerSlug('Finance', id) } },
});

describe('McpGenerateProcessor regenerate', () => {
  it('keeps tool ids, names, enabled flags and bindings when regenerating an unchanged spec', async () => {
    const { prisma, deployer, run } = setup({
      endpoints: [ep('e1', '/accounts', 'list_accounts'), ep('e2', '/payments', 'list_payments')],
      servers: [server('s1', [tool('t1', 'e1', 'accounts_custom_name', false), tool('t2', 'e2', 'list_payments')])],
    });
    await run();
    expect(prisma.mcpServer.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { openapiSourceId: 'src1' }, orderBy: { createdAt: 'desc' } }));
    expect(prisma.mcpServer.create).not.toHaveBeenCalled();
    expect(prisma.mcpServer.deleteMany).not.toHaveBeenCalled();
    expect(prisma.mcpServer.delete).not.toHaveBeenCalled();
    expect(prisma.mcpTool.create).not.toHaveBeenCalled();
    const updated = prisma.mcpTool.update.mock.calls.map((c: any) => c[0]);
    expect(updated.map((u: any) => u.where.id).sort()).toEqual(['t1', 't2']);
    for (const u of updated) {
      expect(u.data).not.toHaveProperty('toolName');
      expect(u.data).not.toHaveProperty('enabledInMcp');
    }
    expect(deployer.destroy).not.toHaveBeenCalled();
    const deployed = (deployer.deploy.mock.calls[0] as any)[0];
    expect(deployed.mcpServerId).toBe('s1');
    expect(deployed.tools.map((t: any) => t.toolName)).toEqual(['list_payments']); // t1 stays disabled
  });

  it('creates tools only for new endpoints', async () => {
    const { prisma, run } = setup({
      endpoints: [ep('e1', '/accounts', 'list_accounts'), ep('e3', '/journal-entries', 'list_journal_entries')],
      servers: [server('s1', [tool('t1', 'e1', 'list_accounts')])],
    });
    await run();
    expect(prisma.mcpTool.create).toHaveBeenCalledTimes(1);
    expect((prisma.mcpTool.create.mock.calls[0] as any)[0].data).toEqual(
      expect.objectContaining({ mcpServerId: 's1', endpointId: 'e3', toolName: 'list_journal_entries', enabledInMcp: true }),
    );
  });

  it('gives new tools names that do not collide with existing ones', async () => {
    const { prisma, run } = setup({
      endpoints: [ep('e2', '/payments', 'list_payments'), ep('e3', '/journal-entries', 'list_journal_entries')],
      servers: [server('s1', [tool('t2', 'e2', 'list_journal_entries')])],
    });
    await run();
    expect((prisma.mcpTool.create.mock.calls[0] as any)[0].data.toolName).toBe('list_journal_entries_2');
  });

  it('deletes tools whose endpoint no longer exists', async () => {
    const { prisma, run } = setup({
      endpoints: [ep('e1', '/accounts', 'list_accounts')],
      servers: [server('s1', [tool('t1', 'e1', 'list_accounts'), tool('t9', null, 'gone_tool'), tool('t8', 'e-removed', 'old_tool')])],
    });
    await run();
    expect(prisma.mcpTool.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['t9', 't8'] } } });
  });

  it('destroys old K8s resources first when the slug changes', async () => {
    const { deployer, run, order } = setup({
      endpoints: [ep('e1', '/accounts', 'list_accounts')],
      servers: [server('s1', [tool('t1', 'e1', 'list_accounts')], 'mcp-old-name-s1xxxx')],
    });
    await run();
    expect(order).toEqual(['destroy:s1', 'deploy:s1']);
    expect(deployer.destroy).toHaveBeenCalledTimes(1);
  });

  it('keeps only the newest server when several exist', async () => {
    const { prisma, run, order } = setup({
      endpoints: [ep('e1', '/accounts', 'list_accounts')],
      servers: [server('s-new', [tool('t1', 'e1', 'list_accounts')], undefined, '2026-12-10T00:00:00Z'), server('s-old', [], undefined, '2026-06-01T00:00:00Z')],
    });
    await run();
    expect(order.slice(0, 2)).toEqual(['destroy:s-old', 'delete:s-old']);
    expect(prisma.mcpServer.delete).toHaveBeenCalledWith({ where: { id: 's-old' } });
    expect(order).toContain('deploy:s-new');
  });

  it('creates a server when none exists', async () => {
    const { prisma, deployer, run } = setup({ endpoints: [ep('e1', '/accounts', 'list_accounts')], servers: [] });
    await run();
    expect(prisma.mcpServer.create).toHaveBeenCalledTimes(1);
    expect(prisma.mcpTool.create).toHaveBeenCalledTimes(1);
    expect((deployer.deploy.mock.calls[0] as any)[0].mcpServerId).toBe('new-server');
  });
});
