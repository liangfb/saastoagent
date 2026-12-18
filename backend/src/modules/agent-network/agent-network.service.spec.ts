import { AgentNetworkService } from './agent-network.service';

function makeService(memory: { deleteByAgent: jest.Mock }) {
  const prisma = {
    agent: {
      findUnique: jest.fn(async () => ({ id: 'a1', name: 'Sales', mcpBindings: [] })),
      delete: jest.fn(async () => ({ id: 'a1' })),
    },
  };
  const auditLog = { record: jest.fn(async () => undefined) };
  return { svc: new AgentNetworkService(prisma as any, auditLog as any, memory as any), prisma };
}

describe('AgentNetworkService.deleteAgent', () => {
  it("deletes the agent's memories after deleting the agent", async () => {
    const memory = { deleteByAgent: jest.fn(async () => undefined) };
    const { svc, prisma } = makeService(memory);
    await expect(svc.deleteAgent('a1')).resolves.toEqual({ deleted: true });
    expect(prisma.agent.delete).toHaveBeenCalledWith({ where: { id: 'a1' } });
    expect(memory.deleteByAgent).toHaveBeenCalledWith('a1');
  });

  it('still deletes the agent when memory cleanup fails', async () => {
    const memory = { deleteByAgent: jest.fn(async () => { throw new Error('mem0 down'); }) };
    const { svc, prisma } = makeService(memory);
    await expect(svc.deleteAgent('a1')).resolves.toEqual({ deleted: true });
    expect(prisma.agent.delete).toHaveBeenCalled();
  });
});
