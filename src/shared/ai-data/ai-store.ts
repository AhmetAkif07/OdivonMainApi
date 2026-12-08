import { randomBytes } from 'crypto';
import { Logger } from '@nestjs/common';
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

const logger = new Logger('AiStore');
const MONGO_COOLDOWN_MS = 60_000;

let backend: AiBackend | null = null;
let mongoDownUntil = 0;

export function setAiBackend(value: AiBackend | null | undefined): void {
  backend = value ?? null;
  mongoDownUntil = 0;
}

export function aiBackendConfigured(): boolean {
  return backend !== null && Date.now() >= mongoDownUntil;
}

export function aiStore(firestore: Firestore): AiStore {
  return backend && Date.now() >= mongoDownUntil ? new MongoAiStore(backend, firestore) : firestoreAiStore(firestore);
}

function isMongoUnreachable(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return /proxy request failed|cannot connect to the specified address|Server selection timed out|connectTimeoutMS|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|MongoServerSelectionError|MongoNetwork/i.test(
    msg,
  );
}

function forFirestore(data: Doc): Doc {
  const out: Doc = {};
  for (const [k, v] of Object.entries(data)) {
    out[k] = v instanceof Increment ? FieldValue.increment(v.by) : v;
  }
  return out;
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
    readonly firestore: Firestore,
  ) {}

  fallbackStore(error: unknown): AiStore {
    mongoDownUntil = Date.now() + MONGO_COOLDOWN_MS;
    logger.warn(
      `MongoDB Atlas unreachable (${error instanceof Error ? error.message : String(error)}); falling back to Firestore for 60s`,
    );
    return firestoreAiStore(this.firestore);
  }

  collection(name: AiCollectionName): AiCollection {
    return new MongoQuery(this, name, {}, []);
  }

  async getAll(...refs: AiRef[]): Promise<AiSnap[]> {
    try {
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
    } catch (error) {
      if (!isMongoUnreachable(error)) throw error;
      const fs = this.fallbackStore(error);
      return fs.getAll(...(refs as MongoRef[]).map((ref) => fs.collection(ref.collection as AiCollectionName).doc(ref.id)));
    }
  }

  batch(): AiBatch {
    return new MixedBatch(this, this.firestore);
  }

  increment(by: number): unknown {
    return new Increment(by);
  }

  async transact<T>(ref: AiRef, decide: (data: Doc | undefined) => { patch: Doc; result: T }): Promise<T> {
    const target = ref as MongoRef;
    try {
      for (let attempt = 0; attempt < 5; attempt++) {
        const [raw] = await this.backend.find(target.collection, { filter: { _id: target.id }, limit: 1 });
        const data = raw ? withoutId(raw) : undefined;
        const { patch, result } = decide(data);
        if (!data) throw notFound(target);
        const op = { ...toUpdateOp(target.id, patch), expect: { status: data.status ?? null, updatedAt: data.updatedAt ?? null } };
        const { matched } = await this.backend.write(target.collection, [op]);
        if (matched) return result;
      }
      throw new Error(`Concurrent update on ${target.collection}/${target.id}`);
    } catch (error) {
      if (!isMongoUnreachable(error)) throw error;
      const fs = this.fallbackStore(error);
      return fs.transact(fs.collection(target.collection as AiCollectionName).doc(target.id), (data) => {
        const out = decide(data);
        return { patch: forFirestore(out.patch), result: out.result };
      });
    }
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
    try {
      const [doc] = await this.store.backend.find(this.collection, { filter: { _id: this.id }, limit: 1 });
      return snapshot(this, doc);
    } catch (error) {
      if (!isMongoUnreachable(error)) throw error;
      return this.store.fallbackStore(error).collection(this.collection as AiCollectionName).doc(this.id).get();
    }
  }

  async set(data: Doc, options?: { merge?: boolean }): Promise<unknown> {
    try {
      return await this.store.backend.write(this.collection, [toSetOp(this.id, data, options)]);
    } catch (error) {
      if (!isMongoUnreachable(error)) throw error;
      return this.store.fallbackStore(error).collection(this.collection as AiCollectionName).doc(this.id).set(forFirestore(data), options);
    }
  }

  async update(data: Doc): Promise<unknown> {
    try {
      const { matched } = await this.store.backend.write(this.collection, [toUpdateOp(this.id, data)]);
      if (!matched) throw notFound(this);
      return { matched };
    } catch (error) {
      if (!isMongoUnreachable(error)) throw error;
      return this.store.fallbackStore(error).collection(this.collection as AiCollectionName).doc(this.id).update(forFirestore(data));
    }
  }
}

