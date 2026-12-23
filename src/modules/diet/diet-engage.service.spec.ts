import { setMediaBucket } from '../../shared/media/media-store';
import { FakeFirestore } from '../../shared/testing/fake-firestore';
import { TenantContext, TenantStore } from '../../shared/tenancy/tenant.context';
import { DietDomainService } from './diet-domain.service';
import { DietMediaService } from './diet-media.service';
import { DietEngageService, isoToIstanbul, istanbulToIso } from './diet-engage.service';
import { DietNotificationsService } from './diet-notifications.service';
import { DietPortalService } from './diet-portal.service';
import { DietNotifyService } from './diet-notify.service';
import { DietPublicService } from './diet-public.service';
import { DietRepository } from './diet.repository';
import { DietService } from './diet.service';

const owner: TenantStore = {
  tenantId: 'clinic-a',
  userId: 'clinic-a-owner',
  role: 'owner',
  modules: ['diet'],
  email: 'owner@clinic-a.test',
  displayName: 'Dyt. Deniz Arslan',
};

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

function setup() {
  const db = new FakeFirestore();
  const tenant = new TenantContext();
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const identity = {
    listByCurrentTenant: jest.fn().mockResolvedValue([]),
    findByUid: jest.fn(async (uid: string) => ({ uid, displayName: 'Dyt. Deniz Arslan', email: 'd@x' })),
    createProfile: jest.fn(async (p: Record<string, unknown>) => p),
    updateProfile: jest.fn(),
    hardDelete: jest.fn(),
  };
  const auth = {
    createUser: jest.fn(async () => ({ uid: 'member-1' })),
    updateUser: jest.fn(),
    setCustomUserClaims: jest.fn(),
    revokeRefreshTokens: jest.fn(),
    generatePasswordResetLink: jest.fn(async () => 'https://reset.test'),
  };
  const tenants = { getById: jest.fn().mockResolvedValue({ name: 'Arslan Beslenme', status: 'active', modules: ['diet'] }) };
  const mail = { sendDietPortalInvite: jest.fn().mockResolvedValue(true), sendDietNotice: jest.fn().mockResolvedValue(true) };
  const repo = new DietRepository({ db } as never, tenant, audit as never);
  const diet = new DietService(repo, tenant, identity as never);
  const media = new DietMediaService(tenant);
  const notifications = new DietNotificationsService(repo, tenant, { db } as never, media);
  const portal = new DietPortalService(repo, diet, tenant, { auth, db } as never, identity as never, tenants as never, mail as never, notifications);
  const notify = new DietNotifyService(mail as never, tenant, tenants as never, identity as never);
  const domains = new DietDomainService({ db } as never, tenant);
  const engage = new DietEngageService(repo, diet, portal, tenant, { db } as never, notify, domains, media, notifications);
  const payments = {
    hook: null as null | ((tenantId: string, orderId: string) => Promise<void>),
    onDietOrderPaid: jest.fn(function (this: { hook: unknown }, hook: never) {
      payments.hook = hook;
    }),
    tenantCardPaymentsEnabled: jest.fn().mockResolvedValue(false),
    createDietOrderCheckout: jest.fn(async (input: { orderId: string }) => ({ id: 'ps-1', paymentPageUrl: `https://pay.test/${input.orderId}` })),
    dietOrderSession: jest.fn(),
  };
  const publicSite = new DietPublicService(repo, engage, tenant, tenants as never, { db } as never, notify, payments as never);
  return { tenant, diet, portal, engage, publicSite, mail, payments, repo, notifications };
}

async function withMember(ctx: ReturnType<typeof setup>) {
  let clientId = '';
  await ctx.tenant.run(owner, async () => {
    clientId = (
      await ctx.diet.createClient({
        firstName: 'Elif',
        lastName: 'Kaya',
        email: 'elif@ornek.com',
        sex: 'female',
        heightCm: 165,
        startWeightKg: 82,
        targetWeightKg: 68,
      })
    ).id;
    await ctx.portal.invite(clientId);
  });
  const member: TenantStore = {
    tenantId: 'clinic-a',
    userId: 'member-1',
    role: 'user',
    modules: ['diet'],
    email: 'elif@ornek.com',
    accountType: 'diet_member',
    dietClientId: clientId,
    permissions: {},
  };
  return { clientId, member };
}

function nextWeekday(day: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 2);
  while (d.getUTCDay() !== day) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

