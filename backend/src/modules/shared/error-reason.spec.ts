import { safeErrorReason } from './error-reason';

describe('safeErrorReason', () => {
  it('redacts AWS ARNs and account ids', () => {
    const msg = 'User: arn:aws:sts::591794556089:assumed-role/agentic-mesh-dev-bedrock-invoke/eks-pod is not authorized to perform: bedrock:InvokeModel (account 591794556089)';
    const out = safeErrorReason(new Error(msg));
    expect(out).not.toMatch(/591794556089|arn:aws/);
    expect(out).toContain('is not authorized to perform: bedrock:InvokeModel');
  });

  it('drops source file paths and line numbers', () => {
    const out = safeErrorReason(new Error('Invalid `this.prisma.message.create()` invocation in /app/dist/modules/sessions/sessions.service.js:162:28 Unique constraint failed'));
    expect(out).not.toContain('/app/dist');
    expect(out).toContain('Unique constraint failed');
  });

  it('prefers the short Kubernetes API body message over the full exception text', () => {
    const err = Object.assign(new Error('HTTP-Code: 403\nMessage: Unknown API Status Code!\nBody: {...}\nHeaders: {"audit-id":"x"}'), {
      body: { message: 'deployments.apps "mcp-x" is forbidden' },
    });
    const out = safeErrorReason(err);
    expect(out).toBe('deployments.apps "mcp-x" is forbidden');
  });

  it('truncates to 200 characters', () => {
    expect(safeErrorReason(new Error('x'.repeat(500))).length).toBeLessThanOrEqual(200);
  });
});
