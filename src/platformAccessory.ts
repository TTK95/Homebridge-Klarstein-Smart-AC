/**
 * The HomeKit accessory: a HeaterCooler service (primary), plus optional Fanv2 (fan-only) and
 * a Switch (dry mode). All getters are non-blocking — they return the last polled snapshot and
 * throw a HapStatusError when the device is unreachable; background polling/push updates HomeKit
 * via updateCharacteristic.
 */
import type {
  CharacteristicValue,
  PlatformAccessory,
  Service,
} from 'homebridge';
import type { KlarsteinPlatform } from './platform';
import type { DeviceClient } from './clients/DeviceClient';
import type { PluginLogger } from './logger';
import {
  AcMode,
  AcState,
  FanSpeed,
  ResolvedDeviceConfig,
  SETTABLE_FAN_SPEEDS,
  defaultAcState,
} from './models/KlarsteinAcTypes';
import * as HK from './models/HomeKitMapping';
import { DatapointDiscovery } from './discovery/DatapointDiscovery';
import { DEFAULTS } from './settings';

const FAN_SUBTYPE = 'fan-only';
const DRY_SUBTYPE = 'dry-mode';
const DISCOVERY_DELAY_MS = 4000;
const FIRST_POLL_DELAY_MS = 2000;

/** Stable HomeKit subtypes + labels for the optional named fan-speed Switch tiles. */
const FAN_SPEED_SUBTYPE: Record<FanSpeed, string> = {
  [FanSpeed.Low]: 'fan-low',
  [FanSpeed.Medium]: 'fan-medium',
  [FanSpeed.High]: 'fan-high',
  [FanSpeed.Auto]: 'fan-auto',
};
const FAN_SPEED_LABEL: Record<FanSpeed, string> = {
  [FanSpeed.Low]: 'Low',
  [FanSpeed.Medium]: 'Medium',
  [FanSpeed.High]: 'High',
  [FanSpeed.Auto]: 'Auto',
};
/** Every speed that can have a tile (settable speeds + Auto), for create/prune iteration. */
const ALL_TILE_SPEEDS: FanSpeed[] = [...SETTABLE_FAN_SPEEDS, FanSpeed.Auto];

export class KlarsteinAccessory {
  private readonly device: ResolvedDeviceConfig;
  private readonly isThermostat: boolean;
  private readonly primaryService: Service;
  private fanService: Service | undefined;
  private drySwitch: Service | undefined;
  private readonly fanSpeedSwitches = new Map<FanSpeed, Service>();
  private state: AcState;
  private pollTimer: NodeJS.Timeout | undefined;
  private readonly validTargetStates: number[];
  private readonly validThermostatStates: number[];

  constructor(
    private readonly platform: KlarsteinPlatform,
    private readonly accessory: PlatformAccessory,
    private readonly client: DeviceClient,
    private readonly log: PluginLogger,
  ) {
    this.device = accessory.context.device as ResolvedDeviceConfig;
    this.isThermostat = this.device.presentation === 'thermostat';
    this.state = defaultAcState(Math.round((this.device.minTempC + this.device.maxTempC) / 2));

    // COOL is always offered; AUTO and HEAT only when the device's mode map declares them.
    this.validTargetStates = [HK.HAP.TargetState.COOL];
    if (this.device.supportsAuto) {
      this.validTargetStates.push(HK.HAP.TargetState.AUTO);
    }
    if (this.device.supportsHeat) {
      this.validTargetStates.push(HK.HAP.TargetState.HEAT);
    }

    // Thermostat mode dropdown: OFF is always present (it is the only power-off control, and a
    // dropdown needs ≥2 entries); COOL always; AUTO/HEAT only when the mode map declares them.
    this.validThermostatStates = [HK.HAP_THERMO.TargetState.OFF, HK.HAP_THERMO.TargetState.COOL];
    if (this.device.supportsAuto) {
      this.validThermostatStates.push(HK.HAP_THERMO.TargetState.AUTO);
    }
    if (this.device.supportsHeat) {
      this.validThermostatStates.push(HK.HAP_THERMO.TargetState.HEAT);
    }

    this.assertHapConstants();
    this.setupInformation();
    // Build the primary tile for the chosen presentation, dropping the other one if it was left on a
    // restored accessory. Auxiliary tiles (Vent fan, Dry switch) are then created/pruned for BOTH
    // presentations by their expose flags — in thermostat mode they are how Dry/Vent stay reachable,
    // since the mode dropdown is hard-locked by HomeKit to Off/Heat/Cool/Auto.
    if (this.isThermostat) {
      const staleHc = this.accessory.getService(this.platform.Service.HeaterCooler);
      if (staleHc) {
        this.accessory.removeService(staleHc);
      }
      this.primaryService = this.setupThermostat();
    } else {
      const staleThermo = this.accessory.getService(this.platform.Service.Thermostat);
      if (staleThermo) {
        this.accessory.removeService(staleThermo);
      }
      this.primaryService = this.setupHeaterCooler();
    }
    this.setupAuxiliaryServices();

    this.client.onUpdate((s) => this.onState(s));
    void this.start();
  }

