import { FakeFirestore } from '../../shared/testing/fake-firestore';
import { TenantContext, TenantStore } from '../../shared/tenancy/tenant.context';
import { KIDS_COLLECTIONS } from './kids.constants';
import { KidsRepository } from './kids.repository';

const principal = (tenantId: string): TenantStore => ({
  tenantId,
  userId: `${tenantId}-user`,
  role: 'owner',
  modules: ['kids'],
  email: `${tenantId}@example.test`,
});

describe('KidsRepository', () => {
  it('isolates tenants and preserves immutable evidence snapshots', async () => {
    const db = new FakeFirestore();
    const tenant = new TenantContext();
    const repository = new KidsRepository({ db } as never, tenant);
    let recordId = '';
    await tenant.run(principal('tenant-a'), async () => {
      const created = await repository.create({
        kind: 'products',
        name: 'Ahşap Öğrenme Kulesi K-21',
        code: 'KIDS-1001',
        location: 'İstanbul / Merkez',
        primaryValue: 'K-21 · 0869000456789',
        status: 'active',
      });
      recordId = created.id;
      await repository.update(recordId, { expectedVersion: 1, status: 'pending' });
      const snapshots = await db
        .collection(`tenants/tenant-a/${KIDS_COLLECTIONS.snapshots}`)
        .get();
      expect(snapshots.docs).toHaveLength(2);
      expect(snapshots.docs[0]!.data()?.['immutable']).toBe(true);
    });
    await tenant.run(principal('tenant-b'), async () => {
      const result = await repository.list({ archived: false, limit: 25 });
      expect(result.items).toHaveLength(0);
      await expect(repository.get(recordId)).rejects.toMatchObject({
        code: 'COMPLIANCE_RECORD_NOT_FOUND',
      });
    });
  });

  it('rejects stale optimistic lock versions and supports archive/restore', async () => {
    const db = new FakeFirestore();
    const tenant = new TenantContext();
    const repository = new KidsRepository({ db } as never, tenant);
    await tenant.run(principal('tenant-a'), async () => {
      const created = await repository.create({
        kind: 'warnings',
        name: '0-36 Ay Boğulma Uyarısı',
        code: 'KIDS-2001',
        location: 'Ankara / Fabrika',
        primaryValue: '36 aydan küçük çocuklar için uygun değildir · TR',
      });
      await expect(
        repository.update(created.id, { expectedVersion: 99, name: 'Stale' }),
      ).rejects.toMatchObject({ code: 'COMPLIANCE_RECORD_CONFLICT' });

      expect((await repository.archive(created.id)).archivedAt).toBeTruthy();
      expect((await repository.list({ archived: true, limit: 25 })).items).toHaveLength(1);
      expect((await repository.restore(created.id)).archivedAt).toBeNull();
    });
  });

  it('blocks incomplete approvals, detects expired test reports, and persists settings', async () => {
    const db = new FakeFirestore();
    const tenant = new TenantContext();
    const repository = new KidsRepository({ db } as never, tenant);
    await tenant.run(principal('tenant-a'), async () => {
      await expect(
        repository.create({
          kind: 'test-reports',
          name: 'EN 71-1 Mekanik Rapor',
          code: 'KIDS-3001',
          location: 'İstanbul / Lab',
          status: 'approved',
        }),
      ).rejects.toMatchObject({ code: 'COMPLIANCE_RECORD_INVALID' });

      const expired = await repository.create({
        kind: 'test-reports',
        name: 'EN 71-3 Kimyasal Rapor',
        code: 'KIDS-3002',
        location: 'İstanbul / Lab',
        primaryValue: 'TÜV TR-2024-1001',
        dueDate: '2020-01-01',
        status: 'active',
      });

      const dashboard = await repository.dashboard();
      expect(dashboard).toMatchObject({
        total: 1,
        testReports: 1,
        expiredReports: 1,
        blocked: 1,
      });

      const savedSettings = await repository.updateSettings({
        companyName: 'Minik Dünya Oyuncak A.Ş.',
        region: 'Türkiye',
        notifications: {
          criticalAlerts: true,
          weeklyDigest: false,
          productUpdates: true,
        },
      });
      expect(savedSettings.companyName).toBe('Minik Dünya Oyuncak A.Ş.');
      expect((await repository.getSettings()).notifications.weeklyDigest).toBe(false);

      expect(await repository.audit(expired.id)).toHaveLength(1);
      const report = await repository.complianceReport();
      expect(report).toMatchObject({ schemaVersion: 1, tenantId: 'tenant-a' });
      expect(report.records).toHaveLength(1);
    });
  });
});
