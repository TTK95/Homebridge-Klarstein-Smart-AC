import { describe, it, expect, vi } from 'vitest';
import { retry, sleep, withTimeout } from '../src/utils/retry';

const fast = { minDelayMs: 1, maxDelayMs: 2, random: () => 0 } as const;

describe('retry', () => {
  it('returns immediately on first success', async () => {
    const fn = vi.fn(async () => 'ok');
    await expect(retry(fn, fast)).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries then succeeds', async () => {
    let calls = 0;
    const result = await retry(async () => {
      calls++;
      if (calls < 3) {
        throw new Error('fail');
      }
      return calls;
    }, { ...fast, retries: 5 });
    expect(result).toBe(3);
    expect(calls).toBe(3);
  });

  it('throws after exhausting retries', async () => {
    let calls = 0;
    await expect(
      retry(async () => {
        calls++;
        throw new Error('always');
      }, { ...fast, retries: 2 }),
    ).rejects.toThrow('always');
    expect(calls).toBe(3); // initial + 2 retries
  });

  it('invokes onRetry before each retry', async () => {
    const onRetry = vi.fn();
    await expect(
      retry(async () => {
        throw new Error('x');
      }, { ...fast, retries: 2, onRetry }),
    ).rejects.toThrow();
    expect(onRetry).toHaveBeenCalledTimes(2);
  });
});

describe('withTimeout', () => {
  it('resolves a fast promise', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000)).resolves.toBe(42);
  });

  it('rejects a slow promise', async () => {
    const slow = new Promise((resolve) => setTimeout(resolve, 50));
    await expect(withTimeout(slow, 5, 'too slow')).rejects.toThrow(/too slow/);
  });
});

describe('sleep', () => {
  it('resolves after the delay', async () => {
    await expect(sleep(1)).resolves.toBeUndefined();
  });

  it('rejects when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(sleep(50, controller.signal)).rejects.toThrow('aborted');
  });
});
