import type { CollectionReference } from 'firebase-admin/firestore';
import { Logger } from '@nestjs/common';
import { OpsDatabase, opsDatabase, OpsStatement, OpsValue, opsId } from '../ops-db/ops-db';
import { moveOnce } from '../ops-db/tenant-markers';

/**
 * Audit trails of every module in D1 (audit_logs, migrations/ops/0002). `source` is the Firestore
 * collection the entries used to go to (gymAuditLogs, hairAuditLogs, platformAuditLogs, ...); an
 * entry is kept as it was (`doc_json`), with the usual fields copied into columns for filtering.
 *
 * Without D1, or when a D1 write fails, the entry goes to that Firestore collection as before.
 * Entries written before the move stay in Firestore: readers merge them (see each module's list).
 */
export type AuditDoc = Record<string, unknown> & { id: string };

export interface AuditQuery {
  /** Tenant of the entries; omit for every tenant (platform screens). */
  tenantId?: string;
  entity?: string;
  entityId?: string;
  actorId?: string;
  action?: string;
  /** Gym: the member an entry was about (targetUserId or one of its memberIds). */
  memberId?: string;
  /** Equality on a top-level field of the entry that has no column (json_extract). */
  field?: { name: string; value: string };
  /** created_at >= from, <= to (inclusive), < before (exclusive). */
  from?: string;
  to?: string;
  before?: string;
  limit?: number;
}

const logger = new Logger('AuditLogStore');
const MAX_ROWS = 5000;
const str = (value: unknown): OpsValue => (value === undefined || value === null || value === '' ? null : String(value));

/** Column values of an entry; the field names differ per module. */
function columns(doc: Record<string, unknown>) {
  return {
    created_at: String(doc['createdAt'] ?? doc['timestamp'] ?? new Date().toISOString()),
    actor_id: str(doc['actorId'] ?? doc['userId'] ?? doc['adminUid']),
    action: str(doc['action'] ?? doc['event'] ?? doc['verb']),
    entity: str(doc['entity'] ?? doc['targetType']),
    entity_id: str(doc['entityId'] ?? doc['targetId']),
    target_id: str(doc['targetUserId']),
  };
}

