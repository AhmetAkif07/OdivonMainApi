import { Logger } from '@nestjs/common';
import { GymAuditLog, GymAuditService } from '../../modules/gym/audit/gym-audit.service';
import { ParkingService } from '../../modules/parking/parking.service';
import { PlatformAuditService } from '../../modules/platform/audit/platform-audit.service';
import { setOpsDatabase } from '../ops-db/ops-db';
import { SqliteOpsDatabase } from '../ops-db/sqlite-ops-db';
import { TenantContext } from '../tenancy/tenant.context';
import { FakeFirestore } from '../testing/fake-firestore';
import { mergeAuditLogs, patchAuditLogs, queryAuditLogs, writeAuditLog } from './audit-log-store';

let ops: SqliteOpsDatabase;
beforeEach(() => {
  ops = new SqliteOpsDatabase();
  setOpsDatabase(ops);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  ops.close();
  jest.restoreAllMocks();
});

const store = { tenantId: 't1', userId: 'u1', role: 'owner' as const, modules: ['gym' as const], email: 'o@x.com', branchIds: [], allBranches: true };

describe('audit log store', () => {
  it('writes entries to D1 with their columns, finds them by entity, member and tenant, and patches them', async () => {
    const db = new FakeFirestore();
    const col = db.collection('tenants/t1/hairAuditLogs') as never;
    const a = await writeAuditLog(col, 'hairAuditLogs', 't1', { entity: 'hairCustomers', entityId: 'c1', userId: 'u1', createdAt: '2026-12-01T10:00:00.000Z', before: { phone: '555' } });
    await writeAuditLog(col, 'hairAuditLogs', 't1', { entity: 'hairCustomers', entityId: 'c2', userId: 'u1', createdAt: '2026-12-01T11:00:00.000Z' });
    await writeAuditLog(col, 'hairAuditLogs', 't2', { entity: 'hairCustomers', entityId: 'c1', createdAt: '2026-12-01T12:00:00.000Z' });
    await writeAuditLog(db.collection('tenants/t1/gymAuditLogs') as never, 'gymAuditLogs', 't1', { targetUserId: 'm1', memberIds: ['m1', 'm2'], createdAt: '2026-12-01T09:00:00.000Z' });
    expect(db.docs.size).toBe(0);

    expect((await queryAuditLogs('hairAuditLogs', { tenantId: 't1' }))!.map((d) => d['entityId'])).toEqual(['c2', 'c1']);
    expect(await queryAuditLogs('hairAuditLogs', { tenantId: 't1', entityId: 'c1' })).toEqual([a]);
    expect(await queryAuditLogs('hairAuditLogs', { tenantId: 't1', before: '2026-12-01T11:00:00.000Z' })).toEqual([a]);
    expect(await queryAuditLogs('gymAuditLogs', { tenantId: 't1', memberId: 'm2' })).toHaveLength(1);
    expect(await queryAuditLogs('gymAuditLogs', { tenantId: 't1', memberId: 'm3' })).toEqual([]);

    expect(await patchAuditLogs('hairAuditLogs', 't1', { entity: 'hairCustomers', entityId: 'c1' }, { before: null, after: { redacted: true } })).toBe(1);
    expect((await queryAuditLogs('hairAuditLogs', { tenantId: 't1', entityId: 'c1' }))![0]).toMatchObject({ before: null, after: { redacted: true } });
    expect((await queryAuditLogs('hairAuditLogs', { tenantId: 't2', entityId: 'c1' }))![0]).not.toHaveProperty('after');
  });

  it('falls back to the Firestore collection without D1 or when D1 fails', async () => {
    const db = new FakeFirestore();
    const col = db.collection('tenants/t1/rentAuditLogs') as never;
    const kept = await writeAuditLog(col, 'rentAuditLogs', 't1', { action: 'x' }, null);
    expect(db.docs.get(`tenants/t1/rentAuditLogs/${kept.id}`)).toEqual(kept);
    ops.db.exec('DROP TABLE audit_logs');
    const fallback = await writeAuditLog(col, 'rentAuditLogs', 't1', { action: 'y' });
    expect(db.docs.has(`tenants/t1/rentAuditLogs/${fallback.id}`)).toBe(true);
    expect(await queryAuditLogs('rentAuditLogs', {}, null)).toBeNull();
  });

  it('merges newest first and keeps an entry present in both lists once', () => {
    const merged = mergeAuditLogs([{ id: 'b', createdAt: '2' }], [{ id: 'a', timestamp: '1' }, { id: 'b', createdAt: '2' }, { id: 'c', createdAt: '3' }]);
    expect(merged.map((item) => item.id)).toEqual(['c', 'b', 'a']);
  });
});

