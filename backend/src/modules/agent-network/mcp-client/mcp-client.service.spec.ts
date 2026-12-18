jest.mock('./mcp-client.factory', () => ({
  createMcpClient: jest.fn(async (url: string) => ({
    url,
    close: jest.fn(async () => undefined),
  })),
}));

import { McpClientService } from './mcp-client.service';
import { createMcpClient } from './mcp-client.factory';

describe('McpClientService', () => {
  let svc: McpClientService;
  beforeEach(() => {
    (createMcpClient as jest.Mock).mockClear();
    svc = new McpClientService();
  });
  afterEach(async () => {
    await svc.onModuleDestroy();
  });

  it('caches clients by sessionId+mcpServerId', async () => {
    await svc.getOrCreate('s1', 'm1', 'http://x/mcp');
    await svc.getOrCreate('s1', 'm1', 'http://x/mcp');
    expect(createMcpClient).toHaveBeenCalledTimes(1);
  });

  it('creates distinct clients per session', async () => {
    await svc.getOrCreate('s1', 'm1', 'http://x/mcp');
    await svc.getOrCreate('s2', 'm1', 'http://x/mcp');
    expect(createMcpClient).toHaveBeenCalledTimes(2);
  });

  it('closeSession closes all clients for that session', async () => {
    await svc.getOrCreate('s1', 'm1', 'http://x/mcp');
    await svc.getOrCreate('s1', 'm2', 'http://y/mcp');
    await svc.closeSession('s1');
    await svc.getOrCreate('s1', 'm1', 'http://x/mcp');
    expect(createMcpClient).toHaveBeenCalledTimes(3);
  });

  it('returns the cached client for the same session, server and URL', async () => {
    const a = await svc.getOrCreate('s1', 'm1', 'http://x/mcp');
    expect(await svc.getOrCreate('s1', 'm1', 'http://x/mcp')).toBe(a);
  });

  it('reconnects when the server moved to a new URL (source renamed + regenerated)', async () => {
    const old = (await svc.getOrCreate('s1', 'm1', 'http://mcp-old:8080/mcp')) as any;
    const fresh = (await svc.getOrCreate('s1', 'm1', 'http://mcp-new:8080/mcp')) as any;
    expect(fresh.url).toBe('http://mcp-new:8080/mcp');
    expect(old.close).toHaveBeenCalled();
    expect(await svc.getOrCreate('s1', 'm1', 'http://mcp-new:8080/mcp')).toBe(fresh);
  });
});
