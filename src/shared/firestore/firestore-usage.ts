import { AsyncLocalStorage } from 'async_hooks';

/**
 * Billable Firestore operations of one request or cron run, for the panel's "Trafik Analizi".
 *
 * The Worker entry (worker/index.mjs) runs each request and cron inside `withFirestoreUsage`, and
 * `installFirestoreUsageCounter` wraps the Firestore SDK once so every read and write adds to the
 * counter of the call that made it. Counts follow Firestore billing: a query costs one read per
 * returned document and at least one, `getAll` one read per requested document, an aggregation
 * (count/sum/avg) at least one, a commit one write or delete per operation.
 *
 * Work a request leaves running after the response (runInBackground) still counts, but the point
 * is already written by then, so the numbers are a lower bound for writes such as audit logs.
 */
export interface FirestoreUsage {
  reads: number;
  writes: number;
  deletes: number;
}

const usageAls = new AsyncLocalStorage<FirestoreUsage>();

export function newFirestoreUsage(): FirestoreUsage {
  return { reads: 0, writes: 0, deletes: 0 };
}

export function withFirestoreUsage<T>(usage: FirestoreUsage, fn: () => T): T {
  return usageAls.run(usage, fn);
}

export function currentFirestoreUsage(): FirestoreUsage | undefined {
  return usageAls.getStore();
}

/** `r=12;w=1;d=0`: the debug response header (FIRESTORE_USAGE_HEADER=true). */
export function formatFirestoreUsage(usage: FirestoreUsage): string {
  return `r=${usage.reads};w=${usage.writes};d=${usage.deletes}`;
}

// ------------------------------------------------------------------------------- write listeners

/** Called after a commit succeeded, with the written document paths (`users/u1`, `tenants/t1/roles/r1`). */
export type WriteListener = (paths: string[]) => void;
const writeListeners = new Set<WriteListener>();

/**
 * Lets in-memory caches drop what this isolate just changed (shared/auth/auth-cache). Runs for every
 * successful commit, request or not. Returns an unsubscribe function.
 */
export function onDocumentsWritten(listener: WriteListener): () => void {
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
}

function notifyWritten(paths: string[]): void {
  if (paths.length === 0) return;
  for (const listener of writeListeners) {
    try {
      listener(paths);
    } catch {
      // A cache listener must never fail a write.
    }
  }
}

// ------------------------------------------------------------------------------------ SDK hooks

type Proto = Record<string | symbol, unknown>;
type Ctor = { prototype: object };

/** The SDK classes to wrap (firebase-admin/firestore re-exports @google-cloud/firestore's). */
export interface FirestoreClasses {
  Firestore: Ctor;
  Query: Ctor;
  /** Not exported at runtime by the SDK: when missing, taken from the first Query.aggregate() result. */
  AggregateQuery?: Ctor;
  CollectionReference: Ctor;
  DocumentReference: Ctor;
  Transaction: Ctor;
  WriteBatch: Ctor;
}

const WRAPPED = Symbol.for('odivon.firestoreUsage.wrapped');
const DELETES = Symbol.for('odivon.firestoreUsage.deletes');

function safely(fn: () => void): void {
  try {
    fn();
  } catch {
    // Counting must never affect a Firestore call.
  }
}

/** Wraps an async SDK method; `count` runs on success only (failed calls are not billed). */
function wrapAsync(
  ctor: Ctor | undefined,
  name: string,
  count: (usage: FirestoreUsage, result: unknown, args: unknown[]) => void,
): void {
  const proto = ctor?.prototype as Proto | undefined;
  const original = proto?.[name] as ((...args: unknown[]) => unknown) & { [WRAPPED]?: boolean };
  if (!proto || typeof original !== 'function' || original[WRAPPED]) return;
  const wrapped = function (this: Proto, ...args: unknown[]): unknown {
    const usage = usageAls.getStore();
    if (!usage) return original.apply(this, args);
    const result = original.apply(this, args);
    if (!result || typeof (result as Promise<unknown>).then !== 'function') return result;
    return (result as Promise<unknown>).then((value) => {
      safely(() => count(usage, value, args));
      return value;
    });
  };
  (wrapped as typeof original)[WRAPPED] = true;
  proto[name] = wrapped;
}