function insertStatements(ops: OpsDatabase, source: string, tenantId: string | null, doc: AuditDoc): OpsStatement[] {
  const c = columns(doc);
  const tenant = tenantId ?? '';
  const statements = [
    ops
      .prepare(
        `INSERT OR IGNORE INTO audit_logs (tenant_id, source, id, created_at, actor_id, action, entity, entity_id, target_id, doc_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(tenant, source, doc.id, c.created_at, c.actor_id, c.action, c.entity, c.entity_id, c.target_id, JSON.stringify(doc)),
  ];
  const members = new Set<string>(
    [doc['targetUserId'], ...(Array.isArray(doc['memberIds']) ? (doc['memberIds'] as unknown[]) : [])]
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  );
  for (const member of members) {
    statements.push(
      ops
        .prepare('INSERT OR IGNORE INTO audit_log_members (tenant_id, source, member_id, id, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(tenant, source, member, doc.id, c.created_at),
    );
  }
  return statements;
}

/**
 * Stores one audit entry and returns it with its id. D1 when configured; otherwise, or if D1
 * fails, `fallback` (the module's Firestore collection). Throws only when both fail.
 */
export async function writeAuditLog(
  fallback: CollectionReference,
  source: string,
  tenantId: string | null,
  fields: Record<string, unknown>,
  ops: OpsDatabase | null = opsDatabase(),
): Promise<AuditDoc> {
  const doc = { ...fields, id: typeof fields['id'] === 'string' && fields['id'] ? fields['id'] : opsId() } as AuditDoc;
  if (ops) {
    try {
      await ops.batch(insertStatements(ops, source, tenantId, doc));
      return doc;
    } catch (error) {
      logger.warn(`Audit entry for ${source} not written to D1, using Firestore: ${(error as Error).message}`);
    }
  }
  await fallback.doc(doc.id).set(doc);
  return doc;
}

/** Entries matching `query`, newest first, or null when there is no D1 (Firestore only). */
export async function queryAuditLogs(source: string, query: AuditQuery = {}, ops: OpsDatabase | null = opsDatabase()): Promise<AuditDoc[] | null> {
  if (!ops) return null;
  const where = ['a.source = ?'];
  const values: OpsValue[] = [source];
  let from = 'audit_logs a';
  const add = (sql: string, value: OpsValue) => {
    where.push(sql);
    values.push(value);
  };
  if (query.tenantId !== undefined) add('a.tenant_id = ?', query.tenantId);
  if (query.memberId) {
    from = 'audit_log_members m JOIN audit_logs a ON a.tenant_id = m.tenant_id AND a.source = m.source AND a.id = m.id';
    add('m.member_id = ?', query.memberId);
    if (query.tenantId !== undefined) add('m.tenant_id = ?', query.tenantId);
  }
  if (query.entity) add('a.entity = ?', query.entity);
  if (query.entityId) add('a.entity_id = ?', query.entityId);
  if (query.actorId) add('a.actor_id = ?', query.actorId);
  if (query.action) add('a.action = ?', query.action);
  if (query.field) {
    where.push('json_extract(a.doc_json, ?) = ?');
    values.push(`$.${query.field.name}`, query.field.value);
  }
  if (query.from) add('a.created_at >= ?', query.from);
  if (query.to) add('a.created_at <= ?', query.to);
  if (query.before) add('a.created_at < ?', query.before);
  const limit = Math.min(Math.max(query.limit ?? MAX_ROWS, 1), MAX_ROWS);
  const rows = await ops
    .prepare(`SELECT a.doc_json AS doc FROM ${from} WHERE ${where.join(' AND ')} ORDER BY a.created_at DESC, a.id DESC LIMIT ?`)
    .bind(...values, limit)
    .all<{ doc: string }>();
  return rows.results.map((row) => JSON.parse(row.doc) as AuditDoc);
}

/** Rewrites matching D1 entries (e.g. KVKK anonymisation); returns how many changed. */
export async function patchAuditLogs(
  source: string,
  tenantId: string,
  query: Pick<AuditQuery, 'entity' | 'entityId'>,
  patch: Record<string, unknown>,
  ops: OpsDatabase | null = opsDatabase(),
): Promise<number> {
  const docs = await queryAuditLogs(source, { ...query, tenantId }, ops);
  if (!ops || !docs?.length) return 0;
  await ops.batch(
    docs.map((doc) =>
      ops
        .prepare('UPDATE audit_logs SET doc_json = ? WHERE tenant_id = ? AND source = ? AND id = ?')
        .bind(JSON.stringify({ ...doc, ...patch }), tenantId, source, doc.id),
    ),
  );
  return docs.length;
}

/** Newest first by createdAt (or timestamp), then id; entries present in both lists kept once. */
export function mergeAuditLogs<T extends { id?: unknown }>(...lists: T[][]): T[] {
  const byId = new Map<string, T>();
  for (const item of lists.flat()) byId.set(String(item.id), byId.get(String(item.id)) ?? item);
  const at = (item: T) => String((item as Record<string, unknown>)['createdAt'] ?? (item as Record<string, unknown>)['timestamp'] ?? '');
  return [...byId.values()].sort((a, b) => at(b).localeCompare(at(a)) || String(b.id).localeCompare(String(a.id)));
}

type LegacyDoc = { id: string; data(): Record<string, unknown> | undefined };
const legacyDocs = (docs: LegacyDoc[]): AuditDoc[] => docs.map((doc) => ({ ...(doc.data() ?? {}), id: doc.id }) as AuditDoc);

/** Every entry about one entity: D1 plus the Firestore entries from before the move (one equality query). */
export async function auditForEntity(collection: CollectionReference, source: string, tenantId: string, entityId: string): Promise<AuditDoc[]> {
  const [fresh, legacy] = await Promise.all([
    queryAuditLogs(source, { tenantId, entityId }),
    collection.where('entityId', '==', entityId).get(),
  ]);
  return mergeAuditLogs(fresh ?? [], legacyDocs(legacy.docs));
}

/** The newest `limit` entries: D1 plus the newest Firestore entries from before the move. */
export async function latestAuditLogs(collection: CollectionReference, source: string, tenantId: string, limit: number): Promise<AuditDoc[]> {
  const [fresh, legacy] = await Promise.all([
    queryAuditLogs(source, { tenantId, limit }),
    collection.orderBy('createdAt', 'desc').limit(limit).get(),
  ]);
  return mergeAuditLogs(fresh ?? [], legacyDocs(legacy.docs)).slice(0, limit);
}

/**
 * Copies a root audit collection (e.g. `platformAuditLogs`) from Firestore into D1 once (`INSERT OR
 * IGNORE`), recorded in `tenant_markers`. Afterwards readers query D1 alone (0 Firestore reads).
 */
export async function adoptAuditCollection(
  collection: CollectionReference,
  source: string,
  ops: OpsDatabase | null = opsDatabase(),
): Promise<boolean> {
  if (!ops) return false;
  try {
    await moveOnce(ops, '', `audit_adopted:${source}`, async () => {
      const snapshot = await collection.get();
      const statements: OpsStatement[] = [];
      for (const raw of snapshot.docs) {
        const data = raw.data() ?? {};
        const doc = { ...data, id: typeof data['id'] === 'string' && data['id'] ? String(data['id']) : raw.id } as AuditDoc;
        const tenantId = typeof data['tenantId'] === 'string' && data['tenantId'] ? data['tenantId'] : null;
        statements.push(...insertStatements(ops, source, tenantId, doc));
      }
      for (let i = 0; i < statements.length; i += 50) {
        await ops.batch(statements.slice(i, i + 50));
      }
    });
    return true;
  } catch (error) {
    logger.warn(`Audit adoption for ${source} failed, keeping Firestore merge: ${(error as Error).message}`);
    return false;
  }
}
