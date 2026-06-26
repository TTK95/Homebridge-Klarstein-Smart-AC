import { describe, it, expect } from 'vitest';
import {
  asBool,
  asInt,
  asNumber,
  asString,
  clamp,
  resolveDeviceConfig,
  resolveDevices,
} from '../src/config';
import { Protocol } from '../src/models/KlarsteinAcTypes';
import { makeLogger } from './helpers';

describe('resolveDeviceConfig — mock', () => {
  it('generates a stable id and applies defaults', () => {
    const log = makeLogger();
    const device = resolveDeviceConfig({ name: 'Bedroom AC' }, 0, log);
    expect(device).not.toBeNull();
    expect(device!.protocol).toBe(Protocol.Mock);
    expect(device!.id).toContain('mock-');
    expect(device!.minTempC).toBe(18);
    expect(device!.maxTempC).toBe(32);
    expect(device!.pollIntervalMs).toBe(30000);
    expect(device!.dataPoints.power).toBe(1);
  });

  it('keeps an explicit id', () => {
    const device = resolveDeviceConfig({ name: 'X', protocol: 'mock', id: 'custom' }, 0, makeLogger());
    expect(device!.id).toBe('custom');
  });
});

describe('resolveDeviceConfig — tuya-local validation', () => {
  it('rejects a device with no id', () => {
    const log = makeLogger();
    const device = resolveDeviceConfig({ name: 'AC', protocol: 'tuya-local', key: 'k' }, 0, log);
    expect(device).toBeNull();
    expect(log.messages.some((m) => m.startsWith('error:'))).toBe(true);
  });

  it('rejects a device with no local key', () => {
    const log = makeLogger();
    const device = resolveDeviceConfig({ name: 'AC', protocol: 'tuya-local', id: 'bf123' }, 0, log);
    expect(device).toBeNull();
    expect(log.messages.some((m) => m.includes('local "key"'))).toBe(true);
  });

  it('accepts a complete device', () => {
    const device = resolveDeviceConfig(
      { name: 'AC', protocol: 'tuya-local', id: 'bf123', key: 'abcdef0123456789', ip: '192.168.1.5' },
      0,
      makeLogger(),
    );
    expect(device).not.toBeNull();
    expect(device!.protocol).toBe(Protocol.TuyaLocal);
    expect(device!.key).toBe('abcdef0123456789');
    expect(device!.ip).toBe('192.168.1.5');
  });
});

