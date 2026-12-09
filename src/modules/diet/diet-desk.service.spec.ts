import { FakeFirestore } from '../../shared/testing/fake-firestore';
import { TenantContext, TenantStore } from '../../shared/tenancy/tenant.context';
import { DietDeskService } from './diet-desk.service';
import { DietRepository } from './diet.repository';

const owner = (tenantId: string): TenantStore => ({
  tenantId,
  userId: `${tenantId}-owner`,
  role: 'owner',
  modules: ['diet'],
  email: `owner@${tenantId}.test`,
  displayName: 'Dyt. Deniz Arslan',
});

function setup() {
  const db = new FakeFirestore();
  const tenant = new TenantContext();
  const repo = new DietRepository({ db } as never, tenant, { record: jest.fn().mockResolvedValue(undefined) } as never);
  return { tenant, desk: new DietDeskService(repo) };
}

describe('DietDeskService', () => {
  it('keeps the wait list per clinic and updates status', async () => {
    const { tenant, desk } = setup();
    await tenant.run(owner('clinic-a'), async () => {
      const entry = await desk.addWaitlist({ name: ' Ayşe Kaya ', phone: '0532 111 22 33', preferredDays: [3, 1, 3], channel: 'video' });
      expect(entry).toMatchObject({ name: 'Ayşe Kaya', preferredDays: [1, 3], status: 'waiting', clientId: null, channel: 'video' });
      const booked = await desk.updateWaitlist(entry.id, { status: 'booked' });
      expect(booked.status).toBe('booked');
      expect(await desk.waitlist()).toHaveLength(1);
      await desk.removeWaitlist(entry.id);
      expect(await desk.waitlist()).toEqual([]);
    });
    await tenant.run(owner('clinic-b'), async () => {
      expect(await desk.waitlist()).toEqual([]);
      await expect(desk.updateWaitlist('nope', { status: 'booked' })).rejects.toThrow('bulunamadı');
    });
  });

  it('saves branches sorted by name', async () => {
    const { tenant, desk } = setup();
    await tenant.run(owner('clinic-a'), async () => {
      const b = await desk.createBranch({ name: 'Kadıköy', address: 'Moda Cd. 1' });
      await desk.createBranch({ name: 'Beşiktaş' });
      expect((await desk.branches()).map((x) => x.name)).toEqual(['Beşiktaş', 'Kadıköy']);
      expect((await desk.updateBranch(b.id, { active: false })).active).toBe(false);
      await desk.removeBranch(b.id);
      expect((await desk.branches()).map((x) => x.name)).toEqual(['Beşiktaş']);
    });
  });

  it('toggles cash-check marks', async () => {
    const { tenant, desk } = setup();
    await tenant.run(owner('clinic-a'), async () => {
      expect((await desk.cashCheck()).ignored).toEqual([]);
      await desk.setCashIgnored('con-1', true);
      await desk.setCashIgnored('con-2', true);
      await desk.setCashIgnored('con-1', false);
      expect((await desk.cashCheck()).ignored).toEqual(['con-2']);
      await expect(desk.setCashIgnored('../x', true)).rejects.toThrow('Geçersiz');
    });
  });
});
