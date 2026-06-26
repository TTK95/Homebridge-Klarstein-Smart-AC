/**
 * The isolation boundary between Homebridge/HomeKit code and any device transport.
 *
 * The accessory and platform depend ONLY on this interface — never on `tuyapi` or any
 * other low-level library directly. Concrete implementations live alongside this file.
 */
import type { AcMode, AcState, FanSpeed, Protocol, RawDatapoint } from '../models/KlarsteinAcTypes';

export type StateUpdateListener = (state: AcState) => void;

export interface DeviceClient {
  /** Which transport this client implements. */
  readonly protocol: Protocol;

  /** Establish/prepare the connection. Should not throw fatally — failures are surfaced via state. */
  connect(): Promise<void>;
  /** Tear down the connection and stop any timers/sockets. */
  disconnect(): Promise<void>;

  /** Last-known reachability (synchronous, cheap — safe to call from HomeKit getters). */
  isReachable(): boolean;

  /** Return the latest state snapshot (may use a short cache; refreshes in the background). */
  getState(): Promise<AcState>;
  /** Force a fresh read from the device. */
  refresh(): Promise<AcState>;

  setPower(on: boolean): Promise<void>;
  setTargetTemperature(tempC: number): Promise<void>;
  setMode(mode: AcMode): Promise<void>;
  setFanSpeed(speed: FanSpeed): Promise<void>;
  /** No-op for devices without a swing datapoint. */
  setSwing(on: boolean): Promise<void>;

  /** Register a listener for pushed state updates (poll/refresh/device push). */
  onUpdate(listener: StateUpdateListener): void;

  /** Enumerate all raw datapoints for diagnostic/discovery mode. */
  discoverDatapoints(): Promise<RawDatapoint[]>;
}
