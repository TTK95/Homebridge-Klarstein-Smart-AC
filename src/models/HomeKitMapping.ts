/**
 * Pure conversions between the plugin's internal {@link AcState} and HomeKit/HAP values.
 *
 * No Homebridge runtime import here — the HAP enum numeric values are mirrored as documented
 * constants (they are fixed by the HAP specification and will not change). The accessory
 * asserts at construction that these match the live `Characteristic.*` values.
 */
import { AcMode, AcState, FanSpeed } from './KlarsteinAcTypes';

/** HAP characteristic numeric values used by the mappings below (mirror hap-nodejs). */
export const HAP = {
  /** Characteristic.Active */
  Active: { INACTIVE: 0, ACTIVE: 1 },
  /** Characteristic.TargetHeaterCoolerState (HAP order: AUTO=0, HEAT=1, COOL=2). */
  TargetState: { AUTO: 0, HEAT: 1, COOL: 2 },
  /** Characteristic.CurrentHeaterCoolerState */
  CurrentState: { INACTIVE: 0, IDLE: 1, HEATING: 2, COOLING: 3 },
  /** Characteristic.SwingMode */
  Swing: { DISABLED: 0, ENABLED: 1 },
} as const;

/**
 * HAP values for the Thermostat presentation. SEPARATE from {@link HAP} because the Thermostat's
 * TargetHeatingCoolingState uses a DIFFERENT enum order than the HeaterCooler's
 * TargetHeaterCoolerState: here AUTO=3 and OFF=0 exists, whereas on the HeaterCooler AUTO=0 and
 * there is no OFF. Never reuse {@link HAP.TargetState} for the thermostat — it would silently swap
 * COOL/HEAT/AUTO. (Verified against @homebridge/hap-nodejs and asserted at runtime in the accessory.)
 */
export const HAP_THERMO = {
  /** Characteristic.TargetHeatingCoolingState (the mode dropdown). */
  TargetState: { OFF: 0, HEAT: 1, COOL: 2, AUTO: 3 },
  /** Characteristic.CurrentHeatingCoolingState (read-only; no AUTO, no IDLE). */
  CurrentState: { OFF: 0, HEAT: 1, COOL: 2 },
  /** Characteristic.TemperatureDisplayUnits. */
  Units: { CELSIUS: 0, FAHRENHEIT: 1 },
} as const;

/**
 * RotationSpeed percentage anchors for the three supported fan speeds.
 * Chosen as multiples of {@link FAN_STEP} so the Home app renders a discrete 3-step slider
 * (0 / 33 / 66 / 99) instead of a continuous 0–100% control.
 */
export const FAN_PERCENT = { LOW: 33, MEDIUM: 66, HIGH: 99 } as const;

/** Slider step so RotationSpeed snaps to the three discrete speeds. */
export const FAN_STEP = 33;

/** Map an internal mode to a HomeKit TargetHeaterCoolerState value. */
export function modeToTargetState(mode: AcMode): number {
  switch (mode) {
    case AcMode.Auto:
      return HAP.TargetState.AUTO;
    case AcMode.Heat:
      return HAP.TargetState.HEAT;
    // Cool, Dry and Fan all surface as COOL on the HeaterCooler; Dry/Fan are driven by the
    // optional auxiliary services, since HomeKit has no Dry/Fan target state.
    default:
      return HAP.TargetState.COOL;
  }
}

/** Map a HomeKit TargetHeaterCoolerState value to an internal mode. */
export function targetStateToMode(value: number): AcMode {
  switch (value) {
    case HAP.TargetState.AUTO:
      return AcMode.Auto;
    case HAP.TargetState.HEAT:
      return AcMode.Heat;
    default:
      return AcMode.Cool;
  }
}

/**
 * Derive the (read-only) CurrentHeaterCoolerState from a state snapshot.
 * Off → INACTIVE; cooling toward an unmet setpoint → COOLING; otherwise IDLE.
 */
