import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { KlarsteinAccessory } from '../src/platformAccessory';
import { MockDeviceClient } from '../src/clients/MockDeviceClient';
import { HAP } from '../src/models/HomeKitMapping';
import { AcMode, FanSpeed, ResolvedDeviceConfig } from '../src/models/KlarsteinAcTypes';
import { buildFakeHap, FakeAccessory, FakeService } from './fakeHap';
import { makeConfig, makeLogger } from './helpers';

/**
 * Verifies the HomeKit handler -> DeviceClient wiring end-to-end (acceptance criterion:
 * "setting power/temperature/mode/fan in HomeKit updates MockDeviceClient state").
 */
describe('KlarsteinAccessory <-> MockDeviceClient wiring', () => {
  let client: MockDeviceClient;
  let accessory: KlarsteinAccessory;
  let fakeAccessory: FakeAccessory;
  let hap: ReturnType<typeof buildFakeHap>;

  beforeEach(async () => {
    const config = makeConfig();
    client = new MockDeviceClient(config, makeLogger());
    await client.connect(); // reachable, so getters don't throw

    hap = buildFakeHap();
    fakeAccessory = new FakeAccessory(config.name);
    fakeAccessory.context.device = config;

    // The accessory only `import type`s Homebridge, so the fakes stand in fine.
    accessory = new KlarsteinAccessory(
      hap.platform as never,
      fakeAccessory as never,
      client,
      makeLogger(),
    );
    // allow the async start()/connect to settle
    await new Promise((r) => setTimeout(r, 20));
  });

  afterEach(async () => {
    await accessory.dispose();
    await client.disconnect();
  });

  function heaterCooler(): FakeService {
    const svc = fakeAccessory.getService(hap.Service.HeaterCooler);
    if (svc === undefined) {
      throw new Error('HeaterCooler service was not created');
    }
    return svc;
  }

  it('creates the HeaterCooler and AccessoryInformation services', () => {
    expect(fakeAccessory.getService(hap.Service.HeaterCooler)).toBeDefined();
    expect(fakeAccessory.getService(hap.Service.AccessoryInformation)).toBeDefined();
  });

  it('restricts TargetHeaterCoolerState to COOL + AUTO', () => {
    const target = heaterCooler().getCharacteristic(hap.Characteristic.TargetHeaterCoolerState);
    expect(new Set(target.props.validValues as number[])).toEqual(
      new Set([HAP.TargetState.COOL, HAP.TargetState.AUTO]),
    );
  });

  it('Active onSet powers the device on and off', async () => {
    const active = heaterCooler().getCharacteristic(hap.Characteristic.Active);
    await active.onSetHandler!(hap.Characteristic.Active.ACTIVE);
    expect((await client.getState()).power).toBe(true);
    await active.onSetHandler!(hap.Characteristic.Active.INACTIVE);
    expect((await client.getState()).power).toBe(false);
  });

  it('CoolingThresholdTemperature onSet updates the setpoint (clamped)', async () => {
    const cool = heaterCooler().getCharacteristic(hap.Characteristic.CoolingThresholdTemperature);
    await cool.onSetHandler!(20);
    expect((await client.getState()).targetTempC).toBe(20);
    // above max (32) is clamped
    await cool.onSetHandler!(99);
    expect((await client.getState()).targetTempC).toBe(32);
  });

  it('TargetHeaterCoolerState onSet switches mode', async () => {
    const target = heaterCooler().getCharacteristic(hap.Characteristic.TargetHeaterCoolerState);
    await target.onSetHandler!(hap.Characteristic.TargetHeaterCoolerState.AUTO);
    expect((await client.getState()).mode).toBe(AcMode.Auto);
    await target.onSetHandler!(hap.Characteristic.TargetHeaterCoolerState.COOL);
    expect((await client.getState()).mode).toBe(AcMode.Cool);
  });

  it('RotationSpeed onSet maps percentage to fan speed', async () => {
    const rot = heaterCooler().getCharacteristic(hap.Characteristic.RotationSpeed);
    await rot.onSetHandler!(100);
    expect((await client.getState()).fanSpeed).toBe(FanSpeed.High);
    await rot.onSetHandler!(33);
    expect((await client.getState()).fanSpeed).toBe(FanSpeed.Low);
  });

  it('Active onGet returns the cached state', async () => {
    await client.setPower(true);
    const active = heaterCooler().getCharacteristic(hap.Characteristic.Active);
    expect(active.onGetHandler!()).toBe(hap.Characteristic.Active.ACTIVE);
  });

  it('reports the mapped fan speed (never 0) regardless of power, so it does not snap to 0', async () => {
    const rot = heaterCooler().getCharacteristic(hap.Characteristic.RotationSpeed);
    expect(rot.onGetHandler!()).toBe(33); // off + default Low -> still shows the speed, not 0
    await client.setPower(true);
    await client.setFanSpeed(FanSpeed.High);
    expect(rot.onGetHandler!()).toBe(99);
    expect(rot.props.minStep).toBe(33); // discrete 3-step slider
  });
});

