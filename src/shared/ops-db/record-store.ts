import { CollectionReference, Firestore } from 'firebase-admin/firestore';
import { tenantCollectionPath } from '../firebase/firestore-path';
import { OpsDatabase, opsDatabase, OpsValue } from './ops-db';
import { moveOnce, readTenantMarker, tenantMarker } from './tenant-markers';

/** Any document with an id (entity interfaces have no index signature, so no Record<> here). */
export type StoredRecord = { id: string; createdAt?: string | null };

export interface RecordKind {
  /** The Firestore collection this replaces (also the `kind` column). */
  collection: string;
  /** Field copied to owner_id for "records of one recipient" reads. */
  ownerField?: string;
  /** Days until the retention job deletes a row (from its createdAt); none: kept. */
  keepDays?: number | ((doc: Record<string, unknown>) => number | null);
}

const DAY_MS = 86_400_000;
const opsText = (value: unknown): OpsValue => (typeof value === 'string' && value ? value : null);
const MAX_ROWS = 5_000;

/**
 * Records of one kind in D1 table tenant_records (migrations/ops/0004), with the Firestore
 * collection they replace as the legacy source: readers merge the older Firestore documents in
 * until the window they ask for starts after the move (`movedAt`). Every method returns null /
 * false without D1, so the caller keeps its Firestore code as the fallback.
 */
export class RecordStore {
  constructor(
    private readonly firebase: { readonly db: Firestore },
    readonly kind: RecordKind,
  ) {}

  get ops(): OpsDatabase | null {
    return opsDatabase();
  }

  legacy(tenantId: string): CollectionReference {
    return this.firebase.db.collection(tenantCollectionPath(tenantId, this.kind.collection));
  }

  private marker() {
    return `records_since:${this.kind.collection}`;
  }

  /** When this kind's first D1 row of the tenant was written; null: Firestore may hold anything. */
  async movedAt(tenantId: string): Promise<string | null> {
    const ops = this.ops;
    return ops ? readTenantMarker(ops, tenantId, this.marker()) : null;
  }

  /** Insert or replace; false without D1. `onlyNew`: keep an existing row (Firestore `create`). */
  async put(tenantId: string, doc: StoredRecord, onlyNew = false): Promise<boolean> {
    const ops = this.ops;
    if (!ops) return false;
    const createdAt = String(doc.createdAt ?? new Date().toISOString());
    await tenantMarker(ops, tenantId, this.marker(), createdAt);
    const result = await this.statement(ops, tenantId, doc, onlyNew ? 'INSERT OR IGNORE' : 'INSERT OR REPLACE').run();
    return !onlyNew || (result.meta?.changes ?? 0) > 0;
  }

  /** Several rows in one D1 batch (INSERT OR REPLACE); false without D1. */
  async putMany(tenantId: string, docs: StoredRecord[]): Promise<boolean> {
    const ops = this.ops;
    if (!ops) return false;
    if (!docs.length) return true;
    await tenantMarker(ops, tenantId, this.marker(), String(docs[0].createdAt ?? new Date().toISOString()));
    await ops.batch(docs.map((doc) => this.statement(ops, tenantId, doc, 'INSERT OR REPLACE')));
    return true;
  }

