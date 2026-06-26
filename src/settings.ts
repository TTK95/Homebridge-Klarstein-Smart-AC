/**
 * Static plugin identity and default values.
 *
 * PLATFORM_NAME must match `pluginAlias` in config.schema.json and the `platform`
 * key in the user's config.json. PLUGIN_NAME must match the npm package name.
 */

/** The npm package name — must match `name` in package.json. */
export const PLUGIN_NAME = 'homebridge-klarstein-smart-ac';

/** The platform identifier registered with Homebridge (the config `platform` value). */
export const PLATFORM_NAME = 'KlarsteinSmartAC';

/**
 * Default values used when the user does not provide them.
 *
 * Temperature range defaults to 18–32 °C per the Klarstein Kraftwerk Smart 12K spec.
 * The Tuya protocol version defaults to 3.3 (the most common for these devices); it is
 * NOT auto-detected and may need to be set to 3.1 / 3.4 / 3.5 for some firmwares.
 */
export const DEFAULTS = {
  MANUFACTURER: 'Klarstein',
  MODEL: 'Klarstein Smart AC',
  ACCESSORY_NAME: 'Klarstein Smart AC',

  POLL_INTERVAL_S: 30,
  POLL_INTERVAL_MIN_S: 5,
  POLL_INTERVAL_MAX_S: 600,

  MIN_TEMP_C: 18,
  MAX_TEMP_C: 32,
  TEMP_STEP_C: 1,
  /** Divide the raw DP value by this to get °C (1 = whole degrees, 10 = device reports tenths). */
  TEMP_SCALE: 1,

  TUYA_VERSION: '3.3',

  /** Per-operation timeout for device reads/writes (ms). */
  OP_TIMEOUT_MS: 5000,
  /** Reconnect backoff bounds (ms). */
  RECONNECT_MIN_MS: 2000,
  RECONNECT_MAX_MS: 60000,
} as const;

/**
 * Default datapoint id map — the canonical Tuya "kt" (air conditioner) low-DP scheme.
 *
 * IMPORTANT: these are a STARTING POINT, not a guarantee. Real Klarstein/Tuya portable
 * ACs vary by model/firmware — notably the Klarstein "Iceblock" family uses a high-DP
 * scheme (mode=101, fan=104, …). ALWAYS confirm the real ids via discovery mode before
 * relying on them. Optional DPs (swing, childLock, timer, fault, tempUnit) are left unset
 * because many units do not expose them.
 */
export const DEFAULT_DATAPOINTS = {
  power: 1,
  tempSet: 2,
  tempCurrent: 3,
  mode: 4,
  fanSpeed: 5,
} as const;

/**
 * Default mode value map (canonical Tuya "kt" word enums).
 * Maps the plugin's internal {@link AcMode} to the device's raw enum string.
 *
 * NOTE: `heat` is intentionally NOT mapped by default — these are cooling ACs. Heat is only
 * exposed in HomeKit if the user explicitly maps `modeMap.heat` (then it is fully wired with a
 * heating threshold), so a cooling-only device never shows a stray/contradictory heat state.
 */
export const DEFAULT_MODE_MAP = {
  cool: 'cold',
  auto: 'auto',
  dry: 'wet',
  fan: 'wind',
} as const;

/**
 * Default fan-speed value map (canonical Tuya `fan_speed_enum` word enums).
 * Maps the plugin's internal {@link FanSpeed} to the device's raw enum string.
 */
export const DEFAULT_FAN_MAP = {
  auto: 'auto',
  low: 'low',
  medium: 'mid',
  high: 'high',
} as const;
