import { FakeFirestore } from '../testing/fake-firestore';
import { liveData, resetLiveDocsState, storesDeletedAt } from './live-docs';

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