describe('KlarsteinAccessory fan-speed switch tiles (fanControl: switches)', () => {
  let client: MockDeviceClient;
  let accessory: KlarsteinAccessory;
  let fakeAccessory: FakeAccessory;
  let hap: ReturnType<typeof buildFakeHap>;

  beforeEach(async () => {
    const config = makeConfig({ fanControl: 'switches', supportsAutoFan: true });
    client = new MockDeviceClient(config, makeLogger());
    await client.connect();
    hap = buildFakeHap();
    fakeAccessory = new FakeAccessory(config.name);
    fakeAccessory.context.device = config;
    accessory = new KlarsteinAccessory(hap.platform as never, fakeAccessory as never, client, makeLogger());
    await new Promise((r) => setTimeout(r, 20));
  });

  afterEach(async () => {
    await accessory.dispose();
    await client.disconnect();
  });

  function tile(speed: string): FakeService {
    const svc = fakeAccessory.getServiceById(hap.Service.Switch, `fan-${speed}`);
    if (svc === undefined) {
      throw new Error(`missing fan tile fan-${speed}`);
    }
    return svc;
  }
  const tileOn = (speed: string): unknown => tile(speed).getCharacteristic(hap.Characteristic.On).onGetHandler!();
  const tapOn = (speed: string): Promise<unknown> =>
    Promise.resolve(tile(speed).getCharacteristic(hap.Characteristic.On).onSetHandler!(true));

  it('creates Low/Medium/High/Auto tiles and omits the HeaterCooler speed slider', () => {
    for (const s of ['low', 'medium', 'high', 'auto']) {
      expect(tile(s)).toBeDefined();
    }
    const hc = fakeAccessory.getService(hap.Service.HeaterCooler)!;
    expect(hc.chars.has(hap.Characteristic.RotationSpeed)).toBe(false);
  });

  it('tapping a tile sets that speed (and powers on), exclusively', async () => {
    await tapOn('high');
    const state = await client.getState();
    expect(state.power).toBe(true);
    expect(state.fanSpeed).toBe(FanSpeed.High);
    expect(tileOn('high')).toBe(true);
    expect(tileOn('low')).toBe(false);
    expect(tileOn('medium')).toBe(false);
  });

  it('switching to another speed flips exclusivity', async () => {
    await tapOn('high');
    await tapOn('low');
    expect((await client.getState()).fanSpeed).toBe(FanSpeed.Low);
    expect(tileOn('low')).toBe(true);
    expect(tileOn('high')).toBe(false);
  });
});

