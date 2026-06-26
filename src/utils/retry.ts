/** Retry with exponential backoff + jitter, and a couple of small async helpers. */

export interface RetryOptions {
  /** Number of retries after the first attempt (total attempts = retries + 1). */
  retries?: number;
  minDelayMs?: number;
  maxDelayMs?: number;
  /** Backoff multiplier between attempts. */
  factor?: number;
  /** Apply random jitter to the delay (recommended to avoid thundering herds). */
  jitter?: boolean;
  signal?: AbortSignal;
  /** Called before each retry sleep. */
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
  /** Optional random source (injectable for tests); defaults to Math.random. */
  random?: () => number;
}

/** Sleep for `ms`, rejecting early if the optional AbortSignal fires. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(new Error('aborted'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Reject with a timeout error if `promise` does not settle within `ms`. */
export function withTimeout<T>(promise: Promise<T>, ms: number, message = 'Operation timed out'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${message} after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Run `fn`, retrying on rejection with exponential backoff and jitter.
 * The attempt index (0-based) is passed to `fn`.
 */
export async function retry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const retries = opts.retries ?? 3;
  const minDelay = opts.minDelayMs ?? 500;
  const maxDelay = opts.maxDelayMs ?? 8000;
  const factor = opts.factor ?? 2;
  const jitter = opts.jitter ?? true;
  const random = opts.random ?? Math.random;

  let attempt = 0;
  for (;;) {
    if (opts.signal?.aborted) {
      throw new Error('aborted');
    }
    try {
      return await fn(attempt);
    } catch (error) {
      if (attempt >= retries || opts.signal?.aborted) {
        throw error;
      }
      const base = Math.min(maxDelay, minDelay * Math.pow(factor, attempt));
      const delay = jitter ? Math.round(base / 2 + random() * (base / 2)) : Math.round(base);
      opts.onRetry?.(error, attempt + 1, delay);
      await sleep(delay, opts.signal);
      attempt++;
    }
  }
}
