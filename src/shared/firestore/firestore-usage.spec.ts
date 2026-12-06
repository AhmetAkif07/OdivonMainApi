import * as admin from 'firebase-admin/firestore';
import {
  FirestoreClasses,
  currentFirestoreUsage,
  formatFirestoreUsage,
  installFirestoreUsageCounter,
  newFirestoreUsage,
  onDocumentsWritten,
  withFirestoreUsage,
} from './firestore-usage';

/** Minimal stand-ins with the SDK's method names, so no network is needed. */
function fakeClasses() {
  class DocumentReference {
    constructor(readonly path: string) {}
    async listCollections() {
      return [];
    }
  }
  class Query {
    constructor(readonly size: number) {}
    async _get() {
      return { result: { size: this.size } };
    }
    aggregate() {
      return new AggregateQuery();
    }
    count() {
      return this.aggregate();
    }
  }
  class CollectionReference extends Query {
    async listDocuments() {
      return [new DocumentReference('a'), new DocumentReference('b'), new DocumentReference('c')];
    }
  }
  class AggregateQuery {
    async _get() {
      return { result: { count: 5000 } };
    }
  }
  class Firestore {
    async getAll(...refs: DocumentReference[]) {
      return refs.map(() => ({ exists: true }));
    }
    listCollections() {
      return new DocumentReference('').listCollections();
    }
  }
  class Transaction {
    async get(refOrQuery: DocumentReference | Query) {
      return refOrQuery instanceof Query ? refOrQuery._get() : { exists: true };
    }
    async getAll(...refs: DocumentReference[]) {
      return refs.map(() => ({ exists: true }));
    }
  }
  class WriteBatch {
    _ops: string[] = [];
    set() {
      this._ops.push('set');
      return this;
    }
    delete() {
      this._ops.push('delete');
      return this;
    }
    _reset() {
      this._ops = [];
    }
    async _commit() {
      if (this._ops.includes('fail')) throw new Error('RESOURCE_EXHAUSTED');
      this._ops.splice(0);
      return [];
    }
  }
  // Like the real SDK, AggregateQuery is not handed over: it is found through Query.aggregate().
  const classes = { Firestore, Query, CollectionReference, DocumentReference, Transaction, WriteBatch };
  installFirestoreUsageCounter(classes as unknown as FirestoreClasses);
  return classes;
}

describe('Firestore usage counter', () => {
  it('hooks methods that exist in the installed Firestore SDK', () => {
    const hooked: Array<[keyof FirestoreClasses, string]> = [
      ['Query', '_get'],
      ['Query', 'aggregate'],
      ['Firestore', 'getAll'],
      ['Transaction', 'get'],
      ['Transaction', 'getAll'],
      ['DocumentReference', 'listCollections'],
      ['CollectionReference', 'listDocuments'],
      ['WriteBatch', 'delete'],
      ['WriteBatch', '_reset'],
      ['WriteBatch', '_commit'],
    ];
    for (const [cls, method] of hooked) {
      expect(typeof (admin[cls]!.prototype as unknown as Record<string, unknown>)[method]).toBe('function');
    }
    // count() builds an AggregateQuery whose _get is hooked lazily.
    const query = new admin.Firestore({ projectId: 'demo-usage' }).collection('x');
    expect(typeof (Object.getPrototypeOf(query.count()) as Record<string, unknown>)._get).toBe('function');
  });

  it('counts reads the way Firestore bills them', async () => {
    const c = fakeClasses();
    const usage = newFirestoreUsage();
    await withFirestoreUsage(usage, async () => {
      await new c.Query(36)._get(); // 36 docs
      await new c.Query(0)._get(); // empty result still costs 1
      await new c.Query(0).count()._get(); // count(): 1
      await new c.Firestore().getAll(new c.DocumentReference('a'), new c.DocumentReference('b')); // 2
      await new c.Firestore().listCollections(); // 1
      await new c.CollectionReference(0).listDocuments(); // 3
      const tx = new c.Transaction();
      await tx.get(new c.DocumentReference('a')); // 1
      await tx.get(new c.Query(4)); // 4, via Query._get only
      await tx.getAll(new c.DocumentReference('a')); // 1
    });
    expect(usage).toEqual({ reads: 50, writes: 0, deletes: 0 });
  });

  it('counts writes and deletes of committed batches only', async () => {
    const c = fakeClasses();
    const usage = newFirestoreUsage();
    await withFirestoreUsage(usage, async () => {
      await new c.WriteBatch().set().set().delete()._commit();
      const failing = new c.WriteBatch().set().delete();
      failing._ops.push('fail');
      await expect(failing._commit()).rejects.toThrow('RESOURCE_EXHAUSTED');
      // A transaction retry resets the batch; the earlier delete must not be counted again.
      const retried = new c.WriteBatch().delete();
      retried._reset();
      await retried.set()._commit();
    });
    expect(usage).toEqual({ reads: 0, writes: 3, deletes: 1 });
    expect(formatFirestoreUsage(usage)).toBe('r=0;w=3;d=1');
  });

  it('keeps concurrent counters apart and ignores calls outside a counter', async () => {
    const c = fakeClasses();
    const a = newFirestoreUsage();
    const b = newFirestoreUsage();
    await new c.Query(99)._get();
    await Promise.all([
      withFirestoreUsage(a, async () => {
        await new c.Query(2)._get();
        await new Promise((r) => setTimeout(r, 5));
        await new c.Query(3)._get();
      }),
      withFirestoreUsage(b, async () => {
        await new c.Query(10)._get();
        expect(currentFirestoreUsage()).toBe(b);
      }),
    ]);
    expect(a.reads).toBe(5);
    expect(b.reads).toBe(10);
    expect(currentFirestoreUsage()).toBeUndefined();
  });

  it('installs once', async () => {
    const c = fakeClasses();
    installFirestoreUsageCounter(c as unknown as FirestoreClasses);
    const usage = newFirestoreUsage();
    await withFirestoreUsage(usage, () => new c.Query(7)._get());
    expect(usage.reads).toBe(7);
  });

  it('tells write listeners which documents a successful commit changed, with or without a counter', async () => {
    class DocumentReference {}
    class WriteBatch {
      _ops: { docPath: string }[] = [];
      fail = false;
      set(path: string) {
        this._ops.push({ docPath: path });
        return this;
      }
      async _commit() {
        if (this.fail) throw new Error('ABORTED');
        this._ops.splice(0);
        return [];
      }
    }
    const empty = class {};
    installFirestoreUsageCounter({
      Firestore: empty, Query: empty, CollectionReference: empty, DocumentReference, Transaction: empty, WriteBatch,
    } as unknown as FirestoreClasses);
    const seen: string[][] = [];
    const off = onDocumentsWritten((paths) => seen.push(paths));
    await new WriteBatch().set('users/u1').set('tenants/t1/roles/r1')._commit();
    const failing = new WriteBatch().set('tenants/t1');
    failing.fail = true;
    await expect(failing._commit()).rejects.toThrow('ABORTED');
    const usage = newFirestoreUsage();
    await withFirestoreUsage(usage, () => new WriteBatch().set('tenants/t2')._commit());
    off();
    await new WriteBatch().set('users/u9')._commit();
    expect(seen).toEqual([['users/u1', 'tenants/t1/roles/r1'], ['tenants/t2']]);
    expect(usage.writes).toBe(1);
  });
});
