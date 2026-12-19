import { AsyncTasksService } from './async-tasks.service';

describe('AsyncTasksService.findAllTasks', () => {
  const setup = () => {
    const prisma = {
      asyncTask: { findMany: jest.fn(async () => []), count: jest.fn(async () => 0) },
    };
    return { prisma, svc: new AsyncTasksService(prisma as any) };
  };

  it('filters by task type, status and reference id (the documented query)', async () => {
    const { prisma, svc } = setup();
    await svc.findAllTasks({
      taskType: 'mcp_generate',
      status: 'completed',
      referenceId: '7b0c5a52-2c83-4a3c-9a55-0d2c1f3b8e11',
    });
    const where = {
      taskType: 'mcp_generate',
      status: 'completed',
      referenceId: '7b0c5a52-2c83-4a3c-9a55-0d2c1f3b8e11',
    };
    expect(prisma.asyncTask.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
    expect(prisma.asyncTask.count).toHaveBeenCalledWith({ where });
  });

  it('lists everything without filters', async () => {
    const { prisma, svc } = setup();
    await svc.findAllTasks({});
    expect(prisma.asyncTask.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: {} }));
  });

  it('rejects an unknown task type instead of silently ignoring it', async () => {
    const { svc } = setup();
    await expect(svc.findAllTasks({ taskType: 'nope' })).rejects.toThrow();
  });
});
