/**
 * Diagnostic/discovery mode: enumerate a device's datapoints and print them in a readable,
 * REDACTED form, with guidance on how to copy the values into config. Never prints secrets
 * (the device id is masked; local keys are never part of the dps payload).
 */
import type { DeviceClient } from '../clients/DeviceClient';
import type { PluginLogger } from '../logger';
import { RawDatapoint, ResolvedDeviceConfig } from '../models/KlarsteinAcTypes';
import { maskId } from '../utils/redact';

export class DatapointDiscovery {
  constructor(
    private readonly log: PluginLogger,
    private readonly config: ResolvedDeviceConfig,
  ) {}

  async run(client: DeviceClient): Promise<RawDatapoint[]> {
    this.log.info('──────── Datapoint discovery ────────');
    this.log.info(`Device "${this.config.name}" [${maskId(this.config.id)}], protocol ${this.config.protocol}.`);

    let datapoints: RawDatapoint[] = [];
    try {
      datapoints = await client.discoverDatapoints();
    } catch (error) {
      this.log.warn(`Discovery failed: ${error instanceof Error ? error.message : String(error)}`);
      this.log.warn(
        'For tuya-local this usually means a wrong protocol "version", a wrong/expired local key, ' +
          'a wrong IP, or the device is busy (close the Tuya/Smart Life app — only one local connection is allowed).',
      );
      return [];
    }

    if (datapoints.length === 0) {
      this.log.warn('No datapoints were reported. The device may only reveal some DPs after each function is used once.');
      return datapoints;
    }

    this.log.info(`Found ${datapoints.length} datapoint(s):`);
    for (const dp of datapoints) {
      const known = dp.knownAs ? `  ← currently configured as "${dp.knownAs}"` : '';
      this.log.info(`  DP ${dp.id.padStart(3, ' ')}   type=${dp.type.padEnd(11, ' ')} value=${formatValue(dp.value)}${known}`);
    }

    this.log.info('How to map these:');
    this.log.info('  • boolean DP that flips with the power button  → dataPoints.power');
    this.log.info('  • integer DP that changes with the setpoint    → dataPoints.tempSet');
    this.log.info('  • integer DP that tracks room temperature      → dataPoints.tempCurrent');
    this.log.info('  • enum/string DP that changes with mode        → dataPoints.mode (+ modeMap values)');
    this.log.info('  • enum/string DP that changes with fan speed   → dataPoints.fanSpeed (+ fanMap values)');
    this.log.info('See the README section "Datapoint (DP) discovery" for a full walk-through.');
    this.log.info('─────────────────────────────────────');

    return datapoints;
  }
}

/** Format a DP value compactly for logs (truncating anything unexpectedly long). */
function formatValue(value: unknown): string {
  if (typeof value === 'string') {
    const text = value.length > 40 ? `${value.slice(0, 40)}…` : value;
    return `"${text}"`;
  }
  if (value === null || value === undefined) {
    return String(value);
  }
  if (typeof value === 'object') {
    try {
      const json = JSON.stringify(value);
      return json.length > 40 ? `${json.slice(0, 40)}…` : json;
    } catch {
      return '[object]';
    }
  }
  return String(value);
}