class MongoQuery implements AiCollection {
  constructor(
    private readonly store: MongoAiStore,
    private readonly name: string,
    private readonly query: Omit<AiFindQuery, 'filter'> & { filter?: Doc },
    private readonly steps: ReadonlyArray<(q: AiQuery) => AiQuery>,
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
    return new MongoQuery(this.store, this.name, { ...this.query, filter }, [...this.steps, (q) => q.where(field, op, value)]);
  }

  orderBy(field: string, direction: 'asc' | 'desc' = 'asc'): AiQuery {
    return new MongoQuery(
      this.store,
      this.name,
      { ...this.query, sort: { ...(this.query.sort ?? {}), [field]: direction === 'desc' ? -1 : 1 } },
      [...this.steps, (q) => q.orderBy(field, direction)],
    );
  }

  limit(count: number): AiQuery {
    return new MongoQuery(this.store, this.name, { ...this.query, limit: count }, [...this.steps, (q) => q.limit(count)]);
  }

  select(...fields: string[]): AiQuery {
    return new MongoQuery(
      this.store,
      this.name,
      { ...this.query, projection: Object.fromEntries(fields.map((field) => [field, 1 as const])) },
      [...this.steps, (q) => q.select(...fields)],
    );
  }

  async get(): Promise<AiQuerySnap> {
    try {
      const docs = await this.store.backend.find(this.name, { ...this.query, filter: this.query.filter ?? {} });
      const snaps = docs.map((doc) => snapshot(new MongoRef(this.store, this.name, String(doc._id)), doc) as AiQueryDocSnap);
      return { docs: snaps, empty: snaps.length === 0, size: snaps.length };
    } catch (error) {
      if (!isMongoUnreachable(error)) throw error;
      let q: AiQuery = this.store.fallbackStore(error).collection(this.name as AiCollectionName);
      for (const step of this.steps) q = step(q);
      return q.get();
    }
  }
}

class MixedBatch implements AiBatch {
  private firestoreBatch: ReturnType<Firestore['batch']> | null = null;
  private readonly ai = new Map<string, AiWriteOp[]>();
  private readonly fallbackWrites: Array<{ ref: MongoRef; kind: 'set' | 'update'; data: Doc; options?: { merge?: boolean } }> = [];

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
    if (ref instanceof MongoRef) {
      this.queue(ref, toSetOp(ref.id, data, options));
      this.fallbackWrites.push({ ref, kind: 'set', data, options });
    } else this.fs().set(ref as never, data, options ?? {});
    return this;
  }

  update(ref: unknown, data: Doc): AiBatch {
    if (ref instanceof MongoRef) {
      this.queue(ref, toUpdateOp(ref.id, data));
      this.fallbackWrites.push({ ref, kind: 'update', data });
    } else this.fs().update(ref as never, data);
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
    const entries = [...this.ai.entries()];
    for (let i = 0; i < entries.length; i++) {
      const [collection, ops] = entries[i];
      try {
        await this.store.backend.write(collection, ops);
      } catch (error) {
        if (!isMongoUnreachable(error)) throw error;
        this.store.fallbackStore(error);
        const remaining = new Set(entries.slice(i).map(([name]) => name));
        const fsBatch = this.firestore.batch();
        for (const item of this.fallbackWrites) {
          if (!remaining.has(item.ref.collection)) continue;
          const docRef = this.firestore.collection(item.ref.collection).doc(item.ref.id);
          if (item.kind === 'set') fsBatch.set(docRef, forFirestore(item.data), item.options ?? {});
          else fsBatch.update(docRef, forFirestore(item.data));
        }
        await fsBatch.commit();
        return undefined;
      }
    }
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
