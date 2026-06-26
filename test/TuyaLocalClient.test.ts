import { describe, it, expect, beforeEach } from 'vitest';
import { TuyaLocalClient, TuyaConstructor, TuyaDevice } from '../src/clients/TuyaLocalClient';
import { AcMode, FanSpeed, Protocol } from '../src/models/KlarsteinAcTypes';
import { makeConfig, makeLogger } from './helpers';

type SetArgs = Parameters<TuyaDevice['set']>[0];
type Listener = (...args: unknown[]) => void;

/** A fake tuyapi device implementing the structural interface the client depends on. */
class FakeTuyaDevice implements TuyaDevice {
  private readonly handlers = new Map<string, Listener[]>();
  connected = false;
  findCalled = false;
  disconnectCalled = false;
  setCalls: SetArgs[] = [];
  getResult: unknown = { dps: {} };
  getShouldThrow = false;

  on(event: string, listener: Listener): void {
    const list = this.handlers.get(event) ?? [];
    list.push(listener);
    this.handlers.set(event, list);
  }

  fire(event: string, ...args: unknown[]): void {
    for (const cb of this.handlers.get(event) ?? []) {
      cb(...args);
    }
  }

  async find(): Promise<unknown> {
    this.findCalled = true;
    return {};
  }

  async connect(): Promise<boolean> {
    this.connected = true;
    this.fire('connected');
    return true;
  }

  disconnect(): void {
    this.disconnectCalled = true;
    this.connected = false;
    this.fire('disconnected');
  }

  isConnected(): boolean {
    return this.connected;
  }

  async get(): Promise<unknown> {
    if (this.getShouldThrow) {
      throw new Error('get failed');
    }
    return this.getResult;
  }

  async set(opts: SetArgs): Promise<unknown> {
    this.setCalls.push(opts);
    return true;
  }
}

function fakeTuyaCtor(onCreate: (device: FakeTuyaDevice) => void): TuyaConstructor {
  return class {
    constructor(_opts: ConstructorParameters<TuyaConstructor>[0]) {
      const device = new FakeTuyaDevice();
      onCreate(device);
      return device;
    }
  } as unknown as TuyaConstructor;
}

/** TuyaLocalClient with the tuyapi loader replaced by a fake. */
class TestableClient extends TuyaLocalClient {
  device_: FakeTuyaDevice | undefined;

  protected override loadTuyApi(): TuyaConstructor {
    return fakeTuyaCtor((device) => {
      this.device_ = device;
    });
  }
}

function makeClient() {
  const config = makeConfig({
    protocol: Protocol.TuyaLocal,
    id: 'bf1234567890abcdef',
    key: 'abcdef0123456789',
    ip: '192.168.1.9',
  });
  return new TestableClient(config, makeLogger());
}

describe('TuyaLocalClient (fake transport)', () => {
  let client: TestableClient;

  beforeEach(() => {
    client = makeClient();
  });

  it('connects, does not call find when an IP is configured, and becomes reachable', async () => {
    await client.connect();
    expect(client.device_).toBeDefined();
    expect(client.device_!.findCalled).toBe(false);
    expect(client.isReachable()).toBe(true);
    await client.disconnect();
  });

  it('ingests a "data" event carrying { dps } and maps it to state', async () => {
    await client.connect();
    client.device_!.fire('data', { dps: { '1': true, '2': 22, '3': 21, '4': 'cold', '5': 'low' } });
    const state = await client.getState();
    expect(state.power).toBe(true);
    expect(state.targetTempC).toBe(22);
    expect(state.currentTempC).toBe(21);
    expect(state.mode).toBe(AcMode.Cool);
    expect(state.fanSpeed).toBe(FanSpeed.Low);
    await client.disconnect();
  });

  it('ingests a bare numeric-keyed dps map (no { dps } wrapper)', async () => {
    await client.connect();
    client.device_!.fire('data', { '1': true, '4': 'wet' });
    const state = await client.getState();
    expect(state.power).toBe(true);
    expect(state.mode).toBe(AcMode.Dry);
    await client.disconnect();
  });

  it('sends a single-DP set for setPower', async () => {
    await client.connect();
    client.device_!.setCalls = [];
    await client.setPower(true);
    expect(client.device_!.setCalls).toContainEqual({ dps: 1, set: true, shouldWaitForResponse: false });
    await client.disconnect();
  });

  it('refresh() populates state from device.get', async () => {
    await client.connect();
    client.device_!.getResult = { dps: { '2': 19, '4': 'wind' } };
    const state = await client.refresh();
    expect(state.targetTempC).toBe(19);
    expect(state.mode).toBe(AcMode.Fan);
    await client.disconnect();
  });

  it('marks the device unreachable when a refresh read fails', async () => {
    await client.connect();
    expect(client.isReachable()).toBe(true);
    client.device_!.getShouldThrow = true;
    await expect(client.refresh()).rejects.toThrow('get failed');
    expect(client.isReachable()).toBe(false);
    await client.disconnect();
  });

  it('disconnect() tears down and does not stay reachable', async () => {
    await client.connect();
    await client.disconnect();
    expect(client.device_!.disconnectCalled).toBe(true);
    expect(client.isReachable()).toBe(false);
  });
});
