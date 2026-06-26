import { describe, it, expect } from 'vitest';
import {
  HAP,
  HAP_THERMO,
  clampTemp,
  deriveCurrentState,
  deriveThermostatCurrent,
  fanSpeedToRotation,
  modeToTargetState,
  modeToThermostatTarget,
  rotationToFanSpeed,
  targetStateToMode,
  thermostatTargetToMode,
} from '../src/models/HomeKitMapping';
import { AcMode, FanSpeed, defaultAcState } from '../src/models/KlarsteinAcTypes';

describe('mode <-> TargetHeaterCoolerState', () => {
  it('maps cool and auto', () => {
    expect(modeToTargetState(AcMode.Cool)).toBe(HAP.TargetState.COOL);
    expect(modeToTargetState(AcMode.Auto)).toBe(HAP.TargetState.AUTO);
  });

  it('maps dry/fan to COOL (handled by aux services)', () => {
    expect(modeToTargetState(AcMode.Dry)).toBe(HAP.TargetState.COOL);
    expect(modeToTargetState(AcMode.Fan)).toBe(HAP.TargetState.COOL);
  });

  it('reverses cleanly', () => {
    expect(targetStateToMode(HAP.TargetState.COOL)).toBe(AcMode.Cool);
    expect(targetStateToMode(HAP.TargetState.AUTO)).toBe(AcMode.Auto);
  });
});

describe('deriveCurrentState', () => {
  const base = defaultAcState(22);

  it('is INACTIVE when off', () => {
    expect(deriveCurrentState({ ...base, power: false })).toBe(HAP.CurrentState.INACTIVE);
  });

  it('is COOLING when cool and above setpoint', () => {
    expect(
      deriveCurrentState({ ...base, power: true, mode: AcMode.Cool, targetTempC: 20, currentTempC: 25 }),
    ).toBe(HAP.CurrentState.COOLING);
  });

  it('is IDLE when cool and at/below setpoint', () => {
    expect(
      deriveCurrentState({ ...base, power: true, mode: AcMode.Cool, targetTempC: 20, currentTempC: 19 }),
    ).toBe(HAP.CurrentState.IDLE);
  });

  it('is COOLING when cool with no sensor', () => {
    expect(
      deriveCurrentState({ ...base, power: true, mode: AcMode.Cool, currentTempC: null }),
    ).toBe(HAP.CurrentState.COOLING);
  });

  it('is IDLE for dry/fan modes', () => {
    expect(deriveCurrentState({ ...base, power: true, mode: AcMode.Dry, currentTempC: 25 })).toBe(
      HAP.CurrentState.IDLE,
    );
    expect(deriveCurrentState({ ...base, power: true, mode: AcMode.Fan, currentTempC: 25 })).toBe(
      HAP.CurrentState.IDLE,
    );
  });
});

describe('fan speed <-> RotationSpeed', () => {
  it('maps speeds to discrete percentages (33/66/99)', () => {
    expect(fanSpeedToRotation(FanSpeed.Low)).toBe(33);
    expect(fanSpeedToRotation(FanSpeed.Medium)).toBe(66);
    expect(fanSpeedToRotation(FanSpeed.High)).toBe(99);
    expect(fanSpeedToRotation(FanSpeed.Auto)).toBe(66);
  });

  it('buckets percentages back to speeds (never off, never auto)', () => {
    expect(rotationToFanSpeed(0)).toBe(FanSpeed.Low);
    expect(rotationToFanSpeed(33)).toBe(FanSpeed.Low);
    expect(rotationToFanSpeed(50)).toBe(FanSpeed.Medium);
    expect(rotationToFanSpeed(66)).toBe(FanSpeed.Medium);
    expect(rotationToFanSpeed(67)).toBe(FanSpeed.High);
    expect(rotationToFanSpeed(99)).toBe(FanSpeed.High);
    expect(rotationToFanSpeed(100)).toBe(FanSpeed.High);
  });
});

describe('clampTemp', () => {
  it('clamps to range and rounds to whole degrees', () => {
    expect(clampTemp(15, 18, 32)).toBe(18);
    expect(clampTemp(40, 18, 32)).toBe(32);
    expect(clampTemp(21.4, 18, 32)).toBe(21);
    expect(clampTemp(21.6, 18, 32)).toBe(22);
  });

  it('falls back to min for NaN', () => {
    expect(clampTemp(Number.NaN, 18, 32)).toBe(18);
  });
});

