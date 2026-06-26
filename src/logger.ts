import type { Logging } from 'homebridge';

/**
 * Minimal logging surface used throughout the plugin. Decoupling from Homebridge's `Logging`
 * keeps the clients/mappers unit-testable (tests pass a no-op or capturing logger).
 */
export interface PluginLogger {
  info(message: string, ...params: unknown[]): void;
  warn(message: string, ...params: unknown[]): void;
  error(message: string, ...params: unknown[]): void;
  debug(message: string, ...params: unknown[]): void;
}

/**
 * Wraps Homebridge's logger with a device-scoped prefix and a per-device debug gate.
 *
 * When `debugEnabled` is true, debug lines are emitted at info level so the user sees them
 * without putting all of Homebridge into debug (`-D`) mode.
 */
export class ScopedLogger implements PluginLogger {
  constructor(
    private readonly base: Logging,
    private readonly scope: string,
    private readonly debugEnabled: boolean,
  ) {}

  private prefix(message: string): string {
    return `[${this.scope}] ${message}`;
  }

  info(message: string, ...params: unknown[]): void {
    this.base.info(this.prefix(message), ...params);
  }

  warn(message: string, ...params: unknown[]): void {
    this.base.warn(this.prefix(message), ...params);
  }

  error(message: string, ...params: unknown[]): void {
    this.base.error(this.prefix(message), ...params);
  }

  debug(message: string, ...params: unknown[]): void {
    if (this.debugEnabled) {
      this.base.info(this.prefix(`[debug] ${message}`), ...params);
    } else {
      this.base.debug(this.prefix(message), ...params);
    }
  }
}

/** A logger that discards everything — handy for tests and the discovery CLI. */
export const NOOP_LOGGER: PluginLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};
