import { TraceIdMiddleware } from './trace-id.middleware';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function run(headers: Record<string, string>) {
  const req = { headers } as any;
  const res = { setHeader: jest.fn() } as any;
  const next = jest.fn();
  new TraceIdMiddleware().use(req, res, next);
  return { req, res, next };
}

describe('TraceIdMiddleware', () => {
  it('generates a UUID v4 when x-request-id is absent and echoes it on the response', () => {
    const { req, res, next } = run({});
    expect(req.headers['x-request-id']).toMatch(UUID_V4);
    expect(res.setHeader).toHaveBeenCalledWith('x-request-id', req.headers['x-request-id']);
    expect(next).toHaveBeenCalled();
  });

  it('keeps an incoming x-request-id even when it is not a UUID', () => {
    const { req, res, next } = run({ 'x-request-id': 'upstream-trace-42' });
    expect(req.headers['x-request-id']).toBe('upstream-trace-42');
    expect(res.setHeader).toHaveBeenCalledWith('x-request-id', 'upstream-trace-42');
    expect(next).toHaveBeenCalled();
  });
});
