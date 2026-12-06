import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { PlatformAuditService } from '../audit/platform-audit.service';
import { PlatformAdminUser } from '../platform-admin.guard';
import { PlatformTenantPurgeService } from './tenant-purge.service';

const ADMIN = { uid: 'admin-1', email: 'admin@odivon.test' } as PlatformAdminUser;

function setup() {
  const db = new FakeFirestore();
  const deletedAuth: string[] = [];
  const auth = {
    deleteUsers: jest.fn(async (uids: string[]) => {
      deletedAuth.push(...uids);
      return { successCount: uids.length, failureCount: 0, errors: [] };
    }),
  };
  const audit = { record: jest.fn(async () => undefined) };
  const service = new PlatformTenantPurgeService(
    { db, auth } as unknown as FirebaseService,
    audit as unknown as PlatformAuditService,
  );

  db.docs.set('tenants/t1', { name: 'Paws Klinik', ownerUid: 'u1', status: 'inactive', modules: ['vet'] });
  db.docs.set('users/u1', { tenantId: 't1' });
  db.docs.set('users/u2', { tenantId: 't1' });
  db.docs.set('users/other', { tenantId: 't2' });
  db.docs.set('tenants/t2', { name: 'Başka', ownerUid: 'other', status: 'active' });
  db.docs.set('tenants/t2/customers/c1', { name: 'x' });
  db.docs.set('publicSlugs/paws', { tenantId: 't1' });
  db.docs.set('publicSlugs/other', { tenantId: 't2' });
  db.docs.set('vetSurveyTokens/abc', { tenantId: 't1' });
  db.docs.set('platformAuditLogs/a1', { tenantId: 't1' });
  return { db, service, deletedAuth, audit };
}

async function runToEnd(service: PlatformTenantPurgeService, confirmName: string) {
  for (let i = 0; i < 100; i++) {
    const res = await service.purgeStep('t1', { confirmName }, ADMIN);
    if (res.done) return { steps: i + 1, res };
  }
  throw new Error('purge did not finish');
}

describe('PlatformTenantPurgeService', () => {
  it('removes every trace of a passive tenant across steps and leaves other tenants alone', async () => {
    const { db, service, deletedAuth, audit } = setup();
    for (let i = 0; i < 3000; i++) db.docs.set(`tenants/t1/customers/c${i}`, { n: i });
    for (let i = 0; i < 20; i++) db.docs.set(`tenants/t1/col${i}/d`, { n: i });

    const { steps } = await runToEnd(service, '  PAWS  klinik ');

    expect(steps).toBeGreaterThan(1);
    const t1Keys = [...db.docs.keys()].filter((k) => k.startsWith('tenants/t1'));
    expect(t1Keys).toEqual([]);
    expect(db.docs.has('users/u1')).toBe(false);
    expect(db.docs.has('users/u2')).toBe(false);
    expect(db.docs.has('publicSlugs/paws')).toBe(false);
    expect(db.docs.has('vetSurveyTokens/abc')).toBe(false);
    expect(deletedAuth.sort()).toEqual(['u1', 'u2']);
    // Untouched
    expect(db.docs.has('tenants/t2')).toBe(true);
    expect(db.docs.has('tenants/t2/customers/c1')).toBe(true);
    expect(db.docs.has('users/other')).toBe(true);
    expect(db.docs.has('publicSlugs/other')).toBe(true);
    expect(db.docs.has('platformAuditLogs/a1')).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'TENANT_PURGED', tenantId: 't1' }));
  });

  it('refuses an active tenant', async () => {
    const { db, service } = setup();
    db.docs.set('tenants/t1', { ...db.docs.get('tenants/t1'), status: 'active' });
    await expect(service.purgeStep('t1', { confirmName: 'Paws Klinik' }, ADMIN)).rejects.toThrow(/pasif/);
    expect(db.docs.has('publicSlugs/paws')).toBe(true);
  });

  it('refuses when the typed name does not match', async () => {
    const { db, service } = setup();
    await expect(service.purgeStep('t1', { confirmName: 'Paws' }, ADMIN)).rejects.toThrow(/eşleşmiyor/);
    expect(db.docs.get('tenants/t1')?.['deletedAt']).toBeUndefined();
  });

  it('refuses when a tenant user is a platform admin', async () => {
    const { db, service, deletedAuth } = setup();
    db.docs.set('platformAdmins/u2', { email: 'x' });
    await expect(service.purgeStep('t1', { confirmName: 'Paws Klinik' }, ADMIN)).rejects.toThrow(/platform yöneticisi/);
    expect(deletedAuth).toEqual([]);
    expect(db.docs.has('users/u2')).toBe(true);
  });
});
