import path from 'node:path';
import type { API, IndependentPlatformPlugin, Logger, PlatformConfig } from 'homebridge';
import { parseConfig, type ParsedConfig } from './config';
import { ApiServer } from './server';
import { Store } from './store';
import { HomebridgeUiClient, findValue } from './uiClient';

const POLL_INTERVAL_MS = 60_000;

export class GasCostPlatform implements IndependentPlatformPlugin {
  private readonly cfg?: ParsedConfig;
  private store?: Store;
  private server?: ApiServer;
  private ui?: HomebridgeUiClient;
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly log: Logger,
    config: PlatformConfig,
    private readonly api: API,
  ) {
    try {
      this.cfg = parseConfig(config);
    } catch (err) {
      this.log.error(`Invalid configuration, plugin disabled: ${(err as Error).message}`);
      return;
    }
    this.api.on('didFinishLaunching', () => void this.start());
    this.api.on('shutdown', () => void this.stop());
  }

  private async start(): Promise<void> {
    const cfg = this.cfg!;
    try {
      const dbPath = cfg.databasePath ?? path.join(this.api.user.storagePath(), 'gas-cost-tracker.db');
      this.store = new Store(dbPath);
      this.log.info(`Recording to ${dbPath}`);

      this.ui = new HomebridgeUiClient(cfg.uiUrl, cfg.uiUsername, cfg.uiPassword);

      this.server = new ApiServer(
        this.store,
        { host: cfg.apiHost, port: cfg.apiPort, token: cfg.apiToken, pricing: cfg.pricing },
        this.log,
      );
      await this.server.start();
    } catch (err) {
      this.log.error('Failed to start:', err);
      // keep recording even if the API could not bind, as long as the store opened
      if (!this.store) {
        return;
      }
    }
    void this.poll();
  }

  private async poll(): Promise<void> {
    const started = Date.now();
    try {
      await this.sample(started);
    } catch (err) {
      this.log.warn('Poll failed:', (err as Error).message);
    } finally {
      if (!this.stopped) {
        const delay = Math.max(0, POLL_INTERVAL_MS - (Date.now() - started));
        this.timer = setTimeout(() => void this.poll(), delay);
      }
    }
  }

  private async sample(ts: number): Promise<void> {
    const cfg = this.cfg!;
    const services = await this.ui!.getServices();

    const rawHeating = findValue(services, cfg.thermostat, 'CurrentHeatingCoolingState');
    const rawSwitch = findValue(services, cfg.hotWaterSwitch, 'On');

    const heating = typeof rawHeating === 'number' ? rawHeating : null;
    const hotWater = rawSwitch === undefined ? null : rawSwitch === true || rawSwitch === 1;

    if (heating === null) {
      this.log.warn(`Thermostat "${cfg.thermostat}" not found or has no CurrentHeatingCoolingState`);
    }
    if (hotWater === null) {
      this.log.warn(`Switch "${cfg.hotWaterSwitch}" not found or has no On characteristic`);
    }
    if (heating === null && hotWater === null) {
      return; // nothing observed, so record nothing
    }

    this.store!.addSample(ts, heating, hotWater);
    this.log.debug(`Sample: heating_state=${heating}, hot_water_on=${hotWater}`);
  }

  private async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.server?.stop();
    this.store?.close();
  }
}