  private statement(ops: OpsDatabase, tenantId: string, doc: StoredRecord, verb: string) {
    const createdAt = String(doc.createdAt ?? new Date().toISOString());
    const owner = this.kind.ownerField ? (doc as Record<string, unknown>)[this.kind.ownerField] : null;
    const keep = typeof this.kind.keepDays === 'function' ? this.kind.keepDays(doc as Record<string, unknown>) : this.kind.keepDays;
    const expiresAt = keep ? new Date(Date.parse(createdAt) + keep * DAY_MS).toISOString() : null;
    return ops
      .prepare(
        `${verb} INTO tenant_records (tenant_id, kind, id, owner_id, created_at, expires_at, doc_json) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(tenantId, this.kind.collection, doc.id, typeof owner === 'string' && owner ? owner : null, createdAt, expiresAt, JSON.stringify(doc));
  }

  /** The D1 row, else the Firestore document (`undefined` without D1). */
  async get<T extends StoredRecord>(tenantId: string, id: string): Promise<T | null | undefined> {
    const ops = this.ops;
    if (!ops) return undefined;
    const row = await ops
      .prepare('SELECT doc_json FROM tenant_records WHERE tenant_id = ? AND kind = ? AND id = ?')
      .bind(tenantId, this.kind.collection, id)
      .first<{ doc_json: string }>();
    if (row) return JSON.parse(row.doc_json) as T;
    const snapshot = await this.legacy(tenantId).doc(id).get();
    return snapshot.exists ? ({ ...(snapshot.data() as T), id: snapshot.id } as T) : null;
  }

  /** Deletes the row (and the Firestore document, which may be the legacy copy); false without D1. */
  async remove(tenantId: string, id: string, legacyToo = true): Promise<boolean> {
    const ops = this.ops;
    if (!ops) return false;
    await ops.prepare('DELETE FROM tenant_records WHERE tenant_id = ? AND kind = ? AND id = ?').bind(tenantId, this.kind.collection, id).run();
    if (legacyToo) await this.legacy(tenantId).doc(id).delete();
    return true;
  }

  /**
   * Newest first: rows of one owner and/or created at or after `since`, D1 merged with Firestore
   * (skipped when `since` is after the move). null without D1. `legacy` narrows the Firestore query.
   */
  async list<T extends StoredRecord>(
    tenantId: string,
    q: { ownerId?: string; since?: string; limit?: number },
  ): Promise<T[] | null> {
    const ops = this.ops;
    if (!ops) return null;
    const where = ['tenant_id = ?', 'kind = ?'];
    const values: OpsValue[] = [tenantId, this.kind.collection];
    if (q.ownerId !== undefined) {
      where.push('owner_id = ?');
      values.push(q.ownerId);
    }
    if (q.since) {
      where.push('created_at >= ?');
      values.push(q.since);
    }
    const limit = Math.min(q.limit ?? MAX_ROWS, MAX_ROWS);
    const rows = await ops
      .prepare(`SELECT doc_json FROM tenant_records WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .bind(...values, limit)
      .all<{ doc_json: string }>();
    const fresh = rows.results.map((row) => JSON.parse(row.doc_json) as T);
    const moved = await this.movedAt(tenantId);
    if (moved && q.since && q.since >= moved) return fresh;
    let legacy: FirebaseFirestore.Query = this.legacy(tenantId);
    if (q.ownerId !== undefined && this.kind.ownerField) legacy = legacy.where(this.kind.ownerField, '==', q.ownerId);
    if (q.since) legacy = legacy.where('createdAt', '>=', q.since);
    // Only documents from before the move are legacy.
    if (moved && !q.ownerId) legacy = legacy.where('createdAt', '<', moved);
    const snapshot = await legacy.get();
    const old = snapshot.docs.map((doc) => ({ ...(doc.data() as T), id: doc.id }) as T);
    return mergeRecords(fresh, old).slice(0, limit);
  }

  /**
   * For kinds read as a whole (a notification centre): copies the tenant's Firestore documents into
   * D1 once (one read of the collection, no Firestore writes), so every later read is D1 only.
   * Returns the database, or null without D1.
   */
  async adopt(tenantId: string): Promise<OpsDatabase | null> {
    const ops = this.ops;
    if (!ops) return null;
    await moveOnce(ops, tenantId, `records_adopted:${this.kind.collection}`, async () => {
      const snapshot = await this.legacy(tenantId).get();
      const docs = snapshot.docs.map((doc) => ({ ...(doc.data() as StoredRecord), id: doc.id }));
      for (let start = 0; start < docs.length; start += 50) {
        // INSERT OR IGNORE: a row written to D1 meanwhile is newer than its Firestore copy.
        await ops.batch(docs.slice(start, start + 50).map((doc) => this.statement(ops, tenantId, doc, 'INSERT OR IGNORE')));
      }
      await tenantMarker(ops, tenantId, this.marker(), new Date().toISOString());
    });
    return ops;
  }

  /**
   * Read-decide-write on one D1 row, like a Firestore transaction on one document: `decide` gets
   * the current row (null if none) and returns the next one (null: delete, undefined: leave it)
   * and a result. The write only lands if the row is still what `decide` saw (compare and swap on
   * the stored JSON), else `decide` runs again. Errors thrown by `decide` propagate.
   * Returns `{ result }`, or null without D1.
   */
  async update<T extends StoredRecord, R>(
    tenantId: string,
    id: string,
    decide: (current: T | null) => { next?: T | null; result: R },
  ): Promise<{ result: R } | null> {
    const ops = this.ops;
    if (!ops) return null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await ops
        .prepare('SELECT doc_json FROM tenant_records WHERE tenant_id = ? AND kind = ? AND id = ?')
        .bind(tenantId, this.kind.collection, id)
        .first<{ doc_json: string }>();
      const { next, result } = decide(row ? (JSON.parse(row.doc_json) as T) : null);
      if (next === undefined) return { result };
      let changes: number;
      if (next === null) {
        if (!row) return { result };
        const done = await ops
          .prepare('DELETE FROM tenant_records WHERE tenant_id = ? AND kind = ? AND id = ? AND doc_json = ?')
          .bind(tenantId, this.kind.collection, id, row.doc_json)
          .run();
        changes = done.meta?.changes ?? 0;
      } else if (row) {
        const keep = typeof this.kind.keepDays === 'function' ? null : this.kind.keepDays;
        const done = await ops
          .prepare(
            `UPDATE tenant_records SET doc_json = ?, owner_id = ?, expires_at = COALESCE(?, expires_at)
             WHERE tenant_id = ? AND kind = ? AND id = ? AND doc_json = ?`,
          )
          .bind(
            JSON.stringify(next),
            this.kind.ownerField ? opsText((next as Record<string, unknown>)[this.kind.ownerField]) : null,
            keep ? new Date(Date.now() + keep * DAY_MS).toISOString() : null,
            tenantId,
            this.kind.collection,
            id,
            row.doc_json,
          )
          .run();
        changes = done.meta?.changes ?? 0;
      } else {
        const done = await this.statement(ops, tenantId, { ...next, id }, 'INSERT OR IGNORE').run();
        changes = done.meta?.changes ?? 0;
      }
      if (changes > 0) return { result };
    }
    throw new Error(`${this.kind.collection}/${id}: too much contention`);
  }

