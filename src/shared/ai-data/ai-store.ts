import { randomBytes } from 'crypto';
import { DocumentReference, FieldValue, Firestore } from 'firebase-admin/firestore';
import { AiBackend, AiCollectionName, AiFindQuery, AiWriteOp, Doc } from './ai-backend';

/**
 * The AI research and sales collections (`aiLeads`, `aiResearchRuns`, the runner document in
 * `platformSettings`) behind the small part of the Firestore API the services use. With a Mongo
 * backend (Faz 3.2: Atlas, through the AiDataGateway Durable Object on Cloudflare) the calls go
 * there; without one (tests, local servers without MONGODB_URI, a Worker without the secret) they
 * are the plain Firestore calls they always were.
 */
export interface AiSnap {
  id: string;
  exists: boolean;
  ref: AiRef;
  data(): Doc | undefined;
}

export interface AiRef {
  id: string;
  get(): Promise<AiSnap>;
  set(data: Doc, options?: { merge?: boolean }): Promise<unknown>;
  update(data: Doc): Promise<unknown>;
}

/** A query result row always exists (like Firestore's QueryDocumentSnapshot). */
export interface AiQueryDocSnap extends AiSnap {
  data(): Doc;
}

export interface AiQuerySnap {
  docs: AiQueryDocSnap[];
  empty: boolean;
  size: number;
}

export type AiWhereOp = '==' | 'array-contains' | '>=' | '>' | '<=' | '<' | '!=';

export interface AiQuery {
  where(field: string, op: AiWhereOp, value: unknown): AiQuery;
  orderBy(field: string, direction?: 'asc' | 'desc'): AiQuery;
  limit(count: number): AiQuery;
  select(...fields: string[]): AiQuery;
  get(): Promise<AiQuerySnap>;
}

export interface AiCollection extends AiQuery {
  doc(id?: string): AiRef;
}

/** A batch that takes both Firestore refs and AI refs (the services mix them, e.g. an offer and its lead). */
export interface AiBatch {
  set(ref: unknown, data: Doc, options?: { merge?: boolean }): AiBatch;
  update(ref: unknown, data: Doc): AiBatch;
  delete(ref: unknown): AiBatch;
  commit(): Promise<unknown>;
}

export interface AiStore {
  readonly mongo: boolean;
  collection(name: AiCollectionName): AiCollection;
  getAll(...refs: AiRef[]): Promise<AiSnap[]>;
  batch(): AiBatch;
  /** `FieldValue.increment` for AI documents. */
  increment(by: number): unknown;
  /**
   * Read, decide, write without lost updates (a Firestore transaction or a Mongo compare-and-swap on
   * the document's `status` and `updatedAt`). `decide` may throw to refuse.
   */
  transact<T>(ref: AiRef, decide: (data: Doc | undefined) => { patch: Doc; result: T }): Promise<T>;
}

let backend: AiBackend | null = null;

export function setAiBackend(value: AiBackend | null | undefined): void {
  backend = value ?? null;
}

export function aiBackendConfigured(): boolean {
  return backend !== null;
}

export function aiStore(firestore: Firestore): AiStore {
  return backend ? new MongoAiStore(backend, firestore) : firestoreAiStore(firestore);
}

// ─── Firestore (no Mongo configured) ───────────────────────────────────────────

function firestoreAiStore(db: Firestore): AiStore {
  return {
    mongo: false,
    collection: (name) => db.collection(name) as unknown as AiCollection,
    getAll: (...refs) => (refs.length ? (db.getAll(...(refs as never[])) as unknown as Promise<AiSnap[]>) : Promise.resolve([])),
    batch: () => db.batch() as unknown as AiBatch,
    increment: (by) => FieldValue.increment(by),
    transact: (ref, decide) =>
      db.runTransaction(async (tx) => {
        const snap = await tx.get(ref as unknown as DocumentReference);
        const { patch, result } = decide(snap.exists ? (snap.data() as Doc) : undefined);
        tx.update(ref as unknown as DocumentReference, patch);
        return result;
      }),
  };
}

