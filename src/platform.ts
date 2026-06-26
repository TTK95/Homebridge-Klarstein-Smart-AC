/**
 * The dynamic platform. Reads config, restores cached accessories, creates/refreshes one
 * accessory per configured device, and prunes accessories that have been removed from config.
 */
import type {
  API,
  Characteristic,
  DynamicPlatformPlugin,
  Logging,
  PlatformAccessory,
  PlatformConfig,
  Service,
} from 'homebridge';
import { PLATFORM_NAME, PLUGIN_NAME } from './settings';
import { KlarsteinAccessory } from './platformAccessory';
import { createDeviceClient } from './clients/clientFactory';
import { resolveDevices } from './config';
import { ScopedLogger } from './logger';
import { redactConfig } from './utils/redact';
import type { ResolvedDeviceConfig } from './models/KlarsteinAcTypes';

export class KlarsteinPlatform implements DynamicPlatformPlugin {
  public readonly Service: typeof Service;
  public readonly Characteristic: typeof Characteristic;

  /** Cached accessories restored by Homebridge, keyed by UUID. */
  private readonly accessories = new Map<string, PlatformAccessory>();
  private readonly handlers: KlarsteinAccessory[] = [];

  constructor(
    public readonly log: Logging,
    public readonly config: PlatformConfig,
    public readonly api: API,
  ) {
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;

    this.api.on('didFinishLaunching', () => this.discoverDevices());
    this.api.on('shutdown', () => {
      for (const handler of this.handlers) {
        void handler.dispose();
      }
    });

    this.log.debug(`${PLATFORM_NAME} platform initialised.`);
  }

  /** Called once per cached accessory at startup, before didFinishLaunching. */
  configureAccessory(accessory: PlatformAccessory): void {
    this.accessories.set(accessory.UUID, accessory);
  }

  private discoverDevices(): void {
    let devices: ResolvedDeviceConfig[];
    try {
      devices = resolveDevices(this.config, this.log);
    } catch (error) {
      this.log.error(`Failed to read configuration: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }

    const activeUuids = new Set<string>();

    for (const device of devices) {
      const uuid = this.api.hap.uuid.generate(`${PLATFORM_NAME}:${device.id}`);
      activeUuids.add(uuid);

      const scopedLog = new ScopedLogger(this.log, device.name, device.debug);
      if (device.debug) {
        // Safe to log: redactConfig masks the local key and the device id.
        scopedLog.debug(`Resolved config: ${JSON.stringify(redactConfig(device))}`);
      }
      const client = createDeviceClient(device, scopedLog);

      const cached = this.accessories.get(uuid);
      let accessory: PlatformAccessory;
      if (cached !== undefined) {
        accessory = cached;
        accessory.context.device = device;
        this.api.updatePlatformAccessories([accessory]);
        this.log.info(`Restoring accessory "${device.name}" (${device.protocol}).`);
      } else {
        accessory = new this.api.platformAccessory(device.name, uuid);
        accessory.context.device = device;
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        this.accessories.set(uuid, accessory);
        this.log.info(`Adding accessory "${device.name}" (${device.protocol}).`);
      }

      this.handlers.push(new KlarsteinAccessory(this, accessory, client, scopedLog));
    }

    // Prune accessories that are no longer present in config.
    for (const [uuid, accessory] of this.accessories) {
      if (!activeUuids.has(uuid)) {
        this.log.info(`Removing stale accessory "${accessory.displayName}".`);
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
        this.accessories.delete(uuid);
      }
    }
  }
}
