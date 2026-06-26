#!/usr/bin/env node
/**
 * Standalone datapoint discovery CLI.
 *
 * Connects to a Tuya device over the LAN and prints all of its datapoints, so you can map the
 * real ids/values into your Homebridge config. Runs entirely without Homebridge.
 *
 *   homebridge-klarstein-discover --id <DEVICE_ID> --key <LOCAL_KEY> [--ip <IP>] [--version 3.3]
 *
 * Or via npm:  npm run discover -- --id <ID> --key <KEY> --ip <IP>
 * Credentials may also be supplied via env: KLARSTEIN_ID, KLARSTEIN_KEY, KLARSTEIN_IP, KLARSTEIN_VERSION.
 */
import { TuyaLocalClient } from './clients/TuyaLocalClient';
import { DatapointDiscovery } from './discovery/DatapointDiscovery';
import { resolveDeviceConfig } from './config';
import type { PluginLogger } from './logger';
import { maskId } from './utils/redact';

const consoleLogger: PluginLogger = {
  info: (message, ...params) => console.log(message, ...params),
  warn: (message, ...params) => console.warn(message, ...params),
  error: (message, ...params) => console.error(message, ...params),
  debug: (message, ...params) => console.log(message, ...params),
};

interface Args {
  id?: string;
  key?: string;
  ip?: string;
  version?: string;
  help?: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    const [flag, inlineValue] = token.includes('=') ? token.split(/=(.*)/s) : [token, undefined];
    const value = (): string | undefined => inlineValue ?? argv[++i];
    switch (flag) {
      case '--id':
        args.id = value();
        break;
      case '--key':
        args.key = value();
        break;
      case '--ip':
        args.ip = value();
        break;
      case '--version':
        args.version = value();
        break;
      case '-h':
      case '--help':
        args.help = true;
        break;
      default:
        break;
    }
  }
  return args;
}

function printUsage(): void {
  console.log(
    [
      'Klarstein Smart AC — datapoint discovery',
      '',
      'Usage:',
      '  homebridge-klarstein-discover --id <DEVICE_ID> --key <LOCAL_KEY> [--ip <IP>] [--version 3.3]',
      '',
      'Environment fallbacks: KLARSTEIN_ID, KLARSTEIN_KEY, KLARSTEIN_IP, KLARSTEIN_VERSION',
      '',
      'The local key is read but never printed. Close the Tuya/Smart Life app first —',
      'the device only allows a single local connection at a time.',
    ].join('\n'),
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    process.exit(0);
  }

  const raw = {
    name: 'discovery',
    protocol: 'tuya-local',
    id: args.id ?? process.env.KLARSTEIN_ID,
    key: args.key ?? process.env.KLARSTEIN_KEY,
    ip: args.ip ?? process.env.KLARSTEIN_IP,
    version: args.version ?? process.env.KLARSTEIN_VERSION,
    discovery: true,
  };

  const device = resolveDeviceConfig(raw, 0, consoleLogger);
  if (device === null) {
    printUsage();
    process.exit(1);
  }

  console.log(`Connecting to ${maskId(device.id)} (protocol ${device.version})…`);
  const client = new TuyaLocalClient(device, consoleLogger);
  let exitCode = 0;
  try {
    await client.connect();
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const datapoints = await new DatapointDiscovery(consoleLogger, device).run(client);
    if (datapoints.length === 0) {
      exitCode = 2;
    }
  } catch (error) {
    consoleLogger.error(`Discovery error: ${error instanceof Error ? error.message : String(error)}`);
    exitCode = 1;
  } finally {
    await client.disconnect().catch(() => undefined);
  }
  process.exit(exitCode);
}

void main();
