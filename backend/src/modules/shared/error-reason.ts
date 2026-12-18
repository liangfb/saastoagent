const MAX_REASON_LENGTH = 200;

/**
 * A short, user-facing reason for an error that does not leak internals:
 * AWS ARNs and account ids are redacted, source paths/line numbers dropped,
 * and Kubernetes ApiExceptions reduced to their API `body.message` (instead
 * of the full text with status line, body and response headers). Full detail
 * stays in the logs / trace keyed by trace id.
 */
export function safeErrorReason(err: unknown): string {
  const anyErr = err as { body?: { message?: unknown }; message?: unknown };
  const raw =
    typeof anyErr?.body?.message === 'string'
      ? anyErr.body.message
      : typeof anyErr?.message === 'string'
        ? anyErr.message
        : String(err);
  return raw
    .replace(/arn:aws[a-z-]*:[^\s"',)]+/gi, '[redacted-arn]')
    .replace(/\b\d{12}\b/g, '[redacted-account]')
    .replace(/(?:\/[\w.@-]+)+\.(?:js|ts|mjs|cjs)(?::\d+)*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_REASON_LENGTH);
}