  // ---- setup --------------------------------------------------------------

  private setupInformation(): void {
    const { Characteristic, Service } = this.platform;
    const info =
      this.accessory.getService(Service.AccessoryInformation) ??
      this.accessory.addService(Service.AccessoryInformation);
    info
      .setCharacteristic(Characteristic.Manufacturer, DEFAULTS.MANUFACTURER)
      .setCharacteristic(Characteristic.Model, this.device.model)
      .setCharacteristic(Characteristic.SerialNumber, this.device.id)
      .setCharacteristic(Characteristic.Name, this.device.name);
  }

  private setupHeaterCooler(): Service {
    const { Characteristic, Service } = this.platform;
    const svc =
      this.accessory.getService(Service.HeaterCooler) ??
      this.accessory.addService(Service.HeaterCooler, this.device.name);

    svc.setCharacteristic(Characteristic.Name, this.device.name);

    svc
      .getCharacteristic(Characteristic.Active)
      .onGet(() => this.read(() => (this.state.power ? HK.HAP.Active.ACTIVE : HK.HAP.Active.INACTIVE)))
      .onSet((value) => this.setActive(value));

    svc
      .getCharacteristic(Characteristic.CurrentHeaterCoolerState)
      .onGet(() => this.read(() => HK.deriveCurrentState(this.state)));

    // Seed a valid in-range value BEFORE narrowing props, so the stale HAP default
    // (AUTO=0) does not trip an "illegal value" warning when validValues excludes it.
    svc
      .getCharacteristic(Characteristic.TargetHeaterCoolerState)
      .updateValue(this.targetStateValue())
      .setProps({
        minValue: Math.min(...this.validTargetStates),
        maxValue: Math.max(...this.validTargetStates),
        validValues: this.validTargetStates,
      })
      .onGet(() => this.read(() => this.targetStateValue()))
      .onSet((value) => this.setTargetState(value));

    svc
      .getCharacteristic(Characteristic.CurrentTemperature)
      .onGet(() => this.read(() => this.state.currentTempC ?? this.state.targetTempC));

    // Seed an in-range value before narrowing the range (HAP default is 10 °C, below minTempC).
    svc
      .getCharacteristic(Characteristic.CoolingThresholdTemperature)
      .updateValue(this.clampedSetpoint())
      .setProps({
        minValue: this.device.minTempC,
        maxValue: this.device.maxTempC,
        minStep: DEFAULTS.TEMP_STEP_C,
      })
      .onGet(() => this.read(() => this.clampedSetpoint()))
      .onSet((value) => this.setSetpoint(value));

    // Only wire a heating threshold for genuinely heat-capable devices (the mode map declares heat).
    // It mirrors the single device setpoint, so HEAT mode is fully controllable instead of contradictory.
    if (this.device.supportsHeat) {
      svc
        .getCharacteristic(Characteristic.HeatingThresholdTemperature)
        .updateValue(this.clampedSetpoint())
        .setProps({
          minValue: this.device.minTempC,
          maxValue: this.device.maxTempC,
          minStep: DEFAULTS.TEMP_STEP_C,
        })
        .onGet(() => this.read(() => this.clampedSetpoint()))
        .onSet((value) => this.setSetpoint(value));
    }

    // The fan-speed slider is present unless the user opted for named switch tiles only.
    if (this.device.fanControl !== 'switches') {
      svc
        .getCharacteristic(Characteristic.RotationSpeed)
        .setProps({ minValue: 0, maxValue: 100, minStep: HK.FAN_STEP })
        .onGet(() => this.read(() => this.rotationForState()))
        .onSet((value) => this.setRotationSpeed(value));
    } else if (svc.testCharacteristic(Characteristic.RotationSpeed)) {
      // Switched to tiles-only on a restored accessory: drop the now-stale slider.
      svc.removeCharacteristic(svc.getCharacteristic(Characteristic.RotationSpeed));
    }

    if (this.device.supportsSwing) {
      svc
        .getCharacteristic(Characteristic.SwingMode)
        .onGet(() => this.read(() => (this.state.swing ? HK.HAP.Swing.ENABLED : HK.HAP.Swing.DISABLED)))
        .onSet((value) => this.setSwing(value));
    }

    return svc;
  }

