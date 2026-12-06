import { FakeFirestore } from '../testing/fake-firestore';
import { invalidateLists, LIST_CACHE_MS, liveData, liveSnapshot, resetLiveDocsState, storesDeletedAt } from './live-docs';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('liveDocs', () => {
  beforeEach(() => resetLiveDocsState());

  it('keeps legacy documents without deletedAt, then backfills them and filters in the query', async () => {
    const db = new FakeFirestore();
    db.docs.set('tenants/t/items/a', { id: 'a', deletedAt: null });
    db.docs.set('tenants/t/items/b', { id: 'b' }); // written before deletedAt was always stored
    db.docs.set('tenants/t/items/c', { id: 'c', deletedAt: '2026-11-01T10:00:00.000Z' });
    const collection = db.collection('tenants/t/items') as never;

    expect(await storesDeletedAt(collection)).toBe(false);
    expect((await liveData<{ id: string }>(collection)).map((item) => item.id).sort()).toEqual(['a', 'b']);
    await flush();
    expect(db.docs.get('tenants/t/items/b')).toEqual({ id: 'b', deletedAt: null });

    expect(await storesDeletedAt(collection)).toBe(true);
    const filtered = await liveData<{ id: string }>(collection, (q) => q.where('id', '==', 'b'));
    expect(filtered.map((item) => item.id)).toEqual(['b']);
    expect((await liveData<{ id: string }>(collection)).map((item) => item.id).sort()).toEqual(['a', 'b']);
  });

  it('falls back to reading everything when the count check fails', async () => {
    const docs = [{ data: () => ({ id: 'a' }) }, { data: () => ({ id: 'b', deletedAt: 'x' }) }];
    const collection = { path: 'p', count: () => ({ get: () => Promise.reject(new Error('no')) }), where: () => collection, get: async () => ({ docs }), firestore: { batch: () => ({ update: () => undefined, commit: async () => undefined }) } };
    expect(await liveData(collection as never)).toEqual([{ id: 'a' }]);
  });
});

describe('liveDocs whole-collection cache', () => {
  const T0 = '2026-12-01T10:00:00.000Z';
  function seed(size: number) {
    const db = new FakeFirestore();
    for (let i = 0; i < size; i++) db.docs.set(`tenants/t/items/d${i}`, { id: `d${i}`, name: 'old', updatedAt: T0, deletedAt: null });
    const collection = db.collection('tenants/t/items') as never;
    const names = async () => (await liveData<{ id: string; name: string }>(collection)).map((item) => item.name);
    return { db, collection, names };
  }
  // A change that leaves updatedAt alone is only visible when the list is really read again.
  const silentlyRename = (db: FakeFirestore, id: string) => db.docs.set(`tenants/t/items/${id}`, { ...db.docs.get(`tenants/t/items/${id}`), name: 'new' });

  it('serves an unchanged collection from memory, re-reading on a new document or a new updatedAt', async () => {
    const { db, names } = seed(25);
    await names(); // learns the size
    await names(); // checks the version, reads and keeps the list
    silentlyRename(db, 'd5');
    expect(await names()).not.toContain('new');

    db.docs.set('tenants/t/items/d99', { id: 'd99', name: 'old', updatedAt: T0, deletedAt: null });
    expect(await names()).toContain('new');
    expect(await names()).toHaveLength(26);

    silentlyRename(db, 'd6');
    db.docs.set('tenants/t/items/d0', { ...db.docs.get('tenants/t/items/d0'), updatedAt: '2026-12-01T11:00:00.000Z' });
    expect((await names()).filter((name) => name === 'new')).toHaveLength(2);
  });

  it('drops a list at once when this isolate writes to the collection, and after the time limit', async () => {
    const { db, names } = seed(25);
    await names();
    await names();
    silentlyRename(db, 'd5');
    invalidateLists(['tenants/t/items/d5']);
    expect(await names()).toContain('new');

    silentlyRename(db, 'd6');
    expect((await names()).filter((name) => name === 'new')).toHaveLength(1);
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + LIST_CACHE_MS);
    expect((await names()).filter((name) => name === 'new')).toHaveLength(2);
    now.mockRestore();
  });

  it('does not cache small collections or filtered reads, and hands out copies', async () => {
    const small = seed(3);
    await small.names();
    await small.names();
    silentlyRename(small.db, 'd1');
    expect(await small.names()).toContain('new');

    const big = seed(25);
    await big.names();
    await big.names();
    silentlyRename(big.db, 'd1');
    const filtered = await liveData<{ name: string }>(big.collection, (q) => q.where('id', '==', 'd1'));
    expect(filtered.map((item) => item.name)).toEqual(['new']);
    (await liveSnapshot(big.collection)).docs.splice(0);
    expect(await big.names()).toHaveLength(25);
  });
});
