import { ClinicPagesRepository } from '../../modules/vet/paging/paging.service';
import { ClinicPage } from '../../modules/vet/paging/paging.entity';
import { TenantContext } from '../tenancy/tenant.context';
import { FakeFirestore } from '../testing/fake-firestore';
import { setOpsDatabase } from './ops-db';
import { RecordStore } from './record-store';
import { runOpsRetention } from './retention';
import { SqliteOpsDatabase } from './sqlite-ops-db';

let ops: SqliteOpsDatabase;
beforeEach(() => {
  ops = new SqliteOpsDatabase();
  setOpsDatabase(ops);
});
afterEach(() => {
  ops.close();
  jest.restoreAllMocks();
});

type Row = { id: string; createdAt: string; userId?: string; [key: string]: unknown };

describe('D1 record store', () => {
  it('lists D1 rows with older Firestore documents, and skips Firestore for windows after the move', async () => {
    const db = new FakeFirestore();
    db.docs.set('tenants/t1/gymMemberNotifications/old', { id: 'old', userId: 'm1', createdAt: '2026-11-01T00:00:00.000Z' });
    db.docs.set('tenants/t1/gymMemberNotifications/other', { id: 'other', userId: 'm2', createdAt: '2026-11-02T00:00:00.000Z' });
    const store = new RecordStore({ db: db as never }, { collection: 'gymMemberNotifications', ownerField: 'userId', keepDays: 90 });
    await store.put('t1', { id: 'new', userId: 'm1', createdAt: '2026-12-01T00:00:00.000Z' } as Row);
    // A Firestore row updated in D1 (read receipt): the D1 copy wins.
    await store.put('t1', { id: 'old', userId: 'm1', createdAt: '2026-11-01T00:00:00.000Z', readAt: 'x' } as Row);

    expect(await store.list<Row>('t1', { ownerId: 'm1' })).toEqual([
      expect.objectContaining({ id: 'new' }),
      expect.objectContaining({ id: 'old', readAt: 'x' }),
    ]);
    const collection = jest.spyOn(db, 'collection');
    expect((await store.list<Row>('t1', { since: '2026-12-01T00:00:00.000Z' }))?.map((row) => row.id)).toEqual(['new']);
    expect(collection).not.toHaveBeenCalled();
    expect(await store.get<Row>('t1', 'other')).toMatchObject({ id: 'other', userId: 'm2' });
  });

  it('copies a whole collection, or one owner, from Firestore only once', async () => {
    const db = new FakeFirestore();
    db.docs.set('tenants/t1/dietMessages/a', { id: 'a', clientId: 'c1', createdAt: '2026-11-01T00:00:00.000Z' });
    db.docs.set('tenants/t1/dietMessages/b', { id: 'b', clientId: 'c2', createdAt: '2026-11-02T00:00:00.000Z' });
    const messages = new RecordStore({ db: db as never }, { collection: 'dietMessages', ownerField: 'clientId' });
    expect((await messages.ownerRows<Row>('t1', 'c1'))?.map((row) => row.id)).toEqual(['a']);
    await messages.put('t1', { id: 'c', clientId: 'c1', createdAt: '2026-12-01T00:00:00.000Z' } as Row);
    const collection = jest.spyOn(db, 'collection');
    expect((await messages.ownerRows<Row>('t1', 'c1'))?.map((row) => row.id)).toEqual(['c', 'a']);
    expect(collection).not.toHaveBeenCalled();

    const notices = new RecordStore({ db: db as never }, { collection: 'dietMessages' });
    await notices.adopt('t1');
    await notices.adopt('t1');
    expect(collection).toHaveBeenCalledTimes(1);
    expect((await notices.all<Row>('t1')).map((row) => row.id)).toEqual(['c', 'b', 'a']);
  });

  it('read-decide-write retries when the row changed in between, like a Firestore transaction', async () => {
    const store = new RecordStore({ db: new FakeFirestore() as never }, { collection: 'hairBookingOtps', keepDays: 1 });
    await store.update<Row & { attempts: number }, void>('t1', '555', () => ({
      next: { id: '555', createdAt: new Date().toISOString(), attempts: 0 },
      result: undefined,
    }));
    let calls = 0;
    const result = await store.update<Row & { attempts: number }, number>('t1', '555', (current) => {
      calls++;
      if (calls === 1) {
        // Another request bumps the counter before this one writes.
        void ops.prepare("UPDATE tenant_records SET doc_json = json_set(doc_json, '$.attempts', 3) WHERE id = '555'").run();
      }
      return { next: { ...current!, attempts: current!.attempts + 1 }, result: current!.attempts + 1 };
    });
    expect(calls).toBe(2);
    expect(result).toEqual({ result: 4 });
    await store.update('t1', '555', () => ({ next: null, result: undefined }));
    expect(await ops.prepare("SELECT id FROM tenant_records WHERE id = '555'").first()).toBeNull();
    expect(new RecordStore({ db: {} as never }, { collection: 'x' }).ops).toBe(ops);
  });

  it('the daily retention deletes expired records and year-old turnstile events only', async () => {
    const store = new RecordStore({ db: new FakeFirestore() as never }, { collection: 'clinicPages', keepDays: 7 });
    const now = new Date('2026-12-04T03:00:00.000Z');
    await store.put('t1', { id: 'old', createdAt: '2026-11-20T00:00:00.000Z' });
    await store.put('t1', { id: 'fresh', createdAt: '2026-12-01T00:00:00.000Z' });
    const kept = new RecordStore({ db: new FakeFirestore() as never }, { collection: 'dietMessages' });
    await kept.put('t1', { id: 'chat', createdAt: '2020-01-01T00:00:00.000Z' });
    const log = (id: string, createdAt: string) =>
      ops
        .prepare("INSERT INTO access_logs (tenant_id, id, created_at, at, doc_json) VALUES ('t1', ?, ?, ?, '{}')")
        .bind(id, createdAt, createdAt)
        .run();
    await log('a-old', '2025-11-01T00:00:00.000Z');
    await log('a-new', '2026-06-01T00:00:00.000Z');

    expect(await runOpsRetention(now)).toEqual({ records: 1, accessLogs: 1, parkingEvents: 0, parkingCommands: 0 });
    const ids = await ops.prepare('SELECT id FROM tenant_records ORDER BY id').all<{ id: string }>();
    expect(ids.results.map((row) => row.id)).toEqual(['chat', 'fresh']);
  });
});

