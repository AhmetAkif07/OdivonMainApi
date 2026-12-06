import { OpsDatabase, opsDatabase, OpsValue } from '../../../shared/ops-db/ops-db';
import { moveOnce } from '../../../shared/ops-db/tenant-markers';
import { LEASE_MS, SYNC_KIND } from './access-rules';
import { SyncStatus, SYNC_STATUSES } from './access.dto';
import { AccessDoc, AccessRepository } from './access.repository';

/** Marker: this tenant's Firestore sync documents were copied to D1. */
const MOVED = 'gym_device_sync_moved';
const COPY_CHUNK = 50;

/**
 * The turnstile sync queue (one desired-state row per gate and member, see AccessSyncService) in
 * D1 table gym_device_sync. Agents poll it every 30 s; in Firestore each poll cost at least two
 * query reads per agent even when idle (~5,800 reads a day per agent), in D1 it costs nothing.
 *
 * A queue is state, not a log: it cannot be read half here, half there. On a tenant's first use
 * its Firestore documents are copied over once (moveOnce); after that Firestore is not read.
 * Without D1 `ready` returns null and the callers use Firestore as before.
 */
export class SyncQueueStore {
  constructor(private readonly repo: AccessRepository) {}

  /** The D1 database with this tenant's queue in it, or null (no D1: use Firestore). */
  async ready(tenantId: string): Promise<OpsDatabase | null> {
    const ops = opsDatabase();
    if (!ops) return null;
    await moveOnce(ops, tenantId, MOVED, async () => {
      const docs = await this.repo.listSyncDocs(tenantId);
      for (let start = 0; start < docs.length; start += COPY_CHUNK) {
        // INSERT OR IGNORE: a row D1 already has is newer than the Firestore copy.
        await ops.batch(docs.slice(start, start + COPY_CHUNK).map((doc) => upsert(ops, tenantId, doc, 'ignore')));
      }
    });
    return ops;
  }

  async getMany(ops: OpsDatabase, tenantId: string, ids: string[]): Promise<Map<string, AccessDoc>> {
    const found = new Map<string, AccessDoc>();
    for (let start = 0; start < ids.length; start += 90) {
      const chunk = ids.slice(start, start + 90);
      const rows = await ops
        .prepare(`SELECT doc_json FROM gym_device_sync WHERE tenant_id = ? AND id IN (${chunk.map(() => '?').join(', ')})`)
        .bind(tenantId, ...chunk)
        .all<{ doc_json: string }>();
      for (const row of rows.results) {
        const doc = JSON.parse(row.doc_json) as AccessDoc;
        found.set(doc.id, doc);
      }
    }
    return found;
  }

  async get(ops: OpsDatabase, tenantId: string, id: string): Promise<AccessDoc | null> {
    return (await this.getMany(ops, tenantId, [id])).get(id) ?? null;
  }

  /**
   * Writes the given next states. Each write only lands if the stored version is still the one the
   * caller read (`next.version - 1`), like the Firestore transaction did; returns how many landed.
   */
  async putMany(ops: OpsDatabase, tenantId: string, docs: AccessDoc[]): Promise<number> {
    let written = 0;
    for (let start = 0; start < docs.length; start += COPY_CHUNK) {
      const results = (await ops.batch(docs.slice(start, start + COPY_CHUNK).map((doc) => upsert(ops, tenantId, doc, 'versioned')))) as {
        meta?: { changes?: number };
      }[];
      written += results.filter((result) => (result.meta?.changes ?? 0) > 0).length;
    }
    return written;
  }

  /**
   * Leases up to `limit` pending items and items whose lease ran out, in one statement (SQLite
   * runs it atomically, so two agents never get the same item at once).
   */
  async lease(ops: OpsDatabase, tenantId: string, gateIds: string[], limit: number, now: Date): Promise<AccessDoc[]> {
    const nowIso = now.toISOString();
    const leaseUntil = new Date(now.getTime() + LEASE_MS).toISOString();
    const gates = gateIds.map(() => '?').join(', ');
    const rows = await ops
      .prepare(
        `UPDATE gym_device_sync SET
           status = 'delivered', lease_until = ?, updated_at = ?,
           doc_json = json_set(doc_json,
             '$.status', 'delivered',
             '$.deliveredVersion', version,
             '$.leaseUntil', ?,
             '$.attempts', COALESCE(json_extract(doc_json, '$.attempts'), 0) + 1,
             '$.updatedAt', ?)
         WHERE tenant_id = ? AND id IN (
           SELECT id FROM gym_device_sync
           WHERE tenant_id = ? AND gate_id IN (${gates})
             AND (status = 'pending' OR (status = 'delivered' AND lease_until < ?))
           ORDER BY updated_at, id LIMIT ?)
         RETURNING doc_json`,
      )
      .bind(leaseUntil, nowIso, leaseUntil, nowIso, tenantId, tenantId, ...gateIds, nowIso, limit)
      .all<{ doc_json: string }>();
    return rows.results.map((row) => JSON.parse(row.doc_json) as AccessDoc);
  }

