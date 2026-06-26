/**
 * Tuya Cloud (OpenAPI) client — SCAFFOLD ONLY.
 *
 * Cloud control is intentionally NOT implemented in this version: the local/abstraction layer is
 * kept clean first (per the project's design goals), and LAN control (`tuya-local`) is the
 * recommended path. This class satisfies the {@link DeviceClient} contract so the factory and
 * config remain uniform, but it fails fast with an actionable message rather than pretending to work.
 *
 * To implement later: add `@tuya/tuya-connector-nodejs` (optional dependency, lazy-required),
 * poll device status via the cloud API, and map the returned codes/values through DatapointMapper.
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

const NOT_IMPLEMENTED =
  'Tuya Cloud control is not implemented in this version. ' +
  'Use protocol "tuya-local" for direct LAN control, or "mock" for testing. ' +
  'See the README ("Roadmap") for details.';

export class TuyaCloudClient implements DeviceClient {
  readonly protocol = Protocol.TuyaCloud;

  private readonly state: AcState;

  constructor(config: ResolvedDeviceConfig, private readonly log: PluginLogger) {
    const mid = Math.round((config.minTempC + config.maxTempC) / 2);
    this.state = defaultAcState(mid);
  }

  async connect(): Promise<void> {
    this.log.error(NOT_IMPLEMENTED);
    throw new Error(NOT_IMPLEMENTED);
  }

  async disconnect(): Promise<void> {
    // nothing to tear down
  }

  isReachable(): boolean {
    return false;
  }

  async getState(): Promise<AcState> {
    return { ...this.state };
  }

  async refresh(): Promise<AcState> {
    return { ...this.state };
  }

  async setPower(_on: boolean): Promise<void> {
    throw new Error(NOT_IMPLEMENTED);
  }

  async setTargetTemperature(_tempC: number): Promise<void> {
    throw new Error(NOT_IMPLEMENTED);
  }

  async setMode(_mode: AcMode): Promise<void> {
    throw new Error(NOT_IMPLEMENTED);
  }

  async setFanSpeed(_speed: FanSpeed): Promise<void> {
    throw new Error(NOT_IMPLEMENTED);
  }

  async setSwing(_on: boolean): Promise<void> {
    throw new Error(NOT_IMPLEMENTED);
  }

  onUpdate(_listener: StateUpdateListener): void {
    // never emits — cloud push is not implemented
  }

  async discoverDatapoints(): Promise<RawDatapoint[]> {
    throw new Error(NOT_IMPLEMENTED);
  }
}