  /**
   * The Thermostat presentation: one tile rendering a circular temperature dial (TargetTemperature)
   * + a mode dropdown (TargetHeatingCoolingState: Off / Cool [/ Auto / Heat]). No fan or swing —
   * a Thermostat has no such characteristics. Power is the OFF entry in the dropdown (no Active char).
   */
  private setupThermostat(): Service {
    const { Characteristic, Service } = this.platform;
    const svc =
      this.accessory.getService(Service.Thermostat) ??
      this.accessory.addService(Service.Thermostat, this.device.name);

    svc.setCharacteristic(Characteristic.Name, this.device.name);

    svc
      .getCharacteristic(Characteristic.CurrentTemperature)
      .onGet(() => this.read(() => this.state.currentTempC ?? this.state.targetTempC));

    // Seed an in-range value before narrowing the range (HAP default is 10 °C, below minTempC).
    svc
      .getCharacteristic(Characteristic.TargetTemperature)
      .updateValue(this.clampedSetpoint())
      .setProps({
        minValue: this.device.minTempC,
        maxValue: this.device.maxTempC,
        minStep: DEFAULTS.TEMP_STEP_C,
      })
      .onGet(() => this.read(() => this.clampedSetpoint()))
      .onSet((value) => this.setSetpoint(value));

    // CurrentHeatingCoolingState (read-only) can only report OFF/COOL (+HEAT for heat-capable units).
    const validCurrent: number[] = [HK.HAP_THERMO.CurrentState.OFF, HK.HAP_THERMO.CurrentState.COOL];
    if (this.device.supportsHeat) {
      validCurrent.push(HK.HAP_THERMO.CurrentState.HEAT);
    }
    svc
      .getCharacteristic(Characteristic.CurrentHeatingCoolingState)
      .setProps({
        minValue: Math.min(...validCurrent),
        maxValue: Math.max(...validCurrent),
        validValues: validCurrent,
      })
      .onGet(() => this.read(() => HK.deriveThermostatCurrent(this.state)));

    // Seed a valid in-range value BEFORE narrowing props (mirrors the HeaterCooler TargetState seed).
    svc
      .getCharacteristic(Characteristic.TargetHeatingCoolingState)
      .updateValue(this.thermostatTargetValue())
      .setProps({
        minValue: Math.min(...this.validThermostatStates),
        maxValue: Math.max(...this.validThermostatStates),
        validValues: this.validThermostatStates,
      })
      .onGet(() => this.read(() => this.thermostatTargetValue()))
      .onSet((value) => this.setThermostatTarget(value));

    svc.getCharacteristic(Characteristic.TemperatureDisplayUnits).updateValue(HK.HAP_THERMO.Units.CELSIUS);

    return svc;
  }

  /** TargetHeatingCoolingState for the current snapshot, guarded to the offered values. */
  private thermostatTargetValue(): number {
    const value = HK.modeToThermostatTarget(this.state.mode, this.state.power);
    if (this.validThermostatStates.includes(value)) {
      return value;
    }
    return this.state.power ? HK.HAP_THERMO.TargetState.COOL : HK.HAP_THERMO.TargetState.OFF;
  }

  /**
   * The mode dropdown changed. OFF powers the unit off (without touching the mode, so the last mode
   * is preserved for the next power-on); any other value powers on (if needed) and sets that mode.
   */
  private setThermostatTarget(value: CharacteristicValue): Promise<void> {
    if (value === HK.HAP_THERMO.TargetState.OFF) {
      return this.write(() => this.client.setPower(false));
    }
    return this.write(async () => {
      if (!this.state.power) {
        await this.client.setPower(true);
      }
      await this.client.setMode(HK.thermostatTargetToMode(value as number));
    });
  }

