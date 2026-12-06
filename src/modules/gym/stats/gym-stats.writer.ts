import { Logger } from '@nestjs/common';
import { FieldValue, Firestore, Transaction } from 'firebase-admin/firestore';
import { AccessLogStore } from '../access/access-log.store';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { isDeleted } from '../../../shared/firestore/base-document';
import { runInBackground } from '../../../shared/http/background';
import { gymToday } from '../ops/receivables.math';
import { addDays } from '../reports/dashboard-summary.math';
import {
  addRecord,
  BranchResolver,
  branchResolver,
  counterFields,
  STATS_META_ID,
  STATS_SOURCES,
  StatsCounters,
  statsDelta,
  StatsMeta,
  StatsRecord,
} from './gym-stats.math';

const logger = new Logger('GymStats');
/** Days of turnstile history a rebuild reads (the longest check-in report needs 92). */
export const REBUILD_CHECK_IN_DAYS = 120;
const BATCH_LIMIT = 400;

export interface StatsChange {
  collection: string;
  before?: StatsRecord | null;
  after?: StatsRecord | null;
}

export const statsCollection = (db: Firestore, tenantId: string) =>
  db.collection(tenantCollectionPath(tenantId, TENANT_COLLECTION.gymStats));

/** Istanbul has no DST since 2016: a gym-local day starts at 21:00 UTC the previous day. */
const dayStart = (day: string) => new Date(`${day}T00:00:00+03:00`).toISOString();

/**
 * Counter changes of `changes`, looking up the member branch only for the records that count by
 * branch and carry no branch of their own.
 */
async function deltaFor(db: Firestore, tenantId: string, changes: StatsChange[]): Promise<Map<string, StatsCounters>> {
  const wanted = new Set<string>();
  const probe: BranchResolver = (record) => {
    const own = record['branchId'];
    if (typeof own === 'string' && own) return own;
    if (typeof record['userId'] === 'string' && record['userId']) wanted.add(record['userId']);
    return '';
  };
  const firstPass = statsDelta(changes, probe);
  if (!wanted.size) return firstPass;
  const members = db.collection(tenantCollectionPath(tenantId, TENANT_COLLECTION.gymMembers));
  const snapshots = await db.getAll(...[...wanted].map((id) => members.doc(id)));
  const branches = new Map(
    snapshots.map((snapshot) => {
      const data = snapshot.exists ? snapshot.data() : undefined;
      return [snapshot.id, data && !isDeleted(data as { deletedAt?: string | null }) ? ((data['branchId'] as string | null) ?? null) : null];
    }),
  );
  return statsDelta(changes, branchResolver(branches));
}

/** Applies the counter changes of some writes with atomic increments (safe under concurrency). */
export async function applyStatsChanges(db: Firestore, tenantId: string, changes: StatsChange[]): Promise<void> {
  const tracked = changes.filter((change) => STATS_SOURCES.has(change.collection));
  if (!tracked.length) return;
  const delta = await deltaFor(db, tenantId, tracked);
  if (!delta.size) return;
  const collection = statsCollection(db, tenantId);
  const updatedAt = new Date().toISOString();
  const batch = db.batch();
  for (const [id, counters] of delta) {
    batch.set(collection.doc(id), { ...counterFields(id, counters, (value) => FieldValue.increment(value)), updatedAt }, { merge: true });
  }
  await batch.commit();
}

/**
 * Updates the counters after a write, without delaying or failing the write itself. A missed
 * update only makes the reports drift until the next rebuild (`POST gym/reports/stats/rebuild`).
 */
export function trackStats(db: Firestore, tenantId: string, changes: StatsChange[]): Promise<void> {
  if (!changes.some((change) => STATS_SOURCES.has(change.collection))) return Promise.resolve();
  return runInBackground(
    applyStatsChanges(db, tenantId, changes).catch((error: unknown) => {
      logger.warn(`Report counters not updated for tenant ${tenantId}: ${error instanceof Error ? error.message : String(error)}`);
    }),
  );
}

/**
 * Stages the counter changes inside a transaction (after all of its reads), so they commit
 * together with the records. `memberBranches` gives the branch of the members involved.
 */