// ─── Mongo ────────────────────────────────────────────────────────────────────

class Increment {
  constructor(readonly by: number) {}
}

class MongoAiStore implements AiStore {
  readonly mongo = true;

  constructor(
    readonly backend: AiBackend,
    private readonly firestore: Firestore,
  ) {}

  collection(name: AiCollectionName): AiCollection {
    return new MongoQuery(this, name, {});
  }

  async getAll(...refs: AiRef[]): Promise<AiSnap[]> {
    const byCollection = new Map<string, MongoRef[]>();
    for (const ref of refs as MongoRef[]) {
      const list = byCollection.get(ref.collection) ?? [];
      list.push(ref);
      byCollection.set(ref.collection, list);
    }
    const found = new Map<string, Doc>();
    for (const [collection, list] of byCollection) {
      const ids = [...new Set(list.map((ref) => ref.id))];
      for (const doc of await this.backend.find(collection, { filter: { _id: { $in: ids } } })) {
        found.set(`${collection}/${String(doc._id)}`, doc);
      }
    }
    return (refs as MongoRef[]).map((ref) => snapshot(ref, found.get(`${ref.collection}/${ref.id}`)));
  }

  batch(): AiBatch {
    return new MixedBatch(this, this.firestore);
  }

  increment(by: number): unknown {
    return new Increment(by);
  }

  async transact<T>(ref: AiRef, decide: (data: Doc | undefined) => { patch: Doc; result: T }): Promise<T> {
    const target = ref as MongoRef;
    for (let attempt = 0; attempt < 5; attempt++) {
      const snap = await target.get();
      const data = snap.data();
      const { patch, result } = decide(data);
      if (!data) throw notFound(target);
      const op = { ...toUpdateOp(target.id, patch), expect: { status: data.status ?? null, updatedAt: data.updatedAt ?? null } };
      const { matched } = await this.backend.write(target.collection, [op]);
      if (matched) return result;
    }
    throw new Error(`Concurrent update on ${target.collection}/${target.id}`);
  }
}

class MongoRef implements AiRef {
  constructor(
    private readonly store: MongoAiStore,
    readonly collection: string,
    readonly id: string,
  ) {}

  get path(): string {
    return `${this.collection}/${this.id}`;
  }

  async get(): Promise<AiSnap> {
    const [doc] = await this.store.backend.find(this.collection, { filter: { _id: this.id }, limit: 1 });
    return snapshot(this, doc);
  }

  async set(data: Doc, options?: { merge?: boolean }): Promise<unknown> {
    return this.store.backend.write(this.collection, [toSetOp(this.id, data, options)]);
  }

  async update(data: Doc): Promise<unknown> {
    const { matched } = await this.store.backend.write(this.collection, [toUpdateOp(this.id, data)]);
    if (!matched) throw notFound(this);
    return { matched };
  }
}

class MongoQuery implements AiCollection {
  constructor(
    private readonly store: MongoAiStore,
    private readonly name: string,
    private readonly query: Omit<AiFindQuery, 'filter'> & { filter?: Doc },
  ) {}

  doc(id?: string): AiRef {
    return new MongoRef(this.store, this.name, id ?? autoId());
  }

  where(field: string, op: AiWhereOp, value: unknown): AiQuery {
    const condition =
      op === '==' || op === 'array-contains'
        ? value
        : { [{ '>=': '$gte', '>': '$gt', '<=': '$lte', '<': '$lt', '!=': '$ne' }[op]]: value };
    const filter = { ...(this.query.filter ?? {}) };
    filter[field] =
      filter[field] && typeof filter[field] === 'object' && typeof condition === 'object' && condition !== null
        ? { ...filter[field], ...condition }
        : condition;
    return new MongoQuery(this.store, this.name, { ...this.query, filter });
  }

