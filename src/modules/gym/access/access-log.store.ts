import { Logger } from '@nestjs/common';
import { Firestore } from 'firebase-admin/firestore';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { OpsDatabase, opsDatabase, OpsValue } from '../../../shared/ops-db/ops-db';
import { moveOnce, readTenantMarker, tenantMarker } from '../../../shared/ops-db/tenant-markers';

/** A gymAccessLogs record (see buildAccessLog, GymOpsService). */
export type AccessLog = Record<string, unknown> & { id: string; createdAt: string };
export type InsertResult = 'written' | 'duplicate' | 'failed';

const COLLECTION = TENANT_COLLECTION.gymAccessLogs;
const MAX_ROWS = 20_000;
/** Tenant marker: when this tenant's first event went to D1 (older re-sent events may be in Firestore). */
const SINCE_MARKER = 'access_logs_since';
/** Tenant marker: newest legacy Firestore access logs copied once into D1 so recent() stops re-reading Firestore. */
const RECENT_ADOPTED_MARKER = 'access_logs_recent_adopted';
const ALL_ADOPTED_MARKER = 'access_logs_all_adopted';
const ADOPT_RECENT_LIMIT = 500;
const ADOPT_BATCH_SIZE = 50;
const text = (value: unknown): OpsValue => (typeof value === 'string' && value ? value : null);

/**
 * Turnstile events (gymAccessLogs) in D1 (access_logs, migrations/ops/0003). Events written to
 * Firestore before the move stay there and are merged in by every reader; windowed reads (recent
 * pages, the last N days) stop touching Firestore once their window starts after the move.
 * Without D1 (or if a D1 write fails) events go to Firestore as before.
 */
export class AccessLogStore {
  private readonly logger = new Logger(AccessLogStore.name);
  /** Anything with the Firestore handle: FirebaseService, AccessRepository. */
  constructor(private readonly firebase: { readonly db: Firestore }) {}

  legacy(tenantId: string) {
    return this.firebase.db.collection(tenantCollectionPath(tenantId, COLLECTION));
  }

  /**
   * Stores new events; an id already stored is a duplicate (agents re-send until acknowledged).
   * One D1 batch instead of a Firestore create per event.
   */
  async insert(tenantId: string, logs: AccessLog[]): Promise<InsertResult[]> {
    if (!logs.length) return [];
    const ops = opsDatabase();
    if (ops) {
      try {
        return await this.insertD1(ops, tenantId, logs);
      } catch (error) {
        this.logger.warn(`Access events not written to D1, using Firestore: ${(error as Error).message}`);
      }
    }
    const results = await Promise.allSettled(logs.map((log) => this.legacy(tenantId).doc(log.id).create(log)));
    return results.map((result) => (result.status === 'fulfilled' ? 'written' : isAlreadyExists(result.reason) ? 'duplicate' : 'failed'));
  }

  private async insertD1(ops: OpsDatabase, tenantId: string, logs: AccessLog[]): Promise<InsertResult[]> {
    const since = await tenantMarker(ops, tenantId, SINCE_MARKER, logs[0].createdAt);
    // An event from before the move may already be in Firestore (an agent re-sending its backlog).
    const old = logs.filter((log) => String(log['timestamp'] ?? log.createdAt) < since);
    const inFirestore = new Set<string>();
    if (old.length) {
      const snapshots = await this.firebase.db.getAll(...old.map((log) => this.legacy(tenantId).doc(log.id)));
      snapshots.forEach((snapshot) => snapshot.exists && inFirestore.add(snapshot.id));
    }
    const fresh = logs.filter((log) => !inFirestore.has(log.id));
    const results = fresh.length
      ? ((await ops.batch(fresh.map((log) => insertStatement(ops, tenantId, log)))) as { meta?: { changes?: number } }[])
      : [];
    const byId = new Map(fresh.map((log, index) => [log.id, (results[index]?.meta?.changes ?? 0) > 0 ? 'written' : 'duplicate'] as const));
    return logs.map((log) => byId.get(log.id) ?? 'duplicate');
  }

