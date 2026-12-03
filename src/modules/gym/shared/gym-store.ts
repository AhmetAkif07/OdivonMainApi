import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import {
  BaseDocument,
  createBaseFields,
  isDeleted,
  omitUndefined,
  touchBaseFields,
} from '../../../shared/firestore/base-document';
import { paginateInMemory } from '../../../shared/http/paginate-memory';
import { decodeCursor, PagingQueryDto, resolveLimit } from '../../../shared/http/paging.dto';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { STATS_SOURCES } from '../stats/gym-stats.math';
import { trackStats } from '../stats/gym-stats.writer';
import { gymCollection, listUndeleted } from './gym-collection';
import { liveSnapshot } from '../../../shared/firestore/live-docs';

const RECENT_PAGE_SLACK = 20;

@Injectable()
export class GymStore {
  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
  ) {}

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

  /** Report counters (gymStats) follow writes to the collections they summarise. */
  private track(name: string, before: object | null, after: object | null) {
    if (!STATS_SOURCES.has(name)) return;
    void trackStats(this.firebase.db, this.tenantId(), [
      { collection: name, before: before as Record<string, unknown> | null, after: after as Record<string, unknown> | null },
    ]);
  }

  async getOrThrow<T extends BaseDocument>(name: string, id: string, code: ErrorCode, message: string): Promise<T> {
    const snapshot = await this.collection(name).doc(id).get();
    const item = snapshot.exists ? (snapshot.data() as T) : null;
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

  async page<T extends BaseDocument>(name: string, query: PagingQueryDto, filter?: (item: T) => boolean) {
    const items = await this.list<T>(name);
    const filtered = filter ? items.filter(filter) : items;
    return paginateInMemory(filtered, query.limit ?? 100, query.cursor);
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
