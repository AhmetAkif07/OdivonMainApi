/**
 * Operational data that only grows (logs, events, versions) lives in Cloudflare D1 instead of
 * Firestore: no per-document billing, SQL filters and paging, cheap retention deletes.
 *
 * This is the subset of the D1 API the services use. The Worker passes its `OPS_DB` binding at
 * bootstrap; Node (local development, tests) uses the SQLite adapter in sqlite-ops-db.ts, which
 * applies the same migrations (migrations/ops). Without a database the services keep writing to
 * Firestore as before.
 */
export type OpsValue = string | number | null;

export interface OpsStatement {
  bind(...values: OpsValue[]): OpsStatement;
  run(): Promise<{ meta?: { changes?: number } }>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

export interface OpsDatabase {
  prepare(sql: string): OpsStatement;
  batch(statements: OpsStatement[]): Promise<unknown[]>;
}

let database: OpsDatabase | null = null;

export function setOpsDatabase(db: OpsDatabase | null | undefined): void {
  database = db ?? null;
}

/** The operational database, or null when none is configured (Firestore fallback). */
export function opsDatabase(): OpsDatabase | null {
  return database;
}

/** Unique row id that sorts by creation time (base36 milliseconds, then random). */
export function opsId(now = Date.now()): string {
  return `${now.toString(36).padStart(9, '0')}${Math.random().toString(36).slice(2, 12).padEnd(10, '0')}`;
}

/** D1 rejects `undefined`: absent values are stored as NULL. */
export function opsValue(value: unknown): OpsValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  return JSON.stringify(value);
}