  orderBy(field: string, direction: 'asc' | 'desc' = 'asc'): AiQuery {
    return new MongoQuery(this.store, this.name, { ...this.query, sort: { ...(this.query.sort ?? {}), [field]: direction === 'desc' ? -1 : 1 } });
  }

  limit(count: number): AiQuery {
    return new MongoQuery(this.store, this.name, { ...this.query, limit: count });
  }

  select(...fields: string[]): AiQuery {
    return new MongoQuery(this.store, this.name, { ...this.query, projection: Object.fromEntries(fields.map((field) => [field, 1 as const])) });
  }

  async get(): Promise<AiQuerySnap> {
    const docs = await this.store.backend.find(this.name, { ...this.query, filter: this.query.filter ?? {} });
    const snaps = docs.map((doc) => snapshot(new MongoRef(this.store, this.name, String(doc._id)), doc) as AiQueryDocSnap);
    return { docs: snaps, empty: snaps.length === 0, size: snaps.length };
  }
}

class MixedBatch implements AiBatch {
  private firestoreBatch: ReturnType<Firestore['batch']> | null = null;
  private readonly ai = new Map<string, AiWriteOp[]>();

  constructor(
    private readonly store: MongoAiStore,
    private readonly firestore: Firestore,
  ) {}

  private fs() {
    this.firestoreBatch ??= this.firestore.batch();
    return this.firestoreBatch;
  }

  private queue(ref: MongoRef, op: AiWriteOp) {
    const list = this.ai.get(ref.collection) ?? [];
    list.push(op);
    this.ai.set(ref.collection, list);
  }

  set(ref: unknown, data: Doc, options?: { merge?: boolean }): AiBatch {
    if (ref instanceof MongoRef) this.queue(ref, toSetOp(ref.id, data, options));
    else this.fs().set(ref as never, data, options ?? {});
    return this;
  }

  update(ref: unknown, data: Doc): AiBatch {
    if (ref instanceof MongoRef) this.queue(ref, toUpdateOp(ref.id, data));
    else this.fs().update(ref as never, data);
    return this;
  }

  delete(ref: unknown): AiBatch {
    if (ref instanceof MongoRef) throw new Error('Deleting AI documents is not supported');
    this.fs().delete(ref as never);
    return this;
  }

  /** Firestore first, then the AI documents (two stores, so not one atomic write). */
  async commit(): Promise<unknown> {
    if (this.firestoreBatch) await this.firestoreBatch.commit();
    for (const [collection, ops] of this.ai) await this.store.backend.write(collection, ops);
    return undefined;
  }
}

function snapshot(ref: MongoRef, doc: Doc | undefined): AiSnap {
  const data = doc ? withoutId(doc) : undefined;
  return { id: ref.id, exists: Boolean(doc), ref, data: () => data };
}

function withoutId(doc: Doc): Doc {
  const { _id: _ignored, ...rest } = doc;
  return rest;
}

function toSetOp(id: string, data: Doc, options?: { merge?: boolean }): AiWriteOp {
  return options?.merge ? { kind: 'merge', id, set: data } : { kind: 'replace', id, doc: data };
}

/** Firestore update fields (dot paths, increments) as a Mongo update. */
export function toUpdateOp(id: string, data: Doc): Extract<AiWriteOp, { kind: 'update' }> {
  const set: Doc = {};
  const inc: Record<string, number> = {};
  for (const [field, value] of Object.entries(data)) {
    if (value instanceof Increment) inc[field] = value.by;
    else set[field] = value;
  }
  return { kind: 'update', id, set, inc };
}

function notFound(ref: MongoRef): Error {
  return Object.assign(new Error(`NOT_FOUND: ${ref.path}`), { code: 5 });
}

const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Same shape as a Firestore auto id (20 characters). */
function autoId(): string {
  return Array.from(randomBytes(20), (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join('');
}
