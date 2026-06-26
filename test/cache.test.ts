import { describe, it, expect } from 'vitest';
import { TtlCache } from '../src/utils/cache';

describe('TtlCache', () => {
  it('returns a value within its TTL and undefined after expiry', () => {
    let now = 1000;
    const cache = new TtlCache<string>(100, () => now);
    cache.set('hello');
    expect(cache.get()).toBe('hello');
    expect(cache.isFresh()).toBe(true);

    now = 1101; // past expiry (1000 + 100)
    expect(cache.get()).toBeUndefined();
    expect(cache.isFresh()).toBe(false);
  });

  it('peek returns the stale value regardless of expiry', () => {
    let now = 0;
    const cache = new TtlCache<number>(10, () => now);
    cache.set(7);
    now = 1000;
    expect(cache.get()).toBeUndefined();
    expect(cache.peek()).toBe(7);
  });

  it('clear empties the cache', () => {
    const cache = new TtlCache<number>(1000, () => 0);
    cache.set(1);
    cache.clear();
    expect(cache.get()).toBeUndefined();
    expect(cache.peek()).toBeUndefined();
  });
});
