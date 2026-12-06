/**
 * In-memory Firestore with the subset of the Admin SDK used by the services under test (tests only;
 * excluded from the build). Transactions are serialised like conflicting Firestore transactions and
 * their writes apply at commit.
 */

export type Data = Record<string, unknown>;
type Filter = { field: string; op: '==' | 'in' | '<' | '<=' | '>=' | '>'; value: unknown };
type Order = { field: string; dir: 'asc' | 'desc' };

function firestoreError(code: number, message: string) {
  return Object.assign(new Error(message), { code });
}

export interface FakeSnapshot {
  id: string;
  ref: FakeDocRef;
  exists: boolean;
  data(): Data | undefined;
}

export class FakeFirestore {
  /** The most recently created instance (lets the fake Mongo backend share a test's documents). */
  static latest: FakeFirestore | null = null;
  readonly docs = new Map<string, Data>();
  constructor() {
    FakeFirestore.latest = this;
  }
  private lock: Promise<unknown> = Promise.resolve();
  private seq = 0;

  collection(path: string) {
    return new FakeQuery(this, path, [], undefined);
  }

  doc(path: string) {
    return new FakeDocRef(this, path);
  }

  nextId() {
    this.seq += 1;
    return `auto${String(this.seq).padStart(4, '0')}`;
  }

  async getAll(...refs: FakeDocRef[]) {
    return refs.map((ref) => ref.snapshot());
  }

  batch() {
    const ops: (() => void)[] = [];
    const batch = {
      update: (ref: FakeDocRef, data: Data) => {
        ops.push(() => ref.applyUpdate(data));
        return batch;
      },
      set: (ref: FakeDocRef, data: Data) => {
        ops.push(() => this.docs.set(ref.path, { ...data }));
        return batch;
      },
      delete: (ref: FakeDocRef) => {
        ops.push(() => this.docs.delete(ref.path));
        return batch;
      },
      commit: async () => {
        ops.forEach((op) => op());
      },
    };
    return batch;
  }

  runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    const run = this.lock.then(async () => {
      const writes: (() => void)[] = [];
      const tx = {
        get: async (target: FakeDocRef | FakeQuery) =>
          target instanceof FakeDocRef ? target.snapshot() : target.snapshotQuery(),
        getAll: async (...refs: FakeDocRef[]) => refs.map((ref) => ref.snapshot()),
        set: (ref: FakeDocRef, data: Data) => writes.push(() => this.docs.set(ref.path, { ...data })),
        update: (ref: FakeDocRef, data: Data) => writes.push(() => ref.applyUpdate(data)),
        create: (ref: FakeDocRef, data: Data) => writes.push(() => this.docs.set(ref.path, { ...data })),
        delete: (ref: FakeDocRef) => writes.push(() => this.docs.delete(ref.path)),
      };
      const result = await fn(tx);
      writes.forEach((write) => write());
      return result;
    });
    this.lock = run.catch(() => undefined);
    return run;
  }
}

export class FakeDocRef {
  constructor(
    private readonly db: FakeFirestore,
    readonly path: string,
  ) {}

  get id() {
    return this.path.split('/').at(-1)!;
  }

  get ref() {
    return this;
  }

  get firestore() {
    return this.db;
  }

  snapshot(): FakeSnapshot {
    const data = this.db.docs.get(this.path);
    return { id: this.id, ref: this, exists: data !== undefined, data: () => (data ? { ...data } : undefined) };
  }

  async get(): Promise<FakeSnapshot> {
    return this.snapshot();
  }

  async set(data: Data) {
    this.db.docs.set(this.path, { ...data });
  }

  async create(data: Data) {
    if (this.db.docs.has(this.path)) throw firestoreError(6, '6 ALREADY_EXISTS: Document already exists');
    this.db.docs.set(this.path, { ...data });
  }

  async update(data: Data) {
    this.applyUpdate(data);
  }

  async delete() {
    this.db.docs.delete(this.path);
  }

  /** Direct sub-collections that hold at least one document, like Firestore's listCollections. */
  async listCollections() {
    const prefix = `${this.path}/`;
    const names = new Set<string>();
    for (const key of this.db.docs.keys()) {
      if (!key.startsWith(prefix)) continue;
      const parts = key.slice(prefix.length).split('/');
      if (parts.length === 2) names.add(parts[0]);
    }
    return [...names].map((name) => this.db.collection(`${this.path}/${name}`));
  }

