import { McpToolRegistrar, RegistrarToolDef } from './mcp-tool-registrar';
import { PolicyDeniedError } from '../../policies/policy.types';

describe('McpToolRegistrar', () => {
  const def: RegistrarToolDef = {
    mcpServerId: 'm1',
    mcpToolId: 't1',
    toolName: 'list_orders',
    description: 'List orders',
    inputSchema: { type: 'object', properties: { status: { type: 'string' } } },
  };

  it('creates a Mastra tool that forwards to mcpClient.callTool', async () => {
    const fakeClient = {
      callTool: jest.fn(async () => ({ content: [{ type: 'text', text: '{"ok":1}' }] })),
    } as any;
    const registrar = new McpToolRegistrar();
    const tool = registrar.toMastraTool(fakeClient, def);
    const result = await (tool as any).execute({ status: 'open' }, {});
    expect(fakeClient.callTool).toHaveBeenCalledWith({
      name: 'list_orders',
      arguments: { status: 'open' },
    });
    expect(result.content[0].text).toBe('{"ok":1}');
  });

  describe('Mastra 1.x execute signature (tool input is the first argument)', () => {
    const makeClient = () =>
      ({ callTool: jest.fn(async () => ({ content: [] })) }) as any;

    it('passes the validated tool input to callTool as arguments (Mastra 1.x execute signature)', async () => {
      const fakeClient = makeClient();
      const tool = new McpToolRegistrar().toMastraTool(fakeClient, def);
      await (tool as any).execute({ status: 'open' }, {});
      expect(fakeClient.callTool).toHaveBeenCalledWith({
        name: 'list_orders',
        arguments: { status: 'open' },
      });
    });

    it('sends an empty object when the tool is called without arguments', async () => {
      const fakeClient = makeClient();
      const tool = new McpToolRegistrar().toMastraTool(fakeClient, def);
      await (tool as any).execute({}, {});
      expect(fakeClient.callTool).toHaveBeenCalledWith({ name: 'list_orders', arguments: {} });
    });

    it('sends an empty object when Mastra passes undefined input', async () => {
      const fakeClient = makeClient();
      const tool = new McpToolRegistrar().toMastraTool(fakeClient, def);
      await (tool as any).execute(undefined, {});
      expect(fakeClient.callTool).toHaveBeenCalledWith({ name: 'list_orders', arguments: {} });
    });

    it('sends an empty object when the tool schema has no type and Mastra passes null', async () => {
      const fakeClient = makeClient();
      const untypedDef: RegistrarToolDef = { ...def, inputSchema: {} };
      const tool = new McpToolRegistrar().toMastraTool(fakeClient, untypedDef);
      await (tool as any).execute(null, {});
      expect(fakeClient.callTool).toHaveBeenCalledWith({ name: 'list_orders', arguments: {} });
    });

    it('passes through a business parameter literally named "context"', async () => {
      const fakeClient = makeClient();
      const withContextParam: RegistrarToolDef = {
        ...def,
        inputSchema: {
          type: 'object',
          properties: { context: { type: 'string' }, status: { type: 'string' } },
        },
      };
      const tool = new McpToolRegistrar().toMastraTool(fakeClient, withContextParam);
      await (tool as any).execute({ context: 'billing', status: 'open' }, {});
      expect(fakeClient.callTool).toHaveBeenCalledWith({
        name: 'list_orders',
        arguments: { context: 'billing', status: 'open' },
      });
    });
  });

  it('invokes onBefore and onSuccess hooks on successful tool call', async () => {
    const fakeClient = {
      callTool: jest.fn(async () => ({ content: [] })),
    } as any;
    const hooks = {
      onBefore: jest.fn(),
      onSuccess: jest.fn(),
      onError: jest.fn(),
    };
    const tool = new McpToolRegistrar().toMastraTool(fakeClient, def, hooks);
    await (tool as any).execute({ status: 'open' }, {});
    expect(hooks.onBefore).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: 'list_orders', args: { status: 'open' } }),
    );
    expect(hooks.onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'list_orders',
        durationMs: expect.any(Number),
      }),
    );
    expect(hooks.onError).not.toHaveBeenCalled();
  });

  it('returns a tool error result when the MCP call throws (and still reports onError)', async () => {
    const err = new Error('upstream down');
    const fakeClient = {
      callTool: jest.fn(async () => {
        throw err;
      }),
    } as any;
    const hooks = { onBefore: jest.fn(), onSuccess: jest.fn(), onError: jest.fn() };
    const tool = new McpToolRegistrar().toMastraTool(fakeClient, def, hooks);
    const res = await (tool as any).execute({}, {});
    expect(res).toEqual({ content: [{ type: 'text', text: 'Tool call failed: upstream down' }], isError: true });
    expect(hooks.onError).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'list_orders', error: err }));
    expect(hooks.onSuccess).not.toHaveBeenCalled();
  });

  it('returns a tool error result when a pre-tool policy denies the call', async () => {
    const fakeClient = { callTool: jest.fn() } as any;
    const hooks = {
      onBefore: jest.fn(async () => {
        throw new PolicyDeniedError('pre_tool', { reason: 'Amount exceeds the limit' } as any);
      }),
      onError: jest.fn(),
    };
    const tool = new McpToolRegistrar().toMastraTool(fakeClient, def, hooks);
    const res = await (tool as any).execute({}, {});
    expect(res).toEqual({ content: [{ type: 'text', text: 'Blocked by policy: Amount exceeds the limit' }], isError: true });
    expect(fakeClient.callTool).not.toHaveBeenCalled();
    expect(hooks.onError).toHaveBeenCalled();
  });

  it('rethrows fatal errors (execution limits) instead of returning a tool result', async () => {
    const fakeClient = { callTool: jest.fn() } as any;
    const hooks = {
      onBefore: jest.fn(async () => {
        throw new Error('quota exceeded');
      }),
      isFatal: (e: Error) => e.message === 'quota exceeded',
    };
    const tool = new McpToolRegistrar().toMastraTool(fakeClient, def, hooks);
    await expect((tool as any).execute({}, {})).rejects.toThrow('quota exceeded');
    expect(fakeClient.callTool).not.toHaveBeenCalled();
  });

  it('replaces the MCP result with a tool error when a post-tool policy denies it', async () => {
    const fakeClient = {
      callTool: jest.fn(async () => ({ content: [{ type: 'text', text: 'restricted' }] })),
    } as any;
    const hooks = {
      onSuccess: jest.fn(async () => {
        throw new PolicyDeniedError('post_tool', { reason: 'output denied by policy' } as any);
      }),
      onError: jest.fn(),
    };
    const tool = new McpToolRegistrar().toMastraTool(fakeClient, def, hooks);
    const res = await (tool as any).execute({}, {});
    // The upstream call already ran: the model must not think it was blocked (and retry a write).
    expect(res).toEqual({
      content: [{ type: 'text', text: 'The call was executed, but its result was withheld by policy: output denied by policy. Do not retry this call.' }],
      isError: true,
    });
    expect(JSON.stringify(res)).not.toContain('restricted');
    expect(fakeClient.callTool).toHaveBeenCalledTimes(1);
    expect(hooks.onError).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'list_orders' }));
  });

  it('derives a typed input schema from the tool JSON Schema (not a free-form record)', () => {
    const strictDef: RegistrarToolDef = {
      mcpServerId: 'm1',
      mcpToolId: 't2',
      toolName: 'create_order',
      description: 'Create an order',
      inputSchema: {
        type: 'object',
        properties: { quantity: { type: 'integer' }, sku: { type: 'string' } },
        required: ['quantity', 'sku'],
      },
    };
    const tool: any = new McpToolRegistrar().toMastraTool({} as any, strictDef);
    // Mastra enforces this schema on the model's args before execute() runs.
    expect(tool.inputSchema.safeParse({ quantity: 2, sku: 'ABC' }).success).toBe(true);
    expect(tool.inputSchema.safeParse({ quantity: 'two' }).success).toBe(false); // wrong type + missing sku
  });
});