describe('resolveDeviceConfig — normalisation', () => {
  it('resets an inverted temperature range', () => {
    const log = makeLogger();
    const device = resolveDeviceConfig({ name: 'AC', minTemp: 30, maxTemp: 20 }, 0, log);
    expect(device!.minTempC).toBe(18);
    expect(device!.maxTempC).toBe(32);
  });

  it('clamps the poll interval', () => {
    expect(resolveDeviceConfig({ name: 'A', pollInterval: 9999 }, 0, makeLogger())!.pollIntervalMs).toBe(600000);
    expect(resolveDeviceConfig({ name: 'A', pollInterval: 1 }, 0, makeLogger())!.pollIntervalMs).toBe(5000);
  });

  it('falls back on an invalid protocol version', () => {
    const device = resolveDeviceConfig({ name: 'A', protocol: 'mock', version: '9.9' }, 0, makeLogger());
    expect(device!.version).toBe('3.3');
  });

  it('merges dataPoints over the defaults', () => {
    const device = resolveDeviceConfig({ name: 'A', dataPoints: { mode: 101, fanSpeed: 104 } }, 0, makeLogger());
    expect(device!.dataPoints.power).toBe(1); // default kept
    expect(device!.dataPoints.mode).toBe(101); // overridden
    expect(device!.dataPoints.fanSpeed).toBe(104);
  });

  it('merges mode/fan maps and derives supportsSwing/supportsHeat', () => {
    const device = resolveDeviceConfig(
      { name: 'A', modeMap: { cool: '1' }, fanMap: { high: '1' }, dataPoints: { swing: 15 } },
      0,
      makeLogger(),
    );
    expect(device!.modeMap.cool).toBe('1');
    expect(device!.fanMap.high).toBe('1');
    expect(device!.supportsSwing).toBe(true);
    expect(device!.supportsHeat).toBe(false); // no heat mapped by default (cooling AC)
  });

  it('exposes heat only when a heat value is mapped', () => {
    expect(resolveDeviceConfig({ name: 'A' }, 0, makeLogger())!.supportsHeat).toBe(false);
    expect(resolveDeviceConfig({ name: 'A', modeMap: { heat: 'hot' } }, 0, makeLogger())!.supportsHeat).toBe(true);
  });

  it('clamps an out-of-range tempScale to [1, 100]', () => {
    expect(resolveDeviceConfig({ name: 'A', tempScale: 100000 }, 0, makeLogger())!.tempScale).toBe(100);
    expect(resolveDeviceConfig({ name: 'A', tempScale: 0 }, 0, makeLogger())!.tempScale).toBe(1);
    expect(resolveDeviceConfig({ name: 'A', tempScale: 10 }, 0, makeLogger())!.tempScale).toBe(10);
  });

  it('parses fanControl (default slider) and warns+falls back on garbage', () => {
    expect(resolveDeviceConfig({ name: 'A' }, 0, makeLogger())!.fanControl).toBe('slider');
    expect(resolveDeviceConfig({ name: 'A', fanControl: 'switches' }, 0, makeLogger())!.fanControl).toBe('switches');
    expect(resolveDeviceConfig({ name: 'A', fanControl: 'both' }, 0, makeLogger())!.fanControl).toBe('both');
    const log = makeLogger();
    expect(resolveDeviceConfig({ name: 'A', fanControl: 'nope' }, 0, log)!.fanControl).toBe('slider');
    expect(log.messages.some((m) => m.includes('invalid fanControl'))).toBe(true);
  });

  it('derives supportsAutoFan from fanMap.auto (defaulted on)', () => {
    expect(resolveDeviceConfig({ name: 'A' }, 0, makeLogger())!.supportsAutoFan).toBe(true);
  });

  it('parses presentation (default heatercooler) and warns+falls back on garbage', () => {
    expect(resolveDeviceConfig({ name: 'A' }, 0, makeLogger())!.presentation).toBe('heatercooler');
    expect(resolveDeviceConfig({ name: 'A', presentation: 'thermostat' }, 0, makeLogger())!.presentation).toBe('thermostat');
    expect(resolveDeviceConfig({ name: 'A', presentation: 'heatercooler' }, 0, makeLogger())!.presentation).toBe('heatercooler');
    const log = makeLogger();
    expect(resolveDeviceConfig({ name: 'A', presentation: 'nope' }, 0, log)!.presentation).toBe('heatercooler');
    expect(log.messages.some((m) => m.includes('invalid presentation'))).toBe(true);
  });
});

describe('resolveDevices', () => {
  it('returns an empty list when no devices are configured', () => {
    expect(resolveDevices({}, makeLogger())).toEqual([]);
    expect(resolveDevices({ devices: [] }, makeLogger())).toEqual([]);
  });

  it('skips duplicate ids', () => {
    const log = makeLogger();
    const devices = resolveDevices(
      { devices: [{ name: 'A', id: 'same' }, { name: 'B', id: 'same' }] },
      log,
    );
    expect(devices).toHaveLength(1);
    expect(log.messages.some((m) => m.includes('duplicate id'))).toBe(true);
  });

  it('resolves multiple valid devices', () => {
    const devices = resolveDevices(
      { devices: [{ name: 'A', id: 'a' }, { name: 'B', id: 'b' }] },
      makeLogger(),
    );
    expect(devices).toHaveLength(2);
  });
});

describe('coercion helpers', () => {
  it('asString trims and rejects empty', () => {
    expect(asString('  hi ')).toBe('hi');
    expect(asString('   ')).toBeUndefined();
    expect(asString(5)).toBeUndefined();
  });

  it('asBool understands booleans and string forms', () => {
    expect(asBool(true, false)).toBe(true);
    expect(asBool('false', true)).toBe(false);
    expect(asBool(undefined, true)).toBe(true);
  });

  it('asNumber and asInt parse numbers and strings', () => {
    expect(asNumber('21.5')).toBe(21.5);
    expect(asNumber('nope')).toBeUndefined();
    expect(asInt('21.6')).toBe(22);
  });

  it('clamp bounds a value', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
  });
});
