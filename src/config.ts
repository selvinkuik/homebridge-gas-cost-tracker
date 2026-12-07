import type { PlatformConfig } from 'homebridge';

export interface Pricing {
  /** pence per cubic metre of gas */
  gasPencePerM3: number;
  /** pence per day */
  standingPencePerDay: number;
  /** cubic metres burned per minute while the boiler is firing */
  boilerM3PerMin: number;
  /** vat rate */
  vatRate: number;
}

export interface ParsedConfig {
  thermostat: string;
  hotWaterSwitch: string;
  pricing: Pricing;
  uiUrl: string;
  uiUsername?: string;
  uiPassword?: string;
  apiHost: string;
  apiPort: number;
  apiToken?: string;
  databasePath?: string;
}

function requireString(cfg: PlatformConfig, key: string): string {
  const v = cfg[key];
  if (typeof v !== 'string' || v.trim() === '') {
    throw new Error(`"${key}" is required`);
  }
  return v.trim();
}

function requireNumber(cfg: PlatformConfig, key: string): number {
  const v = cfg[key];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
    throw new Error(`"${key}" must be a non-negative number`);
  }
  return v;
}

function optionalString(cfg: PlatformConfig, key: string): string | undefined {
  const v = cfg[key];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

export function parseConfig(cfg: PlatformConfig): ParsedConfig {
  const port = typeof cfg.apiPort === 'number' ? cfg.apiPort : 8591;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('"apiPort" must be an integer between 1 and 65535');
  }

  return {
    thermostat: requireString(cfg, 'thermostat'),
    hotWaterSwitch: requireString(cfg, 'hotWaterSwitch'),
    pricing: {
      gasPencePerM3: requireNumber(cfg, 'gasPricePencePerM3'),
      standingPencePerDay: requireNumber(cfg, 'standingChargePencePerDay'),
      boilerM3PerMin: requireNumber(cfg, 'boilerRateM3PerMin'),
      vatRate: requireNumber(cfg, 'vatRate'),
    },
    uiUrl: (optionalString(cfg, 'homebridgeUiUrl') ?? 'http://localhost:8581').replace(/\/+$/, ''),
    uiUsername: optionalString(cfg, 'homebridgeUiUsername'),
    uiPassword: optionalString(cfg, 'homebridgeUiPassword'),
    apiHost: optionalString(cfg, 'apiHost') ?? '127.0.0.1',
    apiPort: port,
    apiToken: optionalString(cfg, 'apiToken'),
    databasePath: optionalString(cfg, 'databasePath'),
  };
}
