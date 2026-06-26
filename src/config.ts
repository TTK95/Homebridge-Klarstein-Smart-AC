/**
 * Parse, validate and normalise user configuration into {@link ResolvedDeviceConfig}.
 *
 * Philosophy: never crash on bad input. A fatally-misconfigured device is skipped (with an
 * actionable log message) so the rest keep working; soft problems fall back to safe defaults.
 *
 * Homebridge-free so it can be unit-tested directly.
 */
import type { PluginLogger } from './logger';
import {
  AcPresentation,
  DataPointMap,
  FanControl,
  FanMap,
  ModeMap,
  Protocol,
  RawDeviceConfig,
  ResolvedDeviceConfig,
  TuyaCloudConfig,
} from './models/KlarsteinAcTypes';
import {
  DEFAULT_DATAPOINTS,
  DEFAULT_FAN_MAP,
  DEFAULT_MODE_MAP,
  DEFAULTS,
} from './settings';

const VALID_VERSIONS = new Set(['3.1', '3.2', '3.3', '3.4', '3.5']);
const TEMP_HARD_MIN = 0;
const TEMP_HARD_MAX = 40;

/** Loose shape of the platform block in config.json. */
export interface RawPlatformConfig {
  platform?: string;
  name?: string;
  devices?: unknown;
  [key: string]: unknown;
}

/** Resolve every configured device, skipping (with logs) any that are fatally misconfigured. */
export function resolveDevices(config: RawPlatformConfig, log: PluginLogger): ResolvedDeviceConfig[] {
  const rawDevices = Array.isArray(config.devices) ? config.devices : [];
  if (rawDevices.length === 0) {
    log.info('No devices configured — the platform is idle. Add a device in the Homebridge UI to begin.');
    return [];
  }

  const resolved: ResolvedDeviceConfig[] = [];
  const seenIds = new Set<string>();

  rawDevices.forEach((raw, index) => {
    const device = resolveDeviceConfig(raw as RawDeviceConfig, index, log);
    if (device === null) {
      return;
    }
    if (seenIds.has(device.id)) {
      log.warn(`Device #${index + 1} ("${device.name}") has a duplicate id; skipping to avoid a HomeKit collision.`);
      return;
    }
    seenIds.add(device.id);
    resolved.push(device);
  });

  return resolved;
}

/** Validate and normalise a single device config. Returns null if it cannot be used. */
export function resolveDeviceConfig(
  raw: RawDeviceConfig,
  index: number,
  log: PluginLogger,
): ResolvedDeviceConfig | null {
  if (raw === null || typeof raw !== 'object') {
    log.warn(`Device #${index + 1} is not an object; skipping.`);
    return null;
  }

  const name = asString(raw.name) ?? `${DEFAULTS.ACCESSORY_NAME} ${index + 1}`;
  const protocol = parseProtocol(raw.protocol);
  const model = asString(raw.model) ?? DEFAULTS.MODEL;

  // --- identity / transport-specific requirements ---
  const userId = asString(raw.id);
  let id: string;
  if (protocol === Protocol.Mock) {
    id = userId ?? `mock-${slug(name)}-${index}`;
  } else {
    if (userId === undefined) {
      log.error(`Device #${index + 1} ("${name}") uses protocol "${protocol}" but has no "id"; skipping.`);
      return null;
    }
    id = userId;
  }

  const key = asString(raw.key);
  const ip = asString(raw.ip);
  if (protocol === Protocol.TuyaLocal) {
    if (key === undefined) {
      log.error(`Device "${name}" (tuya-local) has no local "key"; skipping. See the README on how to obtain it.`);
      return null;
    }
    if (key.length < 8) {
      log.warn(`Device "${name}": the local key looks unusually short — double-check it if the device will not connect.`);
    }
    if (ip === undefined) {
      log.info(`Device "${name}": no IP set — the plugin will try to find it on the LAN (a static IP is recommended).`);
    }
  }

  // --- protocol version ---
  let version = asString(raw.version) ?? DEFAULTS.TUYA_VERSION;
  if (!VALID_VERSIONS.has(version)) {
    log.warn(`Device "${name}": invalid Tuya version "${version}"; using ${DEFAULTS.TUYA_VERSION}.`);
    version = DEFAULTS.TUYA_VERSION;
  }

  // --- polling ---
  const pollSeconds = clamp(
    asNumber(raw.pollInterval) ?? DEFAULTS.POLL_INTERVAL_S,
    DEFAULTS.POLL_INTERVAL_MIN_S,
    DEFAULTS.POLL_INTERVAL_MAX_S,
  );

  // --- temperature range ---
  let minTempC = clamp(asNumber(raw.minTemp) ?? DEFAULTS.MIN_TEMP_C, TEMP_HARD_MIN, TEMP_HARD_MAX);
  let maxTempC = clamp(asNumber(raw.maxTemp) ?? DEFAULTS.MAX_TEMP_C, TEMP_HARD_MIN, TEMP_HARD_MAX);
  if (minTempC >= maxTempC) {
    log.warn(`Device "${name}": minTemp (${minTempC}) >= maxTemp (${maxTempC}); resetting to ${DEFAULTS.MIN_TEMP_C}–${DEFAULTS.MAX_TEMP_C}.`);
    minTempC = DEFAULTS.MIN_TEMP_C;
    maxTempC = DEFAULTS.MAX_TEMP_C;
  }

  const rawScale = asNumber(raw.tempScale);
  if (rawScale !== undefined && !(rawScale >= 1 && rawScale <= 100)) {
    log.warn(`Device "${name}": tempScale ${rawScale} out of range; clamping to [1, 100].`);
  }
  const tempScale = clamp(rawScale ?? DEFAULTS.TEMP_SCALE, 1, 100);

  const dataPoints = parseDataPoints(raw.dataPoints, name, log);
  const modeMap = parseModeMap(raw.modeMap);
  const fanMap = parseFanMap(raw.fanMap);

  const resolved: ResolvedDeviceConfig = {
    name,
    id,
    protocol,
    model,
    version,
    pollIntervalMs: pollSeconds * 1000,
    minTempC,
    maxTempC,
    tempScale,
    exposeFanService: asBool(raw.exposeFanService, false),
    exposeDryModeSwitch: asBool(raw.exposeDryModeSwitch, false),
    fanControl: parseFanControl(raw.fanControl, name, log),
    presentation: parsePresentation(raw.presentation, name, log),
    debug: asBool(raw.debug, false),
    discovery: asBool(raw.discovery, false),
    dataPoints,
    modeMap,
    fanMap,
    supportsSwing: dataPoints.swing !== undefined,
    supportsAuto: typeof modeMap.auto === 'string' && modeMap.auto !== '',
    supportsHeat: typeof modeMap.heat === 'string' && modeMap.heat !== '',
    supportsAutoFan: typeof fanMap.auto === 'string' && fanMap.auto !== '',
  };
  if (ip !== undefined) {
    resolved.ip = ip;
  }
  if (key !== undefined) {
    resolved.key = key;
  }
  const cloud = parseCloud(raw.cloud);
  if (cloud !== undefined) {
    resolved.cloud = cloud;
  }
  return resolved;
}

