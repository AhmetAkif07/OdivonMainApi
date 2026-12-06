import { ProductModule } from '../../../shared/authorization/constants';
import { OpsDatabase } from '../../../shared/ops-db/ops-db';
import { TenantClientVersion } from '../../tenant/entities/tenant.entity';
import { TenantVersionEvent } from './release.types';

/**
 * The app version each tenant runs, per product, in D1 (client_versions, client_version_events;
 * migrations/ops/0001). Before the move it lived on the tenant document (`clientVersions`) and in
 * tenants/{id}/versionHistory: readers lay these rows over that older state.
 */
export type ReportedVersions = Partial<Record<ProductModule, TenantClientVersion>>;

interface VersionRow {
  tenant_id: string;
  module: ProductModule;
  version: string;
  first_seen_at: string;
  last_seen_at: string;
  last_seen_by: string | null;
}

const fromRow = (row: VersionRow): TenantClientVersion => ({
  version: row.version,
  firstSeenAt: row.first_seen_at,
  lastSeenAt: row.last_seen_at,
  lastSeenBy: row.last_seen_by,
});

/** Reported versions by tenant id (all tenants, or one). */
export async function readClientVersions(ops: OpsDatabase, tenantId?: string): Promise<Map<string, ReportedVersions>> {
  const statement = tenantId
    ? ops.prepare('SELECT * FROM client_versions WHERE tenant_id = ?').bind(tenantId)
    : ops.prepare('SELECT * FROM client_versions');
  const byTenant = new Map<string, ReportedVersions>();
  for (const row of (await statement.all<VersionRow>()).results) {
    const versions = byTenant.get(row.tenant_id) ?? {};
    versions[row.module] = fromRow(row);
    byTenant.set(row.tenant_id, versions);
  }
  return byTenant;
}

export async function readClientVersion(ops: OpsDatabase, tenantId: string, module: ProductModule): Promise<TenantClientVersion | null> {
  const row = await ops
    .prepare('SELECT * FROM client_versions WHERE tenant_id = ? AND module = ?')
    .bind(tenantId, module)
    .first<VersionRow>();
  return row ? fromRow(row) : null;
}

/** Stores the current version and, when it changed, the change event (one transaction). */
export async function writeClientVersion(
  ops: OpsDatabase,
  tenantId: string,
  module: ProductModule,
  entry: TenantClientVersion,
  event: TenantVersionEvent | null,
): Promise<void> {
  const statements = [
    ops
      .prepare(
        `INSERT INTO client_versions (tenant_id, module, version, first_seen_at, last_seen_at, last_seen_by)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, module) DO UPDATE SET version = excluded.version, first_seen_at = excluded.first_seen_at,
           last_seen_at = excluded.last_seen_at, last_seen_by = excluded.last_seen_by`,
      )
      .bind(tenantId, module, entry.version, entry.firstSeenAt, entry.lastSeenAt, entry.lastSeenBy ?? null),
  ];
  if (event) {
    statements.push(
      ops
        .prepare(
          'INSERT OR IGNORE INTO client_version_events (tenant_id, id, module, from_version, to_version, at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(tenantId, event.id, event.module, event.fromVersion, event.toVersion, event.at, event.userId),
    );
  }
  await ops.batch(statements);
}

export async function readClientVersionEvents(ops: OpsDatabase, tenantId: string, limit: number): Promise<TenantVersionEvent[]> {
  const rows = await ops
    .prepare('SELECT * FROM client_version_events WHERE tenant_id = ? ORDER BY at DESC LIMIT ?')
    .bind(tenantId, limit)
    .all<{ id: string; module: ProductModule; from_version: string | null; to_version: string; at: string; user_id: string | null }>();
  return rows.results.map((row) => ({
    id: row.id,
    module: row.module,
    fromVersion: row.from_version,
    toVersion: row.to_version,
    at: row.at,
    userId: row.user_id,
  }));
}