export function stageStatsInTransaction(
  db: Firestore,
  tx: Transaction,
  tenantId: string,
  changes: StatsChange[],
  memberBranches: Map<string, string | null | undefined>,
): void {
  const delta = statsDelta(changes, branchResolver(memberBranches));
  const collection = statsCollection(db, tenantId);
  const updatedAt = new Date().toISOString();
  for (const [id, counters] of delta) {
    tx.set(collection.doc(id), { ...counterFields(id, counters, (value) => FieldValue.increment(value)), updatedAt }, { merge: true });
  }
}

export async function readStatsMeta(db: Firestore, tenantId: string): Promise<StatsMeta | null> {
  const snapshot = await statsCollection(db, tenantId).doc(STATS_META_ID).get();
  return snapshot.exists ? (snapshot.data() as StatsMeta) : null;
}

export interface RebuildResult {
  coveredFrom: string;
  documents: number;
  removed: number;
  normalizedMembers: number;
}

/**
 * Recomputes every counter document of a tenant from the raw records (idempotent; also the
 * backfill for data written before the counters existed). Accounting entries and sales are read
 * in full, turnstile logs for the last REBUILD_CHECK_IN_DAYS days.
 *
 * It also fills `isArchived: false` / `deletedAt: null` on member documents missing them, so the
 * member count() queries (which can only match stored values) see every member.
 *
 * Writes that land while it runs can be lost from the counters; run it again at a quiet time if
 * the numbers look off.
 */
export async function rebuildStats(db: Firestore, tenantId: string, now = new Date()): Promise<RebuildResult> {
  const today = gymToday(now);
  const coveredFrom = addDays(today, -(REBUILD_CHECK_IN_DAYS - 1));
  const collection = statsCollection(db, tenantId);
  const metaRef = collection.doc(STATS_META_ID);
  await metaRef.set({ status: 'building', startedAt: now.toISOString(), coveredFrom }, { merge: true });

  const tenant = (name: string) => db.collection(tenantCollectionPath(tenantId, name));
  const [members, entries, sales, logs, existing] = await Promise.all([
    tenant(TENANT_COLLECTION.gymMembers).get(),
    tenant(TENANT_COLLECTION.gymAccountingEntries).get(),
    tenant(TENANT_COLLECTION.gymShopSales).get(),
    new AccessLogStore({ db }).range(tenantId, dayStart(coveredFrom)),
    collection.select().get(),
  ]);

  const memberBranches = new Map<string, string | null>();
  for (const doc of members.docs) {
    const data = doc.data();
    if (!isDeleted(data as { deletedAt?: string | null })) memberBranches.set(doc.id, (data['branchId'] as string | null) ?? null);
  }
  const branchOf = branchResolver(memberBranches);
  const counters = new Map<string, StatsCounters>();
  for (const log of logs) addRecord(counters, TENANT_COLLECTION.gymAccessLogs, log, branchOf);
  for (const doc of sales.docs) addRecord(counters, TENANT_COLLECTION.gymShopSales, doc.data(), branchOf);
  for (const doc of entries.docs) addRecord(counters, TENANT_COLLECTION.gymAccountingEntries, doc.data(), branchOf);

  const updatedAt = new Date().toISOString();
  const ops: ((batch: FirebaseFirestore.WriteBatch) => void)[] = [];
  for (const [id, value] of counters) {
    const ref = collection.doc(id);
    ops.push((batch) => batch.set(ref, { ...counterFields(id, value, (n) => n), updatedAt }));
  }
  let removed = 0;
  for (const doc of existing.docs) {
    if (doc.id === STATS_META_ID || counters.has(doc.id)) continue;
    removed += 1;
    ops.push((batch) => batch.delete(doc.ref));
  }
  let normalizedMembers = 0;
  for (const doc of members.docs) {
    const data = doc.data();
    const patch: Record<string, unknown> = {};
    if (typeof data['isArchived'] !== 'boolean') patch['isArchived'] = Boolean(data['isArchived']);
    if (data['deletedAt'] === undefined || data['deletedAt'] === '') patch['deletedAt'] = null;
    if (Object.keys(patch).length) {
      normalizedMembers += 1;
      ops.push((batch) => batch.update(doc.ref, patch));
    }
  }
  for (let start = 0; start < ops.length; start += BATCH_LIMIT) {
    const batch = db.batch();
    ops.slice(start, start + BATCH_LIMIT).forEach((op) => op(batch));
    await batch.commit();
  }
  const meta: StatsMeta = { status: 'ready', coveredFrom, rebuiltAt: updatedAt };
  await metaRef.set(meta);
  return { coveredFrom, documents: counters.size, removed, normalizedMembers };
}