describe('KlarsteinAccessory thermostat presentation', () => {
  let client: MockDeviceClient;
  let accessory: KlarsteinAccessory;
  let fakeAccessory: FakeAccessory;
  let hap: ReturnType<typeof buildFakeHap>;

  beforeEach(async () => {
    const config = makeConfig({ presentation: 'thermostat' });
    client = new MockDeviceClient(config, makeLogger());
    await client.connect();
    hap = buildFakeHap();
    fakeAccessory = new FakeAccessory(config.name);
    fakeAccessory.context.device = config;
    accessory = new KlarsteinAccessory(hap.platform as never, fakeAccessory as never, client, makeLogger());
    await new Promise((r) => setTimeout(r, 20));
  });

  afterEach(async () => {
    await accessory.dispose();
    await client.disconnect();
  });

  function thermostat(): FakeService {
    const svc = fakeAccessory.getService(hap.Service.Thermostat);
    if (svc === undefined) {
      throw new Error('Thermostat service was not created');
    }
    return svc;
  }

  it('creates a Thermostat and no HeaterCooler', () => {
    expect(fakeAccessory.getService(hap.Service.Thermostat)).toBeDefined();
    expect(fakeAccessory.getService(hap.Service.HeaterCooler)).toBeUndefined();
  });

  it('offers OFF/COOL/AUTO in the mode dropdown', () => {
    const target = thermostat().getCharacteristic(hap.Characteristic.TargetHeatingCoolingState);
    expect(new Set(target.props.validValues as number[])).toEqual(
      new Set([
        hap.Characteristic.TargetHeatingCoolingState.OFF,
        hap.Characteristic.TargetHeatingCoolingState.COOL,
        hap.Characteristic.TargetHeatingCoolingState.AUTO,
      ]),
    );
  });

  it('seeds TargetTemperature in range before narrowing props (18..32, step 1)', () => {
    const t = thermostat().getCharacteristic(hap.Characteristic.TargetTemperature);
    expect(t.props.minValue).toBe(18);
    expect(t.props.maxValue).toBe(32);
    expect(t.props.minStep).toBe(1);
    expect(t.value as number).toBeGreaterThanOrEqual(18);
  });

  it('OFF powers off; COOL and AUTO power on and set the mode', async () => {
    const target = thermostat().getCharacteristic(hap.Characteristic.TargetHeatingCoolingState);
    await target.onSetHandler!(hap.Characteristic.TargetHeatingCoolingState.COOL);
    const s = await client.getState();
    expect(s.power).toBe(true);
    expect(s.mode).toBe(AcMode.Cool);
    await target.onSetHandler!(hap.Characteristic.TargetHeatingCoolingState.AUTO);
    expect((await client.getState()).mode).toBe(AcMode.Auto);
    await target.onSetHandler!(hap.Characteristic.TargetHeatingCoolingState.OFF);
    expect((await client.getState()).power).toBe(false);
  });

  it('CurrentHeatingCoolingState reads OFF when off and COOL when cooling', async () => {
    const cur = thermostat().getCharacteristic(hap.Characteristic.CurrentHeatingCoolingState);
    expect(cur.onGetHandler!()).toBe(hap.Characteristic.CurrentHeatingCoolingState.OFF);
    await client.setPower(true);
    await client.setMode(AcMode.Cool);
    await client.setTargetTemperature(18); // mock current (26) > setpoint => actively cooling
    expect(cur.onGetHandler!()).toBe(hap.Characteristic.CurrentHeatingCoolingState.COOL);
  });

  it('exposes no fan-speed control on the Thermostat', () => {
    expect(thermostat().chars.has(hap.Characteristic.RotationSpeed)).toBe(false);
  });
});

