import { FakeFirestore } from '../../shared/testing/fake-firestore';
import { TenantContext, TenantStore } from '../../shared/tenancy/tenant.context';
import {
  DIET_REFERRALS,
  DietReferralService,
  extendFrom,
  normalizeReferralCode,
} from './diet-referral.service';

const store = (tenantId: string): TenantStore => ({
  tenantId,
  userId: `${tenantId}-owner`,
  role: 'owner',
  modules: ['diet'],
  email: '',
  displayName: '',
});
const DAY = 86_400_000;

describe('DietReferralService', () => {
  let db: FakeFirestore;
  let tenant: TenantContext;
  let service: DietReferralService;
  let hook: ((tenantId: string, product: string | null) => Promise<void>) | null;

  beforeEach(async () => {
    db = new FakeFirestore();
    tenant = new TenantContext();
    hook = null;
    const payments = { onSaasActivated: (h: typeof hook) => (hook = h) };
    service = new DietReferralService({ db } as never, tenant, payments as never);
    const now = Date.now();
    await db.doc('tenants/ref').set({
      name: 'Dyt. Ece Klinik',
      createdAt: new Date(now - 200 * DAY).toISOString(),
      membershipStatus: 'active',
      subscriptionEndsAt: new Date(now + 10 * DAY).toISOString(),
    });
    await db.doc('tenants/ref/gymSaasSubscription/ref').set({ status: 'active', currentPeriodEndsAt: 'x' });
    await db.doc('tenants/new').set({
      name: 'Yeni Klinik',
      createdAt: new Date(now - DAY).toISOString(),
      membershipStatus: 'trial',
      trialEndsAt: new Date(now + 13 * DAY).toISOString(),
    });
  });

  it('normalizes codes and extends from the later of now and the end', () => {
    expect(normalizeReferralCode(' k7m-2qx ')).toBe('K7M2QX');
    const now = new Date('2026-12-10T00:00:00Z');
    expect(extendFrom('2026-12-20T00:00:00.000Z', 30, now)).toBe('2027-01-19T00:00:00.000Z');
    expect(extendFrom('2026-11-01T00:00:00.000Z', 30, now)).toBe('2027-01-09T00:00:00.000Z');
    expect(extendFrom(null, 30, now)).toBe('2027-01-09T00:00:00.000Z');
  });

  it('gives each clinic one stable code and link', async () => {
    const a = await tenant.run(store('ref'), () => service.overview());
    const b = await tenant.run(store('ref'), () => service.overview());
    expect(a.code).toMatch(/^[A-Z2-9]{6}$/);
    expect(b.code).toBe(a.code);
    expect(a.link).toBe(`https://diet.odivon.com/register?ref=${a.code}`);
    expect(a.referrals).toEqual([]);
  });

  it('claims once, lengthens the trial to 30 days and refuses own code', async () => {
    const { code } = await tenant.run(store('ref'), () => service.overview());
    await expect(tenant.run(store('ref'), () => service.claim(code))).rejects.toThrow('Kendi');
    const first = await tenant.run(store('new'), () => service.claim(code.toLowerCase()));
    expect(first.claimed).toBe(true);
    const created = Date.parse(((await db.doc('tenants/new').get()).data() as { createdAt: string }).createdAt);
    expect(Date.parse(first.trialEndsAt!)).toBe(created + 30 * DAY);
    const again = await tenant.run(store('new'), () => service.claim(code));
    expect(again).toMatchObject({ claimed: false, reason: 'already_claimed' });
    await expect(tenant.run(store('new'), () => service.claim('NOPE99'))).rejects.toThrow('bulunamadı');
  });

  it('refuses old accounts', async () => {
    const { code } = await tenant.run(store('ref'), () => service.overview());
    await db.doc('tenants/old').set({ name: 'Eski', createdAt: new Date(Date.now() - 40 * DAY).toISOString(), membershipStatus: 'trial' });
    await expect(tenant.run(store('old'), () => service.claim(code))).rejects.toThrow('yeni hesaplarda');
  });

  it('rewards the referrer 30 days on the first payment only', async () => {
    const { code } = await tenant.run(store('ref'), () => service.overview());
    await tenant.run(store('new'), () => service.claim(code));
    const before = Date.parse(((await db.doc('tenants/ref').get()).data() as { subscriptionEndsAt: string }).subscriptionEndsAt);

    await hook!('new', 'diet');
    await hook!('new', 'diet');
    const ref = (await db.doc('tenants/ref').get()).data() as { subscriptionEndsAt: string };
    expect(Date.parse(ref.subscriptionEndsAt)).toBe(before + 30 * DAY);
    expect(((await db.doc('tenants/ref/gymSaasSubscription/ref').get()).data() as { currentPeriodEndsAt: string }).currentPeriodEndsAt).toBe(ref.subscriptionEndsAt);
    expect(((await db.collection(DIET_REFERRALS).doc('new').get()).data() as { rewardedAt: string }).rewardedAt).toBeTruthy();

    const view = await tenant.run(store('ref'), () => service.overview());
    expect(view.earnedDays).toBe(30);
    expect(view.referrals).toEqual([expect.objectContaining({ name: 'Yeni Klinik', status: 'paid' })]);
  });

  it('extends a referrer that is still on trial', async () => {
    await db.doc('tenants/ref').set({ name: 'R', createdAt: new Date().toISOString(), membershipStatus: 'trial', trialEndsAt: new Date(Date.now() + 5 * DAY).toISOString() });
    const { code } = await tenant.run(store('ref'), () => service.overview());
    await tenant.run(store('new'), () => service.claim(code));
    await hook!('new', 'diet');
    const ref = (await db.doc('tenants/ref').get()).data() as { trialEndsAt: string; membershipStatus: string };
    expect(ref.membershipStatus).toBe('trial');
    expect(Date.parse(ref.trialEndsAt)).toBeGreaterThan(Date.now() + 34 * DAY);
  });

  it('ignores payments of clinics nobody referred', async () => {
    await expect(hook!('stranger', 'gym')).resolves.toBeUndefined();
  });

  it('stores demo requests', async () => {
    const r = await service.demoRequest({ name: ' Ayşe ', phone: '0532 111 22 33' }, '1.2.3.4');
    expect(r).toEqual({ received: true });
    const snap = await db.collection('dietDemoRequests').get();
    expect(snap.docs[0].data()).toMatchObject({ name: 'Ayşe', phone: '0532 111 22 33', ip: '1.2.3.4', status: 'new' });
  });
});
