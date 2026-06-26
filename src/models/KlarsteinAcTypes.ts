/**
 * Core domain types shared across the plugin.
 *
 * These types are deliberately free of any Homebridge / HAP runtime import so they can be
 * unit-tested in isolation and reused by the discovery CLI.
 */

/** Communication protocol for a configured device. */
export enum Protocol {
  Mock = 'mock',
  TuyaLocal = 'tuya-local',
  TuyaCloud = 'tuya-cloud',
}

/** Internal canonical operating mode (decoupled from device-specific enum strings). */
export enum AcMode {
  Cool = 'cool',
  Auto = 'auto',
  Dry = 'dry',
  Fan = 'fan',
  Heat = 'heat',
}

/** Internal canonical fan speed (decoupled from device-specific enum strings). */
export enum FanSpeed {
  Auto = 'auto',
  Low = 'low',
  Medium = 'medium',
  High = 'high',
}

/**
 * How discrete fan speed is presented in HomeKit:
 * - `slider`   — one stepped RotationSpeed slider on the AC tile (HomeKit-native, default).
 * - `switches` — named Low/Medium/High (+ Auto) Switch tiles you tap directly (Dyson-style).
 * - `both`     — the slider AND the named tiles.
 */
export type FanControl = 'slider' | 'switches' | 'both';

/**
 * How the AC is presented in HomeKit:
 * - `heatercooler` — the standard HeaterCooler tile (temperature + Cool/Auto + optional fan
 *   slider/switches/Fanv2/dry). Feature-complete; the default.
 * - `thermostat`   — a single Thermostat tile: a circular temperature dial + a mode dropdown
 *   (Off / Cool [/ Auto]), Dyson-style. No fan-speed control is shown.
 */
export type AcPresentation = 'heatercooler' | 'thermostat';

/** The fan speeds a user can pick directly via switch tiles, in display order. */
export const SETTABLE_FAN_SPEEDS = [FanSpeed.Low, FanSpeed.Medium, FanSpeed.High] as const;

/**
 * A normalised snapshot of device state. This is the single source of truth that HomeKit
 * getters read from (synchronously, against the last poll) — never block on the device.
 */
export interface AcState {
  /** Power on/off. */
  power: boolean;
  /** Current operating mode. */
  mode: AcMode;
  /** Target/setpoint temperature in °C. */
  targetTempC: number;
  /** Ambient temperature in °C, or null if the device exposes no temperature sensor. */
  currentTempC: number | null;
  /** Current fan speed. */
  fanSpeed: FanSpeed;
  /** Swing/oscillation enabled. */
  swing: boolean;
  /** Raw fault bitfield; 0 = OK. Bit meanings are vendor-specific. */
  faultCode: number;
  /** Whether the last device communication succeeded. */
  reachable: boolean;
}

/** A factory producing a fresh, safe default state. */
export function defaultAcState(targetTempC: number): AcState {
  return {
    power: false,
    mode: AcMode.Cool,
    targetTempC,
    currentTempC: null,
    fanSpeed: FanSpeed.Low,
    swing: false,
    faultCode: 0,
    reachable: false,
  };
}

/** A single discovered datapoint, used by diagnostic/discovery mode. */
export interface RawDatapoint {
  /** DP id as a string (Tuya keys its dps map by string ids, e.g. '1', '101'). */
  id: string;
  /** Current value as reported by the device. */
  value: unknown;
  /** Inferred data type: 'bool' | 'value' | 'enum/string' | 'json' | 'unknown'. */
  type: string;
  /** A friendly hint if this id matches a configured/known datapoint. */
  knownAs?: string;
}

/** Map of internal datapoint roles to Tuya DP ids. Only `power` is strictly required. */
export interface DataPointMap {
  power: number;
  tempSet: number;
  tempCurrent: number;
  mode: number;
  fanSpeed?: number;
  swing?: number;
  childLock?: number;
  timer?: number;
  fault?: number;
  tempUnit?: number;
}

/** Map of internal {@link AcMode} to device-specific raw enum strings. */
export interface ModeMap {
  cool: string;
  auto?: string;
  dry?: string;
  fan?: string;
  heat?: string;
}

/** Map of internal {@link FanSpeed} to device-specific raw enum strings. */
export interface FanMap {
  auto?: string;
  low: string;
  medium: string;
  high: string;
}

/**
 * Raw per-device configuration as it may appear in config.json (loosely typed — every
 * field is validated/normalised by {@link resolveDeviceConfig} before use).
 */
export interface RawDeviceConfig {
  name?: unknown;
  id?: unknown;
  protocol?: unknown;
  ip?: unknown;
  key?: unknown;
  version?: unknown;
  pollInterval?: unknown;
  minTemp?: unknown;
  maxTemp?: unknown;
  tempScale?: unknown;
  exposeFanService?: unknown;
  exposeDryModeSwitch?: unknown;
  fanControl?: unknown;
  presentation?: unknown;
  debug?: unknown;
  discovery?: unknown;
  model?: unknown;
  dataPoints?: unknown;
  modeMap?: unknown;
  fanMap?: unknown;
  // tuya-cloud (scaffold)
  cloud?: unknown;
}

/** Fully validated, normalised per-device configuration used throughout the plugin. */
export interface ResolvedDeviceConfig {
  name: string;
  /** Stable unique id (Tuya device id, or a slug for mock devices). Used for the HomeKit UUID. */
  id: string;
  protocol: Protocol;
  model: string;
  ip?: string;
  /** Tuya local key (secret — never log). */
  key?: string;
  /** Tuya protocol version string ('3.1' | '3.3' | '3.4' | '3.5'). */
  version: string;
  pollIntervalMs: number;
  minTempC: number;
  maxTempC: number;
  tempScale: number;
  exposeFanService: boolean;
  exposeDryModeSwitch: boolean;
  /** How fan speed is presented in HomeKit. */
  fanControl: FanControl;
  /** Whether the AC appears as a HeaterCooler tile or a Thermostat dial + mode dropdown. */
  presentation: AcPresentation;
  debug: boolean;
  discovery: boolean;
  dataPoints: DataPointMap;
  modeMap: ModeMap;
  fanMap: FanMap;
  /** True when the device exposes a swing DP (so the accessory wires SwingMode). */
  supportsSwing: boolean;
  /** True when the mode map declares an AUTO value (so AUTO is offered in HomeKit). */
  supportsAuto: boolean;
  /** True when the mode map declares a HEAT value (so HEAT + a heating threshold are offered). */
  supportsHeat: boolean;
  /** True when the fan map declares an AUTO value (so an Auto-fan tile can be offered). */
  supportsAutoFan: boolean;
  /** Optional Tuya cloud settings (scaffold only). */
  cloud?: TuyaCloudConfig;
}

/** Tuya cloud settings (scaffold — cloud control is not implemented in this version). */
export interface TuyaCloudConfig {
  accessId?: string;
  accessKey?: string;
  region?: string;
}
