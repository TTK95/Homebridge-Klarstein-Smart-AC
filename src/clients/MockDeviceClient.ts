/**
 * In-memory device simulation. Powers the MVP, the unit tests, and the discovery demo —
 * no hardware required. The current temperature drifts toward the setpoint while cooling
 * and toward an ambient baseline when off.
 */
import type { DeviceClient, StateUpdateListener } from './DeviceClient';
import type { PluginLogger } from '../logger';
import {
  AcMode,
  AcState,
  FanSpeed,
  Protocol,
  RawDatapoint,
  ResolvedDeviceConfig,
  defaultAcState,
} from '../models/KlarsteinAcTypes';
import { DatapointMapper, Dps } from '../discovery/DatapointMapper';

const AMBIENT_C = 26;
const TICK_MS = 3000;
const COOL_STEP = 0.5;
const DRIFT_STEP = 0.2;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export class MockDeviceClient implements DeviceClient {
  readonly protocol = Protocol.Mock;

  private state: AcState;
  private readonly listeners: StateUpdateListener[] = [];
  private timer: NodeJS.Timeout | undefined;
  private readonly mapper: DatapointMapper;

  constructor(
    private readonly config: ResolvedDeviceConfig,
    private readonly log: PluginLogger,
  ) {
    const mid = Math.round((config.minTempC + config.maxTempC) / 2);
    this.state = { ...defaultAcState(mid), currentTempC: AMBIENT_C };
    this.mapper = new DatapointMapper(config);
  }

  async connect(): Promise<void> {
    this.state.reachable = true;
    if (this.timer === undefined) {
      this.timer = setInterval(() => this.simulateTick(), TICK_MS);
      this.timer.unref();
    }
    this.log.info('Mock device connected — simulating an AC, no hardware involved.');
    this.emit();
  }

  async disconnect(): Promise<void> {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.state.reachable = false;
  }

  isReachable(): boolean {
    return this.state.reachable;
  }

  async getState(): Promise<AcState> {
    return { ...this.state };
  }

  async refresh(): Promise<AcState> {
    return { ...this.state };
  }

  async setPower(on: boolean): Promise<void> {
    this.state.power = on;
    this.log.debug(`setPower(${on})`);
    this.emit();
  }

  async setTargetTemperature(tempC: number): Promise<void> {
    this.state.targetTempC = tempC;
    this.log.debug(`setTargetTemperature(${tempC})`);
    this.emit();
  }

  async setMode(mode: AcMode): Promise<void> {
    this.state.mode = mode;
    this.log.debug(`setMode(${mode})`);
    this.emit();
  }

  async setFanSpeed(speed: FanSpeed): Promise<void> {
    this.state.fanSpeed = speed;
    this.log.debug(`setFanSpeed(${speed})`);
    this.emit();
  }

  async setSwing(on: boolean): Promise<void> {
    this.state.swing = on;
    this.log.debug(`setSwing(${on})`);
    this.emit();
  }

  onUpdate(listener: StateUpdateListener): void {
    this.listeners.push(listener);
  }

  async discoverDatapoints(): Promise<RawDatapoint[]> {
    // Synthesise a representative dps map from the configured ids + current state, reusing the
    // mapper's command builders so the demo reflects the active DP/mode/fan configuration.
    const dps: Dps = {};
    Object.assign(dps, this.mapper.powerCommand(this.state.power));
    Object.assign(dps, this.mapper.temperatureCommand(this.state.targetTempC));
    const modeCmd = this.mapper.modeCommand(this.state.mode);
    if (modeCmd) {
      Object.assign(dps, modeCmd);
    }
    const fanCmd = this.mapper.fanCommand(this.state.fanSpeed);
    if (fanCmd) {
      Object.assign(dps, fanCmd);
    }
    const swingCmd = this.mapper.swingCommand(this.state.swing);
    if (swingCmd) {
      Object.assign(dps, swingCmd);
    }
    dps[String(this.config.dataPoints.tempCurrent)] = Math.round(
      (this.state.currentTempC ?? AMBIENT_C) * this.config.tempScale,
    );
    return this.mapper.describeDatapoints(dps);
  }

  /** Advance the temperature simulation by one step. Public so tests can drive it deterministically. */
  simulateTick(): void {
    const cur = this.state.currentTempC ?? AMBIENT_C;
    let next = cur;

    if (this.state.power && (this.state.mode === AcMode.Cool || this.state.mode === AcMode.Auto)) {
      if (cur > this.state.targetTempC) {
        next = Math.max(this.state.targetTempC, round1(cur - COOL_STEP));
      }
    } else if (this.state.power && this.state.mode === AcMode.Heat) {
      if (cur < this.state.targetTempC) {
        next = Math.min(this.state.targetTempC, round1(cur + COOL_STEP));
      }
    } else {
      // off / dry / fan — drift back toward ambient
      if (cur < AMBIENT_C) {
        next = Math.min(AMBIENT_C, round1(cur + DRIFT_STEP));
      } else if (cur > AMBIENT_C) {
        next = Math.max(AMBIENT_C, round1(cur - DRIFT_STEP));
      }
    }

    if (next !== cur) {
      this.state.currentTempC = next;
      this.emit();
    }
  }

  private emit(): void {
    const snapshot = { ...this.state };
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        // a misbehaving listener must not break the simulation
      }
    }
  }
}
