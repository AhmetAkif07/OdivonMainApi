import type { PartnerMailInput } from '../../shared/mail/partner-templates';
import { FakeFirestore } from '../../shared/testing/fake-firestore';
import { TenantContext, TenantStore } from '../../shared/tenancy/tenant.context';
import { DIET_REFERRALS } from '../diet/diet-referral.service';
import type { SaasActivatedPayment } from '../payments/payment-provider';
import { PartnerAccountService } from './partner-account.service';
import { PartnerApplicationInput, PartnerApplicationsService } from './partner-applications.service';
import { PartnerAttributionService } from './partner-attribution.service';
import { PartnerCommissionService } from './partner-commission.service';
import { PartnerPasswordService } from './partner-password.service';
import { PartnerProgramService } from './partner-program.service';
import {
  computeCommission,
  effectiveStatus,
  endOfMonth,
  normalizePartnerCode,
  Partner,
  PARTNER_COLLECTION,
  PARTNER_CONTRACT_VERSION,
  PartnerCommission,
} from './partner.types';

const DAY = 86_400_000;
const owner = (tenantId: string, email = `${tenantId}@example.com`): TenantStore => ({
  tenantId,
  userId: `${tenantId}-owner`,
  role: 'owner',
  modules: ['gym'],
  email,
  displayName: '',
});

const application = (overrides: Partial<PartnerApplicationInput> = {}): PartnerApplicationInput => ({
  type: 'company',
  name: 'Ayşe Demir',
  companyName: 'Demir Spor Ekipmanları',
  email: 'Ayse@Demirspor.com',
  phone: '05321234567',
  products: ['odivon-gym', 'odivon-unknown'],
  kvkkAccepted: true,
  ...overrides,
});

describe('partner program rules', () => {
  it('takes 25% of the VAT-excluded amount', () => {
    expect(computeCommission(299_000, { rate: 0.25, vatRate: 0.2 })).toEqual({ netKurus: 249_167, commissionKurus: 62_292 });
    expect(computeCommission(99_900, { rate: 0.25, vatRate: 0.2 })).toEqual({ netKurus: 83_250, commissionKurus: 20_813 });
  });

  it('makes a pending commission payable once its hold period is over', () => {
    const commission = { status: 'pending' as const, availableAt: '2027-01-14T00:00:00.000Z' };
    expect(effectiveStatus(commission, new Date('2027-01-13T23:59:59Z'))).toBe('pending');
    expect(effectiveStatus(commission, new Date('2027-01-14T00:00:00Z'))).toBe('available');
    expect(effectiveStatus({ ...commission, status: 'paid' }, new Date('2027-02-01'))).toBe('paid');
  });

  it('normalizes codes and finds the end of a month', () => {
    expect(normalizePartnerCode(' pk7m-2qxa ')).toBe('PK7M2QXA');
    expect(endOfMonth('2026-12')).toBe('2026-12-31T23:59:59.999Z');
    expect(endOfMonth('2027-02')).toBe('2027-02-28T23:59:59.999Z');
  });
});

