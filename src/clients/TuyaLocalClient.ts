/**
 * Local (LAN) Tuya control via `tuyapi`. This is the only place that touches the low-level
 * library; everything else depends on the {@link DeviceClient} interface.
 *
 * The library is loaded lazily so the plugin still starts (mock mode, other devices) even if
 * `tuyapi` is somehow unavailable. One long-lived connection per device is held; reads come
 * from a cached dps map kept fresh by the `data`/`dp-refresh` events plus background polling.
 */
import type { DeviceClient, StateUpdateListener } from './DeviceClient';
import type { PluginLogger } from '../logger';
import {
  AcMode,
  AcState,
  FanSpeed,
  Protocol,
  RawDatapoint,
  ResolvedDeviceConfig,
  defaultAcState,
} from '../models/KlarsteinAcTypes';
import { DatapointMapper, Dps } from '../discovery/DatapointMapper';
import { DEFAULTS } from '../settings';
import { retry, withTimeout, sleep } from '../utils/retry';
import { maskId } from '../utils/redact';

/** Minimal structural type for a tuyapi device instance (the library ships no types). */
export interface TuyaDevice {
  find(opts?: { timeout?: number }): Promise<unknown>;
  connect(): Promise<boolean>;
  disconnect(): void;
  isConnected(): boolean;
  get(opts?: { schema?: boolean; dps?: number }): Promise<unknown>;
  set(opts: {
    dps?: number;
    set?: unknown;
    multiple?: boolean;
    data?: Record<string, unknown>;
    shouldWaitForResponse?: boolean;
  }): Promise<unknown>;
  on(event: string, listener: (...args: unknown[]) => void): void;
}

export interface TuyaConstructor {
  new (opts: {
    id: string;
    key: string;
    ip?: string;
    version?: string;
    issueRefreshOnConnect?: boolean;
    nullPayloadOnJSONError?: boolean;
  }): TuyaDevice;
}

export class TuyaLocalClient implements DeviceClient {
  readonly protocol = Protocol.TuyaLocal;

  private device: TuyaDevice | undefined;
  private readonly mapper: DatapointMapper;
  private readonly listeners: StateUpdateListener[] = [];
  private dpsCache: Dps = {};
  private state: AcState;
  private connected = false;
  private connecting = false;
  private closed = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | undefined;
  /** Set once we have reported this offline period, so the retries do not repeat the message. */
  private offlineAnnounced = false;

  constructor(
    private readonly config: ResolvedDeviceConfig,
    private readonly log: PluginLogger,
  ) {
    const mid = Math.round((config.minTempC + config.maxTempC) / 2);
    this.state = defaultAcState(mid);
    this.mapper = new DatapointMapper(config);
  }

  // ---- lifecycle ----------------------------------------------------------

  async connect(): Promise<void> {
    this.closed = false;
    await this.openConnection();
  }

  /** Loads the tuyapi constructor. Overridable in tests to inject a fake device. */
  protected loadTuyApi(): TuyaConstructor {
    try {
      // Lazy require: keeps the plugin loadable even if the optional native-free dep is missing.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return require('tuyapi') as TuyaConstructor;
    } catch (error) {
      throw new Error(
        `The 'tuyapi' library could not be loaded (${(error as Error).message}). ` +
          'Reinstall the plugin or use protocol "mock".',
      );
    }
  }

  private buildDevice(): TuyaDevice {
    const TuyAPI = this.loadTuyApi();

    const device = new TuyAPI({
      id: this.config.id,
      key: this.config.key as string,
      ip: this.config.ip,
      version: this.config.version,
      issueRefreshOnConnect: true,
      nullPayloadOnJSONError: true,
    });

    device.on('connected', () => {
      this.connected = true;
      this.reconnectAttempt = 0;
      // Deliberately does NOT clear `offlineAnnounced`. A socket can connect and drop again right
      // away — a flaky unit, or another client holding the single local Tuya session the device
      // allows — and clearing it here would re-arm the offline notice on every flap. Being back is
      // only proven by real data, so that transition is reported from applyDps().
      if (this.offlineAnnounced) {
        this.log.debug(`Transport connected to ${maskId(this.config.id)}; waiting for data.`);
      } else {
        this.log.info(`Connected to Tuya device ${maskId(this.config.id)} (protocol ${this.config.version}).`);
      }
    });
    device.on('disconnected', () => {
      this.connected = false;
      this.state.reachable = false;
      if (!this.closed) {
        this.announceOffline('Device disconnected');
        this.scheduleReconnect();
      }
    });
    device.on('error', (err: unknown) => {
      this.log.debug(`Tuya error: ${describeError(err)}`);
    });
    device.on('data', (data: unknown) => this.ingest(data));
    device.on('dp-refresh', (data: unknown) => this.ingest(data));

    return device;
  }