describe('KlarsteinAccessory thermostat with a heat-capable device', () => {
  it('adds HEAT to the dropdown when supportsHeat', async () => {
    const config = makeConfig({ presentation: 'thermostat', supportsHeat: true });
    const client = new MockDeviceClient(config, makeLogger());
    await client.connect();
    const hap = buildFakeHap();
    const fakeAccessory = new FakeAccessory(config.name);
    fakeAccessory.context.device = config;
    const accessory = new KlarsteinAccessory(hap.platform as never, fakeAccessory as never, client, makeLogger());
    await new Promise((r) => setTimeout(r, 20));
    const target = fakeAccessory
      .getService(hap.Service.Thermostat)!
      .getCharacteristic(hap.Characteristic.TargetHeatingCoolingState);
    expect(target.props.validValues as number[]).toContain(
      hap.Characteristic.TargetHeatingCoolingState.HEAT,
    );
    await accessory.dispose();
    await client.disconnect();
  });
});

describe('KlarsteinAccessory presentation switch prunes stale services', () => {
  let hap: ReturnType<typeof buildFakeHap>;

  beforeEach(() => {
    hap = buildFakeHap();
  });

  async function build(
    fakeAccessory: FakeAccessory,
    over: Partial<ResolvedDeviceConfig>,
  ): Promise<{ accessory: KlarsteinAccessory; client: MockDeviceClient }> {
    const config = makeConfig(over);
    const client = new MockDeviceClient(config, makeLogger());
    await client.connect();
    fakeAccessory.context.device = config;
    const accessory = new KlarsteinAccessory(hap.platform as never, fakeAccessory as never, client, makeLogger());
    await new Promise((r) => setTimeout(r, 20));
    return { accessory, client };
  }

  it('removes the HeaterCooler + every aux tile when switching to thermostat', async () => {
    const fakeAccessory = new FakeAccessory('AC');
    const first = await build(fakeAccessory, {
      presentation: 'heatercooler',
      fanControl: 'switches',
      exposeFanService: true,
      exposeDryModeSwitch: true,
    });
    // sanity: the heatercooler + aux tiles exist before the switch
    expect(fakeAccessory.getService(hap.Service.HeaterCooler)).toBeDefined();
    expect(fakeAccessory.getServiceById(hap.Service.Switch, 'fan-low')).toBeDefined();
    expect(fakeAccessory.getServiceById(hap.Service.Fanv2, 'fan-only')).toBeDefined();
    expect(fakeAccessory.getServiceById(hap.Service.Switch, 'dry-mode')).toBeDefined();
    await first.accessory.dispose();
    await first.client.disconnect();

    const second = await build(fakeAccessory, { presentation: 'thermostat' });
    expect(fakeAccessory.getService(hap.Service.Thermostat)).toBeDefined();
    expect(fakeAccessory.getService(hap.Service.HeaterCooler)).toBeUndefined();
    expect(fakeAccessory.getServiceById(hap.Service.Switch, 'fan-low')).toBeUndefined();
    expect(fakeAccessory.getServiceById(hap.Service.Switch, 'fan-high')).toBeUndefined();
    expect(fakeAccessory.getServiceById(hap.Service.Switch, 'fan-auto')).toBeUndefined();
    expect(fakeAccessory.getServiceById(hap.Service.Fanv2, 'fan-only')).toBeUndefined();
    expect(fakeAccessory.getServiceById(hap.Service.Switch, 'dry-mode')).toBeUndefined();
    await second.accessory.dispose();
    await second.client.disconnect();
  });

  it('removes the Thermostat when switching back to heatercooler', async () => {
    const fakeAccessory = new FakeAccessory('AC');
    const first = await build(fakeAccessory, { presentation: 'thermostat' });
    expect(fakeAccessory.getService(hap.Service.Thermostat)).toBeDefined();
    await first.accessory.dispose();
    await first.client.disconnect();

    const second = await build(fakeAccessory, { presentation: 'heatercooler' });
    expect(fakeAccessory.getService(hap.Service.HeaterCooler)).toBeDefined();
    expect(fakeAccessory.getService(hap.Service.Thermostat)).toBeUndefined();
    await second.accessory.dispose();
    await second.client.disconnect();
  });
});