describe('Partner program services', () => {
  let db: FakeFirestore;
  let tenant: TenantContext;
  let program: PartnerProgramService;
  let applications: PartnerApplicationsService;
  let attribution: PartnerAttributionService;
  let commissions: PartnerCommissionService;
  let accounts: PartnerAccountService;
  let hook: ((tenantId: string, product: string | null, payment: SaasActivatedPayment) => Promise<void>) | null;
  let passwords: PartnerPasswordService;
  let mails: { to: string; subject: string; url?: string; label?: string }[];
  let users: Map<string, Record<string, unknown>>;
  let mailOk: boolean;

  const payment = (sessionId: string, overrides: Partial<SaasActivatedPayment> = {}): SaasActivatedPayment => ({
    sessionId,
    amountKurus: 299_000,
    planId: 'pro',
    billingCycle: 'monthly',
    mode: 'live',
    paidAt: new Date().toISOString(),
    ...overrides,
  });

  async function activePartner(): Promise<Partner> {
    await applications.submit(application(), '1.2.3.4');
    const [submitted] = await applications.list('new');
    const { partner } = await applications.approve(submitted!.id, 'admin@odivon.com');
    await accounts.acceptContract(partner);
    return (await db.doc(`${PARTNER_COLLECTION.partners}/${partner.id}`).get()).data() as unknown as Partner;
  }

  beforeEach(async () => {
    db = new FakeFirestore();
    tenant = new TenantContext();
    hook = null;
    mails = [];
    mailOk = true;
    users = new Map();
    const auth = {
      getUserByEmail: async () => { throw Object.assign(new Error('none'), { code: 'auth/user-not-found' }); },
      createUser: async ({ email }: { email: string }) => {
        users.set(`uid-${email}`, { email, metadata: {}, providerData: [] });
        return { uid: `uid-${email}` };
      },
      getUser: async (uid: string) => users.get(uid),
      updateUser: async (uid: string, patch: Record<string, unknown>) => users.set(uid, { ...users.get(uid), ...patch }),
    };
    const firebase = { db, auth } as never;
    const mail = {
      sendPartnerMail: async (to: string, input: PartnerMailInput) => {
        if (!mailOk) return false;
        mails.push({ to, subject: input.subject, url: input.cta?.url, label: input.cta?.label });
        return true;
      },
    };
    const payments = { onSaasActivated: (h: typeof hook) => (hook = h) };
    program = new PartnerProgramService(firebase);
    passwords = new PartnerPasswordService(firebase, mail as never);
    applications = new PartnerApplicationsService(firebase, passwords, mail as never);
    attribution = new PartnerAttributionService(firebase, tenant, program);
    commissions = new PartnerCommissionService(firebase, program, payments as never);
    accounts = new PartnerAccountService(firebase, program, attribution, commissions);
    const now = Date.now();
    await db.doc('tenants/new-gym').set({ name: 'Yeni Salon', ownerUid: 'new-gym-uid', modules: ['gym'], createdAt: new Date(now - 2 * DAY).toISOString(), membershipStatus: 'trial' });
    await db.doc('tenants/old-gym').set({ name: 'Eski Salon', ownerUid: 'old-gym-uid', modules: ['gym'], createdAt: new Date(now - 40 * DAY).toISOString(), membershipStatus: 'active' });
  });

  it('stores an application once, with only known products, and mails the applicant', async () => {
    await expect(applications.submit(application({ kvkkAccepted: false }), null)).rejects.toThrow('Aydınlatma');
    await expect(applications.submit(application({ products: ['odivon-unknown'] }), null)).rejects.toThrow('En az bir');
    await expect(applications.submit(application(), '1.2.3.4')).resolves.toEqual({ received: true });
    await expect(applications.submit(application(), '1.2.3.4')).resolves.toEqual({ received: true });
    const stored = await applications.list();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ email: 'ayse@demirspor.com', products: ['odivon-gym'], status: 'new', companyName: 'Demir Spor Ekipmanları' });
    expect(mails.map((m) => m.to)).toEqual(['ayse@demirspor.com']);
  });

  it('approves into a partner with a code and a sign-in, once', async () => {
    await applications.submit(application(), null);
    const [submitted] = await applications.list();
    const { partner } = await applications.approve(submitted!.id, 'admin@odivon.com');
    expect(partner).toMatchObject({ uid: 'uid-ayse@demirspor.com', status: 'active', contractAcceptedAt: null });
    expect(partner.code).toMatch(/^P[A-Z2-9]{7}$/);
    expect((await db.doc(`${PARTNER_COLLECTION.codes}/${partner.code}`).get()).data()).toMatchObject({ partnerId: partner.id });
    expect((await applications.list())[0]).toMatchObject({ status: 'approved', partnerId: partner.id });
    await expect(applications.approve(submitted!.id, 'admin')).rejects.toThrow('zaten değerlendirilmiş');
    expect(mails.at(-1)?.subject).toBe('Satış ortaklığı başvurunuz onaylandı');
  });

  it('sends the approval e-mail again for an approved application', async () => {
    await applications.submit(application(), null);
    const [submitted] = await applications.list();
    await expect(applications.resendApprovalMail(submitted!.id)).rejects.toThrow('onaylanmış');
    const { application: approved } = await applications.approve(submitted!.id, 'admin');
    expect(approved).toMatchObject({ approvalMailCount: 1, approvalMailSentAt: expect.any(String) });
    await expect(applications.resendApprovalMail(submitted!.id)).rejects.toThrow('az önce');

    const ref = db.doc(`${PARTNER_COLLECTION.applications}/${submitted!.id}`);
    await ref.update({ approvalMailSentAt: new Date(Date.now() - 2 * 60_000).toISOString() });
    const before = mails.length;
    await expect(applications.resendApprovalMail(submitted!.id)).resolves.toMatchObject({ email: 'ayse@demirspor.com', approvalMailCount: 2 });
    expect(mails.slice(before)).toMatchObject([{ to: 'ayse@demirspor.com', subject: 'Satış ortaklığı başvurunuz onaylandı' }]);

    await ref.update({ approvalMailSentAt: new Date(Date.now() - 2 * 60_000).toISOString() });
    mailOk = false;
    await expect(applications.resendApprovalMail(submitted!.id)).rejects.toThrow('gönderilemedi');
    expect((await ref.get()).data()).toMatchObject({ approvalMailCount: 2 });
  });

  it('records a failed approval e-mail so it can be sent again', async () => {
    mailOk = false;
    await applications.submit(application(), null);
    const [submitted] = await applications.list();
    const { application: approved } = await applications.approve(submitted!.id, 'admin');
    expect(approved).toMatchObject({ status: 'approved', approvalMailSentAt: null, approvalMailCount: 0 });
    mailOk = true;
    await expect(applications.resendApprovalMail(submitted!.id)).resolves.toMatchObject({ approvalMailCount: 1 });
  });

  describe('password links', () => {
    const tokenOf = (url?: string) => new URL(url!).searchParams.get('kod')!;
    const links = () => db.collection(PARTNER_COLLECTION.passwordLinks);

    async function approved() {
      await applications.submit(application(), null);
      const [submitted] = await applications.list();
      const { partner } = await applications.approve(submitted!.id, 'admin');
      return { partner, applicationId: submitted!.id, token: tokenOf(mails.at(-1)?.url) };
    }

    it('sends the approved partner to the panel page and works once', async () => {
      const { partner, token } = await approved();
      expect(mails.at(-1)).toMatchObject({ label: 'Şifremi belirle', url: `https://partner.odivon.com/sifre-belirle?kod=${token}` });
      await expect(passwords.check(token)).resolves.toEqual({ valid: true, purpose: 'setup', name: 'Ayşe Demir', email: 'ayse@demirspor.com' });
      const [stored] = (await links().get()).docs;
      expect(stored!.id).not.toBe(token);
      expect(JSON.stringify(stored!.data())).not.toContain(token);
      expect(Date.parse(String(stored!.data()!['expiresAt'])) - Date.now()).toBeGreaterThan(6.9 * DAY);

      await expect(passwords.complete(token, 'uzun-bir-sifre')).resolves.toEqual({ email: 'ayse@demirspor.com' });
      expect(users.get(partner.uid)).toMatchObject({ password: 'uzun-bir-sifre', emailVerified: true });
      await expect(passwords.check(token)).resolves.toEqual({ valid: false });
      await expect(passwords.complete(token, 'baska-bir-sifre')).rejects.toThrow('süresi dolmuş');
      expect(users.get(partner.uid)).toMatchObject({ password: 'uzun-bir-sifre' });
    });

    it('sends a reset only to partners, at most once a minute, and voids older links when used', async () => {
      const { token: setupToken } = await approved();
      const before = mails.length;
      await expect(passwords.sendReset('someone@else.com')).resolves.toBe(false);
      await expect(passwords.sendReset(' Ayse@Demirspor.com ')).resolves.toBe(true);
      await expect(passwords.sendReset('ayse@demirspor.com')).resolves.toBe(false);
      expect(mails.slice(before)).toMatchObject([{ to: 'ayse@demirspor.com', label: 'Yeni şifre belirle' }]);
      expect(passwords.request('someone@else.com')).toEqual(passwords.request('ayse@demirspor.com'));

      await passwords.complete(tokenOf(mails.at(-1)?.url), 'uzun-bir-sifre');
      await expect(passwords.check(setupToken)).resolves.toEqual({ valid: false });
    });

    it('refuses expired and malformed links, and links of an account whose e-mail changed', async () => {
      const { partner, token } = await approved();
      await expect(passwords.check('../partners/x')).resolves.toEqual({ valid: false });
      await expect(passwords.check('a'.repeat(64))).resolves.toEqual({ valid: false });
      users.set(partner.uid, { ...users.get(partner.uid), email: 'yeni@adres.com' });
      await expect(passwords.complete(token, 'uzun-bir-sifre')).rejects.toThrow('süresi dolmuş');
      users.set(partner.uid, { ...users.get(partner.uid), email: partner.email });
      const [stored] = (await links().get()).docs;
      await links().doc(stored!.id).update({ expiresAt: new Date(Date.now() - 1000).toISOString() });
      await expect(passwords.check(token)).resolves.toEqual({ valid: false });
    });

    it('points a partner who already has a password to the panel instead', async () => {
      const { partner, applicationId } = await approved();
      users.set(partner.uid, { ...users.get(partner.uid), metadata: { lastSignInTime: 'x' }, providerData: [{ providerId: 'password' }] });
      await db.doc(`${PARTNER_COLLECTION.applications}/${applicationId}`).update({ approvalMailSentAt: null });
      await applications.resendApprovalMail(applicationId);
      expect(mails.at(-1)).toMatchObject({ label: 'Panele giriş yap', url: 'https://partner.odivon.com' });
    });
  });

  it('rejects with a reason', async () => {
    await applications.submit(application(), null);
    const [submitted] = await applications.list();
    const rejected = await applications.reject(submitted!.id, 'Hedef sektörle ilişki yok', 'admin');
    expect(rejected).toMatchObject({ status: 'rejected', rejectReason: 'Hedef sektörle ilişki yok' });
    await expect(applications.submit(application(), null)).resolves.toEqual({ received: true });
    expect(await applications.list('new')).toHaveLength(1);
  });

  it('opens the code only after the contract is accepted', async () => {
    await applications.submit(application(), null);
    const [submitted] = await applications.list();
    const { partner } = await applications.approve(submitted!.id, 'admin');
    await expect(attribution.check(partner.code)).resolves.toEqual({ valid: false });
    await expect(tenant.run(owner('new-gym'), () => attribution.claim(partner.code))).rejects.toThrow('bulunamadı');
    await accounts.acceptContract(partner);
    await expect(attribution.check(partner.code.toLowerCase())).resolves.toEqual({ valid: true });
  });

  it('attributes a new tenant once and refuses old, own and already referred tenants', async () => {
    const partner = await activePartner();
    await expect(tenant.run(owner('old-gym'), () => attribution.claim(partner.code))).rejects.toThrow('14 gün');
    await expect(tenant.run(owner('new-gym', 'ayse@demirspor.com'), () => attribution.claim(partner.code))).rejects.toThrow('kendi');
    await db.doc('tenants/diet-clinic').set({ name: 'Klinik', ownerUid: 'x', modules: ['diet'], createdAt: new Date().toISOString() });
    await db.doc(`${DIET_REFERRALS}/diet-clinic`).set({ refereeTenantId: 'diet-clinic' });
    await expect(tenant.run(owner('diet-clinic'), () => attribution.claim(partner.code))).rejects.toThrow('tavsiye');

    await expect(tenant.run(owner('new-gym'), () => attribution.claim(partner.code, 'link'))).resolves.toMatchObject({ claimed: true });
    await expect(tenant.run(owner('new-gym'), () => attribution.claim(partner.code))).resolves.toMatchObject({ claimed: false, reason: 'already_claimed' });
    await expect(tenant.run(owner('new-gym'), () => attribution.current())).resolves.toMatchObject({ partner: { name: 'Demir Spor Ekipmanları' } });
    const customers = await attribution.customersOf(partner.id);
    expect(customers).toEqual([expect.objectContaining({ tenantId: 'new-gym', name: 'Yeni Salon', membershipStatus: 'trial' })]);
  });

  it('records one commission per live payment through the payment hook', async () => {
    const partner = await activePartner();
    await tenant.run(owner('new-gym'), () => attribution.claim(partner.code));
    await hook!('new-gym', 'gym', payment('sess-1'));
    await hook!('new-gym', 'gym', payment('sess-1'));
    await hook!('new-gym', 'gym', payment('sess-sandbox', { mode: 'sandbox' }));
    await hook!('old-gym', 'gym', payment('sess-unattributed'));
    const list = await commissions.list({ partnerId: partner.id });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'sess-1', tenantId: 'new-gym', netKurus: 249_167, commissionKurus: 62_292, status: 'pending', rate: 0.25 });
    const referral = (await db.doc(`${PARTNER_COLLECTION.referrals}/new-gym`).get()).data();
    expect(referral?.firstPaidAt).toBeTruthy();
  });

  it('keeps recording commissions while suspended but holds the payout, and pays six months after an ordinary termination', async () => {
    const partner = await activePartner();
    await tenant.run(owner('new-gym'), () => attribution.claim(partner.code));
    await accounts.setStatus(partner.id, 'suspended', 'İnceleme');
    expect(await commissions.recordPayment('new-gym', 'gym', payment('sess-suspended', { paidAt: '2026-10-05T10:00:00.000Z' }))).not.toBeNull();
    const now = new Date('2026-12-02T00:00:00Z');
    expect((await commissions.createPayouts('2026-11', 'finance', now)).created).toEqual([]);
    await accounts.setStatus(partner.id, 'active', 'İnceleme bitti');
    expect((await commissions.createPayouts('2026-11', 'finance', now)).created).toEqual([expect.objectContaining({ totalKurus: 62_292 })]);
    const { after } = await accounts.setStatus(partner.id, 'terminated', 'Satış ortağı ayrıldı');
    expect(Date.parse(after.commissionUntil!) - Date.now()).toBeGreaterThan(180 * DAY);
    expect(await commissions.recordPayment('new-gym', 'gym', payment('sess-after-exit'))).not.toBeNull();
    await expect(accounts.setStatus(partner.id, 'active', 'Geri dön')).rejects.toThrow('Feshedilmiş');
  });

  it('fixes the rate when the tenant is attributed; a later change applies only to new tenants', async () => {
    const partner = await activePartner();
    await tenant.run(owner('new-gym'), () => attribution.claim(partner.code));
    await program.update({ rate: 0.2 }, 'admin');
    await db.doc('tenants/second-gym').set({ name: 'İkinci Salon', ownerUid: 'second-uid', modules: ['gym'], createdAt: new Date().toISOString() });
    await tenant.run(owner('second-gym'), () => attribution.claim(partner.code));
    expect(await commissions.recordPayment('new-gym', 'gym', payment('sess-old'))).toMatchObject({ rate: 0.25, commissionKurus: 62_292 });
    expect(await commissions.recordPayment('second-gym', 'gym', payment('sess-new'))).toMatchObject({ rate: 0.2, commissionKurus: 49_833 });

    // A referral stored before the rate was kept on it is fixed at its first payment.
    await db.doc(`${PARTNER_COLLECTION.referrals}/legacy-gym`).set({ tenantId: 'legacy-gym', tenantName: 'Eski Kayıt', partnerId: partner.id, code: partner.code, modules: ['gym'], source: 'code', claimedAt: new Date().toISOString(), firstPaidAt: null, lastPaidAt: null });
    await commissions.recordPayment('legacy-gym', 'gym', payment('sess-legacy-1'));
    await program.update({ rate: 0.1 }, 'admin');
    expect(await commissions.recordPayment('legacy-gym', 'gym', payment('sess-legacy-2'))).toMatchObject({ rate: 0.2 });
  });

  it('keeps a record of every accepted contract version', async () => {
    const partner = await activePartner();
    expect(partner.contractAcceptances).toEqual([{ version: PARTNER_CONTRACT_VERSION, acceptedAt: expect.any(String) }]);
    await accounts.acceptContract(partner);
    const stored = (await db.doc(`${PARTNER_COLLECTION.partners}/${partner.id}`).get()).data() as unknown as Partner;
    expect(stored.contractAcceptances).toHaveLength(1);
  });

  it('cancels unpaid commissions on a breach, including those in an unpaid payout', async () => {
    const partner = await activePartner();
    await tenant.run(owner('new-gym'), () => attribution.claim(partner.code));
    await commissions.recordPayment('new-gym', 'gym', payment('sess-oct', { paidAt: '2026-10-05T10:00:00.000Z' }));
    const { created } = await commissions.createPayouts('2026-11', 'finance', new Date('2026-12-02T00:00:00Z'));
    expect(created).toHaveLength(1);
    await commissions.recordPayment('new-gym', 'gym', payment('sess-1'));
    const { cancelled } = await accounts.setStatus(partner.id, 'terminated', 'Spam', true);
    expect(cancelled).toBe(2);
    expect((await commissions.list({ partnerId: partner.id })).map((c) => c.status)).toEqual(['cancelled', 'cancelled']);
    expect(await commissions.listPayouts({ partnerId: partner.id })).toEqual([]);
    expect(await commissions.recordPayment('new-gym', 'gym', payment('sess-2', { paidAt: new Date(Date.now() + 1000).toISOString() }))).toBeNull();
  });

  it('builds monthly payouts above the minimum, marks them paid and takes back a refunded one', async () => {
    const partner = await activePartner();
    await tenant.run(owner('new-gym'), () => attribution.claim(partner.code));
    const paidAt = '2026-10-05T10:00:00.000Z';
    await commissions.recordPayment('new-gym', 'gym', payment('sess-oct', { paidAt }));
    await commissions.recordPayment('new-gym', 'gym', payment('sess-small', { paidAt, amountKurus: 5_999 }));
    const now = new Date('2026-12-02T00:00:00Z');

    expect(await commissions.summary(partner.id, now)).toMatchObject({ availableKurus: 62_292 + 1_250, pendingKurus: 0 });
    const { created } = await commissions.createPayouts('2026-11', 'finance', now);
    expect(created).toEqual([expect.objectContaining({ id: `${partner.id}_2026-11`, totalKurus: 63_542, status: 'open' })]);
    expect((await commissions.createPayouts('2026-11', 'finance', now)).created).toEqual([]);
    await expect(commissions.createPayouts('2027-03', 'finance', now)).rejects.toThrow('Gelecek');
    await expect(commissions.cancel('sess-oct', 'İade', 'finance')).rejects.toThrow('açık bir hakedişte');

    const paid = await commissions.markPayoutPaid(created[0]!.id, 'DEKONT-1', 'finance');
    expect(paid).toMatchObject({ status: 'paid', reference: 'DEKONT-1' });
    expect((await commissions.list({ partnerId: partner.id }, now)).map((c) => c.status)).toEqual(['paid', 'paid']);
    await expect(commissions.markPayoutPaid(created[0]!.id, 'DEKONT-1', 'finance')).rejects.toThrow('zaten');

    const { reversal } = await commissions.cancel('sess-oct', 'Müşteri iade aldı', 'finance');
    expect(reversal).toMatchObject({ id: 'sess-oct_reversal', commissionKurus: -62_292, reversalOf: 'sess-oct', status: 'pending' });
    await expect(commissions.cancel('sess-oct', 'İade', 'finance')).rejects.toThrow('geri alınmış');
  });

  it('carries a small balance over to the next month', async () => {
    const partner = await activePartner();
    await tenant.run(owner('new-gym'), () => attribution.claim(partner.code));
    await commissions.recordPayment('new-gym', 'gym', payment('sess-small', { paidAt: '2026-10-05T10:00:00.000Z', amountKurus: 5_999 }));
    const { created } = await commissions.createPayouts('2026-11', 'finance', new Date('2026-12-02T00:00:00Z'));
    expect(created).toEqual([]);
    const stored = (await db.doc(`${PARTNER_COLLECTION.commissions}/sess-small`).get()).data() as unknown as PartnerCommission;
    expect(stored.payoutId).toBeNull();
  });

  it('shows the partner its overview, link and program rules', async () => {
    const partner = await activePartner();
    await program.update({ rate: 0.3 }, 'admin');
    const overview = await accounts.overview(partner);
    expect(overview.link).toBe(`https://odivon.com/urunler?ref=${partner.code}`);
    expect(overview.contract.accepted).toBe(true);
    expect(overview.program).toMatchObject({ rate: 0.3, holdDays: 30, minPayoutKurus: 50_000 });
    await expect(program.update({ rate: 0.9 }, 'admin')).rejects.toThrow('0 ile 0,5');
    const [listed] = await accounts.list();
    expect(listed).toMatchObject({ id: partner.id, customerCount: 0, earnedKurus: 0 });
  });
});