describe('DietEngageService', () => {
  it('converts between Istanbul local time and ISO', () => {
    expect(istanbulToIso('2026-12-01', '09:30')).toBe('2026-12-01T06:30:00.000Z');
    expect(isoToIstanbul('2026-12-01T22:15:00.000Z')).toEqual({ date: '2026-12-02', time: '01:15' });
  });

  it('meal diary: member posts a photo, dietitian rates it', async () => {
    const ctx = setup();
    const { clientId, member } = await withMember(ctx);
    const log = await ctx.tenant.run(member, () =>
      ctx.engage.addMealLog({ date: '2026-12-01', slot: 'lunch', time: '13:05', note: 'Izgara tavuk', photo: PNG }),
    );
    await ctx.tenant.run(owner, async () => {
      expect(await ctx.engage.staffMealLogs({ pending: 'true' })).toHaveLength(1);
      const [notice] = (await ctx.notifications.list({ kind: 'meal_log' })).items;
      expect(notice).toMatchObject({ clientId, clientName: 'Elif Kaya', refId: log.id, title: expect.stringContaining('fotoğrafı gönderdi'), read: false });
      const reviewed = await ctx.engage.reviewMealLog(log.id, { rating: 'attention', comment: 'Pilavı yarıya indirelim' });
      expect(reviewed).toMatchObject({ rating: 'attention', comment: 'Pilavı yarıya indirelim' });
      expect(await ctx.engage.staffMealLogs({ pending: 'true', clientId })).toHaveLength(0);
    });
    const mine = await ctx.tenant.run(member, () => ctx.engage.memberMealLogs());
    expect(mine[0]).toMatchObject({ rating: 'attention' });
  });

  it('with R2, photos, post images and signatures are stored there and returned as links', async () => {
    const objects = new Map<string, Uint8Array>();
    setMediaBucket({
      put: async (key: string, value: ArrayBuffer | Uint8Array) => void objects.set(key, new Uint8Array(value)),
      get: async () => null,
      delete: async () => undefined,
    });
    try {
      const ctx = setup();
      const { member } = await withMember(ctx);
      const link = /^https:\/\/mainapi\.odivon\.com\/api\/v1\/diet\/media\?k=tenants%2Fclinic-a%2Fdiet%2F/;
      const log = await ctx.tenant.run(member, () => ctx.engage.addMealLog({ date: '2026-12-01', slot: 'lunch', photo: PNG }));
      expect(log.photo).toMatch(link);
      const form = await ctx.tenant.run(member, () => ctx.engage.memberConsentForm());
      await ctx.tenant.run(member, () => ctx.engage.signConsent({ fullName: 'Elif Kaya', signature: PNG, formVersion: form.version, accepted: true }, null));
      await ctx.tenant.run(owner, async () => {
        expect((await ctx.engage.staffMealLogs({}))[0].photo).toMatch(link);
        expect((await ctx.engage.consentForms())[0].signature).toMatch(link);
        const post = await ctx.engage.createPost({ type: 'gallery', title: 'Önce / sonra', beforeImage: PNG, afterImage: PNG, published: true });
        expect(post.beforeImage).toMatch(link);
        const edited = await ctx.engage.updatePost(post.id, { title: 'Önce ve sonra', beforeImage: post.beforeImage, afterImage: post.afterImage });
        expect(edited.beforeImage).toMatch(link);
      });
      expect(objects.size).toBe(4);
    } finally {
      setMediaBucket(null);
    }
  });

  it('survey offers the Google review link to happy clients and adds loyalty points', async () => {
    const ctx = setup();
    const { clientId, member } = await withMember(ctx);
    let consultationId = '';
    await ctx.tenant.run(owner, async () => {
      await ctx.engage.updateSite({ googleReviewUrl: 'https://g.page/r/test/review' });
      consultationId = (await ctx.diet.createConsultation({ clientId, at: '2026-11-20T08:00:00Z', channel: 'clinic', status: 'done' })).id;
    });
    await ctx.tenant.run(member, async () => {
      expect(await ctx.engage.pendingSurvey()).toMatchObject({ consultationId });
      const result = await ctx.engage.submitSurvey({ score: 5, comment: 'Çok memnunum', consultationId });
      expect(result.googleReviewUrl).toBe('https://g.page/r/test/review');
      expect(await ctx.engage.pendingSurvey()).toBeNull();
      await expect(ctx.engage.submitSurvey({ score: 4, consultationId })).rejects.toMatchObject({ code: 'DIET_PORTAL_CONFLICT' });
      expect((await ctx.engage.memberLoyalty()).card.points).toBe(5);
    });
    const low = setup();
    const m2 = await withMember(low);
    const res = await low.tenant.run(m2.member, () => low.engage.submitSurvey({ score: 2 }));
    expect(res.googleReviewUrl).toBeNull();
  });

  it('consent form is signed once per version and sets consentAt', async () => {
    const ctx = setup();
    const { member, clientId } = await withMember(ctx);
    await ctx.tenant.run(member, async () => {
      const form = await ctx.engage.memberConsentForm();
      expect(form.signed).toBeNull();
      const signed = await ctx.engage.signConsent({ fullName: 'Elif Kaya', signature: PNG, formVersion: form.version, accepted: true }, 'jest');
      expect(signed.fullName).toBe('Elif Kaya');
      expect((await ctx.engage.memberConsentForm()).signed).toMatchObject({ fullName: 'Elif Kaya' });
    });
    await ctx.tenant.run(owner, async () => {
      expect(await ctx.engage.consentForms(clientId)).toHaveLength(1);
      expect((await ctx.diet.getClient(clientId)).consentAt).toBeTruthy();
      await ctx.engage.updateSite({ consentText: 'Yeni metin' });
    });
    await ctx.tenant.run(member, async () => {
      const form = await ctx.engage.memberConsentForm();
      expect(form.version).toBe('2');
      expect(form.signed).toBeNull();
    });
  });

  it('loyalty stamps roll over into rewards', async () => {
    const ctx = setup();
    const { clientId } = await withMember(ctx);
    await ctx.tenant.run(owner, async () => {
      await ctx.engage.updateSite({ loyalty: { enabled: true, stampsForReward: 3, rewardText: 'Ücretsiz seans', pointsPerConsultation: 10, pointsPerSurvey: 5 } });
      await ctx.engage.adjustLoyalty(clientId, { points: 10, stamps: 2, reason: 'Seans' });
      const card = await ctx.engage.adjustLoyalty(clientId, { points: 10, stamps: 2, reason: 'Seans' });
      expect(card).toMatchObject({ points: 20, stamps: 1, rewardsEarned: 1 });
    });
  });

  it('public site: slots, booking and gift voucher order', async () => {
    const ctx = setup();
    const monday = nextWeekday(1);
    const { clientId } = await withMember(ctx);
    await ctx.tenant.run(owner, async () => {
      await ctx.engage.updateSite({
        slug: 'arslan-beslenme',
        enabled: true,
        workStart: '09:00',
        workEnd: '11:00',
        slotMinutes: 60,
        workDays: [1],
        salesEnabled: true,
        iban: 'TR00 0000 0000 0000 0000 0000 00',
      });
      await ctx.diet.createConsultation({ clientId, at: istanbulToIso(monday, '09:00'), channel: 'clinic', durationMin: 60 });
    });
    expect(await ctx.publicSite.slots('arslan-beslenme', monday)).toEqual(['10:00']);
    await expect(ctx.publicSite.slots('yok-boyle-klinik', monday)).rejects.toMatchObject({ code: 'DIET_RECORD_NOT_FOUND' });

    const booking = await ctx.publicSite.book(
      'arslan-beslenme',
      { name: 'Ayşe Demir', phone: '0532 111 22 33', date: monday, time: '10:00', channel: 'clinic', kvkk: true },
      '1.2.3.4',
    );
    expect(booking.status).toBe('pending');
    expect(await ctx.publicSite.slots('arslan-beslenme', monday)).toEqual([]);
    await expect(
      ctx.publicSite.book('arslan-beslenme', { name: 'X', phone: '0532 999 22 33', date: monday, time: '10:00', channel: 'clinic', kvkk: true }, '5.6.7.8'),
    ).rejects.toMatchObject({ code: 'DIET_PORTAL_CONFLICT' });

    const order = await ctx.publicSite.order(
      'arslan-beslenme',
      { kind: 'voucher', amountTl: 1000, buyerName: 'Can', phone: '05321112233', recipientName: 'Ece', terms: true },
      '1.2.3.4',
    );
    expect(order.payment?.reference).toBe(order.code);
    await ctx.tenant.run(owner, async () => {
      const [saved] = await ctx.engage.orders();
      const paid = await ctx.engage.updateOrder(saved.id, { status: 'paid' });
      expect(paid.voucherCode).toMatch(/^HDY-/);
      const redeemed = await ctx.engage.redeemVoucher(paid.voucherCode!, { clientId });
      expect(redeemed.status).toBe('redeemed');
      const [b] = await ctx.engage.bookings();
      const confirmed = await ctx.engage.updateBooking(b.id, { status: 'confirmed', clientId });
      expect(confirmed.consultationId).toBeTruthy();
    });
    expect((await ctx.publicSite.site('arslan-beslenme')).salesEnabled).toBe(true);
  });

  it('e-mails the clinic about bookings and orders, and the visitor about decisions', async () => {
    const ctx = setup();
    const monday = nextWeekday(1);
    await ctx.tenant.run(owner, async () => {
      await ctx.engage.updateSite({
        slug: 'arslan-beslenme',
        enabled: true,
        title: 'Arslan Beslenme',
        email: 'klinik@arslan.test',
        workDays: [1],
        channels: ['clinic', 'video'],
        salesEnabled: true,
        iban: 'TR00 0000 0000 0000 0000 0000 00',
      });
    });
    await ctx.publicSite.book(
      'arslan-beslenme',
      { name: 'Ayşe Nur Demir', phone: '0532 111 22 33', email: 'ayse@ornek.test', date: monday, time: '09:00', channel: 'video', kvkk: true },
      '1.2.3.4',
    );
    await ctx.publicSite.order(
      'arslan-beslenme',
      { kind: 'voucher', amountTl: 500, buyerName: 'Can', phone: '05321112233', email: 'can@ornek.test', terms: true },
      '1.2.3.4',
    );
    await new Promise((r) => setTimeout(r, 0));
    const recipients = () => ctx.mail.sendDietNotice.mock.calls.map(([to]: [string]) => to);
    expect([...recipients()].sort()).toEqual(['can@ornek.test', 'klinik@arslan.test', 'klinik@arslan.test']);

    await ctx.tenant.run(owner, async () => {
      const [b] = await ctx.engage.bookings();
      // Unknown person: confirming with body data opens a client record and books the consultation.
      const confirmed = await ctx.engage.updateBooking(b.id, {
        status: 'confirmed',
        newClient: { sex: 'female', heightCm: 165, startWeightKg: 80, targetWeightKg: 68 },
      });
      expect(confirmed.clientId).toBeTruthy();
      expect(confirmed.consultationId).toBeTruthy();
      const client = (await ctx.diet.listClients({})).find((c) => c.id === confirmed.clientId);
      expect(client).toMatchObject({ firstName: 'Ayşe Nur', lastName: 'Demir', email: 'ayse@ornek.test' });
      const [o] = await ctx.engage.orders();
      expect((o as Record<string, unknown>).ipHash).toBeUndefined();
      await ctx.engage.updateOrder(o.id, { status: 'paid' });
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(recipients().slice(3)).toEqual(['ayse@ornek.test', 'can@ornek.test']);
    const [, voucherMail] = ctx.mail.sendDietNotice.mock.calls[4];
    expect(voucherMail.rows.find(([label]: [string]) => label === 'Hediye çeki kodu')[1]).toMatch(/^HDY-/);
  });

  it('links a confirmed booking to an existing client with the same phone', async () => {
    const ctx = setup();
    const monday = nextWeekday(1);
    const { clientId } = await withMember(ctx);
    await ctx.tenant.run(owner, async () => {
      await ctx.diet.updateClient(clientId, { phone: '+90 532 444 55 66' });
      await ctx.engage.updateSite({ slug: 'arslan-beslenme', enabled: true, workDays: [1] });
    });
    await ctx.publicSite.book('arslan-beslenme', { name: 'Elif K', phone: '05324445566', date: monday, time: '09:00', channel: 'clinic', kvkk: true }, '9.9.9.9');
    await ctx.tenant.run(owner, async () => {
      const [b] = await ctx.engage.bookings();
      const confirmed = await ctx.engage.updateBooking(b.id, { status: 'confirmed' });
      expect(confirmed.clientId).toBe(clientId);
    });
  });

  it('card payment: order opens the clinic payment page; paid hook e-mails buyer and clinic', async () => {
    const ctx = setup();
    ctx.payments.tenantCardPaymentsEnabled.mockResolvedValue(true);
    await ctx.tenant.run(owner, async () => {
      // Card only: no IBAN needed.
      await ctx.engage.updateSite({ slug: 'arslan-beslenme', enabled: true, title: 'Arslan', email: 'klinik@arslan.test', salesEnabled: true });
    });
    const info = await ctx.publicSite.site('arslan-beslenme');
    expect(info).toMatchObject({ salesEnabled: true, cardPayments: true, bankTransfer: false });
    await expect(
      ctx.publicSite.order('arslan-beslenme', { kind: 'voucher', amountTl: 500, buyerName: 'Can', phone: '05321112233', terms: true }, '1.1.1.1'),
    ).rejects.toMatchObject({ code: 'DIET_RECORD_INVALID' });
    const res = await ctx.publicSite.order(
      'arslan-beslenme',
      { kind: 'voucher', amountTl: 500, buyerName: 'Can Ak', phone: '05321112233', email: 'can@ornek.test', terms: true, payWith: 'card' },
      '1.1.1.1',
      'https://diet.odivon.com',
    );
    expect(res.card?.paymentPageUrl).toMatch(/^https:\/\/pay\.test\//);
    expect(ctx.payments.createDietOrderCheckout).toHaveBeenCalledWith(expect.objectContaining({ returnPath: '/k/arslan-beslenme', origin: 'https://diet.odivon.com' }));

    // The payments module marks the order paid (and issues the voucher) in its transaction, then calls the hook.
    const orderId = ctx.payments.createDietOrderCheckout.mock.calls[0][0].orderId;
    await ctx.tenant.run(owner, async () => {
      const order = await ctx.repo.get<never>('dietOrders' as never, orderId);
      await ctx.repo.save('dietOrders' as never, { ...(order as object), status: 'paid', voucherCode: 'HDY-TEST-CODE' } as never);
    });
    ctx.mail.sendDietNotice.mockClear();
    await ctx.payments.hook!('clinic-a', orderId);
    const to = ctx.mail.sendDietNotice.mock.calls.map(([addr]: [string]) => addr).sort();
    expect(to).toEqual(['can@ornek.test', 'klinik@arslan.test']);
  });

  it("clinic's own domain: claimed once, resolves to the site, card buyers return to it", async () => {
    const ctx = setup();
    ctx.payments.tenantCardPaymentsEnabled.mockResolvedValue(true);
    await ctx.tenant.run(owner, async () => {
      await expect(ctx.engage.updateSite({ customDomain: 'diet.odivon.com' })).rejects.toMatchObject({ code: 'DIET_RECORD_INVALID' });
      await expect(ctx.engage.updateSite({ customDomain: 'not a domain' })).rejects.toMatchObject({ code: 'DIET_RECORD_INVALID' });
      const site = await ctx.engage.updateSite({
        slug: 'arslan-beslenme', enabled: true, title: 'Arslan', salesEnabled: true, customDomain: 'https://WWW.Arslan-Beslenme.com/',
      });
      expect(site.customDomain).toBe('www.arslan-beslenme.com');
      expect(await ctx.engage.domainStatus()).toMatchObject({ domain: 'www.arslan-beslenme.com', managed: false, status: 'manual' });
    });
    await expect(ctx.publicSite.domain('www.arslan-beslenme.com')).resolves.toEqual({ slug: 'arslan-beslenme' });
    await expect(ctx.publicSite.domain('www.baska.com')).rejects.toMatchObject({ code: 'DIET_RECORD_NOT_FOUND' });

    const other = { ...owner, tenantId: 'clinic-b', userId: 'clinic-b-owner' };
    await ctx.tenant.run(other, async () => {
      await expect(ctx.engage.updateSite({ customDomain: 'www.arslan-beslenme.com' })).rejects.toMatchObject({ code: 'DIET_PORTAL_CONFLICT' });
    });

    await ctx.publicSite.order(
      'arslan-beslenme',
      { kind: 'voucher', amountTl: 500, buyerName: 'Can Ak', phone: '05321112233', terms: true, payWith: 'card' },
      '1.1.1.1',
      'https://www.arslan-beslenme.com',
    );
    expect(ctx.payments.createDietOrderCheckout).toHaveBeenLastCalledWith(
      expect.objectContaining({ trustedReturnOrigin: 'https://www.arslan-beslenme.com', returnPath: '/' }),
    );

    // Removing the domain frees it.
    await ctx.tenant.run(owner, () => ctx.engage.updateSite({ customDomain: '' }));
    await expect(ctx.publicSite.domain('www.arslan-beslenme.com')).rejects.toMatchObject({ code: 'DIET_RECORD_NOT_FOUND' });
  });
});
