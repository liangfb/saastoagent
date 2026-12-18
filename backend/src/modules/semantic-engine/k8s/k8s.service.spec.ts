jest.mock('@kubernetes/client-node', () => ({
  KubeConfig: jest.fn().mockImplementation(() => ({
    loadFromCluster: jest.fn(),
    loadFromDefault: jest.fn(),
    getCurrentCluster: jest.fn().mockReturnValue({ name: 'test', server: 'https://k8s.test' }),
    makeApiClient: jest.fn().mockReturnValue({}),
  })),
  CoreV1Api: jest.fn(),
  AppsV1Api: jest.fn(),
}));

import { Logger } from '@nestjs/common';
import { K8sService, isClusterConfigured } from './k8s.service';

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

describe('K8sService.deleteByLabel', () => {
  function svcWith(apps: Record<string, jest.Mock>, core: Record<string, jest.Mock>) {
    const svc = new K8sService();
    (svc as any).apps = apps;
    (svc as any).core = core;
    return svc;
  }
  const list = (...names: string[]) => jest.fn(async () => ({ items: names.map((name) => ({ metadata: { name } })) }));
  const ok = () => jest.fn(async () => ({}));

  it('deletes each labelled deployment, configmap, secret and service individually (no deletecollection)', async () => {
    const apps = { listNamespacedDeployment: list('mcp-a'), deleteNamespacedDeployment: ok(), deleteCollectionNamespacedDeployment: jest.fn() };
    const core = {
      listNamespacedConfigMap: list('mcp-a'), deleteNamespacedConfigMap: ok(),
      listNamespacedSecret: list('mcp-a-cred'), deleteNamespacedSecret: ok(),
      listNamespacedService: list('mcp-a'), deleteNamespacedService: ok(),
      deleteCollectionNamespacedConfigMap: jest.fn(), deleteCollectionNamespacedSecret: jest.fn(),
    };
    await svcWith(apps, core).deleteByLabel('agentic-mesh', 'agentic-mesh/mcp-server-id=x');
    expect(apps.deleteNamespacedDeployment).toHaveBeenCalledWith({ name: 'mcp-a', namespace: 'agentic-mesh' });
    expect(core.deleteNamespacedConfigMap).toHaveBeenCalledWith({ name: 'mcp-a', namespace: 'agentic-mesh' });
    expect(core.deleteNamespacedSecret).toHaveBeenCalledWith({ name: 'mcp-a-cred', namespace: 'agentic-mesh' });
    expect(core.deleteNamespacedService).toHaveBeenCalledWith({ name: 'mcp-a', namespace: 'agentic-mesh' });
    expect(apps.deleteCollectionNamespacedDeployment).not.toHaveBeenCalled();
  });

  it('treats 404 as already deleted', async () => {
    const gone = jest.fn(async () => { throw Object.assign(new Error('not found'), { code: 404 }); });
    const apps = { listNamespacedDeployment: list('mcp-a'), deleteNamespacedDeployment: gone };
    const core = { listNamespacedConfigMap: list(), listNamespacedSecret: list(), listNamespacedService: list(), deleteNamespacedConfigMap: ok(), deleteNamespacedSecret: ok(), deleteNamespacedService: ok() };
    await expect(svcWith(apps, core).deleteByLabel('agentic-mesh', 'sel')).resolves.toBeUndefined();
  });

  it('surfaces other delete failures instead of swallowing them', async () => {
    const forbidden = jest.fn(async () => { throw Object.assign(new Error('forbidden'), { code: 403 }); });
    const apps = { listNamespacedDeployment: list('mcp-a'), deleteNamespacedDeployment: forbidden };
    const core = { listNamespacedConfigMap: list(), listNamespacedSecret: list(), listNamespacedService: list(), deleteNamespacedConfigMap: ok(), deleteNamespacedSecret: ok(), deleteNamespacedService: ok() };
    await expect(svcWith(apps, core).deleteByLabel('agentic-mesh', 'sel')).rejects.toThrow(/forbidden/);
  });
});

describe('K8sService without a configured cluster (local dev)', () => {
  it('treats deleteByLabel as a no-op instead of failing', async () => {
    const svc = new K8sService();
    (svc as any).clusterConfigured = false;
    const list = jest.fn(async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:443');
    });
    (svc as any).apps = { listNamespacedDeployment: list };
    (svc as any).core = {
      listNamespacedConfigMap: list,
      listNamespacedSecret: list,
      listNamespacedService: list,
    };
    await expect(svc.deleteByLabel('agentic-mesh', 'sel')).resolves.toBeUndefined();
    expect(list).not.toHaveBeenCalled();
  });
});

describe('isClusterConfigured', () => {
  it('is false for the client library fallback used when no kubeconfig exists', () => {
    expect(isClusterConfigured({ name: 'cluster', server: 'http://localhost:8080' }, false)).toBe(false);
  });

  it('is false when there is no current cluster', () => {
    expect(isClusterConfigured(null, false)).toBe(false);
  });

  it('is true for a real kubeconfig cluster', () => {
    expect(
      isClusterConfigured({ name: 'arn:aws:eks:us-west-2:1:cluster/dev', server: 'https://ABC.eks.amazonaws.com' }, false),
    ).toBe(true);
  });

  it('is true inside a pod regardless of kubeconfig', () => {
    expect(isClusterConfigured(null, true)).toBe(true);
  });
});

describe('K8sService.deleteSecret', () => {
  const withCore = (del: jest.Mock) => {
    const svc = new K8sService();
    (svc as any).clusterConfigured = true;
    (svc as any).core = { deleteNamespacedSecret: del };
    return svc;
  };

  it('deletes the named secret', async () => {
    const del = jest.fn(async () => ({}));
    await withCore(del).deleteSecret('agentic-mesh', 'mcp-x-cred');
    expect(del).toHaveBeenCalledWith({ name: 'mcp-x-cred', namespace: 'agentic-mesh' });
  });

  it('ignores a secret that does not exist', async () => {
    const del = jest.fn(async () => { throw Object.assign(new Error('not found'), { code: 404 }); });
    await expect(withCore(del).deleteSecret('agentic-mesh', 'mcp-x-cred')).resolves.toBeUndefined();
  });

  it('surfaces other failures', async () => {
    const del = jest.fn(async () => { throw Object.assign(new Error('forbidden'), { code: 403 }); });
    await expect(withCore(del).deleteSecret('agentic-mesh', 'mcp-x-cred')).rejects.toThrow('forbidden');
  });
});

describe('K8sService startup', () => {
  it('warns once when there is no cluster to manage', () => {
    const { KubeConfig } = jest.requireMock('@kubernetes/client-node');
    KubeConfig.mockImplementationOnce(() => ({
      loadFromCluster: jest.fn(),
      loadFromDefault: jest.fn(),
      makeApiClient: jest.fn().mockReturnValue({}),
      getCurrentCluster: () => ({ name: 'cluster', server: 'http://localhost:8080' }),
    }));
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const svc = new K8sService();
      expect((svc as any).clusterConfigured).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/no kubernetes cluster/i);
    } finally {
      warn.mockRestore();
    }
  });
});
