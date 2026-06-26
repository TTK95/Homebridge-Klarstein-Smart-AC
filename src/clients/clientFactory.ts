/** Composition root for device clients — the one place that knows all transports. */
import type { DeviceClient } from './DeviceClient';
import type { PluginLogger } from '../logger';
import { Protocol, ResolvedDeviceConfig } from '../models/KlarsteinAcTypes';
import { MockDeviceClient } from './MockDeviceClient';
import { TuyaLocalClient } from './TuyaLocalClient';
import { TuyaCloudClient } from './TuyaCloudClient';

export function createDeviceClient(config: ResolvedDeviceConfig, log: PluginLogger): DeviceClient {
  switch (config.protocol) {
    case Protocol.Mock:
      return new MockDeviceClient(config, log);
    case Protocol.TuyaLocal:
      return new TuyaLocalClient(config, log);
    case Protocol.TuyaCloud:
      return new TuyaCloudClient(config, log);
    default: {
      const exhaustive: never = config.protocol;
      throw new Error(`Unsupported protocol: ${String(exhaustive)}`);
    }
  }
}