  private setupAuxiliaryServices(): void {
    const { Service } = this.platform;
    const hasFanMode = typeof this.device.modeMap.fan === 'string' && this.device.modeMap.fan !== '';
    const hasDryMode = typeof this.device.modeMap.dry === 'string' && this.device.modeMap.dry !== '';

    if (this.device.exposeFanService && !hasFanMode) {
      this.log.warn('exposeFanService is on but no "fan" mode is mapped (modeMap.fan); the Fan service was not created.');
    }
    if (this.device.exposeDryModeSwitch && !hasDryMode) {
      this.log.warn('exposeDryModeSwitch is on but no "dry" mode is mapped (modeMap.dry); the Dry switch was not created.');
    }

    // Fanv2 (fan-only) ----------------------------------------------------
    const wantFan = this.device.exposeFanService && hasFanMode;
    const existingFan = this.accessory.getServiceById(Service.Fanv2, FAN_SUBTYPE);
    if (wantFan) {
      this.fanService =
        existingFan ?? this.accessory.addService(Service.Fanv2, `${this.device.name} Fan`, FAN_SUBTYPE);
      this.wireFanService(this.fanService);
    } else if (existingFan) {
      this.accessory.removeService(existingFan);
    }

    // Dry-mode switch -----------------------------------------------------
    const wantDry = this.device.exposeDryModeSwitch && hasDryMode;
    const existingDry = this.accessory.getServiceById(Service.Switch, DRY_SUBTYPE);
    if (wantDry) {
      this.drySwitch =
        existingDry ?? this.accessory.addService(Service.Switch, `${this.device.name} Dry`, DRY_SUBTYPE);
      this.wireDrySwitch(this.drySwitch);
    } else if (existingDry) {
      this.accessory.removeService(existingDry);
    }

    // Named fan-speed Switch tiles (Low/Medium/High [+ Auto]) --------------
    // Never in thermostat mode — the Vent fan tile carries its own 3-stop speed slider, so the named
    // per-speed tiles (the clutter the user rejected) are heatercooler-only.
    const wantSpeedSwitches = !this.isThermostat && this.device.fanControl !== 'slider';
    for (const speed of ALL_TILE_SPEEDS) {
      const subtype = FAN_SPEED_SUBTYPE[speed];
      const existing = this.accessory.getServiceById(Service.Switch, subtype);
      // Auto only when the device actually advertises an auto fan.
      const want = wantSpeedSwitches && (speed !== FanSpeed.Auto || this.device.supportsAutoFan);
      if (want) {
        const tile =
          existing ?? this.accessory.addService(Service.Switch, `${this.device.name} ${FAN_SPEED_LABEL[speed]}`, subtype);
        this.wireFanSpeedSwitch(tile, speed);
        this.fanSpeedSwitches.set(speed, tile);
      } else if (existing) {
        this.accessory.removeService(existing);
      }
    }
  }

  private wireFanService(svc: Service): void {
    const { Characteristic } = this.platform;
    svc.setCharacteristic(Characteristic.Name, `${this.device.name} Fan`);
    // The fan tile is a SPEED control. Its Active MIRRORS the AC power (so it shows "on" at the real
    // speed whenever the AC runs, e.g. while cooling), but toggling it does NOT switch the AC on/off —
    // power belongs to the thermostat. Changing speed never changes the mode.
    svc
      .getCharacteristic(Characteristic.Active)
      .onGet(() => this.read(() => (this.state.power ? 1 : 0)))
      .onSet(() => this.ignoreFanPower());
    // Fan-speed slider. iOS only renders a Fanv2 RotationSpeed correctly when minValue is 0 — a
    // non-zero min makes the top stop unreachable and mis-fills the bar. So use 0..99 step 33, giving
    // stops 0/33/66/99 with a natural fill (Low≈1/3, Med≈2/3, High=full). The getter rests on 33/66/99
    // (never 0); a dragged 0 maps to Low. Seed an in-range value before setProps to avoid a warning.
    svc
      .getCharacteristic(Characteristic.RotationSpeed)
      .updateValue(this.rotationForState())
      .setProps({ minValue: 0, maxValue: HK.FAN_PERCENT.HIGH, minStep: HK.FAN_STEP })
      .onGet(() => this.read(() => this.rotationForState()))
      .onSet((value) => this.setRotationSpeed(value));
  }

