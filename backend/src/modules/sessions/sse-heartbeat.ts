import { Observable } from 'rxjs';

/**
 * Interleaves `ping()` values into an SSE source every `periodMs`. CloudFront
 * (and most proxies) drop a response that sends nothing for 30s, which made
 * the trace stream reconnect constantly and lose events in the gap.
 */
export function withHeartbeat<T>(
  source: Observable<T>,
  ping: () => T,
  periodMs = 15000,
): Observable<T> {
  return new Observable<T>((subscriber) => {
    const timer = setInterval(() => subscriber.next(ping()), periodMs);
    const inner = source.subscribe({
      next: (value) => subscriber.next(value),
      error: (err) => {
        clearInterval(timer);
        subscriber.error(err);
      },
      complete: () => {
        clearInterval(timer);
        subscriber.complete();
      },
    });
    return () => {
      clearInterval(timer);
      inner.unsubscribe();
    };
  });
}
