import { of } from 'rxjs';
import { MemoryService } from './memory.service';

describe('MemoryService.deleteByAgent', () => {
  it('deleteByAgent calls DELETE with agent_id only', async () => {
    const http = { delete: jest.fn(() => of({ data: { status: 'deleted' } })) };
    process.env.MEM0_BASE_URL = 'http://mem0:8080';
    const svc = new MemoryService(http as any);
    await svc.deleteByAgent('agent-1');
    expect(http.delete).toHaveBeenCalledWith('http://mem0:8080/api/v1/memories/', { params: { agent_id: 'agent-1' } });
  });
});
