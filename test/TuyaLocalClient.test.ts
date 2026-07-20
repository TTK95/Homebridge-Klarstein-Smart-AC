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
  /** When set, connect() rejects with it — used to simulate a device switched off at the socket. */
  connectError: Error | undefined;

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
    if (this.connectError !== undefined) {
      throw this.connectError;
    }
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
  /** Applied as soon as the client lazily builds its device, so tests can pre-arm a failure. */
  onDevice_: ((device: FakeTuyaDevice) => void) | undefined;

  protected override loadTuyApi(): TuyaConstructor {
    return fakeTuyaCtor((device) => {
      this.device_ = device;
      this.onDevice_?.(device);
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

describe('TuyaLocalClient offline reporting', () => {
  /** A client plus its capturing logger, pre-armed with a connect failure. */
  function armed(error: Error) {
    const log = makeLogger();
    const config = makeConfig({
      protocol: Protocol.TuyaLocal,
      id: 'bf1234567890abcdef',
      key: 'abcdef0123456789',
      ip: '192.168.1.9',
    });
    const client = new TestableClient(config, log);
    client.onDevice_ = (device) => {
      device.connectError = error;
    };
    return { client, log };
  }

  const unreachable = () =>
    Object.assign(new Error('connect EHOSTUNREACH 192.168.1.9:6668'), { code: 'EHOSTUNREACH' });

  const levels = (log: { messages: string[] }, level: string) =>
    log.messages.filter((m) => m.startsWith(`${level}:`));

  it('announces a switched-off device once at info instead of warning on every retry', async () => {
    const { client, log } = armed(unreachable());

    await client.connect();
    expect(levels(log, 'warn')).toHaveLength(0);
    expect(levels(log, 'info')).toHaveLength(1);
    expect(levels(log, 'info')[0]).toContain('probably switched off');

    // Every further retry must stay silent apart from debug.
    log.messages.length = 0;
    await client.connect();
    expect(levels(log, 'warn')).toHaveLength(0);
    expect(levels(log, 'info')).toHaveLength(0);
    expect(levels(log, 'debug').length).toBeGreaterThan(0);

    await client.disconnect();
  });

  it('still warns for a genuine fault such as a bad local key', async () => {
    const { client, log } = armed(new Error('data format error - check the local key'));

    await client.connect();
    const warnings = levels(log, 'warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Could not connect');

    await client.disconnect();
  });

  it('reports recovery only once real datapoints arrive', async () => {
    const { client, log } = armed(unreachable());
    await client.connect();

    log.messages.length = 0;
    client.device_!.connectError = undefined; // the AC was switched back on
    client.device_!.getResult = { dps: { '1': true } };
    await client.connect();

    expect(levels(log, 'info').some((m) => m.includes('reachable again'))).toBe(true);
    await client.disconnect();
  });

  it('does not re-announce when the transport flaps without delivering data', async () => {
    const { client, log } = armed(unreachable());
    await client.connect(); // offline announced exactly once
    log.messages.length = 0;

    // The socket connects but the session dies before any datapoint arrives — e.g. another client
    // holds the one local Tuya session. This must not look like a recovery.
    client.device_!.connectError = undefined;
    client.device_!.getShouldThrow = true;
    await client.connect();
    client.device_!.fire('disconnected');

    expect(levels(log, 'info')).toHaveLength(0);
    expect(levels(log, 'warn')).toHaveLength(0);
    await client.disconnect();
  });
});
