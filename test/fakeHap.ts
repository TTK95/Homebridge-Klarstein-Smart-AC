/**
 * A minimal fake of the HAP Service/Characteristic surface the accessory uses, so the
 * accessory's HomeKit handlers can be exercised in a unit test without a running Homebridge.
 */
import { makeLogger } from './helpers';

export class FakeCharacteristic {
  onGetHandler: (() => unknown) | undefined;
  onSetHandler: ((value: unknown) => unknown) | undefined;
  props: Record<string, unknown> = {};
  value: unknown;

  constructor(public readonly key: unknown) {}

  onGet(handler: () => unknown): this {
    this.onGetHandler = handler;
    return this;
  }

  onSet(handler: (value: unknown) => unknown): this {
    this.onSetHandler = handler;
    return this;
  }

  setProps(props: Record<string, unknown>): this {
    Object.assign(this.props, props);
    return this;
  }

  updateValue(value: unknown): this {
    this.value = value;
    return this;
  }
}

export class FakeService {
  readonly chars = new Map<unknown, FakeCharacteristic>();

  constructor(
    public readonly type: unknown,
    public readonly displayName?: string,
    public readonly subtype?: string,
  ) {}

  getCharacteristic(key: unknown): FakeCharacteristic {
    let char = this.chars.get(key);
    if (char === undefined) {
      char = new FakeCharacteristic(key);
      this.chars.set(key, char);
    }
    return char;
  }

  testCharacteristic(key: unknown): boolean {
    return this.chars.has(key);
  }

  removeCharacteristic(char: FakeCharacteristic): void {
    this.chars.delete(char.key);
  }

  setCharacteristic(key: unknown, value: unknown): this {
    this.getCharacteristic(key).value = value;
    return this;
  }

  updateCharacteristic(key: unknown, value: unknown): this {
    this.getCharacteristic(key).value = value;
    return this;
  }
}

export class FakeAccessory {
  services: FakeService[] = [];
  context: Record<string, unknown> = {};
  UUID = 'test-uuid';
  displayName = 'test';

  constructor(public name?: string) {}

  getService(type: unknown): FakeService | undefined {
    return this.services.find((s) => s.type === type && s.subtype === undefined);
  }

  getServiceById(type: unknown, subtype: string): FakeService | undefined {
    return this.services.find((s) => s.type === type && s.subtype === subtype);
  }

  addService(type: unknown, name?: string, subtype?: string): FakeService {
    const service = new FakeService(type, name, subtype);
    this.services.push(service);
    return service;
  }

  removeService(service: FakeService): void {
    this.services = this.services.filter((s) => s !== service);
  }
}

class FakeHapStatusError extends Error {
  constructor(public readonly hapStatus: number) {
    super(`HapStatusError ${hapStatus}`);
  }
}

/** Build the service/characteristic tokens (objects carrying the HAP enum values). */
export function buildFakeHap() {
  const Service = {
    AccessoryInformation: { id: 'AccessoryInformation' },
    HeaterCooler: { id: 'HeaterCooler' },
    Thermostat: { id: 'Thermostat' },
    Fanv2: { id: 'Fanv2' },
    Switch: { id: 'Switch' },
  };

  const Characteristic = {
    Active: { INACTIVE: 0, ACTIVE: 1 },
    CurrentHeaterCoolerState: { INACTIVE: 0, IDLE: 1, HEATING: 2, COOLING: 3 },
    TargetHeaterCoolerState: { AUTO: 0, HEAT: 1, COOL: 2 },
    CurrentTemperature: { id: 'CurrentTemperature' },
    CoolingThresholdTemperature: { id: 'CoolingThresholdTemperature' },
    RotationSpeed: { id: 'RotationSpeed' },
    SwingMode: { SWING_DISABLED: 0, SWING_ENABLED: 1 },
    CurrentHeatingCoolingState: { OFF: 0, HEAT: 1, COOL: 2 },
    TargetHeatingCoolingState: { OFF: 0, HEAT: 1, COOL: 2, AUTO: 3 },
    TargetTemperature: { id: 'TargetTemperature' },
    TemperatureDisplayUnits: { CELSIUS: 0, FAHRENHEIT: 1 },
    Name: { id: 'Name' },
    Manufacturer: { id: 'Manufacturer' },
    Model: { id: 'Model' },
    SerialNumber: { id: 'SerialNumber' },
    On: { id: 'On' },
  };

  const platform = {
    Service,
    Characteristic,
    log: makeLogger(),
    api: {
      hap: {
        HapStatusError: FakeHapStatusError,
        HAPStatus: { SERVICE_COMMUNICATION_FAILURE: -70402 },
      },
    },
  };

  return { Service, Characteristic, platform };
}