describe('clinic pager in D1', () => {
  it('sends, polls and acknowledges pages without Firestore', async () => {
    const db = new FakeFirestore();
    const tenant = new TenantContext();
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const repo = new ClinicPagesRepository({ db } as never, tenant, audit as never);
    const store = { tenantId: 't1', userId: 'dr', role: 'owner' as const, modules: ['vet' as const], email: 'e@x', branchIds: [], allBranches: true };
    await tenant.run(store, async () => {
      const page = await repo.create({ fromUserId: 'dr', fromName: 'Dr', targetType: 'user', targetId: 'n', targetLabel: 'N', recipientIds: ['n'], priority: 'normal', message: 'Gel', acks: {} } as Omit<ClinicPage, 'id' | 'createdAt' | 'updatedAt' | 'createdBy' | 'updatedBy' | 'deletedAt'>);
      const collection = jest.spyOn(db, 'collection');
      expect((await repo.since('createdAt', page.createdAt)).map((item) => item.id)).toEqual([page.id]);
      await repo.saveQuietly({ ...(await repo.getByIdOrThrow(page.id)), acks: { n: '2026-12-04T10:00:00.000Z' } });
      expect((await repo.getByIdOrThrow(page.id)).acks).toEqual({ n: '2026-12-04T10:00:00.000Z' });
      expect(collection).not.toHaveBeenCalled();
    });
    expect([...db.docs.keys()].some((key) => key.includes('clinicPages'))).toBe(false);
  });
});
