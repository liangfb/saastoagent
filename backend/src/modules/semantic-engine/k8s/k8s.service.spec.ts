jest.mock('@kubernetes/client-node', () => ({
  KubeConfig: jest.fn().mockImplementation(() => ({
    loadFromCluster: jest.fn(),
    loadFromDefault: jest.fn(),
    makeApiClient: jest.fn().mockReturnValue({}),
  })),
  CoreV1Api: jest.fn(),
  AppsV1Api: jest.fn(),
}));

import { K8sService } from './k8s.service';

describe('K8sService.getPodLogs', () => {
  function withCore(core: Record<string, jest.Mock>) {
    const svc = new K8sService();
    (svc as any).core = core;
    return svc;
  }

  it('returns the log text from readNamespacedPodLog', async () => {
    const svc = withCore({
      listNamespacedPod: jest.fn(async () => ({ items: [{ metadata: { name: 'mcp-x-abc' } }] })),
      // client-node 1.x resolves to the log string itself (no { body } wrapper)
      readNamespacedPodLog: jest.fn(async () => 'line1\nline2'),
    });
    await expect(svc.getPodLogs('agentic-mesh', 'app=x', 50)).resolves.toBe('line1\nline2');
  });

  it('returns an empty string when no pod matches', async () => {
    const read = jest.fn();
    const svc = withCore({ listNamespacedPod: jest.fn(async () => ({ items: [] })), readNamespacedPodLog: read });
    await expect(svc.getPodLogs('agentic-mesh', 'app=x')).resolves.toBe('');
    expect(read).not.toHaveBeenCalled();
  });
});