describe('KlarsteinAccessory thermostat with Dry + Vent tiles', () => {
  let client: MockDeviceClient;
  let accessory: KlarsteinAccessory;
  let fakeAccessory: FakeAccessory;
  let hap: ReturnType<typeof buildFakeHap>;

  beforeEach(async () => {
    const config = makeConfig({
      presentation: 'thermostat',
      exposeFanService: true,
      exposeDryModeSwitch: true,
      fanControl: 'slider',
    });
    client = new MockDeviceClient(config, makeLogger());
    await client.connect();
    hap = buildFakeHap();
    fakeAccessory = new FakeAccessory(config.name);
    fakeAccessory.context.device = config;
    accessory = new KlarsteinAccessory(hap.platform as never, fakeAccessory as never, client, makeLogger());
    await new Promise((r) => setTimeout(r, 20));
  });

  afterEach(async () => {
    await accessory.dispose();
    await client.disconnect();
  });

  function ventFan(): FakeService {
    const s = fakeAccessory.getServiceById(hap.Service.Fanv2, 'fan-only');
    if (s === undefined) {
      throw new Error('Vent fan (fan-only Fanv2) was not created');
    }
    return s;
  }
  function dryTile(): FakeService {
    const s = fakeAccessory.getServiceById(hap.Service.Switch, 'dry-mode');
    if (s === undefined) {
      throw new Error('Dry switch was not created');
    }
    return s;
  }

  it('keeps the Thermostat as primary and adds a Vent fan + Dry switch (and no speed tiles)', () => {
    expect(fakeAccessory.getService(hap.Service.Thermostat)).toBeDefined();
    expect(ventFan()).toBeDefined();
    expect(dryTile()).toBeDefined();
    for (const s of ['fan-low', 'fan-medium', 'fan-high', 'fan-auto']) {
      expect(fakeAccessory.getServiceById(hap.Service.Switch, s)).toBeUndefined();
    }
  });

  it('gives the Vent fan a 0..99 step-33 slider (iOS needs min 0; 0/33/66/99 reachable)', () => {
    const rot = ventFan().getCharacteristic(hap.Characteristic.RotationSpeed);
    expect(rot.props.minValue).toBe(0);
    expect(rot.props.minStep).toBe(33);
    expect(rot.props.maxValue).toBe(99); // 99 = 3*33 from 0, so 0/33/66/99 are all reachable
  });

  it('sets fan speed and mirrors power, but never switches the AC on/off', async () => {
    // power the AC on as the thermostat would — the fan tile must not own power
    await client.setPower(true);
    const active = ventFan().getCharacteristic(hap.Characteristic.Active);
    expect(active.onGetHandler!()).toBe(1); // Active mirrors power

    // the slider sets the fan speed without changing mode (the "jumps to auto" fix)
    const rot = ventFan().getCharacteristic(hap.Characteristic.RotationSpeed);
    await rot.onSetHandler!(99);
    const s = await client.getState();
    expect(s.fanSpeed).toBe(FanSpeed.High);
    expect(s.mode).not.toBe(AcMode.Fan);
    await rot.onSetHandler!(33);
    expect((await client.getState()).fanSpeed).toBe(FanSpeed.Low);

    // toggling the fan tile OFF must NOT power off the AC (power is the thermostat's job)
    await active.onSetHandler!(0);
    expect((await client.getState()).power).toBe(true);
    // and toggling it ON while the AC is off must NOT power it on either
    await client.setPower(false);
    await active.onSetHandler!(1);
    expect((await client.getState()).power).toBe(false);
  });

  it('turning Dry on sets dry mode', async () => {
    const on = dryTile().getCharacteristic(hap.Characteristic.On);
    await on.onSetHandler!(true);
    const s = await client.getState();
    expect(s.power).toBe(true);
    expect(s.mode).toBe(AcMode.Dry);
  });
});