  /**
   * Copies the newest `ADOPT_RECENT_LIMIT` pre-cutover Firestore access logs into D1 once per
   * tenant (`INSERT OR IGNORE`). Afterwards normal panel polls (`recent`) serve 100% from D1
   * without re-reading 121 Firestore documents on every refresh.
   */
  private async adoptRecent(ops: OpsDatabase, tenantId: string): Promise<'all' | 'partial' | null> {
    try {
      await moveOnce(ops, tenantId, RECENT_ADOPTED_MARKER, async () => {
        const snapshot = await this.legacy(tenantId).orderBy('createdAt', 'desc').limit(ADOPT_RECENT_LIMIT).get();
        const docs = snapshot.docs.map((doc) => {
          const data = (doc.data() ?? {}) as Record<string, unknown>;
          return {
            ...data,
            id: typeof data['id'] === 'string' && data['id'] ? String(data['id']) : doc.id,
            createdAt: String(data['createdAt'] ?? data['timestamp'] ?? ''),
          } as AccessLog;
        });
        for (let i = 0; i < docs.length; i += ADOPT_BATCH_SIZE) {
          await ops.batch(docs.slice(i, i + ADOPT_BATCH_SIZE).map((log) => insertStatement(ops, tenantId, log)));
        }
        if (docs.length < ADOPT_RECENT_LIMIT) {
          await tenantMarker(ops, tenantId, ALL_ADOPTED_MARKER, new Date().toISOString());
        }
      });
      return (await readTenantMarker(ops, tenantId, ALL_ADOPTED_MARKER)) ? 'all' : 'partial';
    } catch (error) {
      this.logger.warn(`Access log adoption failed for ${tenantId}, keeping Firestore merge: ${(error as Error).message}`);
      return null;
    }
  }

  /**
   * Newest first, created_at <= `upTo` (if given), at most `limit` rows from D1 followed by the
   * Firestore rows needed to fill them up (all of those are older).
   */
  async recent(tenantId: string, limit: number, upTo?: string): Promise<AccessLog[]> {
    const ops = opsDatabase();
    const adopted = ops ? await this.adoptRecent(ops, tenantId) : null;
    const fresh = await this.query(tenantId, { upTo, limit });
    if (fresh && (fresh.length >= limit || adopted === 'all')) return fresh;
    let legacy = this.legacy(tenantId).orderBy('createdAt', 'desc');
    const oldest = fresh?.at(-1)?.createdAt;
    const below = oldest && (!upTo || oldest < upTo) ? oldest : upTo;
    if (below) legacy = legacy.where('createdAt', '<=', below);
    const snapshot = await legacy.limit(limit - (fresh?.length ?? 0)).get();
    return merge(fresh ?? [], snapshot.docs.map((doc) => doc.data() as AccessLog));
  }

  /** A member's events (all, or the newest `limit`), D1 and Firestore together. */
  async forUser(tenantId: string, userId: string, limit?: number): Promise<AccessLog[]> {
    const legacyQuery = limit
      ? this.legacy(tenantId).where('userId', '==', userId).orderBy('createdAt', 'desc').limit(limit).get()
      : this.legacy(tenantId).where('userId', '==', userId).get();
    const [fresh, legacy] = await Promise.all([
      this.query(tenantId, { userId, limit }),
      legacyQuery.catch(() => this.legacy(tenantId).where('userId', '==', userId).get()),
    ]);
    const all = merge(fresh ?? [], legacy.docs.map((doc) => doc.data() as AccessLog));
    return limit ? all.slice(0, limit) : all;
  }

  /**
   * When this tenant's events started going to D1, or null if Firestore may hold events of any
   * time (no D1, or nothing written to it yet). A window starting at or after it needs no
   * Firestore read. (An event that fell back to Firestore because D1 failed is missed there.)
   */
  async movedAt(tenantId: string): Promise<string | null> {
    const ops = opsDatabase();
    return ops ? readTenantMarker(ops, tenantId, SINCE_MARKER) : null;
  }

