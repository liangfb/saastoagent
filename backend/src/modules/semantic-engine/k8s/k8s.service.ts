import { Injectable, Logger } from '@nestjs/common';
import {
  AppsV1Api,
  CoreV1Api,
  KubeConfig,
  V1ConfigMap,
  V1Deployment,
  V1Secret,
  V1Service,
  V1Pod,
} from '@kubernetes/client-node';

/**
 * Whether there is a real cluster to talk to. Without a kubeconfig the client
 * library silently falls back to `http://localhost:8080` (name `cluster`), which
 * in local dev is nothing at all, so that fallback counts as "not configured".
 */
export function isClusterConfigured(
  cluster: { name?: string; server?: string } | null | undefined,
  inCluster: boolean,
): boolean {
  if (inCluster) return true;
  if (!cluster) return false;
  return !(cluster.name === 'cluster' && cluster.server === 'http://localhost:8080');
}

@Injectable()
export class K8sService {
  private readonly logger = new Logger(K8sService.name);
  private readonly kc: KubeConfig;
  private readonly core: CoreV1Api;
  private readonly apps: AppsV1Api;

  constructor() {
    this.kc = new KubeConfig();
    if (process.env.KUBERNETES_SERVICE_HOST) {
      this.kc.loadFromCluster();
    } else {
      this.kc.loadFromDefault();
    }
    this.core = this.kc.makeApiClient(CoreV1Api);
    this.apps = this.kc.makeApiClient(AppsV1Api);
    // Outside a cluster without a kubeconfig (local dev) there is nothing to
    // manage; cleanup then becomes a no-op instead of a connection error.
    const inCluster = Boolean(process.env.KUBERNETES_SERVICE_HOST);
    this.clusterConfigured = isClusterConfigured(this.kc.getCurrentCluster(), inCluster);
    if (!this.clusterConfigured) {
      this.logger.warn(
        'No Kubernetes cluster configured (no in-cluster env, no kubeconfig): MCP resource cleanup is skipped',
      );
    }
  }

  /** False when running outside a cluster with no kubeconfig context. */
  private clusterConfigured: boolean;

  async applyConfigMap(ns: string, cm: V1ConfigMap): Promise<void> {
    const name = cm.metadata?.name;
    if (!name) throw new Error('ConfigMap missing metadata.name');
    try {
      await this.core.replaceNamespacedConfigMap({ name, namespace: ns, body: cm });
    } catch (err: any) {
      if (err?.code === 404) {
        await this.core.createNamespacedConfigMap({ namespace: ns, body: cm });
      } else {
        throw err;
      }
    }
  }

  async applySecret(ns: string, secret: V1Secret): Promise<void> {
    const name = secret.metadata?.name;
    if (!name) throw new Error('Secret missing metadata.name');
    try {
      await this.core.replaceNamespacedSecret({ name, namespace: ns, body: secret });
    } catch (err: any) {
      if (err?.code === 404) {
        await this.core.createNamespacedSecret({ namespace: ns, body: secret });
      } else {
        throw err;
      }
    }
  }

  /** Deletes a Secret by name; a Secret that is already gone is not an error. */
  async deleteSecret(ns: string, name: string): Promise<void> {
    try {
      await this.core.deleteNamespacedSecret({ name, namespace: ns });
    } catch (err: any) {
      if (err?.code !== 404) throw err;
    }
  }

  async applyService(ns: string, svc: V1Service): Promise<void> {
    const name = svc.metadata?.name;
    if (!name) throw new Error('Service missing metadata.name');
    try {
      await this.core.replaceNamespacedService({ name, namespace: ns, body: svc });
    } catch (err: any) {
      if (err?.code === 404) {
        await this.core.createNamespacedService({ namespace: ns, body: svc });
      } else {
        throw err;
      }
    }
  }

  async applyDeployment(ns: string, dep: V1Deployment): Promise<void> {
    const name = dep.metadata?.name;
    if (!name) throw new Error('Deployment missing metadata.name');
    try {
      await this.apps.replaceNamespacedDeployment({ name, namespace: ns, body: dep });
    } catch (err: any) {
      if (err?.code === 404) {
        await this.apps.createNamespacedDeployment({ namespace: ns, body: dep });
      } else {
        throw err;
      }
    }
  }

