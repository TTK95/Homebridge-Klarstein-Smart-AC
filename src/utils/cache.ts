/** A tiny single-value TTL cache, used to hold the last device-state snapshot. */
export class TtlCache<T> {
  private value: T | undefined;
  private expiresAt = 0;

  /**
   * @param ttlMs   Time-to-live in milliseconds.
   * @param now     Clock function (injectable for deterministic tests). Defaults to Date.now.
   */
  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Return the value if present and not expired, otherwise undefined. */
  get(): T | undefined {
    if (this.value === undefined) {
      return undefined;
    }
    if (this.now() > this.expiresAt) {
      return undefined;
    }
    return this.value;
  }

  /** Return the last value regardless of expiry (the "stale but better than nothing" read). */
  peek(): T | undefined {
    return this.value;
  }

  /** True if a non-expired value is present. */
  isFresh(): boolean {
    return this.value !== undefined && this.now() <= this.expiresAt;
  }

  set(value: T): void {
    this.value = value;
    this.expiresAt = this.now() + this.ttlMs;
  }

  clear(): void {
    this.value = undefined;
    this.expiresAt = 0;
  }
}
