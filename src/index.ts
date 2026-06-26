import type { API } from 'homebridge';
import { PLATFORM_NAME } from './settings';
import { KlarsteinPlatform } from './platform';

/** Homebridge entry point: register the dynamic platform. */
export = (api: API): void => {
  api.registerPlatform(PLATFORM_NAME, KlarsteinPlatform);
};