  private async openConnection(): Promise<void> {
    if (this.connecting || this.connected || this.closed) {
      return;
    }
    this.connecting = true;
    try {
      if (this.device === undefined) {
        this.device = this.buildDevice();
      }
      // Discover the IP on the LAN if it was not configured.
      if (!this.config.ip) {
        this.log.info('No IP configured — searching for the device on the local network…');
        await withTimeout(this.device.find({ timeout: 10 }), 12000, 'Device discovery (find) timed out');
      }
      await withTimeout(this.device.connect(), DEFAULTS.OP_TIMEOUT_MS * 2, 'connect timed out');
      // Pull a full snapshot right away.
      await this.refresh().catch((error) => {
        this.log.debug(`Initial refresh failed: ${describeError(error)}`);
      });
      // Safety net: if connect() resolved without the 'connected' event ever firing, retry.
      if (!this.connected && !this.closed) {
        this.log.debug('connect() resolved but the device never reported connected; retrying.');
        this.scheduleReconnect();
      }
    } catch (error) {
      this.connected = false;
      if (isOfflineError(error)) {
        // Nothing answered at the address — normal for an appliance that is switched off at the
        // socket. Only the transition is reported; the retries stay on debug.
        this.announceOffline(`Device ${maskId(this.config.id)} is not reachable (${describeError(error)})`);
      } else {
        // A real fault (wrong local key, protocol mismatch, decrypt failure) must stay visible.
        this.log.warn(`Could not connect to Tuya device ${maskId(this.config.id)}: ${describeError(error)}`);
      }
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== undefined) {
      return;
    }
    const base = Math.min(
      DEFAULTS.RECONNECT_MAX_MS,
      DEFAULTS.RECONNECT_MIN_MS * Math.pow(2, this.reconnectAttempt),
    );
    const delay = Math.round(base / 2 + Math.random() * (base / 2));
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.openConnection();
    }, delay);
    this.reconnectTimer.unref();
  }

  /**
   * Report an unreachable device once per offline period.
   *
   * A portable AC spends most of its life switched off at the socket while the reconnect backoff
   * keeps retrying every 30–60 s indefinitely. Logging every failure at warn level buried the
   * Homebridge log in warnings for a completely normal state, so only the transition is surfaced
   * at info; the repeats stay on debug for troubleshooting.
   */
  private announceOffline(reason: string): void {
    if (this.offlineAnnounced) {
      this.log.debug(`${reason}; still retrying in the background.`);
      return;
    }
    this.offlineAnnounced = true;
    this.log.info(
      `${reason} — it is probably switched off. Retrying quietly; will report when it is back.`,
    );
  }

  async disconnect(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    try {
      this.device?.disconnect();
    } catch {
      // ignore teardown errors
    }
    this.connected = false;
    this.state.reachable = false;
  }

  isReachable(): boolean {
    return this.connected && this.state.reachable;
  }

  // ---- reads --------------------------------------------------------------

  async getState(): Promise<AcState> {
    return { ...this.state };
  }

  async refresh(): Promise<AcState> {
    const device = this.requireDevice();
    try {
      const result = await withTimeout(device.get({ schema: true }), DEFAULTS.OP_TIMEOUT_MS, 'get timed out');
      const dps = extractDps(result);
      if (dps) {
        this.applyDps(dps);
      }
      return { ...this.state };
    } catch (error) {
      // A failed read means we can no longer claim the cached snapshot is live; surface "No Response"
      // promptly instead of waiting for tuyapi's heartbeat to notice the drop.
      if (this.state.reachable) {
        this.state.reachable = false;
        this.emit();
      }
      throw error;
    }
  }

  // ---- writes -------------------------------------------------------------

  async setPower(on: boolean): Promise<void> {
    await this.sendDps(this.mapper.powerCommand(on));
    this.state.power = on;
    this.emit();
  }

  async setTargetTemperature(tempC: number): Promise<void> {
    await this.sendDps(this.mapper.temperatureCommand(tempC));
    this.state.targetTempC = tempC;
    this.emit();
  }

  async setMode(mode: AcMode): Promise<void> {
    const cmd = this.mapper.modeCommand(mode);
    if (cmd === null) {
      this.log.warn(`Mode "${mode}" is not mapped for this device; ignoring.`);
      return;
    }
    await this.sendDps(cmd);
    this.state.mode = mode;
    this.emit();
  }

  async setFanSpeed(speed: FanSpeed): Promise<void> {
    const cmd = this.mapper.fanCommand(speed);
    if (cmd === null) {
      this.log.warn(`Fan speed "${speed}" is not mapped for this device; ignoring.`);
      return;
    }
    await this.sendDps(cmd);
    this.state.fanSpeed = speed;
    this.emit();
  }

  async setSwing(on: boolean): Promise<void> {
    const cmd = this.mapper.swingCommand(on);
    if (cmd === null) {
      return; // device has no swing DP
    }
    await this.sendDps(cmd);
    this.state.swing = on;
    this.emit();
  }

  onUpdate(listener: StateUpdateListener): void {
    this.listeners.push(listener);
  }

  async discoverDatapoints(): Promise<RawDatapoint[]> {
    if (!this.connected) {
      await this.openConnection();
      // give the connection a brief moment to settle if it just opened
      if (!this.connected) {
        await sleep(1500);
      }
    }
    const device = this.requireDevice();
    const result = await withTimeout(device.get({ schema: true }), DEFAULTS.OP_TIMEOUT_MS, 'get timed out');
    const dps = extractDps(result) ?? this.dpsCache;
    return this.mapper.describeDatapoints(dps);
  }

  // ---- internals ----------------------------------------------------------

  private requireDevice(): TuyaDevice {
    if (this.device === undefined) {
      this.device = this.buildDevice();
    }
    return this.device;
  }

  private async sendDps(cmd: Dps): Promise<void> {
    const device = this.requireDevice();
    this.log.debug(`Tx set: ${JSON.stringify(cmd)}`);
    await retry(
      async () => {
        const entries = Object.entries(cmd);
        // shouldWaitForResponse: false — many Tuya AC firmwares apply the command but never send the
        // status-echo packet that tuyapi's set() waits for, so the default blocks and then fails with
        // "Timeout waiting for status response" even though the write succeeded. We fire-and-forget the
        // command instead; the resulting state arrives via the data/dp-refresh events and the next
        // poll, and the setter also updates the cached snapshot optimistically for an instant UI.
        if (entries.length === 1) {
          const [id, value] = entries[0];
          await withTimeout(
            device.set({ dps: Number(id), set: value, shouldWaitForResponse: false }),
            DEFAULTS.OP_TIMEOUT_MS,
            'set timed out',
          );
        } else {
          await withTimeout(
            device.set({ multiple: true, data: cmd, shouldWaitForResponse: false }),
            DEFAULTS.OP_TIMEOUT_MS,
            'set timed out',
          );
        }
      },
      {
        retries: 2,
        minDelayMs: 400,
        maxDelayMs: 2000,
        onRetry: (error, attempt, delay) =>
          this.log.debug(`set retry ${attempt} in ${delay}ms after: ${describeError(error)}`),
      },
    );
  }

  private ingest(data: unknown): void {
    const dps = extractDps(data);
    if (dps) {
      this.applyDps(dps);
    }
  }

  private applyDps(dps: Dps): void {
    this.dpsCache = { ...this.dpsCache, ...dps };
    this.state = this.mapper.toState(this.dpsCache, this.state);
    this.state.reachable = true;
    if (this.offlineAnnounced) {
      // Actual datapoints are the only reliable proof the device is usable again.
      this.offlineAnnounced = false;
      this.log.info(`Device ${maskId(this.config.id)} is reachable again.`);
    }
    this.log.debug(
      `Rx dps: ${JSON.stringify(dps)} => power=${this.state.power} mode=${this.state.mode} ` +
        `fan=${this.state.fanSpeed} tSet=${this.state.targetTempC} tCur=${this.state.currentTempC}`,
    );
    this.emit();
  }

  private emit(): void {
    const snapshot = { ...this.state };
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // a misbehaving listener must not break ingestion
      }
    }
  }
}