describe('gym audit with D1', () => {
  const entry = (n: number, over: Partial<GymAuditLog> = {}): Omit<GymAuditLog, 'id'> =>
    ({ tenantId: 't1', createdAt: `2026-12-0${n}T10:00:00.000Z`, actorId: 'u1', actorEmail: 'o@x.com', label: `entry ${n}`, route: 'POST /gym/x', entity: 'members', verb: 'update', result: 'success', targetUserId: null, ...over }) as Omit<GymAuditLog, 'id'>;

  it('pages through D1 entries first, then the older Firestore ones, and merges member history', async () => {
    const db = new FakeFirestore();
    // Written before the move (Firestore), newest first as an ordered query would return them.
    db.docs.set('tenants/t1/gymAuditLogs/old2', { ...entry(2, { targetUserId: 'm1' }), id: 'old2' });
    db.docs.set('tenants/t1/gymAuditLogs/old1', { ...entry(1), id: 'old1' });
    const tenant = new TenantContext();
    const service = new GymAuditService({ db } as never, tenant);
    for (const n of [3, 4, 5]) await service.write(entry(n, n === 4 ? { memberIds: ['m1'] } : {}));
    expect([...db.docs.keys()]).toEqual(['tenants/t1/gymAuditLogs/old2', 'tenants/t1/gymAuditLogs/old1']);

    await tenant.run(store, async () => {
      const labels: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 5; page++) {
        const result = await service.list({ limit: 2, cursor } as never);
        labels.push(...result.items.map((item) => item.label));
        if (!result.nextCursor) break;
        cursor = result.nextCursor;
      }
      expect(labels).toEqual(['entry 5', 'entry 4', 'entry 3', 'entry 2', 'entry 1']);

      const history = await service.memberHistory('m1');
      expect(history.items.map((item) => item.label)).toEqual(['entry 4', 'entry 2']);
    });
  });
});

describe('platform and parking audit with D1', () => {
  it('adopts historical Firestore platform entries once, then serves from D1 without reading Firestore', async () => {
    const db = new FakeFirestore();
    db.docs.set('platformAuditLogs/old', { id: 'old', adminUid: 'a1', action: 'tenant.update', targetType: 'tenant', tenantId: 't1', targetId: 't1', createdAt: '2026-11-01T00:00:00.000Z' });
    const service = new PlatformAuditService({ db } as never);
    await service.record({ adminUid: 'a1', adminEmail: 'a@x.com', action: 'tenant.suspend', targetType: 'tenant', tenantId: 't1', targetId: 't1' });
    await service.record({ adminUid: 'a2', adminEmail: 'b@x.com', action: 'demo.create', targetType: 'demo', targetId: 'd1' });
    expect(db.docs.size).toBe(1);
    expect((await service.list({ tenantId: 't1' })).items.map((item) => item.action)).toEqual(['tenant.suspend', 'tenant.update']);
    // Clearing Firestore proves subsequent list calls read exclusively from D1 (0 Firestore reads).
    db.docs.clear();
    expect((await service.list({})).total).toBe(3);
    expect((await service.listByTenant('t1')).map((item) => item.action)).toEqual(['tenant.suspend', 'tenant.update']);
  });

  it('stores parking audit entries made inside transactions once they committed', async () => {
    const db = new FakeFirestore();
    const tenant = new TenantContext();
    const service = new ParkingService({ db } as never, tenant);
    await tenant.run({ ...store, modules: ['parking' as never] }, async () => {
      const facility = await service.createFacility({ name: 'P', code: 'P1', capacity: 10 });
      const zone = await service.createZone({ facilityId: facility.id, name: 'Z', code: 'Z', capacity: 10, vehicleCategories: ['car'] });
      await service.createEntry({ facilityId: facility.id, zoneId: zone.id, plate: '34 ODV 2026', vehicleCategory: 'car' }, 'entry-key-0001');
      await service.createEntry({ facilityId: facility.id, zoneId: zone.id, plate: '34 ODV 2026', vehicleCategory: 'car' }, 'entry-key-0001');
    });
    expect([...db.docs.keys()].some((path) => path.includes('parkingAuditLogs'))).toBe(false);
    const actions = (await queryAuditLogs('parkingAuditLogs', { tenantId: 't1' }))!.map((d) => d['action']);
    expect(actions.filter((action) => action === 'entry.created')).toHaveLength(1);
  });
});
