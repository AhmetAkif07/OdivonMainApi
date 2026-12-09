import { Injectable } from '@nestjs/common';
import { Timestamp, type CollectionReference } from 'firebase-admin/firestore';
import { publishLive } from '../../../shared/live/live-hub';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import {
  BaseDocument,
  createBaseFields,
  isDeleted,
  omitUndefined,
  touchBaseFields,
} from '../../../shared/firestore/base-document';
import { paginateInMemory } from '../../../shared/http/paginate-memory';
import { PaginatedResult } from '../../../shared/http/paginated.result';
import { decodeCursor, encodeCursor, PagingQueryDto, resolveLimit } from '../../../shared/http/paging.dto';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { STATS_SOURCES } from '../stats/gym-stats.math';
import { trackStats } from '../stats/gym-stats.writer';
import { changedSince } from './changes';
import { gymCollection, listUndeleted, withDocId } from './gym-collection';
import { liveSnapshot } from '../../../shared/firestore/live-docs';
import { AccessLog, AccessLogStore } from '../access/access-log.store';
import { RecordStore } from '../../../shared/ops-db/record-store';

const RECENT_PAGE_SLACK = 20;
/** Firestore's document id as an orderBy field (same as FieldPath.documentId()). */
const DOCUMENT_ID = '__name__';
const FILTERED_BATCH = 300;
/** How long a collection's "every document has field X" answer is trusted. */
const FIELD_CHECK_TTL_MS = 10 * 60_000;
const fieldChecks = new Map<string, { ok: boolean; at: number }>();

export function resetGymStoreFieldChecks(): void {
  fieldChecks.clear();
}

/**
 * True when every document of the collection stores `createdAt` as a string, so an ordered query
 * sees all of them. Two count() queries (about one read each per 1000 documents); a failed check
 * counts as false (the caller then reads the whole collection, as before).
 */
export async function allHaveCreatedAt(collection: CollectionReference): Promise<boolean> {
  const key = collection.path ? `${collection.path}|createdAt` : '';
  const cached = key ? fieldChecks.get(key) : undefined;
  if (cached && Date.now() - cached.at < FIELD_CHECK_TTL_MS) return cached.ok;
  let ok = false;
  try {
    const [all, dated] = await Promise.all([
      collection.count().get(),
      collection.where('createdAt', '>=', '').count().get(),
    ]);
    ok = all.data().count === dated.data().count;
  } catch {
    ok = false;
  }
  if (key) fieldChecks.set(key, { ok, at: Date.now() });
  return ok;
}

/**
 * True when every document of the collection stores `field` as a string or Timestamp, so a range
 * query on `field` alone sees every record and fallback fields (like `createdAt`) can be skipped.
 */
async function allHaveDateField(collection: CollectionReference, field: string): Promise<boolean> {
  const key = collection.path ? `${collection.path}|date:${field}` : '';
  const cached = key ? fieldChecks.get(key) : undefined;
  if (cached && Date.now() - cached.at < FIELD_CHECK_TTL_MS) return cached.ok;
  let ok = false;
  try {
    const [all, strings, stamps] = await Promise.all([
      collection.count().get(),
      collection.where(field, '>=', '').count().get(),
      collection.where(field, '>=', Timestamp.fromMillis(0)).count().get(),
    ]);
    ok = all.data().count > 0 && all.data().count === strings.data().count + stamps.data().count;
  } catch {
    ok = false;
  }
  if (key) fieldChecks.set(key, { ok, at: Date.now() });
  return ok;
}

export function memberNotificationStore(firebase: { readonly db: import('firebase-admin/firestore').Firestore }) {
  return new RecordStore(firebase, { collection: TENANT_COLLECTION.gymMemberNotifications, ownerField: 'userId', keepDays: 90 });
}

