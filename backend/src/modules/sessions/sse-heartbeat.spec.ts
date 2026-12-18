import { Subject } from 'rxjs';
import { withHeartbeat } from './sse-heartbeat';

describe('withHeartbeat', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('emits a ping every period so idle proxies keep the stream open', () => {
    const source = new Subject<string>();
    const seen: string[] = [];
    const sub = withHeartbeat(source, () => 'ping', 15000).subscribe((v) => seen.push(v));
    jest.advanceTimersByTime(14999);
    expect(seen).toEqual([]);
    jest.advanceTimersByTime(1);
    source.next('tool_call');
    jest.advanceTimersByTime(15000);
    expect(seen).toEqual(['ping', 'tool_call', 'ping']);
    sub.unsubscribe();
  });

  it('stops pinging when the source completes or the client goes away', () => {
    const source = new Subject<string>();
    const seen: string[] = [];
    let completed = false;
    withHeartbeat(source, () => 'ping', 1000).subscribe({
      next: (v) => seen.push(v),
      complete: () => (completed = true),
    });
    source.complete();
    jest.advanceTimersByTime(5000);
    expect(completed).toBe(true);
    expect(seen).toEqual([]);

    const other = new Subject<string>();
    const sub = withHeartbeat(other, () => 'ping', 1000).subscribe((v) => seen.push(v));
    sub.unsubscribe();
    jest.advanceTimersByTime(5000);
    expect(seen).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  });
});
