/**
 * Config keys known to be non-secret (they describe *where/how* to send a
 * credential). Everything else is masked by default, so unusual key names such
 * as apiKey / value / passphrase never show in plaintext while hidden.
 */
const NON_SENSITIVE_KEY =
  /^(key_name|key_location|location|header_name|param_name|client_id|token_url|auth_url|authorization_url|scope|scopes|grant_type|audience|username|region|base_url|expires_at)$/i;

export function maskedConfigJson(config: Record<string, unknown>): string {
  const masked: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(config)) {
    masked[k] =
      typeof v === 'string' && !NON_SENSITIVE_KEY.test(k)
        ? '•'.repeat(Math.min(Math.max(v.length, 8), 24))
        : v;
  }
  return JSON.stringify(masked, null, 2);
}