  private wireFanSpeedSwitch(svc: Service, speed: FanSpeed): void {
    const { Characteristic } = this.platform;
    const label = `${this.device.name} ${FAN_SPEED_LABEL[speed]}`;
    svc.setCharacteristic(Characteristic.Name, label);
    svc
      .getCharacteristic(Characteristic.On)
      .onGet(() => this.read(() => this.isActiveSpeed(speed)))
      .onSet((value) => this.setFanSpeedSwitch(speed, value === true));
  }

  private wireDrySwitch(svc: Service): void {
    const { Characteristic } = this.platform;
    svc.setCharacteristic(Characteristic.Name, `${this.device.name} Dry`);
    svc
      .getCharacteristic(Characteristic.On)
      .onGet(() => this.read(() => this.state.power && this.state.mode === AcMode.Dry))
      .onSet((value) => this.setDryMode(value === true));
  }

  // ---- read/write helpers -------------------------------------------------

  /** Synchronous cache-first read; throws "No Response" when the device is unreachable. */
  private read<T extends CharacteristicValue>(getter: () => T): T {
    if (!this.client.isReachable()) {
      throw new this.platform.api.hap.HapStatusError(
        this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
      );
    }
    return getter();
  }

  /** Run a device write; on failure surface a HapStatusError to HomeKit. */
  private async write(action: () => Promise<void>): Promise<void> {
    try {
      await action();
      this.pushUpdates();
    } catch (error) {
      this.log.warn(`Command failed: ${error instanceof Error ? error.message : String(error)}`);
      throw new this.platform.api.hap.HapStatusError(
        this.platform.api.hap.HAPStatus.SERVICE_COMMUNICATION_FAILURE,
      );
    }
  }

  private targetStateValue(): number {
    const value = HK.modeToTargetState(this.state.mode);
    return this.validTargetStates.includes(value) ? value : HK.HAP.TargetState.COOL;
  }

  private clampedSetpoint(): number {
    return HK.clampTemp(this.state.targetTempC, this.device.minTempC, this.device.maxTempC);
  }

  /**
   * RotationSpeed for the fan slider (HeaterCooler and Fanv2). Always the mapped speed
   * (33/66/99) — never 0. Off is expressed by the Active characteristic, not by speed 0, so the
   * slider does not snap to 0 when the unit is off or while a speed is being changed.
   */
  private rotationForState(): number {
    return HK.fanSpeedToRotation(this.state.fanSpeed);
  }

  /** A speed tile reads On only when the unit is powered, running a fan-bearing mode, and at this speed. */
  private isActiveSpeed(speed: FanSpeed): boolean {
    return this.state.power && this.state.fanSpeed === speed && this.state.mode !== AcMode.Dry;
  }

  // ---- HomeKit setters ----------------------------------------------------
  //
  // Setters do NOT optimistically mutate this.state; the client emits the resulting snapshot on
  // success (-> onState), so a command the device rejected/ignored (e.g. an unmapped fan speed)
  // leaves HomeKit showing the truthful prior value rather than a value the device never accepted.

  private setActive(value: CharacteristicValue): Promise<void> {
    return this.write(() => this.client.setPower(value === HK.HAP.Active.ACTIVE));
  }

  private setTargetState(value: CharacteristicValue): Promise<void> {
    return this.write(() => this.client.setMode(HK.targetStateToMode(value as number)));
  }

  private setSetpoint(value: CharacteristicValue): Promise<void> {
    const tempC = HK.clampTemp(value as number, this.device.minTempC, this.device.maxTempC);
    return this.write(() => this.client.setTargetTemperature(tempC));
  }

  private setRotationSpeed(value: CharacteristicValue): Promise<void> {
    return this.write(() => this.client.setFanSpeed(HK.rotationToFanSpeed(value as number)));
  }

  /**
   * The fan tile must NOT switch the AC on/off — power is controlled only by the thermostat. So an
   * Active toggle on the fan is ignored: re-assert the true state and make no device call. (The fan's
   * Active still reflects power via its getter, so it shows the correct on/off indicator.)
   */
  private ignoreFanPower(): Promise<void> {
    this.pushUpdates();
    return Promise.resolve();
  }

