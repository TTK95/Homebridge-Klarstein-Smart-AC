import { describe, it, expect, vi } from 'vitest';
import { MockDeviceClient } from '../src/clients/MockDeviceClient';
import { AcMode, FanSpeed } from '../src/models/KlarsteinAcTypes';
import { makeConfig, makeLogger } from './helpers';

function client() {
  return new MockDeviceClient(makeConfig(), makeLogger());
}

describe('MockDeviceClient', () => {
  it('connects and disconnects, reflecting reachability', async () => {
    const c = client();
    expect(c.isReachable()).toBe(false);
    await c.connect();
    expect(c.isReachable()).toBe(true);
    await c.disconnect();
    expect(c.isReachable()).toBe(false);
  });

  it('starts powered off with a sensible default state', async () => {
    const state = await client().getState();
    expect(state.power).toBe(false);
    expect(state.mode).toBe(AcMode.Cool);
    expect(state.targetTempC).toBe(25); // (18 + 32) / 2
  });

  it('applies set operations to its state', async () => {
    const c = client();
    await c.setPower(true);
    await c.setTargetTemperature(21);
    await c.setMode(AcMode.Dry);
    await c.setFanSpeed(FanSpeed.High);
    await c.setSwing(true);

    const state = await c.getState();
    expect(state.power).toBe(true);
    expect(state.targetTempC).toBe(21);
    expect(state.mode).toBe(AcMode.Dry);
    expect(state.fanSpeed).toBe(FanSpeed.High);
    expect(state.swing).toBe(true);
  });

  it('notifies update listeners on changes', async () => {
    const c = client();
    const listener = vi.fn();
    c.onUpdate(listener);
    await c.setPower(true);
    expect(listener).toHaveBeenCalled();
    expect(listener.mock.calls.at(-1)?.[0].power).toBe(true);
  });

  it('cools toward the setpoint while powered in cool mode', async () => {
    const c = client();
    await c.setPower(true); // mode Cool, current 26 > target 25
    const before = (await c.getState()).currentTempC!;
    c.simulateTick();
    const after = (await c.getState()).currentTempC!;
    expect(after).toBeLessThan(before);
  });

  it('reports datapoints for discovery, annotated with roles', async () => {
    const datapoints = await client().discoverDatapoints();
    expect(datapoints.length).toBeGreaterThan(0);
    expect(datapoints.some((d) => d.knownAs === 'power')).toBe(true);
    expect(datapoints.some((d) => d.knownAs === 'mode')).toBe(true);
  });
});
