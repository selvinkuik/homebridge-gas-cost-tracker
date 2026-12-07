import type { API } from 'homebridge';
import { GasCostPlatform } from './platform';

export default (api: API): void => {
  api.registerPlatform('GasCostTracker', GasCostPlatform);
};
