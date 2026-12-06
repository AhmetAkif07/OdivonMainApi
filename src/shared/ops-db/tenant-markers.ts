import { OpsDatabase } from './ops-db';

/** Per database (tests use a fresh one each), per tenant and name: the stored marker value. */
const cache = new WeakMap<OpsDatabase, Map<string, string>>();
const moving = new WeakMap<OpsDatabase, Map<string, Promise<void>>>();

function cached(ops: OpsDatabase): Map<string, string> {
  let map = cache.get(ops);
  if (!map) cache.set(ops, (map = new Map()));
  return map;
}

/**
 * A per-tenant marker in D1 (tenant_markers): the first call stores `value`, every later call
 * (from any isolate) gets the stored one. Used for "the first D1 event of this tenant was at …".
 */
export async function tenantMarker(ops: OpsDatabase, tenantId: string, name: string, value: string): Promise<string> {
  const key = `${tenantId}\u0000${name}`;
  const known = cached(ops).get(key);
  if (known) return known;
  await ops.prepare('INSERT OR IGNORE INTO tenant_markers (tenant_id, name, value) VALUES (?, ?, ?)').bind(tenantId, name, value).run();
  const row = await ops
    .prepare('SELECT value FROM tenant_markers WHERE tenant_id = ? AND name = ?')
    .bind(tenantId, name)
    .first<{ value: string }>();
  const stored = row?.value ?? value;
  cached(ops).set(key, stored);
  return stored;
}

/** A marker's value if it was set, else null (not cached until set). */
export async function readTenantMarker(ops: OpsDatabase, tenantId: string, name: string): Promise<string | null> {
  const key = `${tenantId}\u0000${name}`;
  const known = cached(ops).get(key);
  if (known) return known;
  const row = await ops
    .prepare('SELECT value FROM tenant_markers WHERE tenant_id = ? AND name = ?')
    .bind(tenantId, name)
    .first<{ value: string }>();
  if (row) cached(ops).set(key, row.value);
  return row?.value ?? null;
}

/**
 * Runs `move` (a copy of a tenant's Firestore state into D1) once per tenant: afterwards a marker
 * says it is done, so later calls cost one D1 read per isolate, then nothing. Concurrent calls in
 * one isolate share the run; `move` must tolerate a second run elsewhere (INSERT OR IGNORE).
 */
export async function moveOnce(ops: OpsDatabase, tenantId: string, name: string, move: () => Promise<void>): Promise<void> {
  const key = `${tenantId}\u0000${name}`;
  if (cached(ops).has(key)) return;
  let runs = moving.get(ops);
  if (!runs) moving.set(ops, (runs = new Map()));
  const running = runs.get(key);
  if (running) return running;
  const run = (async () => {
    const row = await ops
      .prepare('SELECT value FROM tenant_markers WHERE tenant_id = ? AND name = ?')
      .bind(tenantId, name)
      .first<{ value: string }>();
    if (!row) {
      await move();
      await ops
        .prepare('INSERT OR IGNORE INTO tenant_markers (tenant_id, name, value) VALUES (?, ?, ?)')
        .bind(tenantId, name, new Date().toISOString())
        .run();
    }
    cached(ops).set(key, row?.value ?? 'done');
  })().finally(() => runs.delete(key));
  runs.set(key, run);
  return run;
}
