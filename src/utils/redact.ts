/**
 * Redaction helpers so that local keys, tokens, passwords and full device ids never reach the log.
 *
 * IMPORTANT for maintainers: NEVER pass a raw device config (or any object that may contain a
 * `key`/token) to a logger directly — always wrap it in {@link redactConfig} first. The platform
 * uses redactConfig when dumping the resolved config in debug mode; follow that pattern.
 */

/** Property names whose values are secrets and must be fully masked. */
const SECRET_KEYS = new Set([
  'key',
  'localkey',
  'local_key',
  'password',
  'pass',
  'passwd',
  'token',
  'accesskey',
  'access_key',
  'accesssecret',
  'access_secret',
  'secret',
  'clientsecret',
  'client_secret',
  'apikey',
  'api_key',
]);

/** Property names that hold device identifiers and should be middle-masked. */
const ID_KEYS = new Set(['id', 'deviceid', 'device_id', 'devid', 'gwid', 'accessid', 'access_id']);

/**
 * Mask the middle of an identifier, keeping a few leading/trailing characters so logs
 * remain useful for correlation without exposing the full id.
 * e.g. `bf1234567890abcdef7f3a` -> `bf12…7f3a`
 */
export function maskId(id: string): string {
  if (!id) {
    return '';
  }
  if (id.length <= 8) {
    return '***';
  }
  return `${id.slice(0, 4)}…${id.slice(-4)}`;
}

/** Render a secret for logging: never the value itself. */
export function redactSecret(value: unknown): string {
  if (value === undefined || value === null || value === '') {
    return '(not set)';
  }
  return '***redacted***';
}

/**
 * Recursively redact a config-like object for safe logging. Secret keys are fully masked,
 * id keys are middle-masked, everything else is passed through. The input is not mutated.
 */
export function redactConfig<T>(input: T): T {
  return redactValue(input, '') as T;
}

function redactValue(value: unknown, keyName: string): unknown {
  const lower = keyName.toLowerCase();

  if (SECRET_KEYS.has(lower)) {
    return redactSecret(value);
  }
  if (ID_KEYS.has(lower) && typeof value === 'string') {
    return maskId(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, keyName));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = redactValue(v, k);
    }
    return out;
  }
  return value;
}