  /**
   * One owner's rows, D1 only: that owner's Firestore documents are copied over on the first call
   * (one equality query, no Firestore writes). For histories that are polled and never expire
   * (a chat). Newest first; null without D1.
   */
  async ownerRows<T extends StoredRecord>(tenantId: string, ownerId: string): Promise<T[] | null> {
    const ops = this.ops;
    const field = this.kind.ownerField;
    if (!ops || !field) return null;
    await moveOnce(ops, tenantId, `records_adopted:${this.kind.collection}:${ownerId}`, async () => {
      const snapshot = await this.legacy(tenantId).where(field, '==', ownerId).get();
      const docs = snapshot.docs.map((doc) => ({ ...(doc.data() as StoredRecord), id: doc.id }));
      for (let start = 0; start < docs.length; start += 50) {
        await ops.batch(docs.slice(start, start + 50).map((doc) => this.statement(ops, tenantId, doc, 'INSERT OR IGNORE')));
      }
    });
    const rows = await ops
      .prepare('SELECT doc_json FROM tenant_records WHERE tenant_id = ? AND kind = ? AND owner_id = ? ORDER BY created_at DESC, id DESC')
      .bind(tenantId, this.kind.collection, ownerId)
      .all<{ doc_json: string }>();
    return rows.results.map((row) => JSON.parse(row.doc_json) as T);
  }

  /** Every D1 row of the tenant (after `adopt`), newest first. */
  async all<T extends StoredRecord>(tenantId: string): Promise<T[]> {
    const ops = this.ops;
    if (!ops) return [];
    const rows = await ops
      .prepare('SELECT doc_json FROM tenant_records WHERE tenant_id = ? AND kind = ? ORDER BY created_at DESC, id DESC')
      .bind(tenantId, this.kind.collection)
      .all<{ doc_json: string }>();
    return rows.results.map((row) => JSON.parse(row.doc_json) as T);
  }
}

/** Newest first; an id in both lists is kept once (the first list's: D1 wins). */
export function mergeRecords<T extends StoredRecord>(fresh: T[], legacy: T[]): T[] {
  const byId = new Map<string, T>();
  for (const item of [...fresh, ...legacy]) if (!byId.has(item.id)) byId.set(item.id, item);
  return [...byId.values()].sort(
    (a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')) || b.id.localeCompare(a.id),
  );
}
