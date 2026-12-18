import 'reflect-metadata';
import { of, lastValueFrom } from 'rxjs';
import { SSE_METADATA } from '@nestjs/common/constants';
import { ResponseTransformInterceptor } from './response-transform.interceptor';

function contextFor(handler: () => void) {
  return { getHandler: () => handler, getClass: () => class {} } as any;
}

describe('ResponseTransformInterceptor', () => {
  const interceptor = new ResponseTransformInterceptor();

  it('wraps regular handler results as { code: 0, message: "success", data }', async () => {
    const handler = () => undefined;
    const out = await lastValueFrom(interceptor.intercept(contextFor(handler), { handle: () => of({ id: 1 }) }));
    expect(out).toEqual({ code: 0, message: 'success', data: { id: 1 } });
  });

  it('passes SSE handler events through untouched', async () => {
    const handler = () => undefined;
    Reflect.defineMetadata(SSE_METADATA, true, handler);
    const event = { type: 'thinking', data: { content: 'x' } };
    const out = await lastValueFrom(interceptor.intercept(contextFor(handler), { handle: () => of(event) }));
    expect(out).toBe(event);
  });
});