/** Pull the dps map out of various tuyapi result/event shapes. */
function extractDps(input: unknown): Dps | null {
  if (input === null || typeof input !== 'object') {
    return null;
  }
  const obj = input as Record<string, unknown>;
  if (obj.dps !== null && typeof obj.dps === 'object') {
    return obj.dps as Dps;
  }
  // Some events deliver the dps map directly.
  const keys = Object.keys(obj);
  if (keys.length > 0 && keys.every((k) => /^\d+$/.test(k))) {
    return obj as Dps;
  }
  return null;
}

/** Error codes that only mean "nothing answered at that address". */
const OFFLINE_CODES = [
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'ENETDOWN',
  'ETIMEDOUT',
  'EAI_AGAIN',
];

/**
 * True when an error only means the device did not answer — it is powered off or off the network.
 * That is expected for an appliance that is not always on, so it must not be reported like a
 * configuration fault; genuine faults (bad key, protocol mismatch) fall through to a warning.
 */
function isOfflineError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  if (typeof code === 'string' && OFFLINE_CODES.includes(code)) {
    return true;
  }
  const message = describeError(error).toLowerCase();
  return OFFLINE_CODES.some((c) => message.includes(c.toLowerCase())) || message.includes('timed out');
}

/** Describe an error without leaking secrets (messages are already non-sensitive here). */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
