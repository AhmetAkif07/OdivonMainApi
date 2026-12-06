import { readdirSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { OpsDatabase, OpsStatement, OpsValue } from './ops-db';

/** migrations/ops at the repository root, from src/shared/ops-db and from dist/shared/ops-db. */
export const OPS_MIGRATIONS_DIR = join(__dirname, '..', '..', '..', 'migrations', 'ops');

class SqliteStatement implements OpsStatement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly values: OpsValue[] = [],
  ) {}

  bind(...values: OpsValue[]): OpsStatement {
    return new SqliteStatement(this.db, this.sql, values);
  }

  runSync() {
    const result = this.db.prepare(this.sql).run(...(this.values as SQLInputValue[]));
    return { meta: { changes: Number(result.changes) } };
  }

  async run() {
    return this.runSync();
  }

  async all<T>() {
    return { results: this.db.prepare(this.sql).all(...(this.values as SQLInputValue[])) as T[] };
  }

  async first<T>() {
    return (this.db.prepare(this.sql).get(...(this.values as SQLInputValue[])) as T | undefined) ?? null;
  }
}

/** D1-shaped access to a local SQLite file (or ':memory:'), for development and tests. */
export class SqliteOpsDatabase implements OpsDatabase {
  readonly db: DatabaseSync;

  constructor(file = ':memory:', migrationsDir = OPS_MIGRATIONS_DIR) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.migrate(migrationsDir);
  }

  prepare(sql: string): OpsStatement {
    return new SqliteStatement(this.db, sql);
  }

  /** Like D1: all statements in one transaction. */
  async batch(statements: OpsStatement[]): Promise<unknown[]> {
    this.db.exec('BEGIN');
    try {
      const results = statements.map((statement) => (statement as SqliteStatement).runSync());
      this.db.exec('COMMIT');
      return results;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }

  /** Applies the .sql files not applied yet, in name order (as `wrangler d1 migrations apply`). */
  private migrate(dir: string): void {
    this.db.exec('CREATE TABLE IF NOT EXISTS _ops_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const applied = new Set(
      (this.db.prepare('SELECT name FROM _ops_migrations').all() as { name: string }[]).map((row) => row.name),
    );
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.sql')).sort()) {
      if (applied.has(name)) continue;
      this.db.exec(readFileSync(join(dir, name), 'utf8'));
      this.db.prepare('INSERT INTO _ops_migrations (name, applied_at) VALUES (?, ?)').run(name, new Date().toISOString());
    }
  }
}
