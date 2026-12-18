/**
 * User-facing text for a failed API call. The backend always answers with a
 * `{ code, message }` envelope; a 403 that is an HTML page instead never
 * reached the backend — the edge firewall in front of it blocked the request.
 */
export function apiErrorMessage(status: number | undefined, data: unknown, transportMessage: string): string {
  if (data && typeof data === 'object' && 'message' in data) {
    const message = (data as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  if (status === 403 && typeof data === 'string' && /<html/i.test(data)) {
    return 'The request was blocked before it reached the server (network firewall). Very large or script-like content can trigger this.';
  }
  return transportMessage;
}
