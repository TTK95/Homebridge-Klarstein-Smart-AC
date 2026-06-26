import { Protocol, ResolvedDeviceConfig } from '../src/models/KlarsteinAcTypes';
import { DEFAULT_DATAPOINTS, DEFAULT_FAN_MAP, DEFAULT_MODE_MAP } from '../src/settings';
import type { PluginLogger } from '../src/logger';

/** Build a fully-populated ResolvedDeviceConfig for tests, with optional overrides. */
export function makeConfig(over: Partial<ResolvedDeviceConfig> = {}): ResolvedDeviceConfig {
  return {
    name: 'Test AC',
    id: 'test-id',
    protocol: Protocol.Mock,
    model: 'Test Model',
    version: '3.3',
    pollIntervalMs: 30000,
    minTempC: 18,
    maxTempC: 32,
    tempScale: 1,
    exposeFanService: false,
    exposeDryModeSwitch: false,
    fanControl: 'slider',
    presentation: 'heatercooler',
    debug: false,
    discovery: false,
    dataPoints: { ...DEFAULT_DATAPOINTS },
    modeMap: { ...DEFAULT_MODE_MAP },
    fanMap: { ...DEFAULT_FAN_MAP },
    supportsSwing: false,
    supportsAuto: true,
    supportsHeat: false,
    supportsAutoFan: true,
    ...over,
  };
}

/** A PluginLogger that records every message, for assertions. */
export function makeLogger(): PluginLogger & { messages: string[] } {
  const messages: string[] = [];
  return {
    messages,
    info: (m: string) => void messages.push(`info:${m}`),
    warn: (m: string) => void messages.push(`warn:${m}`),
    error: (m: string) => void messages.push(`error:${m}`),
    debug: (m: string) => void messages.push(`debug:${m}`),
  };
}
