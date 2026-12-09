import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { BaseDocument } from '../../../shared/firestore/base-document';
import { GymStore } from './gym-store';

type Doc = BaseDocument & Record<string, unknown>;

function setup() {
  const db = new FakeFirestore();
  const tenant = { getTenantId: () => 'tPage', getUserId: () => 'staff1' };
  const store = new GymStore({ db } as never, tenant as never);
  const put = (id: string, createdAt: string, extra: Record<string, unknown> = {}) =>
    db.docs.set(`tenants/tPage/gymAccountingEntries/${id}`, { id, createdAt, deletedAt: null, ...extra });
  return { db, store, put };
}

const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}T10:00:00.000Z`;

describe('GymStore.page (ordered paging, panel lists every page)', () => {
  it('pages newest first through the whole collection, each record once, deleted ones left out', async () => {
    const { store, put } = setup();
    for (let n = 1; n <= 25; n++) put(`e${n}`, day(n), n === 7 ? { deletedAt: day(8) } : {});
    // Two records with the same time: the id decides the order, the cursor still moves on.
    put('same-a', day(20));

    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await store.page<Doc>('gymAccountingEntries', { limit: 10, cursor });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor && pages < 10);

    expect(pages).toBe(3);
    expect(seen).toHaveLength(25);
    expect(new Set(seen).size).toBe(25);
    expect(seen).not.toContain('e7');
    expect(seen.slice(0, 2)).toEqual(['e25', 'e24']);
    expect(seen.indexOf('same-a')).toBe(seen.indexOf('e20') - 1);
  });

  it('fills in the id of records that do not store it (old panel writes)', async () => {
    const { db, store, put } = setup();
    put('e1', day(1));
    db.docs.set('tenants/tPage/gymAccountingEntries/legacy', { createdAt: day(2), deletedAt: null, name: 'old' });
    const page = await store.page<Doc>('gymAccountingEntries', { limit: 10 });
    expect(page.items.map((item) => item.id)).toEqual(['legacy', 'e1']);
    const one = await store.getOrThrow<Doc>('gymAccountingEntries', 'legacy', 'X' as never, 'x');
    expect(one.id).toBe('legacy');
  });

  it('applies the filter across batches and still fills the page', async () => {
    const { store, put } = setup();
    for (let n = 1; n <= 28; n++) put(`e${n}`, day(n), { userId: n % 9 === 0 ? 'u1' : 'other' });

    const page = await store.page<Doc>('gymAccountingEntries', { limit: 2 }, (item) => item['userId'] === 'u1');
    expect(page.items.map((item) => item.id)).toEqual(['e27', 'e18']);
    const next = await store.page<Doc>(
      'gymAccountingEntries',
      { limit: 2, cursor: page.nextCursor ?? undefined },
      (item) => item['userId'] === 'u1',
    );
    expect(next.items.map((item) => item.id)).toEqual(['e9']);
    expect(next.nextCursor).toBeNull();
  });
});

describe('GymStore.changes (panel product / sale / accounting caches)', () => {
  it('returns what was written since the cursor (updates and soft deletes) and moves the cursor', async () => {
    const { store, put } = setup();
    put('old', day(1), { updatedAt: day(1) });
    const created = await store.create<Doc>('gymAccountingEntries', { amount: 10 });
    const since = new Date(Date.parse(String(created.updatedAt)) + 5 * 60_000).toISOString();

    expect((await store.changes<Doc>('gymAccountingEntries', since)).items).toEqual([]);
    const first = await store.changes<Doc>('gymAccountingEntries', day(2));
    expect(first.items.map((item) => item.id)).toEqual([created.id]);
    expect(first).toMatchObject({ complete: true, cursor: created.updatedAt });

    await store.softDelete('gymAccountingEntries', created.id, 'X' as never, 'gone');
    const after = await store.changes<Doc>('gymAccountingEntries', first.cursor);
    expect(after.items.map((item) => [item.id, Boolean(item.deletedAt)])).toEqual([[created.id, true]]);
  });
});

describe('GymStore range reads (daily close, expense analytics, closings)', () => {
  it('listBetweenAny finds entries by entryDate or, without one, by createdAt, each once', async () => {
    const { db, store } = setup();
    const put = (id: string, data: Record<string, unknown>) =>
      db.docs.set(`tenants/tPage/gymAccountingEntries/${id}`, { id, deletedAt: null, ...data });
    put('a', { entryDate: '2026-12-05T09:00:00.000Z', createdAt: '2026-12-05T09:00:00.000Z' });
    put('b', { createdAt: '2026-12-05T18:00:00.000Z' });
    put('c', { entryDate: '2026-12-04T23:00:00.000Z', createdAt: '2026-12-05T08:00:00.000Z' });
    put('d', { entryDate: '2026-12-06T00:00:00.000Z', createdAt: '2026-12-06T00:00:00.000Z' });
    put('e', { entryDate: '2026-12-05T10:00:00.000Z', createdAt: '2026-12-05T10:00:00.000Z', deletedAt: '2026-12-05T11:00:00.000Z' });

    const found = await store.listBetweenAny<Doc>('gymAccountingEntries', ['entryDate', 'createdAt'], '2026-12-05', '2026-12-06');
    // c comes back through createdAt; the caller still checks entryDate first.
    expect(found.map((item) => item.id).sort()).toEqual(['a', 'b', 'c']);
  });

  it('listBetweenAny skips the fallback field when every document already stores the primary field', async () => {
    const { db, store } = setup();
    db.docs.set('tenants/tPage/gymAccountingEntries/a', {
      id: 'a',
      deletedAt: null,
      entryDate: '2026-12-05T09:00:00.000Z',
      createdAt: '2026-12-05T09:00:00.000Z',
    });
    const listBetween = jest.spyOn(store, 'listBetween');
    const found = await store.listBetweenAny<Doc>('gymAccountingEntries', ['entryDate', 'createdAt'], '2026-12-05', '2026-12-06');
    expect(found.map((item) => item.id)).toEqual(['a']);
    expect(listBetween).toHaveBeenCalledTimes(1);
    expect(listBetween).toHaveBeenCalledWith('gymAccountingEntries', 'entryDate', '2026-12-05', '2026-12-06');
  });

  it('listNewest returns the newest by the field, optionally before a value', async () => {
    const { db, store } = setup();
    for (const date of ['2026-12-01', '2026-12-03', '2026-12-05']) {
      db.docs.set(`tenants/tPage/gymDailyClosings/${date}`, { id: date, date, deletedAt: null });
    }
    expect((await store.listNewest<Doc>('gymDailyClosings', 'date', 2)).map((item) => item['date'])).toEqual(['2026-12-05', '2026-12-03']);
    expect((await store.listNewest<Doc>('gymDailyClosings', 'date', 5, '2026-12-05')).map((item) => item['date'])).toEqual(['2026-12-03', '2026-12-01']);
  });
});
