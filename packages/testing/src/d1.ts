/**
 * A Cloudflare D1 stand-in backed by node:sqlite (built into Node 22; no native addon), for tests and the local
 * demo. Implements the subset of the D1 API that this app and Better Auth's D1 dialect use:
 * prepare().bind().all()/first()/run(), batch() (transactional, like D1) and exec().
 * Not a full emulation: for the real thing run `wrangler dev` (local D1).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

type Row = Record<string, unknown>;

interface Meta {
  changes: number;
  last_row_id: number;
  duration: number;
}

interface Result<T> {
  success: true;
  results: T[];
  meta: Meta;
}

function toSql(v: unknown): SQLInputValue {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') return v;
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  return JSON.stringify(v);
}

export class FakeD1Statement {
  constructor(
    private readonly db: DatabaseSync,
    readonly sql: string,
    private readonly params: SQLInputValue[] = [],
  ) {}

  bind(...values: unknown[]): FakeD1Statement {
    return new FakeD1Statement(this.db, this.sql, values.map(toSql));
  }

  /** Synchronous core (used by batch inside a transaction). */
  exec<T = Row>(): Result<T> {
    const st = this.db.prepare(this.sql);
    const rows = st.all(...this.params) as T[];
    const m = this.db.prepare('SELECT changes() AS c, last_insert_rowid() AS r').get() as { c: number; r: number };
    return { success: true, results: rows, meta: { changes: Number(m.c), last_row_id: Number(m.r), duration: 0 } };
  }

  async all<T = Row>(): Promise<Result<T>> {
    return this.exec<T>();
  }

  async run<T = Row>(): Promise<Result<T>> {
    return this.exec<T>();
  }

  async first<T = Row>(column?: string): Promise<T | null> {
    const row = (this.exec<Row>().results[0] ?? null) as Row | null;
    if (row === null) return null;
    return (column ? row[column] : row) as T;
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    return this.exec<Row>().results.map((r) => Object.values(r) as T);
  }
}

export class FakeD1 {
  // Not named `db`: Better Auth treats `{ db }` as a Kysely wrapper.
  readonly sqlite: DatabaseSync;

  constructor(path = ':memory:') {
    this.sqlite = new DatabaseSync(path);
    this.sqlite.exec('PRAGMA foreign_keys = ON');
  }

  prepare(sql: string): FakeD1Statement {
    return new FakeD1Statement(this.sqlite, sql);
  }

  async batch<T = Row>(statements: FakeD1Statement[]): Promise<Result<T>[]> {
    this.sqlite.exec('BEGIN');
    try {
      const out = statements.map((s) => s.exec<T>());
      this.sqlite.exec('COMMIT');
      return out;
    } catch (e) {
      this.sqlite.exec('ROLLBACK');
      throw e;
    }
  }

  async exec(sql: string): Promise<{ count: number; duration: number }> {
    this.sqlite.exec(sql);
    return { count: 1, duration: 0 };
  }

  /** Applies migrations/*.sql in name order (what `wrangler d1 migrations apply` does). */
  applyMigrations(dir: string): this {
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) this.sqlite.exec(readFileSync(join(dir, f), 'utf8'));
    return this;
  }
}

export const MIGRATIONS_DIR = new URL('../../../migrations/', import.meta.url).pathname;