  applyUpdate(data: Data) {
    const current = this.db.docs.get(this.path);
    if (!current) throw firestoreError(5, '5 NOT_FOUND');
    this.db.docs.set(this.path, { ...current, ...data });
  }
}

export class FakeQuery {
  constructor(
    private readonly db: FakeFirestore,
    private readonly collectionPath: string,
    private readonly filters: Filter[],
    private readonly max: number | undefined,
    private readonly orders: Order[] = [],
    private readonly after?: unknown[],
  ) {}

  get firestore() {
    return this.db;
  }

  /** Collection path (like CollectionReference.path; also set on filtered queries here). */
  get path() {
    return this.collectionPath;
  }

  doc(id?: string) {
    return new FakeDocRef(this.db, `${this.collectionPath}/${id ?? this.db.nextId()}`);
  }

  where(field: string, op: Filter['op'], value: unknown) {
    return new FakeQuery(this.db, this.collectionPath, [...this.filters, { field, op, value }], this.max, this.orders, this.after);
  }

  limit(max: number) {
    return new FakeQuery(this.db, this.collectionPath, this.filters, max, this.orders, this.after);
  }

  /** Field selection is a no-op: tests read whole documents. */
  select(..._fields: string[]) {
    return this;
  }

  /**
   * Sorts by the ordered fields in turn (`__name__` is the document id, dotted paths reach into
   * maps). Unlike Firestore, documents that lack the field stay in (sorted as empty) so that small
   * test fixtures need not carry every field.
   */
  orderBy(field: string | { toString(): string }, dir: 'asc' | 'desc' = 'asc') {
    const orders = [...this.orders, { field: String(field), dir }];
    return new FakeQuery(this.db, this.collectionPath, this.filters, this.max, orders, this.after);
  }

  /** Starts after the given values of the orderBy fields (in the same order). */
  startAfter(...values: unknown[]) {
    return new FakeQuery(this.db, this.collectionPath, this.filters, this.max, this.orders, values);
  }

  private compare(left: FakeSnapshot, right: FakeSnapshot | unknown[]): number {
    for (let index = 0; index < this.orders.length; index++) {
      const { field, dir } = this.orders[index];
      const other = Array.isArray(right) ? right[index] : orderValue(right, field);
      if (other === undefined) return 0;
      const diff = compareValues(orderValue(left, field), other);
      if (diff !== 0) return dir === 'desc' ? -diff : diff;
    }
    return 0;
  }

  snapshotQuery() {
    const prefix = `${this.collectionPath}/`;
    const docs = [...this.db.docs.keys()]
      .filter((key) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
      .map((key) => new FakeDocRef(this.db, key).snapshot())
      .filter((snapshot) => this.filters.every((filter) => matches(snapshot.data()!, filter)))
      .sort((left, right) => this.compare(left, right))
      .filter((snapshot) => !this.after || this.compare(snapshot, this.after) > 0)
      .slice(0, this.max ?? Infinity);
    return { docs, size: docs.length, empty: docs.length === 0 };
  }

  async get() {
    return this.snapshotQuery();
  }

  count() {
    return { get: async () => ({ data: () => ({ count: this.snapshotQuery().size }) }) };
  }
}

function orderValue(snapshot: FakeSnapshot, field: string): unknown {
  if (field === '__name__') return snapshot.id;
  return field.split('.').reduce<unknown>((value, key) => (value as Data | undefined)?.[key], snapshot.data()) ?? '';
}

function compareValues(left: unknown, right: unknown): number {
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0;
}

function matches(data: Data, filter: Filter) {
  const value = data[filter.field];
  if (filter.op === '==') return value === filter.value;
  if (filter.op === 'in') return (filter.value as unknown[]).includes(value);
  if (filter.op === '>=') return value !== null && value !== undefined && String(value) >= String(filter.value);
  if (filter.op === '>') return value !== null && value !== undefined && typeof value === typeof filter.value && String(value) > String(filter.value);
  if (filter.op === '<=') return value !== null && value !== undefined && String(value) <= String(filter.value);
  return value !== null && value !== undefined && String(value) < String(filter.value);
}
