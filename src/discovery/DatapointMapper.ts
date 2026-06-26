/**
 * Translates between a Tuya `dps` map and the plugin's internal {@link AcState}.
 *
 * Entirely config-driven: nothing about a specific device is hardcoded. The DP ids and the
 * mode/fan enum values come from {@link ResolvedDeviceConfig}, so the same code handles the
 * canonical low-DP word-enum scheme AND the vendor high-DP numeric-string scheme (including
 * "inverted" fans where '1' = high). Missing datapoints are tolerated — absence is normal.
 *
 * Pure module: no Homebridge or tuyapi import, fully unit-testable.
 */
import {
  AcMode,
  AcState,
  FanSpeed,
  RawDatapoint,
  ResolvedDeviceConfig,
} from '../models/KlarsteinAcTypes';

/** A Tuya datapoint map: string DP id -> value (e.g. { '1': true, '2': 22, '101': '1' }). */
export type Dps = Record<string, unknown>;

const OFF_STRINGS = new Set(['off', 'false', '0', 'close', 'closed', 'none', 'cancel', 'disable', 'disabled']);

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export class DatapointMapper {
  /** internal mode -> raw device value (e.g. cool -> 'cold'). */
  private readonly modeToRawMap: ReadonlyMap<AcMode, string>;
  /** raw device value -> internal mode (e.g. 'cold' -> Cool). */
  private readonly rawToModeMap: ReadonlyMap<string, AcMode>;
  private readonly fanToRawMap: ReadonlyMap<FanSpeed, string>;
  private readonly rawToFanMap: ReadonlyMap<string, FanSpeed>;

  constructor(private readonly config: ResolvedDeviceConfig) {
    const modeToRaw = new Map<AcMode, string>();
    const rawToMode = new Map<string, AcMode>();
    for (const [mode, raw] of Object.entries(config.modeMap)) {
      if (raw === undefined || raw === null || raw === '') {
        continue;
      }
      modeToRaw.set(mode as AcMode, String(raw));
      rawToMode.set(String(raw), mode as AcMode);
    }
    this.modeToRawMap = modeToRaw;
    this.rawToModeMap = rawToMode;

    const fanToRaw = new Map<FanSpeed, string>();
    const rawToFan = new Map<string, FanSpeed>();
    for (const [speed, raw] of Object.entries(config.fanMap)) {
      if (raw === undefined || raw === null || raw === '') {
        continue;
      }
      fanToRaw.set(speed as FanSpeed, String(raw));
      rawToFan.set(String(raw), speed as FanSpeed);
    }
    this.fanToRawMap = fanToRaw;
    this.rawToFanMap = rawToFan;
  }

  // ---- dps -> state -------------------------------------------------------

  /**
   * Merge a raw dps map into the previous state, updating only the fields whose DPs are present.
   * Returns a NEW state object (does not mutate `previous`).
   */
  toState(dps: Dps, previous: AcState): AcState {
    const dp = this.config.dataPoints;
    const next: AcState = { ...previous, reachable: true };
    const raw = (id?: number): unknown => (id === undefined ? undefined : dps[String(id)]);

    const power = raw(dp.power);
    if (power !== undefined) {
      next.power = this.toBool(power);
    }

    const tset = raw(dp.tempSet);
    if (typeof tset === 'number') {
      next.targetTempC = Math.round(tset / this.config.tempScale);
    }

    const tcur = raw(dp.tempCurrent);
    if (typeof tcur === 'number') {
      next.currentTempC = round1(tcur / this.config.tempScale);
    }

    const mode = raw(dp.mode);
    if (mode !== undefined) {
      next.mode = this.rawToMode(mode);
    }

    if (dp.fanSpeed !== undefined) {
      const fan = raw(dp.fanSpeed);
      if (fan !== undefined) {
        next.fanSpeed = this.rawToFan(fan);
      }
    }

    if (dp.swing !== undefined) {
      const swing = raw(dp.swing);
      if (swing !== undefined) {
        next.swing = this.toBool(swing);
      }
    }

    if (dp.fault !== undefined) {
      const fault = raw(dp.fault);
      if (typeof fault === 'number') {
        next.faultCode = fault;
      }
    }

    return next;
  }

  // ---- state -> dps commands ---------------------------------------------

  powerCommand(on: boolean): Dps {
    return { [this.config.dataPoints.power]: on };
  }

  /** Build the setpoint command. Returns null if the value cannot be represented. */
  temperatureCommand(tempC: number): Dps {
    return { [this.config.dataPoints.tempSet]: Math.round(tempC * this.config.tempScale) };
  }

  /** Build a mode command, or null if the mode is not mapped for this device. */
  modeCommand(mode: AcMode): Dps | null {
    const value = this.modeToRawMap.get(mode);
    if (value === undefined) {
      return null;
    }
    return { [this.config.dataPoints.mode]: this.coerceRaw(value) };
  }

  /** Build a fan command, or null if fan control / the speed is not mapped. */
  fanCommand(speed: FanSpeed): Dps | null {
    if (this.config.dataPoints.fanSpeed === undefined) {
      return null;
    }
    const value = this.fanToRawMap.get(speed);
    if (value === undefined) {
      return null;
    }
    return { [this.config.dataPoints.fanSpeed]: this.coerceRaw(value) };
  }

  /** Build a swing command (boolean), or null if the device has no swing DP. */
  swingCommand(on: boolean): Dps | null {
    if (this.config.dataPoints.swing === undefined) {
      return null;
    }
    return { [this.config.dataPoints.swing]: on };
  }

  // ---- discovery annotation ----------------------------------------------

  /** Map of configured DP id (as string) -> human role, used to annotate discovery output. */
  knownDatapointRoles(): Map<string, string> {
    const dp = this.config.dataPoints;
    const roles = new Map<string, string>();
    const add = (id: number | undefined, role: string) => {
      if (id !== undefined) {
        roles.set(String(id), role);
      }
    };
    add(dp.power, 'power');
    add(dp.tempSet, 'target temperature');
    add(dp.tempCurrent, 'current temperature');
    add(dp.mode, 'mode');
    add(dp.fanSpeed, 'fan speed');
    add(dp.swing, 'swing');
    add(dp.childLock, 'child lock');
    add(dp.timer, 'timer');
    add(dp.fault, 'fault');
    add(dp.tempUnit, 'temperature unit');
    return roles;
  }

  /** Annotate a raw dps map as a list of {@link RawDatapoint} for readable discovery logging. */
  describeDatapoints(dps: Dps): RawDatapoint[] {
    const roles = this.knownDatapointRoles();
    return Object.entries(dps)
      .map(([id, value]) => {
        const out: RawDatapoint = { id, value, type: inferType(value) };
        const role = roles.get(id);
        if (role !== undefined) {
          out.knownAs = role;
        }
        return out;
      })
      .sort((a, b) => Number(a.id) - Number(b.id));
  }

  // ---- helpers ------------------------------------------------------------

  private rawToMode(raw: unknown): AcMode {
    return this.rawToModeMap.get(String(raw)) ?? AcMode.Cool;
  }

  private rawToFan(raw: unknown): FanSpeed {
    return this.rawToFanMap.get(String(raw)) ?? FanSpeed.Low;
  }

  private toBool(raw: unknown): boolean {
    if (typeof raw === 'boolean') {
      return raw;
    }
    if (typeof raw === 'number') {
      return raw !== 0;
    }
    if (typeof raw === 'string') {
      return !OFF_STRINGS.has(raw.trim().toLowerCase());
    }
    return Boolean(raw);
  }

  /**
   * Tuya enum DPs expect strings; numeric-string values like '1' should be sent as the string
   * '1' (the enum), not the number 1. We keep the configured string as-is.
   */
  private coerceRaw(value: string): string {
    return value;
  }
}

/** Infer a friendly Tuya-ish type label for a raw value. */
export function inferType(value: unknown): string {
  if (typeof value === 'boolean') {
    return 'bool';
  }
  if (typeof value === 'number') {
    return 'value';
  }
  if (typeof value === 'string') {
    return 'enum/string';
  }
  if (value !== null && typeof value === 'object') {
    return 'json';
  }
  return 'unknown';
}