/** Wraps a sync SDK method; `after` runs once it returned. */
function wrapSync(ctor: Ctor | undefined, name: string, after: (self: Proto, result: unknown) => void): void {
  const proto = ctor?.prototype as Proto | undefined;
  const original = proto?.[name] as ((...args: unknown[]) => unknown) & { [WRAPPED]?: boolean };
  if (!proto || typeof original !== 'function' || original[WRAPPED]) return;
  const wrapped = function (this: Proto, ...args: unknown[]): unknown {
    const result = original.apply(this, args);
    safely(() => after(this, result));
    return result;
  };
  (wrapped as typeof original)[WRAPPED] = true;
  proto[name] = wrapped;
}

const docs = (value: unknown): number => (Array.isArray(value) ? value.length : 1);

/**
 * Idempotent. Hooks the internal `_get` of queries and aggregations because both `get()` and
 * transactional reads go through it, and `WriteBatch._commit` because batches, single-document
 * writes and transaction commits all end there.
 */
export function installFirestoreUsageCounter(classes: FirestoreClasses): void {
  const { Firestore, Query, AggregateQuery, CollectionReference, DocumentReference, Transaction, WriteBatch } = classes;

  wrapAsync(Query, '_get', (u, value) => {
    const size = (value as { result?: { size?: number } } | undefined)?.result?.size ?? 0;
    u.reads += Math.max(1, size);
  });
  const hookAggregate = (ctor: Ctor | undefined) =>
    wrapAsync(ctor, '_get', (u) => {
      u.reads += 1;
    });
  if (AggregateQuery) hookAggregate(AggregateQuery);
  else {
    // count()/sum()/average() all build their AggregateQuery through aggregate().
    let found = false;
    wrapSync(Query, 'aggregate', (_self, result) => {
      if (found || !result) return;
      found = true;
      hookAggregate((result as object).constructor as Ctor);
    });
  }
  // DocumentReference.get() calls Firestore.getAll, so it is counted there.
  wrapAsync(Firestore, 'getAll', (u, value) => {
    u.reads += docs(value);
  });
  wrapAsync(Transaction, 'getAll', (u, value) => {
    u.reads += docs(value);
  });
  // Transactional queries reach Query._get; only a single document read needs counting here.
  wrapAsync(Transaction, 'get', (u, _value, args) => {
    if (DocumentReference && args[0] instanceof (DocumentReference as unknown as new () => object)) u.reads += 1;
  });
  // Firestore.listCollections() delegates to the root DocumentReference's, counted here.
  wrapAsync(DocumentReference, 'listCollections', (u) => {
    u.reads += 1;
  });
  wrapAsync(CollectionReference, 'listDocuments', (u, value) => {
    u.reads += Math.max(1, docs(value));
  });

  wrapSync(WriteBatch, 'delete', (self) => {
    self[DELETES] = ((self[DELETES] as number | undefined) ?? 0) + 1;
  });
  wrapSync(WriteBatch, '_reset', (self) => {
    self[DELETES] = 0;
  });
  wrapCommit(WriteBatch);
}

/**
 * Counts the commit's writes/deletes (inside a counter) and, outside one too, tells the write
 * listeners which documents changed. The ops are read before the call: _commit empties them.
 */
function wrapCommit(ctor: Ctor | undefined): void {
  const proto = ctor?.prototype as Proto | undefined;
  const original = proto?._commit as ((...args: unknown[]) => unknown) & { [WRAPPED]?: boolean };
  if (!proto || typeof original !== 'function' || original[WRAPPED]) return;
  const wrapped = function (this: Proto, ...args: unknown[]): unknown {
    let ops: { docPath?: unknown }[] = [];
    let deletes = 0;
    safely(() => {
      ops = Array.isArray(this._ops) ? [...(this._ops as { docPath?: unknown }[])] : [];
      deletes = Math.min(ops.length, (this[DELETES] as number | undefined) ?? 0);
      this[DELETES] = 0;
    });
    const usage = usageAls.getStore();
    const result = original.apply(this, args);
    if (!result || typeof (result as Promise<unknown>).then !== 'function') return result;
    return (result as Promise<unknown>).then((value) => {
      safely(() => {
        if (usage) {
          usage.writes += ops.length - deletes;
          usage.deletes += deletes;
        }
      });
      if (writeListeners.size > 0) {
        safely(() => notifyWritten(ops.map((op) => op.docPath).filter((p): p is string => typeof p === 'string')));
      }
      return value;
    });
  };
  (wrapped as typeof original)[WRAPPED] = true;
  proto._commit = wrapped;
}
