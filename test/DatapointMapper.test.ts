import { describe, it, expect } from 'vitest';
import { DatapointMapper } from '../src/discovery/DatapointMapper';
import { AcMode, FanSpeed, defaultAcState } from '../src/models/KlarsteinAcTypes';
import { makeConfig } from './helpers';

describe('DatapointMapper.toState (canonical low-DP word scheme)', () => {
  const mapper = new DatapointMapper(makeConfig());
  const prev = defaultAcState(24);

  it('maps a full canonical dps map to state', () => {
    const state = mapper.toState({ '1': true, '2': 22, '3': 21, '4': 'cold', '5': 'low' }, prev);
    expect(state.power).toBe(true);
    expect(state.targetTempC).toBe(22);
    expect(state.currentTempC).toBe(21);
    expect(state.mode).toBe(AcMode.Cool);
    expect(state.fanSpeed).toBe(FanSpeed.Low);
    expect(state.reachable).toBe(true);
  });

  it('maps dry and fan modes from the configured enum strings', () => {
    expect(mapper.toState({ '4': 'wet' }, prev).mode).toBe(AcMode.Dry);
    expect(mapper.toState({ '4': 'wind' }, prev).mode).toBe(AcMode.Fan);
    expect(mapper.toState({ '4': 'auto' }, prev).mode).toBe(AcMode.Auto);
  });

  it('tolerates missing datapoints, keeping previous values', () => {
    const start = { ...defaultAcState(25), power: true, mode: AcMode.Auto };
    const state = mapper.toState({ '1': false }, start);
    expect(state.power).toBe(false);
    expect(state.targetTempC).toBe(25); // unchanged
    expect(state.mode).toBe(AcMode.Auto); // unchanged
  });

  it('does not mutate the previous state', () => {
    const start = defaultAcState(24);
    mapper.toState({ '2': 30 }, start);
    expect(start.targetTempC).toBe(24);
  });
});

describe('DatapointMapper.toState (vendor high-DP, inverted fan)', () => {
  // Mirrors the real Klarstein "Iceblock": mode on DP101 as '1'/'3'/'5', fan on DP104 where 1=high.
  const config = makeConfig({
    dataPoints: { power: 1, tempSet: 2, tempCurrent: 3, mode: 101, fanSpeed: 104 },
    modeMap: { cool: '1', dry: '3', fan: '5' },
    fanMap: { low: '3', medium: '2', high: '1' },
  });
  const mapper = new DatapointMapper(config);
  const prev = defaultAcState(24);

  it('maps numeric-string mode enums', () => {
    expect(mapper.toState({ '101': '1' }, prev).mode).toBe(AcMode.Cool);
    expect(mapper.toState({ '101': '3' }, prev).mode).toBe(AcMode.Dry);
    expect(mapper.toState({ '101': '5' }, prev).mode).toBe(AcMode.Fan);
  });

  it('honours the inverted fan map (1 = high)', () => {
    expect(mapper.toState({ '104': '1' }, prev).fanSpeed).toBe(FanSpeed.High);
    expect(mapper.toState({ '104': '3' }, prev).fanSpeed).toBe(FanSpeed.Low);
  });
});

describe('DatapointMapper temperature scaling', () => {
  it('divides raw values by tempScale', () => {
    const mapper = new DatapointMapper(makeConfig({ tempScale: 10 }));
    const state = mapper.toState({ '2': 220, '3': 215 }, defaultAcState(24));
    expect(state.targetTempC).toBe(22);
    expect(state.currentTempC).toBe(21.5);
  });

  it('multiplies back when building a setpoint command', () => {
    const mapper = new DatapointMapper(makeConfig({ tempScale: 10 }));
    expect(mapper.temperatureCommand(22)).toEqual({ '2': 220 });
  });
});

describe('DatapointMapper commands', () => {
  const mapper = new DatapointMapper(makeConfig());

  it('builds power/temperature/mode/fan commands', () => {
    expect(mapper.powerCommand(true)).toEqual({ '1': true });
    expect(mapper.temperatureCommand(20)).toEqual({ '2': 20 });
    expect(mapper.modeCommand(AcMode.Cool)).toEqual({ '4': 'cold' });
    expect(mapper.fanCommand(FanSpeed.High)).toEqual({ '5': 'high' });
  });

  it('returns null for an unmapped mode', () => {
    const mapper2 = new DatapointMapper(makeConfig({ modeMap: { cool: 'cold' } }));
    expect(mapper2.modeCommand(AcMode.Dry)).toBeNull();
  });

  it('returns null for fan when there is no fan DP', () => {
    const mapper2 = new DatapointMapper(
      makeConfig({ dataPoints: { power: 1, tempSet: 2, tempCurrent: 3, mode: 4 } }),
    );
    expect(mapper2.fanCommand(FanSpeed.Low)).toBeNull();
  });

  it('returns null for swing when there is no swing DP', () => {
    expect(mapper.swingCommand(true)).toBeNull();
  });
});

describe('DatapointMapper.describeDatapoints', () => {
  it('annotates known DPs and infers types', () => {
    const mapper = new DatapointMapper(makeConfig());
    const described = mapper.describeDatapoints({ '1': true, '2': 22, '4': 'cold', '99': 0 });
    const byId = Object.fromEntries(described.map((d) => [d.id, d]));
    expect(byId['1'].knownAs).toBe('power');
    expect(byId['1'].type).toBe('bool');
    expect(byId['2'].knownAs).toBe('target temperature');
    expect(byId['2'].type).toBe('value');
    expect(byId['4'].type).toBe('enum/string');
    expect(byId['99'].knownAs).toBeUndefined();
  });
});
