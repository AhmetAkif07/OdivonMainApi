import { Logger } from '@nestjs/common';
import type { CollectionReference, Query, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { runInBackground } from '../http/background';

/**
 * Reads only the documents that are not soft-deleted, with the `deletedAt == null` filter inside
 * the Firestore query, so deleted documents are neither read nor billed.
 *
 * `where('deletedAt', '==', null)` only matches documents that store `deletedAt: null`; a document
 * without the field would silently disappear. So the filter is used only once a collection is
 * known to store `deletedAt` (null or a date string) on every document, checked with three
 * count() queries (about one read each) and remembered for a while per isolate. Until then the
 * collection is read as before, deleted rows are dropped in memory, and the documents missing the
 * field get `deletedAt: null` in the background (a one-time backfill per collection).
 *
 * `build` may add equality filters (served by Firestore's index merging). A range or orderBy on
 * another field needs a composite index that starts with `deletedAt` (firestore.indexes.json).
 */

const logger = new Logger('LiveDocs');
/** How long a collection's state is trusted before it is checked again. */
const CHECK_TTL_MS = 10 * 60_000;
const BACKFILL_BATCH = 400;
const state = new Map<string, { filtered: boolean; checkedAt: number; check?: Promise<boolean> }>();

type Build = (query: Query) => Query;
const identity: Build = (query) => query;

const deletedAtOf = (doc: QueryDocumentSnapshot): unknown => (doc.data() as Record<string, unknown> | undefined)?.['deletedAt'];

async function count(query: Query): Promise<number> {
  return (await query.count().get()).data().count;
}

/** True when every document stores `deletedAt` as null or a non-empty string. */
export async function storesDeletedAt(collection: CollectionReference): Promise<boolean> {
  const queries = [collection, collection.where('deletedAt', '==', null), collection.where('deletedAt', '>', '')];
  const [all, live, deleted] = await Promise.all(queries.map(count));
  return all === live + deleted;
}

function filtered(collection: CollectionReference): Promise<boolean> {
  if (!collection.path) return storesDeletedAt(collection).catch(() => false);
  const now = Date.now();
  const current = state.get(collection.path);
  if (current?.check) return current.check;
  if (current && now - current.checkedAt < CHECK_TTL_MS) return Promise.resolve(current.filtered);
  const entry = { filtered: false, checkedAt: now, check: undefined as Promise<boolean> | undefined };
  entry.check = storesDeletedAt(collection)
    .catch((error: unknown) => {
      logger.warn(`deletedAt check failed for ${collection.path}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    })
    .then((ok) => {
      entry.filtered = ok;
      entry.checkedAt = Date.now();
      entry.check = undefined;
      return ok;
    });
  state.set(collection.path, entry);
  return entry.check;
}

async function backfill(collection: CollectionReference, docs: QueryDocumentSnapshot[]): Promise<void> {
  const missing = docs.filter((doc) => {
    const value = deletedAtOf(doc);
    return value === undefined || value === '';
  });
  if (!missing.length) return;
  // The update only applies when the document is unchanged since it was read, so a soft delete
  // that lands meanwhile is never overwritten with null.
  const unchanged = (doc: QueryDocumentSnapshot) => (doc.updateTime ? { lastUpdateTime: doc.updateTime } : {});
  for (let start = 0; start < missing.length; start += BACKFILL_BATCH) {
    const chunk = missing.slice(start, start + BACKFILL_BATCH);
    const batch = collection.firestore.batch();
    chunk.forEach((doc) => batch.update(doc.ref, { deletedAt: null }, unchanged(doc)));
    try {
      await batch.commit();
    } catch {
      // One document changed: update the others one by one.
      await Promise.allSettled(chunk.map((doc) => doc.ref.update({ deletedAt: null }, unchanged(doc))));
    }
  }
  state.delete(collection.path);
  logger.log(`deletedAt: null filled on ${missing.length} documents of ${collection.path}`);
}

/** Documents of `collection` (narrowed by `build`) that are not soft-deleted. */
export async function liveDocs(collection: CollectionReference, build: Build = identity): Promise<QueryDocumentSnapshot[]> {
  if (await filtered(collection)) {
    const snapshot = await build(collection.where('deletedAt', '==', null)).get();
    return snapshot.docs;
  }
  const snapshot = await build(collection).get();
  void runInBackground(
    backfill(collection, snapshot.docs).catch((error: unknown) =>
      logger.warn(`deletedAt backfill failed for ${collection.path}: ${error instanceof Error ? error.message : String(error)}`),
    ),
  );
  return snapshot.docs.filter((doc) => !deletedAtOf(doc));
}

/** Data of the live documents (see `liveDocs`). */
export async function liveData<T>(collection: CollectionReference, build: Build = identity): Promise<T[]> {
  return (await liveDocs(collection, build)).map((doc) => doc.data() as T);
}

/** Tests only. */
export function resetLiveDocsState(): void {
  state.clear();
}

/** Drop-in for `await query.get()` when only `docs`, `size` and `empty` are used (see `liveDocs`). */
export async function liveSnapshot(
  collection: CollectionReference,
  build: Build = identity,
): Promise<{ docs: QueryDocumentSnapshot[]; size: number; empty: boolean }> {
  const docs = await liveDocs(collection, build);
  return { docs, size: docs.length, empty: docs.length === 0 };
}