  /**
   * A named speed tile was toggled. Turning one ON selects that speed (powering on if needed);
   * the device's echoed state then turns the other tiles off (radio-button behaviour). An explicit
   * OFF is ignored — you change speed by turning a different tile ON — and we re-assert the truth.
   */
  private setFanSpeedSwitch(speed: FanSpeed, on: boolean): Promise<void> {
    if (!on) {
      this.pushUpdates();
      return Promise.resolve();
    }
    return this.write(async () => {
      if (!this.state.power) {
        await this.client.setPower(true);
      }
      await this.client.setFanSpeed(speed);
    });
  }

  private setSwing(value: CharacteristicValue): Promise<void> {
    return this.write(() => this.client.setSwing(value === HK.HAP.Swing.ENABLED));
  }

  private setDryMode(on: boolean): Promise<void> {
    return this.write(async () => {
      if (on) {
        await this.client.setPower(true);
        await this.client.setMode(AcMode.Dry);
      } else if (this.state.mode === AcMode.Dry) {
        await this.client.setMode(AcMode.Cool);
      }
    });
  }

  // ---- state propagation --------------------------------------------------

  private onState(state: AcState): void {
    this.state = state;
    this.pushUpdates();
  }

  /** Push the current snapshot to all characteristics (called from poll/push and after writes). */
  private pushUpdates(): void {
    if (this.isThermostat) {
      this.pushThermostatUpdates();
      return;
    }
    const { Characteristic } = this.platform;
    const svc = this.primaryService;
    const hasSlider = this.device.fanControl !== 'switches';

    svc.updateCharacteristic(Characteristic.Active, this.state.power ? HK.HAP.Active.ACTIVE : HK.HAP.Active.INACTIVE);
    svc.updateCharacteristic(Characteristic.CurrentHeaterCoolerState, HK.deriveCurrentState(this.state));
    svc.updateCharacteristic(Characteristic.TargetHeaterCoolerState, this.targetStateValue());
    if (this.state.currentTempC !== null) {
      svc.updateCharacteristic(Characteristic.CurrentTemperature, this.state.currentTempC);
    }
    svc.updateCharacteristic(Characteristic.CoolingThresholdTemperature, this.clampedSetpoint());
    if (this.device.supportsHeat) {
      svc.updateCharacteristic(Characteristic.HeatingThresholdTemperature, this.clampedSetpoint());
    }
    if (hasSlider) {
      svc.updateCharacteristic(Characteristic.RotationSpeed, this.rotationForState());
    }
    if (this.device.supportsSwing) {
      svc.updateCharacteristic(Characteristic.SwingMode, this.state.swing ? HK.HAP.Swing.ENABLED : HK.HAP.Swing.DISABLED);
    }

    this.pushAuxUpdates();
  }

  /** Push state to the auxiliary tiles (fan, Dry switch, named speed switches) — shared by both presentations. */
  private pushAuxUpdates(): void {
    const { Characteristic } = this.platform;
    if (this.fanService) {
      // The fan tile mirrors power and always shows the current speed (it is the air-flow control).
      this.fanService.updateCharacteristic(Characteristic.Active, this.state.power ? 1 : 0);
      this.fanService.updateCharacteristic(Characteristic.RotationSpeed, this.rotationForState());
    }
    if (this.drySwitch) {
      this.drySwitch.updateCharacteristic(Characteristic.On, this.state.power && this.state.mode === AcMode.Dry);
    }
    for (const [speed, tile] of this.fanSpeedSwitches) {
      tile.updateCharacteristic(Characteristic.On, this.isActiveSpeed(speed));
    }
  }

  /** Push the current snapshot to the Thermostat characteristics (thermostat presentation). */
  private pushThermostatUpdates(): void {
    const { Characteristic } = this.platform;
    const svc = this.primaryService;
    svc.updateCharacteristic(Characteristic.CurrentHeatingCoolingState, HK.deriveThermostatCurrent(this.state));
    svc.updateCharacteristic(Characteristic.TargetHeatingCoolingState, this.thermostatTargetValue());
    svc.updateCharacteristic(Characteristic.TargetTemperature, this.clampedSetpoint());
    if (this.state.currentTempC !== null) {
      svc.updateCharacteristic(Characteristic.CurrentTemperature, this.state.currentTempC);
    }
    this.pushAuxUpdates();
  }