  /** Applies `patch` if the row still has `version`; false when it changed meanwhile. */
  async patch(ops: OpsDatabase, tenantId: string, doc: AccessDoc, patch: Record<string, unknown>): Promise<boolean> {
    const next = { ...doc, ...patch };
    const result = await ops
      .prepare(
        `UPDATE gym_device_sync SET status = ?, lease_until = ?, updated_at = ?, doc_json = ?
         WHERE tenant_id = ? AND id = ? AND version = ?`,
      )
      .bind(text(next['status']), text(next['leaseUntil']), String(next['updatedAt']), JSON.stringify(next), tenantId, doc.id, Number(doc['version']) || 0)
      .run();
    return (result.meta?.changes ?? 0) > 0;
  }

  /** Newest change first, optionally of one gate and some statuses. */
  async list(ops: OpsDatabase, tenantId: string, gateId: string | undefined, statuses: string[] | null): Promise<AccessDoc[]> {
    const where = ['tenant_id = ?'];
    const values: OpsValue[] = [tenantId];
    if (gateId) {
      where.push('gate_id = ?');
      values.push(gateId);
    }
    if (statuses) {
      where.push(`status IN (${statuses.map(() => '?').join(', ')})`);
      values.push(...statuses);
    }
    const rows = await ops
      .prepare(`SELECT doc_json FROM gym_device_sync WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, id DESC`)
      .bind(...values)
      .all<{ doc_json: string }>();
    return rows.results.map((row) => JSON.parse(row.doc_json) as AccessDoc);
  }

  /** Item counts per gate and status. */
  async counts(ops: OpsDatabase, tenantId: string): Promise<Map<string, Record<SyncStatus, number>>> {
    const rows = await ops
      .prepare('SELECT gate_id, status, COUNT(*) AS n FROM gym_device_sync WHERE tenant_id = ? GROUP BY gate_id, status')
      .bind(tenantId)
      .all<{ gate_id: string; status: string; n: number }>();
    const counts = new Map<string, Record<SyncStatus, number>>();
    for (const row of rows.results) {
      if (!(SYNC_STATUSES as readonly string[]).includes(row.status)) continue;
      const gate = counts.get(row.gate_id) ?? { pending: 0, delivered: 0, applied: 0, error: 0 };
      gate[row.status as SyncStatus] = Number(row.n);
      counts.set(row.gate_id, gate);
    }
    return counts;
  }
}

const text = (value: unknown): OpsValue => (typeof value === 'string' && value ? value : null);

function upsert(ops: OpsDatabase, tenantId: string, doc: AccessDoc, mode: 'ignore' | 'versioned') {
  const values: OpsValue[] = [
    tenantId,
    doc.id,
    String(doc['gateId'] ?? ''),
    String(doc['memberId'] ?? ''),
    String(doc['status'] ?? 'pending'),
    Number(doc['version']) || 0,
    text(doc['leaseUntil']),
    String(doc['updatedAt'] ?? doc['createdAt'] ?? new Date(0).toISOString()),
    JSON.stringify({ ...doc, kind: doc['kind'] ?? SYNC_KIND }),
  ];
  const insert = `INSERT ${mode === 'ignore' ? 'OR IGNORE ' : ''}INTO gym_device_sync
    (tenant_id, id, gate_id, member_id, status, version, lease_until, updated_at, doc_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  if (mode === 'ignore') return ops.prepare(insert).bind(...values);
  return ops
    .prepare(
      `${insert}
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         gate_id = excluded.gate_id, member_id = excluded.member_id, status = excluded.status,
         version = excluded.version, lease_until = excluded.lease_until,
         updated_at = excluded.updated_at, doc_json = excluded.doc_json
       WHERE gym_device_sync.version = excluded.version - 1`,
    )
    .bind(...values);
}