  /**
   * Delete every Deployment / ConfigMap / Secret / Service carrying the label
   * selector. Resources are listed and deleted one by one: the backend Role
   * grants `delete` but not `deletecollection`, and the old deleteCollection
   * calls were silently rejected (leaving orphaned MCP servers). 404 counts as
   * already deleted; any other failure is surfaced to the caller.
   */
  async deleteByLabel(ns: string, labelSelector: string): Promise<void> {
    if (!this.clusterConfigured) return;
    const names = async (list: Promise<{ items: Array<{ metadata?: { name?: string } }> }>) =>
      (await list).items.map((i) => i.metadata?.name).filter((n): n is string => Boolean(n));
    const ignore404 = (p: Promise<unknown>) =>
      p.catch((err: any) => {
        if (err?.code === 404) return undefined;
        throw err;
      });
    for (const name of await names(this.apps.listNamespacedDeployment({ namespace: ns, labelSelector }))) {
      await ignore404(this.apps.deleteNamespacedDeployment({ name, namespace: ns }));
    }
    for (const name of await names(this.core.listNamespacedConfigMap({ namespace: ns, labelSelector }))) {
      await ignore404(this.core.deleteNamespacedConfigMap({ name, namespace: ns }));
    }
    for (const name of await names(this.core.listNamespacedSecret({ namespace: ns, labelSelector }))) {
      await ignore404(this.core.deleteNamespacedSecret({ name, namespace: ns }));
    }
    for (const name of await names(this.core.listNamespacedService({ namespace: ns, labelSelector }))) {
      await ignore404(this.core.deleteNamespacedService({ name, namespace: ns }));
    }
  }

  async scaleDeployment(ns: string, name: string, replicas: number): Promise<void> {
    // Read the current Scale subresource and replace it. This avoids the
    // content-type ambiguity that breaks patchNamespacedDeploymentScale on
    // @kubernetes/client-node 1.x — the API server otherwise tries to decode
    // the body as a JSONPatch operation list and 400s.
    const current: any = await this.apps.readNamespacedDeploymentScale({
      name,
      namespace: ns,
    });
    const next: any = {
      apiVersion: current?.apiVersion ?? 'autoscaling/v1',
      kind: current?.kind ?? 'Scale',
      metadata: {
        name: current?.metadata?.name ?? name,
        namespace: current?.metadata?.namespace ?? ns,
        resourceVersion: current?.metadata?.resourceVersion,
      },
      spec: { replicas },
    };
    await this.apps.replaceNamespacedDeploymentScale({
      name,
      namespace: ns,
      body: next,
    });
  }

  async deploymentExists(ns: string, name: string): Promise<boolean> {
    try {
      await this.apps.readNamespacedDeployment({ name, namespace: ns });
      return true;
    } catch (err: any) {
      if (err?.code === 404) return false;
      throw err;
    }
  }

  async waitForDeploymentReady(
    ns: string,
    name: string,
    timeoutMs = 90_000,
    intervalMs = 5_000,
  ): Promise<{ ready: boolean; message?: string }> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const dep = await this.apps.readNamespacedDeployment({ name, namespace: ns });
      const status = dep.status;
      if (status?.availableReplicas && status.availableReplicas >= (dep.spec?.replicas ?? 1)) {
        return { ready: true };
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    return { ready: false, message: `Deployment ${name} not ready within ${timeoutMs}ms` };
  }

  /**
   * Poll until readyReplicas converges to `expected`. Used by stop (expected=0)
   * and start (expected>=1) so we don't return success while pods are still
   * mid-transition.
   */
  async waitForDeploymentScaled(
    ns: string,
    name: string,
    expected: number,
    timeoutMs = 90_000,
    intervalMs = 3_000,
  ): Promise<{ ok: boolean; message?: string }> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const dep = await this.apps.readNamespacedDeployment({ name, namespace: ns });
      const ready = dep.status?.readyReplicas ?? 0;
      if (expected === 0 && ready === 0) return { ok: true };
      if (expected > 0 && ready >= expected) return { ok: true };
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    return {
      ok: false,
      message: `Deployment ${name} did not converge to ${expected} ready replicas within ${timeoutMs}ms`,
    };
  }

  async getPodLogs(ns: string, labelSelector: string, tailLines = 200): Promise<string> {
    const pods = await this.core.listNamespacedPod({ namespace: ns, labelSelector });
    const pod: V1Pod | undefined = pods.items[0];
    const podName = pod?.metadata?.name;
    if (!podName) return '';
    // client-node 1.x resolves to the log text itself (0.x wrapped it in { body }).
    const logs = await this.core.readNamespacedPodLog({ name: podName, namespace: ns, tailLines });
    return typeof logs === 'string' ? logs : String(logs ?? '');
  }
}