describe('Thermostat enum ordering (guards the HeaterCooler-vs-Thermostat trap)', () => {
  it('uses OFF=0 / AUTO=3, unlike the HeaterCooler enum where AUTO=0', () => {
    expect(HAP_THERMO.TargetState.OFF).toBe(0);
    expect(HAP_THERMO.TargetState.HEAT).toBe(1);
    expect(HAP_THERMO.TargetState.COOL).toBe(2);
    expect(HAP_THERMO.TargetState.AUTO).toBe(3);
    // The HeaterCooler enum is a DIFFERENT order — reusing it for the thermostat would swap modes.
    expect(HAP.TargetState.AUTO).toBe(0);
  });
});

describe('mode <-> TargetHeatingCoolingState (thermostat)', () => {
  it('is OFF for every mode when powered off', () => {
    for (const mode of [AcMode.Cool, AcMode.Auto, AcMode.Heat, AcMode.Dry, AcMode.Fan]) {
      expect(modeToThermostatTarget(mode, false)).toBe(HAP_THERMO.TargetState.OFF);
    }
  });

  it('maps modes when powered on (dry/fan collapse to COOL)', () => {
    expect(modeToThermostatTarget(AcMode.Cool, true)).toBe(HAP_THERMO.TargetState.COOL);
    expect(modeToThermostatTarget(AcMode.Auto, true)).toBe(HAP_THERMO.TargetState.AUTO);
    expect(modeToThermostatTarget(AcMode.Heat, true)).toBe(HAP_THERMO.TargetState.HEAT);
    expect(modeToThermostatTarget(AcMode.Dry, true)).toBe(HAP_THERMO.TargetState.COOL);
    expect(modeToThermostatTarget(AcMode.Fan, true)).toBe(HAP_THERMO.TargetState.COOL);
  });

  it('reverses target -> mode (OFF is handled by the caller as power)', () => {
    expect(thermostatTargetToMode(HAP_THERMO.TargetState.COOL)).toBe(AcMode.Cool);
    expect(thermostatTargetToMode(HAP_THERMO.TargetState.AUTO)).toBe(AcMode.Auto);
    expect(thermostatTargetToMode(HAP_THERMO.TargetState.HEAT)).toBe(AcMode.Heat);
  });
});

describe('deriveThermostatCurrent (OFF/HEAT/COOL only)', () => {
  const base = defaultAcState(22);

  it('is OFF when powered off', () => {
    expect(deriveThermostatCurrent({ ...base, power: false })).toBe(HAP_THERMO.CurrentState.OFF);
  });

  it('is COOL when cooling above setpoint, and with no sensor', () => {
    expect(
      deriveThermostatCurrent({ ...base, power: true, mode: AcMode.Cool, targetTempC: 20, currentTempC: 25 }),
    ).toBe(HAP_THERMO.CurrentState.COOL);
    expect(
      deriveThermostatCurrent({ ...base, power: true, mode: AcMode.Cool, currentTempC: null }),
    ).toBe(HAP_THERMO.CurrentState.COOL);
  });

  it('is OFF when cool and already at/below setpoint', () => {
    expect(
      deriveThermostatCurrent({ ...base, power: true, mode: AcMode.Cool, targetTempC: 20, currentTempC: 19 }),
    ).toBe(HAP_THERMO.CurrentState.OFF);
  });

  it('treats auto like cool', () => {
    expect(
      deriveThermostatCurrent({ ...base, power: true, mode: AcMode.Auto, targetTempC: 20, currentTempC: 25 }),
    ).toBe(HAP_THERMO.CurrentState.COOL);
  });

  it('is HEAT only when heating below setpoint', () => {
    expect(
      deriveThermostatCurrent({ ...base, power: true, mode: AcMode.Heat, targetTempC: 24, currentTempC: 20 }),
    ).toBe(HAP_THERMO.CurrentState.HEAT);
    expect(
      deriveThermostatCurrent({ ...base, power: true, mode: AcMode.Heat, targetTempC: 24, currentTempC: 26 }),
    ).toBe(HAP_THERMO.CurrentState.OFF);
  });

  it('is OFF for dry/fan while powered', () => {
    expect(deriveThermostatCurrent({ ...base, power: true, mode: AcMode.Dry, currentTempC: 25 })).toBe(
      HAP_THERMO.CurrentState.OFF,
    );
    expect(deriveThermostatCurrent({ ...base, power: true, mode: AcMode.Fan, currentTempC: 25 })).toBe(
      HAP_THERMO.CurrentState.OFF,
    );
  });
});
