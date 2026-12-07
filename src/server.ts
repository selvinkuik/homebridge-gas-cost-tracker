import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { Logger } from 'homebridge';
import type { Pricing } from './config';
import { PERIODS, buildReport, type Period } from './report';
import type { Store } from './store';

export interface ServerOptions {
  host: string;
  port: number;
  token?: string;
  pricing: Pricing;
}

function tokenMatches(header: string | undefined, expected: string): boolean {
  const match = /^Bearer (.+)$/.exec(header ?? '');
  if (!match) {
    return false;
  }
  const a = Buffer.from(match[1]);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class ApiServer {
  private server?: http.Server;

  constructor(
    private readonly store: Store,
    private readonly opts: ServerOptions,
    private readonly log: Logger,
  ) {}

  private send(res: http.ServerResponse, status: number, body: unknown): void {
    const json = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(json),
    });
    res.end(json);
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    try {
      if (this.opts.token && !tokenMatches(req.headers.authorization, this.opts.token)) {
        this.send(res, 401, { error: 'Unauthorized' });
        return;
      }
      if (req.method !== 'GET') {
        this.send(res, 405, { error: 'Method not allowed' });
        return;
      }

      const path = new URL(req.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '');
      const match = /^\/api\/(today|week|month|year)$/.exec(path);
      if (match && (PERIODS as readonly string[]).includes(match[1])) {
        this.send(res, 200, buildReport(this.store, this.opts.pricing, match[1] as Period));
        return;
      }
      this.send(res, 404, { error: 'Not found' });
    } catch (err) {
      this.log.error('API request failed:', err);
      this.send(res, 500, { error: 'Internal server error' });
    }
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.handle(req, res));
      server.once('error', reject);
      server.listen(this.opts.port, this.opts.host, () => {
        server.off('error', reject);
        server.on('error', (err) => this.log.error('API server error:', err));
        this.server = server;
        this.log.info(`REST API listening on http://${this.opts.host}:${this.opts.port}/api/{today,week,month,year}`);
        resolve();
      });
    });
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.server) {
        resolve();
        return;
      }
      this.server.close(() => resolve());
      this.server.closeAllConnections?.();
      this.server = undefined;
    });
  }
}