// ---- field parsers --------------------------------------------------------

function parseProtocol(value: unknown): Protocol {
  switch (asString(value)) {
    case Protocol.TuyaLocal:
      return Protocol.TuyaLocal;
    case Protocol.TuyaCloud:
      return Protocol.TuyaCloud;
    case Protocol.Mock:
    default:
      return Protocol.Mock;
  }
}

const VALID_FAN_CONTROLS = new Set<FanControl>(['slider', 'switches', 'both']);

function parseFanControl(value: unknown, name: string, log: PluginLogger): FanControl {
  const v = asString(value);
  if (v === undefined) {
    return 'slider';
  }
  if (VALID_FAN_CONTROLS.has(v as FanControl)) {
    return v as FanControl;
  }
  log.warn(`Device "${name}": invalid fanControl "${v}"; using 'slider'.`);
  return 'slider';
}

const VALID_PRESENTATIONS = new Set<AcPresentation>(['heatercooler', 'thermostat']);

function parsePresentation(value: unknown, name: string, log: PluginLogger): AcPresentation {
  const v = asString(value);
  if (v === undefined) {
    return 'heatercooler';
  }
  if (VALID_PRESENTATIONS.has(v as AcPresentation)) {
    return v as AcPresentation;
  }
  log.warn(`Device "${name}": invalid presentation "${v}"; using 'heatercooler'.`);
  return 'heatercooler';
}

const DP_KEYS = [
  'power',
  'tempSet',
  'tempCurrent',
  'mode',
  'fanSpeed',
  'swing',
  'childLock',
  'timer',
  'fault',
  'tempUnit',
] as const;

function parseDataPoints(raw: unknown, name: string, log: PluginLogger): DataPointMap {
  const result: DataPointMap = { ...DEFAULT_DATAPOINTS };
  if (raw !== null && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const key of DP_KEYS) {
      const value = obj[key];
      if (value === undefined || value === null || value === '') {
        continue;
      }
      const id = asInt(value);
      if (id !== undefined && id > 0) {
        result[key] = id;
      } else {
        log.warn(`Device "${name}": ignoring invalid DP id for "${key}" (${String(value)}).`);
      }
    }
  }
  return result;
}

const MODE_KEYS = ['cool', 'auto', 'dry', 'fan', 'heat'] as const;

function parseModeMap(raw: unknown): ModeMap {
  const result: ModeMap = { ...DEFAULT_MODE_MAP };
  if (raw !== null && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const key of MODE_KEYS) {
      const value = asString(obj[key]);
      if (value !== undefined) {
        result[key] = value;
      }
    }
  }
  return result;
}

const FAN_KEYS = ['auto', 'low', 'medium', 'high'] as const;

function parseFanMap(raw: unknown): FanMap {
  const result: FanMap = { ...DEFAULT_FAN_MAP };
  if (raw !== null && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const key of FAN_KEYS) {
      const value = asString(obj[key]);
      if (value !== undefined) {
        result[key] = value;
      }
    }
  }
  return result;
}

function parseCloud(raw: unknown): TuyaCloudConfig | undefined {
  if (raw === null || typeof raw !== 'object') {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const cloud: TuyaCloudConfig = {};
  const accessId = asString(obj.accessId);
  const accessKey = asString(obj.accessKey);
  const region = asString(obj.region);
  if (accessId !== undefined) {
    cloud.accessId = accessId;
  }
  if (accessKey !== undefined) {
    cloud.accessKey = accessKey;
  }
  if (region !== undefined) {
    cloud.region = region;
  }
  return Object.keys(cloud).length > 0 ? cloud : undefined;
}

// ---- coercion helpers -----------------------------------------------------

export function asString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return undefined;
}

export function asBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    if (value.toLowerCase() === 'true') {
      return true;
    }
    if (value.toLowerCase() === 'false') {
      return false;
    }
  }
  return fallback;
}

export function asNumber(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

export function asInt(value: unknown): number | undefined {
  const n = asNumber(value);
  return n === undefined ? undefined : Math.round(n);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 32) || 'device';
}
