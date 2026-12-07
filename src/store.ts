import Database from 'better-sqlite3';

/** Each stored sample represents one poll, i.e. one minute. */
export const SAMPLE_MINUTES = 1;

const SCHEMA_VERSION = 1;

export interface Usage {
  heatingMinutes: number;
  hotWaterMinutes: number;
}

export class Store {
  private readonly db: Database.Database;
  private readonly insert: Database.Statement;
  private readonly usageQuery: Database.Statement;

  constructor(file: string) {
    this.db = new Database(file);
    this.db.pragma('journal_mode = WAL');
    this.migrate();

    this.insert = this.db.prepare(
      'INSERT OR REPLACE INTO sample (ts, heating_state, hot_water_on) VALUES (?, ?, ?)',
    );
    this.usageQuery = this.db.prepare(
      `SELECT
         COALESCE(SUM(heating_state = 1), 0) AS heating,
         COALESCE(SUM(hot_water_on = 1), 0)  AS hot_water
       FROM sample
       WHERE ts >= ? AND ts <= ?`,
    );
  }

  private migrate(): void {
    const current = this.db.pragma('user_version', { simple: true }) as number;
    if (current < 1) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS sample (
          ts            INTEGER PRIMARY KEY,  -- unix ms
          heating_state INTEGER,              -- CurrentHeatingCoolingState: 0 off, 1 heat, 2 cool; NULL = unknown
          hot_water_on  INTEGER               -- 1 on, 0 off; NULL = unknown
        );
      `);
    }
    this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }

  addSample(ts: number, heatingState: number | null, hotWaterOn: boolean | null): void {
    this.insert.run(ts, heatingState, hotWaterOn === null ? null : hotWaterOn ? 1 : 0);
  }

  /** Minutes of heating and hot water observed between two unix-ms timestamps (inclusive). */
  usage(fromMs: number, toMs: number): Usage {
    const row = this.usageQuery.get(fromMs, toMs) as { heating: number; hot_water: number };
    return {
      heatingMinutes: row.heating * SAMPLE_MINUTES,
      hotWaterMinutes: row.hot_water * SAMPLE_MINUTES,
    };
  }

  close(): void {
    this.db.close();
  }
}