@Injectable()
export class GymStore {
  /** Turnstile events: D1 with the older Firestore ones merged in (see AccessLogStore). */
  readonly accessLogs: AccessLogStore;
  /** Member in-app notifications: D1 (kept 90 days), older Firestore ones merged in. */
  readonly notifications: RecordStore;

  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
  ) {
    this.accessLogs = new AccessLogStore(firebase);
    this.notifications = memberNotificationStore(firebase);
  }

  collection(name: string) {
    return gymCollection(this.firebase, this.tenantContext, name);
  }

  tenantId(): string {
    return this.tenantContext.getTenantId();
  }

  userId(): string {
    return this.tenantContext.getUserId();
  }

  async create<T extends BaseDocument>(name: string, fields: object): Promise<T> {
    const ref = this.collection(name).doc();
    const item = {
      ...createBaseFields(ref.id, this.userId()),
      tenantId: this.tenantId(),
      ...omitUndefined(fields as Record<string, unknown>),
    };
    await ref.set(item);
    this.track(name, null, item);
    return item as unknown as T;
  }

  /** A member's in-app notification (D1; Firestore without it). */
  async createNotification<T extends BaseDocument>(fields: object): Promise<T> {
    if (!this.notifications.ops) return this.create<T>(TENANT_COLLECTION.gymMemberNotifications, fields);
    const id = this.collection(TENANT_COLLECTION.gymMemberNotifications).doc().id;
    const item = { ...createBaseFields(id, this.userId()), tenantId: this.tenantId(), ...omitUndefined(fields as Record<string, unknown>) };
    await this.notifications.put(this.tenantId(), item as unknown as BaseDocument);
    return item as unknown as T;
  }

  /** One member's notifications, newest first (notifications written in transactions stay in Firestore). */
  async memberNotifications<T extends BaseDocument>(userId: string): Promise<T[]> {
    const items = await this.notifications.list<T>(this.tenantId(), { ownerId: userId });
    return items ? items.filter((item) => !isDeleted(item)) : this.listBy<T>(TENANT_COLLECTION.gymMemberNotifications, 'userId', userId);
  }

  async notification<T extends BaseDocument>(id: string): Promise<T | null> {
    const item = await this.notifications.get<T>(this.tenantId(), id);
    if (item !== undefined) return item && !isDeleted(item) ? item : null;
    const snapshot = await this.collection(TENANT_COLLECTION.gymMemberNotifications).doc(id).get();
    const data = snapshot.exists ? (snapshot.data() as T) : null;
    return data && !isDeleted(data) ? data : null;
  }

  /** Read receipts: the D1 row (a Firestore one is copied over, the copy wins on read). */
  async patchNotifications<T extends BaseDocument>(items: T[], patch: Record<string, unknown>): Promise<T[]> {
    const updated = items.map((item) => ({ ...item, ...patch }));
    if (!(await this.notifications.putMany(this.tenantId(), updated))) {
      const collection = this.collection(TENANT_COLLECTION.gymMemberNotifications);
      await Promise.all(items.map((item) => collection.doc(item.id).update(patch)));
    }
    return updated;
  }

  /** A manual / QR turnstile event, with the same base fields as `create`. */
  async createAccessLog<T extends BaseDocument>(fields: object): Promise<T> {
    const id = this.collection(TENANT_COLLECTION.gymAccessLogs).doc().id;
    const item = {
      ...createBaseFields(id, this.userId()),
      tenantId: this.tenantId(),
      ...omitUndefined(fields as Record<string, unknown>),
    } as unknown as AccessLog;
    const [result] = await this.accessLogs.insert(this.tenantId(), [item]);
    if (result === 'failed') throw new Error('Access log could not be written');
    this.track(TENANT_COLLECTION.gymAccessLogs, null, item);
    publishLive(this.tenantId(), ['gym.access'], { count: 1 });
    return item as unknown as T;
  }

  /** One member's turnstile events (all, or the newest `limit`), newest first. */
  async memberAccessLogs<T extends BaseDocument>(userId: string, limit?: number): Promise<T[]> {
    const logs = await this.accessLogs.forUser(this.tenantId(), userId, limit);
    return (logs as unknown as T[]).filter((item) => !isDeleted(item));
  }

  /** Newest-first page of turnstile events (optionally of one member), cursor format as `page`. */
  async pageAccessLogs(query: PagingQueryDto & { userId?: string }) {
    const limit = resolveLimit(query.limit ?? 100);
    let items: AccessLog[];
    if (query.userId) {
      items = await this.accessLogs.forUser(this.tenantId(), query.userId);
    } else {
      let upTo: string | undefined;
      if (query.cursor) {
        try {
          upTo = decodeCursor(query.cursor).createdAt;
        } catch {
          throw new AppException(ErrorCode.VALIDATION_ERROR, 'Invalid pagination cursor');
        }
      }
      // Headroom for soft-deleted rows and for rows sharing the cursor's timestamp.
      items = await this.accessLogs.recent(this.tenantId(), limit + 1 + RECENT_PAGE_SLACK, upTo);
    }
    const live = items.filter((item) => !isDeleted(item as unknown as BaseDocument)) as unknown as BaseDocument[];
    return paginateInMemory(live, limit, query.cursor);
  }

  /** Report counters (gymStats) follow writes to the collections they summarise. */
  private track(name: string, before: object | null, after: object | null) {
    if (!STATS_SOURCES.has(name)) return;
    void trackStats(this.firebase.db, this.tenantId(), [
      { collection: name, before: before as Record<string, unknown> | null, after: after as Record<string, unknown> | null },
    ]);
  }

  async getOrThrow<T extends BaseDocument>(name: string, id: string, code: ErrorCode, message: string): Promise<T> {
    const snapshot = await this.collection(name).doc(id).get();
    const item = snapshot.exists ? withDocId(snapshot.data() as T, snapshot.id) : null;
    if (!item || isDeleted(item)) {
      throw new AppException(code, message);
    }
    return item;
  }

  list<T extends BaseDocument>(name: string) {
    return listUndeleted<T>(this.collection(name));
  }

  /**
   * Documents whose `field` equals `value`, newest first. One equality filter needs no composite
   * index and reads only the matching documents, unlike `list` which reads the whole collection.
   */
  async listBy<T extends BaseDocument>(name: string, field: string, value: string): Promise<T[]> {
    const snapshot = await liveSnapshot(this.collection(name), (q) => q.where(field, '==', value));
    return snapshot.docs
      .map((doc) => doc.data() as T)
      .filter((item) => !isDeleted(item))
      .sort(
        (left, right) =>
          (right.createdAt ?? '').localeCompare(left.createdAt ?? '') || (right.id ?? '').localeCompare(left.id ?? ''),
      );
  }

  /**
   * The newest `limit` documents by `field` (descending), optionally only those before `before`.
   * Ordering and a range on the same field need no composite index; deleted ones are dropped.
   */
  async listNewest<T extends BaseDocument>(name: string, field: string, limit: number, before?: string): Promise<T[]> {
    let query = this.collection(name).orderBy(field, 'desc');
    if (before !== undefined) query = query.where(field, '<', before);
    const snapshot = await query.limit(limit).get();
    return snapshot.docs.map((doc) => doc.data() as T).filter((item) => !isDeleted(item));
  }

  /**
   * Documents whose string `field` is at or after `from` (e.g. bookings from today on). A single
   * range filter needs no composite index; deleted documents are dropped after the read.
   */
  async listFrom<T extends BaseDocument>(name: string, field: string, from: string): Promise<T[]> {
    const snapshot = await this.collection(name).where(field, '>=', from).get();
    return snapshot.docs.map((doc) => doc.data() as T).filter((item) => !isDeleted(item));
  }

  /**
   * Documents whose `field` falls in [from, to): one query per stored type, since Firestore ranges
   * do not cross types. ISO strings (or YYYY-MM-DD) and Timestamps (older records written by the
   * client SDK) are both found. Deleted documents are dropped after the read.
   */
  async listBetween<T extends BaseDocument>(name: string, field: string, fromDay: string, toDay: string): Promise<T[]> {
    const collection = this.collection(name);
    const [strings, stamps] = await Promise.all([
      collection.where(field, '>=', fromDay).where(field, '<', toDay).get(),
      collection
        .where(field, '>=', Timestamp.fromDate(new Date(`${fromDay}T00:00:00.000Z`)))
        .where(field, '<', Timestamp.fromDate(new Date(`${toDay}T00:00:00.000Z`)))
        .get(),
    ]);
    return [...strings.docs, ...stamps.docs].map((doc) => doc.data() as T).filter((item) => !isDeleted(item));
  }

  /**
   * Documents whose `field` is in [fromIso, toIso) for exact instants (the panel's local day
   * boundaries). Like `listBetween`: one range query per stored type (ISO strings and the older
   * Firestore Timestamps), served by the automatic single-field index, so it reads only the
   * documents in the range and needs no composite index. Deleted documents are dropped.
   */
  async listBetweenInstants<T extends BaseDocument>(name: string, field: string, fromIso: string, toIso: string): Promise<T[]> {
    const collection = this.collection(name);
    const [strings, stamps] = await Promise.all([
      collection.where(field, '>=', fromIso).where(field, '<', toIso).get(),
      collection
        .where(field, '>=', Timestamp.fromDate(new Date(fromIso)))
        .where(field, '<', Timestamp.fromDate(new Date(toIso)))
        .get(),
    ]);
    return [...strings.docs, ...stamps.docs]
      .map((doc) => withDocId(doc.data() as T, doc.id))
      .filter((item) => !isDeleted(item));
  }

  /**
   * Documents with any of `fields` in [fromDay, toDay), each once (e.g. accounting entries by
   * `entryDate` or, for entries without one, `createdAt`). When every document already stores the
   * primary field, fallback fields are skipped so records are not read twice.
   */
  async listBetweenAny<T extends BaseDocument>(name: string, fields: string[], fromDay: string, toDay: string): Promise<T[]> {
    const activeFields =
      fields.length > 1 && (await allHaveDateField(this.collection(name), fields[0])) ? [fields[0]] : fields;
    const lists = await Promise.all(activeFields.map((field) => this.listBetween<T>(name, field, fromDay, toDay)));
    const byId = new Map<string, T>();
    for (const item of lists.flat()) byId.set(item.id, item);
    return [...byId.values()];
  }

  /**
   * The newest `limit` documents whose `field` equals `value`. Uses the (field, createdAt) index
   * when it is deployed; until then it reads every match instead (still only that field's rows).
   */
  async listRecentBy<T extends BaseDocument>(name: string, field: string, value: string, limit: number): Promise<T[]> {
    try {
      const snapshot = await this.collection(name).where(field, '==', value).orderBy('createdAt', 'desc').limit(limit).get();
      return snapshot.docs.map((doc) => doc.data() as T).filter((item) => !isDeleted(item));
    } catch {
      return (await this.listBy<T>(name, field, value)).slice(0, limit);
    }
  }

  /** Documents written since the panel's cursor, deleted ones included (see changes.ts). */
  changes<T extends BaseDocument>(name: string, since: string) {
    return changedSince<T>(this.collection(name), since);
  }

  /**
   * Newest-first page (`createdAt`, then document id). Reads only the page's documents, plus the
   * deleted or filtered-out ones passed on the way, so following `nextCursor` to the end reads the
   * collection once instead of once per page. The cursor format is the one `paginateInMemory` uses.
   *
   * An ordered query leaves out documents without a string `createdAt`, so while a collection has
   * any (checked with two count() queries, remembered for a while), the whole collection is read
   * and paged in memory as before.
   */
  async page<T extends BaseDocument>(name: string, query: PagingQueryDto, filter?: (item: T) => boolean) {
    const collection = this.collection(name);
    if (!(await allHaveCreatedAt(collection))) {
      const items = await this.list<T>(name);
      return paginateInMemory(filter ? items.filter(filter) : items, query.limit ?? 100, query.cursor);
    }
    const limit = resolveLimit(query.limit ?? 100);
    let after: { createdAt: string; id: string } | undefined;
    if (query.cursor) {
      try {
        after = decodeCursor(query.cursor);
      } catch {
        throw new AppException(ErrorCode.VALIDATION_ERROR, 'Invalid pagination cursor');
      }
    }
    const found: { item: T; createdAt: string; id: string }[] = [];
    let batch = limit + 1;
    while (found.length <= limit) {
      let ordered = collection.orderBy('createdAt', 'desc').orderBy(DOCUMENT_ID, 'desc');
      if (after) ordered = ordered.startAfter(after.createdAt, after.id);
      const snapshot = await ordered.limit(batch).get();
      for (const doc of snapshot.docs) {
        const item = withDocId(doc.data() as T, doc.id);
        if (!isDeleted(item) && (!filter || filter(item))) found.push({ item, createdAt: String(item.createdAt), id: doc.id });
      }
      if (snapshot.docs.length < batch) break;
      const last = snapshot.docs[snapshot.docs.length - 1];
      after = { createdAt: String((last.data() as T).createdAt), id: last.id };
      // Filtered lists (one member's rows) may skip many documents: larger steps, fewer round trips.
      batch = FILTERED_BATCH;
    }
    const page = found.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = found.length > limit && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null;
    return new PaginatedResult(
      page.map((entry) => entry.item),
      limit,
      nextCursor,
    );
  }

  /**
   * Newest-first page that reads only about one page of documents (ordered by `createdAt`)
   * instead of the whole collection; for large, frequently polled collections such as logs.
   * The cursor format matches `page`.
   */
  async pageRecent<T extends BaseDocument>(name: string, query: PagingQueryDto) {
    const limit = resolveLimit(query.limit ?? 100);
    let recent = this.collection(name).orderBy('createdAt', 'desc');
    if (query.cursor) {
      let createdAt: string;
      try {
        createdAt = decodeCursor(query.cursor).createdAt;
      } catch {
        throw new AppException(ErrorCode.VALIDATION_ERROR, 'Invalid pagination cursor');
      }
      recent = recent.where('createdAt', '<=', createdAt);
    }
    // Headroom for soft-deleted rows and for rows sharing the cursor's timestamp.
    const snapshot = await recent.limit(limit + 1 + RECENT_PAGE_SLACK).get();
    const items = snapshot.docs
      .map((doc) => doc.data() as T)
      .filter((item) => !isDeleted(item))
      .sort(
        (left, right) =>
          (right.createdAt ?? '').localeCompare(left.createdAt ?? '') || (right.id ?? '').localeCompare(left.id ?? ''),
      );
    return paginateInMemory(items, limit, query.cursor);
  }

  async update<T extends BaseDocument>(
    name: string,
    id: string,
    code: ErrorCode,
    message: string,
    patch: object,
  ): Promise<T> {
    const current = await this.getOrThrow<T>(name, id, code, message);
    const updated = {
      ...current,
      ...omitUndefined(patch as Record<string, unknown>),
      ...touchBaseFields(this.userId()),
    } as T;
    await this.collection(name).doc(id).set(updated);
    this.track(name, current, updated);
    return updated;
  }

  async save<T extends BaseDocument>(name: string, item: T): Promise<T> {
    const updated = { ...item, ...touchBaseFields(this.userId()) };
    const ref = this.collection(name).doc(item.id);
    const before = STATS_SOURCES.has(name) ? ((await ref.get()).data() ?? null) : null;
    await ref.set(updated);
    this.track(name, before, updated);
    return updated;
  }

  async softDelete(name: string, id: string, code: ErrorCode, message: string) {
    const current = await this.getOrThrow(name, id, code, message);
    const deletedAt = new Date().toISOString();
    await this.collection(name)
      .doc(id)
      .update({
        deletedAt,
        ...touchBaseFields(this.userId()),
      });
    this.track(name, current, { ...current, deletedAt });
    return { id };
  }

  async upsertSingleton<T extends BaseDocument>(name: string, fields: object): Promise<T> {
    const id = this.tenantId();
    const ref = this.collection(name).doc(id);
    const snapshot = await ref.get();
    const base = snapshot.exists
      ? (snapshot.data() as T)
      : ({ ...createBaseFields(id, this.userId()), tenantId: this.tenantId() } as unknown as T);
    const item = {
      ...base,
      ...omitUndefined(fields as Record<string, unknown>),
      id,
      tenantId: this.tenantId(),
      ...touchBaseFields(this.userId()),
    } as T;
    await ref.set(item);
    return item;
  }

  async getSingleton<T extends BaseDocument>(name: string): Promise<T | null> {
    const snapshot = await this.collection(name).doc(this.tenantId()).get();
    const item = snapshot.exists ? (snapshot.data() as T) : null;
    if (!item || isDeleted(item)) {
      return null;
    }
    return item;
  }
}