  // ---- lifecycle ----------------------------------------------------------

  private async start(): Promise<void> {
    try {
      this.state = await this.client.getState();
    } catch {
      // keep the seeded default
    }

    this.client.connect().catch((error) => {
      this.log.warn(`Initial connect failed: ${error instanceof Error ? error.message : String(error)}`);
    });

    if (this.device.discovery) {
      const timer = setTimeout(() => {
        void new DatapointDiscovery(this.log, this.device).run(this.client);
      }, DISCOVERY_DELAY_MS);
      timer.unref();
    }

    this.startPolling();
  }

  private startPolling(): void {
    let polling = false;
    const tick = async (): Promise<void> => {
      if (polling) {
        return; // skip if the previous refresh is still in flight (slow/flaky device)
      }
      polling = true;
      try {
        const snapshot = await this.client.refresh();
        this.onState(snapshot);
      } catch (error) {
        this.log.debug(`Poll failed: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        polling = false;
      }
    };

    const first = setTimeout(() => void tick(), FIRST_POLL_DELAY_MS);
    first.unref();

    this.pollTimer = setInterval(() => void tick(), this.device.pollIntervalMs);
    this.pollTimer.unref();
  }

  /** Stop timers and disconnect (called on Homebridge shutdown). */
  async dispose(): Promise<void> {
    if (this.pollTimer !== undefined) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    await this.client.disconnect().catch(() => undefined);
  }

  /** Defensive: verify the documented HAP constants still match the live characteristic values. */
  private assertHapConstants(): void {
    const C = this.platform.Characteristic;
    const checks: Array<[string, number, number]> = [
      ['Active.ACTIVE', HK.HAP.Active.ACTIVE, C.Active.ACTIVE],
      ['TargetState.COOL', HK.HAP.TargetState.COOL, C.TargetHeaterCoolerState.COOL],
      ['TargetState.AUTO', HK.HAP.TargetState.AUTO, C.TargetHeaterCoolerState.AUTO],
      ['TargetState.HEAT', HK.HAP.TargetState.HEAT, C.TargetHeaterCoolerState.HEAT],
      ['CurrentState.INACTIVE', HK.HAP.CurrentState.INACTIVE, C.CurrentHeaterCoolerState.INACTIVE],
      ['CurrentState.IDLE', HK.HAP.CurrentState.IDLE, C.CurrentHeaterCoolerState.IDLE],
      ['CurrentState.HEATING', HK.HAP.CurrentState.HEATING, C.CurrentHeaterCoolerState.HEATING],
      ['CurrentState.COOLING', HK.HAP.CurrentState.COOLING, C.CurrentHeaterCoolerState.COOLING],
      ['Swing.ENABLED', HK.HAP.Swing.ENABLED, C.SwingMode.SWING_ENABLED],
      ['ThermoTarget.OFF', HK.HAP_THERMO.TargetState.OFF, C.TargetHeatingCoolingState.OFF],
      ['ThermoTarget.HEAT', HK.HAP_THERMO.TargetState.HEAT, C.TargetHeatingCoolingState.HEAT],
      ['ThermoTarget.COOL', HK.HAP_THERMO.TargetState.COOL, C.TargetHeatingCoolingState.COOL],
      ['ThermoTarget.AUTO', HK.HAP_THERMO.TargetState.AUTO, C.TargetHeatingCoolingState.AUTO],
      ['ThermoCurrent.OFF', HK.HAP_THERMO.CurrentState.OFF, C.CurrentHeatingCoolingState.OFF],
      ['ThermoCurrent.HEAT', HK.HAP_THERMO.CurrentState.HEAT, C.CurrentHeatingCoolingState.HEAT],
      ['ThermoCurrent.COOL', HK.HAP_THERMO.CurrentState.COOL, C.CurrentHeatingCoolingState.COOL],
      ['Units.CELSIUS', HK.HAP_THERMO.Units.CELSIUS, C.TemperatureDisplayUnits.CELSIUS],
    ];
    for (const [name, mine, live] of checks) {
      if (mine !== live) {
        this.platform.log.warn(`HAP constant mismatch for ${name}: plugin=${mine} live=${live}. Please report this.`);
      }
    }
  }
}
