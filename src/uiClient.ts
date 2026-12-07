/**
 * Reads the live state of other accessories via the homebridge-config-ui-x REST API.
 *
 * A Homebridge plugin has no direct API for reading characteristics that belong to
 * other plugins' accessories, so this goes through the UI's /api/accessories
 * endpoint. This is the only file that knows about that, so it can be swapped for
 * another source (HAP client, MQTT, etc.) without touching the rest of the plugin.
 */

export interface UiService {
  uniqueId?: string;
  serviceName?: string;
  type?: string;
  values?: Record<string, unknown>;
}

const REQUEST_TIMEOUT_MS = 10_000;

export class HomebridgeUiClient {
  private token?: string;

  constructor(
    private readonly baseUrl: string,
    private readonly username?: string,
    private readonly password?: string,
  ) {}

  private async authenticate(): Promise<void> {
    const useLogin = this.username !== undefined;
    const res = await fetch(`${this.baseUrl}/api/auth/${useLogin ? 'login' : 'noauth'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(useLogin ? { username: this.username, password: this.password ?? '' } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) {
      throw new Error(`Homebridge UI authentication failed (HTTP ${res.status})`);
    }
    const body = (await res.json()) as { access_token?: string };
    if (!body.access_token) {
      throw new Error('Homebridge UI authentication returned no access token');
    }
    this.token = body.access_token;
  }

  private async fetchAccessories(): Promise<Response> {
    return fetch(`${this.baseUrl}/api/accessories`, {
      headers: { Authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }

  async getServices(): Promise<UiService[]> {
    if (!this.token) {
      await this.authenticate();
    }
    let res = await this.fetchAccessories();
    if (res.status === 401) {
      // token expired - log in again and retry once
      await this.authenticate();
      res = await this.fetchAccessories();
    }
    if (!res.ok) {
      throw new Error(`Homebridge UI /api/accessories failed (HTTP ${res.status})`);
    }
    return (await res.json()) as UiService[];
  }
}

/**
 * Find a value on a service whose serviceName or uniqueId matches `identifier`.
 * Only services that actually expose `characteristic` are considered, which skips
 * the accessory-information service that shares the accessory's name.
 */
export function findValue(
  services: UiService[],
  identifier: string,
  characteristic: string,
): unknown | undefined {
  const wanted = identifier.toLowerCase();
  for (const s of services) {
    const matches =
      s.uniqueId === identifier || (s.serviceName ?? '').toLowerCase() === wanted;
    if (matches && s.values && s.values[characteristic] !== undefined) {
      return s.values[characteristic];
    }
  }
  return undefined;
}