export function deriveCurrentState(state: AcState): number {
  if (!state.power) {
    return HAP.CurrentState.INACTIVE;
  }
  if (state.mode === AcMode.Heat) {
    if (state.currentTempC !== null && state.currentTempC < state.targetTempC) {
      return HAP.CurrentState.HEATING;
    }
    return HAP.CurrentState.IDLE;
  }
  if (state.mode === AcMode.Cool || state.mode === AcMode.Auto) {
    if (state.currentTempC === null) {
      return HAP.CurrentState.COOLING; // no sensor — assume it is working while powered & cooling
    }
    return state.currentTempC > state.targetTempC ? HAP.CurrentState.COOLING : HAP.CurrentState.IDLE;
  }
  // Dry / Fan: running but not actively cooling.
  return HAP.CurrentState.IDLE;
}

// ---- Thermostat presentation mappings -------------------------------------

/** Map an internal mode (+power) to a Thermostat TargetHeatingCoolingState (the mode dropdown). */
export function modeToThermostatTarget(mode: AcMode, power: boolean): number {
  if (!power) {
    return HAP_THERMO.TargetState.OFF;
  }
  switch (mode) {
    case AcMode.Auto:
      return HAP_THERMO.TargetState.AUTO;
    case AcMode.Heat:
      return HAP_THERMO.TargetState.HEAT;
    // Cool, Dry and Fan all surface as COOL (the nearest on-state); Dry/Fan have no thermostat slot.
    default:
      return HAP_THERMO.TargetState.COOL;
  }
}

/** Map a Thermostat TargetHeatingCoolingState to an internal mode. OFF is power, handled by the caller. */
export function thermostatTargetToMode(value: number): AcMode {
  switch (value) {
    case HAP_THERMO.TargetState.AUTO:
      return AcMode.Auto;
    case HAP_THERMO.TargetState.HEAT:
      return AcMode.Heat;
    default:
      return AcMode.Cool;
  }
}

/**
 * Derive the read-only CurrentHeatingCoolingState (OFF/HEAT/COOL only — no IDLE, no AUTO).
 * Off → OFF; actively heating → HEAT; actively cooling (cool/auto above setpoint, or no sensor) →
 * COOL; everything else (at setpoint, dry/fan) → OFF, the only legal "not conditioning" value.
 */
export function deriveThermostatCurrent(state: AcState): number {
  if (!state.power) {
    return HAP_THERMO.CurrentState.OFF;
  }
  if (state.mode === AcMode.Heat) {
    if (state.currentTempC !== null && state.currentTempC < state.targetTempC) {
      return HAP_THERMO.CurrentState.HEAT;
    }
    return HAP_THERMO.CurrentState.OFF;
  }
  if (state.mode === AcMode.Cool || state.mode === AcMode.Auto) {
    if (state.currentTempC === null) {
      return HAP_THERMO.CurrentState.COOL;
    }
    return state.currentTempC > state.targetTempC ? HAP_THERMO.CurrentState.COOL : HAP_THERMO.CurrentState.OFF;
  }
  // Dry / Fan while powered: not actively conditioning toward the setpoint.
  return HAP_THERMO.CurrentState.OFF;
}

/** Map an internal fan speed to a RotationSpeed percentage (Auto is shown as medium). */
export function fanSpeedToRotation(speed: FanSpeed): number {
  switch (speed) {
    case FanSpeed.Low:
      return FAN_PERCENT.LOW;
    case FanSpeed.High:
      return FAN_PERCENT.HIGH;
    case FanSpeed.Medium:
    case FanSpeed.Auto:
    default:
      return FAN_PERCENT.MEDIUM;
  }
}

/**
 * Map a RotationSpeed percentage to one of the three settable fan speeds.
 * 0 is treated as Low (never returns "off" — Active is the off control), and Auto is never
 * produced from the slider.
 */
export function rotationToFanSpeed(percent: number): FanSpeed {
  if (percent <= FAN_PERCENT.LOW) {
    return FanSpeed.Low;
  }
  if (percent <= FAN_PERCENT.MEDIUM) {
    return FanSpeed.Medium;
  }
  return FanSpeed.High;
}

/** Clamp a temperature to [minC, maxC] and round to a whole degree (HomeKit may send fractions). */
export function clampTemp(tempC: number, minC: number, maxC: number): number {
  if (Number.isNaN(tempC)) {
    return minC;
  }
  return Math.min(maxC, Math.max(minC, Math.round(tempC)));
}