  /** Events with from <= createdAt < to (to optional), D1 and Firestore together. */
  async range(tenantId: string, from: string, to?: string, userId?: string): Promise<AccessLog[]> {
    const moved = await this.movedAt(tenantId);
    if (moved && from >= moved) return (await this.query(tenantId, { from, before: to, userId })) ?? [];
    let legacy = userId ? this.legacy(tenantId).where('userId', '==', userId) : this.legacy(tenantId);
    legacy = legacy.where('createdAt', '>=', from);
    if (to) legacy = legacy.where('createdAt', '<', to);
    const [fresh, snapshot] = await Promise.all([this.query(tenantId, { from, before: to, userId }), legacy.get()]);
    return merge(fresh ?? [], snapshot.docs.map((doc) => doc.data() as AccessLog));
  }

  /** Links unassigned events of a card to a member (D1; the caller updates Firestore's). */
  async assignCard(tenantId: string, card: string, patch: Record<string, unknown>): Promise<void> {
    const ops = opsDatabase();
    if (!ops) return;
    const userId = typeof patch['userId'] === 'string' ? patch['userId'] : null;
    const rows = await ops
      .prepare('SELECT id, doc_json FROM access_logs WHERE tenant_id = ? AND card = ? AND user_id IS NULL')
      .bind(tenantId, card)
      .all<{ id: string; doc_json: string }>();
    if (!rows.results.length) return;
    await ops.batch(
      rows.results.map((row) =>
        ops
          .prepare('UPDATE access_logs SET user_id = ?, doc_json = ? WHERE tenant_id = ? AND id = ?')
          .bind(userId, JSON.stringify({ ...JSON.parse(row.doc_json), ...patch }), tenantId, row.id),
      ),
    );
  }

  private async query(
    tenantId: string,
    q: { userId?: string; from?: string; before?: string; upTo?: string; limit?: number },
  ): Promise<AccessLog[] | null> {
    const ops = opsDatabase();
    if (!ops) return null;
    const where = ['tenant_id = ?'];
    const values: OpsValue[] = [tenantId];
    const add = (sql: string, value: OpsValue) => {
      where.push(sql);
      values.push(value);
    };
    if (q.userId) add('user_id = ?', q.userId);
    if (q.from) add('created_at >= ?', q.from);
    if (q.before) add('created_at < ?', q.before);
    if (q.upTo) add('created_at <= ?', q.upTo);
    const rows = await ops
      .prepare(`SELECT doc_json FROM access_logs WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .bind(...values, Math.min(q.limit ?? MAX_ROWS, MAX_ROWS))
      .all<{ doc_json: string }>();
    return rows.results.map((row) => JSON.parse(row.doc_json) as AccessLog);
  }
}

function insertStatement(ops: OpsDatabase, tenantId: string, log: AccessLog) {
  return ops
    .prepare(
      `INSERT OR IGNORE INTO access_logs (tenant_id, id, created_at, at, user_id, card, gate_id, direction, status, doc_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      tenantId,
      log.id,
      log.createdAt,
      String(log['timestamp'] ?? log.createdAt),
      text(log['userId']),
      text(log['card']),
      text(log['gateId']),
      text(log['direction']),
      text(log['status']),
      JSON.stringify(log),
    );
}

/** Newest first by createdAt then id; an id present in both lists is kept once (D1's). */
function merge(fresh: AccessLog[], legacy: AccessLog[]): AccessLog[] {
  const byId = new Map<string, AccessLog>();
  for (const log of [...fresh, ...legacy]) if (!byId.has(log.id)) byId.set(log.id, log);
  return [...byId.values()].sort(
    (a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)),
  );
}

export function isAlreadyExists(error: unknown): boolean {
  const record = error as { code?: unknown; message?: unknown } | null;
  return record?.code === 6 || record?.code === 'already-exists' || /ALREADY_EXISTS/i.test(String(record?.message ?? ''));
}
