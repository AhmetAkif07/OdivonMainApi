import { FakeFirestore } from '../../shared/testing/fake-firestore';
import { TenantContext, TenantStore } from '../../shared/tenancy/tenant.context';
import { DietMemberGuard, DietStaffGuard } from './diet-access.guards';
import { DietMediaService } from './diet-media.service';
import { DietNotificationsService, inQuietHours } from './diet-notifications.service';
import { DietPortalService } from './diet-portal.service';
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

const member = (uid: string, clientId: string, tenantId = 'clinic-a'): TenantStore => ({
  tenantId,
  userId: uid,
  role: 'user',
  modules: ['diet'],
  email: 'elif@ornek.com',
  accountType: 'diet_member',
  dietClientId: clientId,
  permissions: {},
});

function setup() {
  const db = new FakeFirestore();
  const tenant = new TenantContext();
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const profiles = new Map<string, Record<string, unknown>>();
  const identity = {
    listByCurrentTenant: jest.fn().mockResolvedValue([]),
    findByUid: jest.fn(async (uid: string) =>
      uid === 'clinic-a-owner' ? { uid, displayName: 'Dyt. Deniz Arslan', email: 'd@x' } : (profiles.get(uid) ?? null),
    ),
    createProfile: jest.fn(async (p: Record<string, unknown>) => {
      profiles.set(p['uid'] as string, p);
      return p;
    }),
    updateProfile: jest.fn(async (uid: string, patch: Record<string, unknown>) => {
      profiles.set(uid, { ...profiles.get(uid), ...patch });
    }),
    hardDelete: jest.fn(),
  };
  let n = 0;
  const auth = {
    createUser: jest.fn(async () => ({ uid: `member-${++n}` })),
    updateUser: jest.fn().mockResolvedValue(undefined),
    deleteUser: jest.fn().mockResolvedValue(undefined),
    setCustomUserClaims: jest.fn().mockResolvedValue(undefined),
    revokeRefreshTokens: jest.fn().mockResolvedValue(undefined),
  };
  const tenants = { getById: jest.fn().mockResolvedValue({ name: 'Arslan Beslenme' }) };
  const mail = { sendDietPortalInvite: jest.fn().mockResolvedValue(true) };
  const passwordLinks = { createLink: jest.fn(async (email: string) => `https://link.test/?email=${email}`) };
  const repo = new DietRepository({ db } as never, tenant, audit as never);
  const diet = new DietService(repo, tenant, identity as never);
  const messaging = { sendEachForMulticast: jest.fn(async (m: { tokens: string[] }) => ({ responses: m.tokens.map(() => ({ success: true })) })) };
  const notifications = new DietNotificationsService(repo, tenant, { db, messaging } as never, new DietMediaService(tenant));
  const portal = new DietPortalService(
    repo,
    diet,
    tenant,
    { auth, db } as never,
    identity as never,
    tenants as never,
    mail as never,
    notifications,
    passwordLinks as never,
  );
  return { tenant, diet, portal, auth, mail, passwordLinks, profiles, notifications, messaging };
}

const newClient = {
  firstName: 'Elif',
  lastName: 'Kaya',
  email: 'Elif@Ornek.com',
  sex: 'female' as const,
  heightCm: 165,
  startWeightKg: 82,
  targetWeightKg: 68,
  clinicalNotes: 'Metformin kullanıyor',
};

describe('DietPortalService', () => {
  it('invites a client: member account, claims, set-password mail', async () => {
    const { tenant, diet, portal, auth, mail, passwordLinks, profiles } = setup();
    await tenant.run(owner, async () => {
      const { id } = await diet.createClient(newClient);
      const result = await portal.invite(id);
      expect(passwordLinks.createLink).toHaveBeenCalledWith('elif@ornek.com', 'diet');
      expect(result).toMatchObject({ emailSent: true, portal: { status: 'invited', uid: 'member-1', email: 'elif@ornek.com' } });
      expect(auth.createUser).toHaveBeenCalledWith(expect.objectContaining({ email: 'elif@ornek.com', emailVerified: true }));
      expect(auth.setCustomUserClaims).toHaveBeenCalledWith('member-1', {
        tenantId: 'clinic-a',
        role: 'member',
        accountType: 'diet_member',
        clientId: id,
        modules: ['diet'],
      });
      expect(profiles.get('member-1')).toMatchObject({ accountType: 'diet_member', dietClientId: id, role: 'user', roleIds: [] });
      expect(mail.sendDietPortalInvite).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'elif@ornek.com', tenantName: 'Arslan Beslenme', dietitianName: 'Dyt. Deniz Arslan' }),
      );

      // Re-inviting reuses the same account instead of creating a second one.
      await portal.invite(id);
      expect(auth.createUser).toHaveBeenCalledTimes(1);
    });
  });

  it('requires an e-mail and maps a taken address to a conflict', async () => {
    const { tenant, diet, portal, auth } = setup();
    await tenant.run(owner, async () => {
      const noMail = await diet.createClient({ ...newClient, email: '' });
      await expect(portal.invite(noMail.id)).rejects.toMatchObject({ code: 'DIET_RECORD_INVALID' });
      const other = await diet.createClient({ ...newClient, email: 'taken@x.com' });
      auth.createUser.mockRejectedValueOnce({ errorInfo: { code: 'auth/email-already-exists' } });
      await expect(portal.invite(other.id)).rejects.toMatchObject({ code: 'DIET_PORTAL_CONFLICT' });
    });
  });

  it('scopes the member to their own record and hides private notes', async () => {
    const { tenant, diet, portal } = setup();
    let clientId = '';
    let otherId = '';
    await tenant.run(owner, async () => {
      clientId = (await diet.createClient(newClient)).id;
      otherId = (await diet.createClient({ ...newClient, firstName: 'Ayşe', email: 'ayse@x.com' })).id;
      await portal.invite(clientId);
      await diet.createConsultation({ clientId, at: '2030-01-10T10:00:00Z', channel: 'video', notes: 'Gizli not' });
      const base = { clientId, startDate: '2026-11-01', endDate: '2026-11-30', kcal: 1650, proteinPct: 25, carbPct: 45, fatPct: 30 };
      await diet.createPlan({ ...base, title: 'Aktif', status: 'active' });
      await diet.createPlan({ ...base, title: 'Taslak', status: 'draft' });
      await diet.createTask(otherId, { title: 'Başkasının görevi', category: 'other' });
    });

    await tenant.run(member('member-1', clientId), async () => {
      const me = await portal.me();
      expect(me.client).toMatchObject({ id: clientId, firstName: 'Elif' });
      expect(me.client).not.toHaveProperty('clinicalNotes');
      expect(me.client).not.toHaveProperty('portal');
      expect(me).toMatchObject({ clinic: { name: 'Arslan Beslenme' }, dietitian: { name: 'Dyt. Deniz Arslan' } });
      expect(me.nextConsultation).not.toHaveProperty('notes');
      expect((await portal.plans()).map((p) => p.title)).toEqual(['Aktif']);
      expect(await portal.tasks()).toHaveLength(0);
      const [consultation] = await portal.consultations();
      expect(consultation).not.toHaveProperty('notes');
    });

    // The profile's client id decides; a token for another account cannot read this client.
    await tenant.run(member('intruder', clientId), async () => {
      await expect(portal.me()).rejects.toMatchObject({ code: 'DIET_PORTAL_FORBIDDEN' });
    });
    await tenant.run(member('member-1', clientId, 'clinic-b'), async () => {
      await expect(portal.me()).rejects.toMatchObject({ code: 'DIET_PORTAL_FORBIDDEN' });
    });
    await tenant.run(owner, async () => {
      expect((await diet.getClient(clientId)).portal).toMatchObject({ status: 'active' });
    });
  });

  it('exchanges messages, completes tasks and files requests', async () => {
    const { tenant, diet, portal } = setup();
    let clientId = '';
    let taskId = '';
    await tenant.run(owner, async () => {
      clientId = (await diet.createClient(newClient)).id;
      await portal.invite(clientId);
      await diet.sendMessage(clientId, { body: 'Merhaba Elif Hanım' });
      taskId = (await diet.createTask(clientId, { title: 'Su takibi', category: 'water' })).id;
    });
    await tenant.run(member('member-1', clientId), async () => {
      expect((await portal.me()).unreadMessages).toBe(2);
      expect(await portal.markRead()).toMatchObject({ unreadForMember: 0 });
      await portal.sendMessage({ body: 'Teşekkürler!' });
      await expect(portal.completeTask(taskId, { note: '2,5 L içtim' })).resolves.toMatchObject({ status: 'done' });
      await portal.createRequest({ type: 'appointment', subject: 'Randevu değişikliği' });
      await portal.addMeasurement({ weightKg: 79.4 });
      expect(await portal.giveConsent()).toMatchObject({ consentAt: expect.any(String) });
      expect((await portal.messages({})).map((m) => m.author)).toEqual(['dietitian', 'system', 'member', 'member', 'member']);
    });
    await tenant.run(owner, async () => {
      const [conversation] = await diet.listConversations();
      expect(conversation).toMatchObject({ unreadForStaff: 3, unreadForMember: 0, lastAuthor: 'member' });
      expect(await diet.listRequests({ clientId })).toEqual([expect.objectContaining({ subject: 'Randevu değişikliği' })]);
      expect(await diet.getClient(clientId)).toMatchObject({ currentWeightKg: 79.4 });
      expect((await diet.listMeasurements(clientId))[0]).toMatchObject({ source: 'member' });
    });
  });

  it('collects what the client did in the staff notification inbox', async () => {
    const { tenant, diet, portal, notifications, messaging } = setup();
    let clientId = '';
    let taskId = '';
    await tenant.run(owner, async () => {
      clientId = (await diet.createClient(newClient)).id;
      await portal.invite(clientId);
      taskId = (await diet.createTask(clientId, { title: 'Su takibi', category: 'water' })).id;
      await diet.registerDevice({ token: 'fcm-token-owner-phone-1', platform: 'android' });
    });
    await tenant.run(member('member-1', clientId), async () => {
      await portal.sendMessage({ body: 'Merhaba' });
      await portal.sendMessage({ body: 'Bugün kahvaltı yapamadım' });
      await portal.completeTask(taskId, {});
      await portal.createRequest({ type: 'question', subject: 'Kahve içebilir miyim?' });
      await portal.addMeasurement({ weightKg: 79.4, waistCm: 88 });
    });
    await new Promise((resolve) => setImmediate(resolve));
    await tenant.run(owner, async () => {
      const summary = await notifications.summary();
      expect(summary).toMatchObject({ unread: 5, byKind: { message: 2, task_done: 1, request: 1, measurement: 1 } });
      expect(summary.byClient).toEqual([expect.objectContaining({ clientId, clientName: 'Elif Kaya', unread: 5 })]);
      const { items, unread } = await notifications.list({});
      expect(unread).toBe(4);
      expect(items.map((n) => n.kind).sort()).toEqual(['measurement', 'message', 'request', 'task_done']);
      const byKind = Object.fromEntries(items.map((n) => [n.kind, n]));
      expect(byKind['measurement']).toMatchObject({ title: 'Yeni tartı ölçümü', body: '79.4 kg · bel 88 cm', read: false });
      expect(byKind['message']).toMatchObject({ title: '2 yeni mesaj', count: 2, body: 'Bugün kahvaltı yapamadım' });

      await notifications.markRead(byKind['measurement'].id);
      expect((await notifications.list({ unread: 'true' })).items).toHaveLength(3);
      expect(await notifications.markAllRead({ clientId })).toEqual({ updated: 3 });
      expect((await notifications.summary()).unread).toBe(0);
    });
    // A new message after reading starts a fresh count.
    await tenant.run(member('member-1', clientId), () => portal.sendMessage({ body: 'Bir sorum daha var' }));
    await tenant.run(owner, async () => {
      expect((await notifications.list({ kind: 'message' })).items[0]).toMatchObject({ title: 'Yeni mesaj', count: 1, read: false });
    });
    expect(messaging.sendEachForMulticast).toHaveBeenCalledWith(
      expect.objectContaining({ tokens: ['fcm-token-owner-phone-1'], notification: expect.objectContaining({ title: 'Elif Kaya · Yeni talep' }) }),
    );
  });

  it('skips pushes the staff member turned off', async () => {
    const { tenant, diet, portal, messaging } = setup();
    let clientId = '';
    await tenant.run(owner, async () => {
      clientId = (await diet.createClient(newClient)).id;
      await portal.invite(clientId);
      await diet.registerDevice({ token: 'fcm-token-owner-phone-1', platform: 'android' });
      await diet.updateNotificationPrefs({ measurements: false });
    });
    await tenant.run(member('member-1', clientId), () => portal.addMeasurement({ weightKg: 79 }));
    await new Promise((resolve) => setImmediate(resolve));
    expect(messaging.sendEachForMulticast).not.toHaveBeenCalled();
  });

  it('knows quiet hours in Istanbul time, also across midnight', () => {
    const at = (iso: string) => new Date(iso);
    expect(inQuietHours({ quietHoursStart: '22:00', quietHoursEnd: '08:00' }, at('2026-12-01T20:30:00Z'))).toBe(true); // 23:30
    expect(inQuietHours({ quietHoursStart: '22:00', quietHoursEnd: '08:00' }, at('2026-12-01T04:30:00Z'))).toBe(true); // 07:30
    expect(inQuietHours({ quietHoursStart: '22:00', quietHoursEnd: '08:00' }, at('2026-12-01T09:00:00Z'))).toBe(false); // 12:00
    expect(inQuietHours({ quietHoursStart: '13:00', quietHoursEnd: '14:00' }, at('2026-12-01T10:30:00Z'))).toBe(true); // 13:30
    expect(inQuietHours({ quietHoursStart: null, quietHoursEnd: null })).toBe(false);
  });

  it('disables the portal and blocks the member afterwards', async () => {
    const { tenant, diet, portal, auth, profiles } = setup();
    let clientId = '';
    await tenant.run(owner, async () => {
      clientId = (await diet.createClient(newClient)).id;
      await portal.invite(clientId);
      expect(await portal.disable(clientId)).toMatchObject({ portal: { status: 'disabled' } });
    });
    expect(auth.updateUser).toHaveBeenCalledWith('member-1', { disabled: true });
    expect(auth.revokeRefreshTokens).toHaveBeenCalledWith('member-1');
    expect(profiles.get('member-1')).toMatchObject({ status: 'inactive' });
    await tenant.run(member('member-1', clientId), async () => {
      await expect(portal.me()).rejects.toMatchObject({ code: 'DIET_PORTAL_FORBIDDEN' });
    });
  });
});

describe('diet access guards', () => {
  const ctx = (store: TenantStore) => ({ switchToHttp: () => ({ getRequest: () => ({ currentUser: store }) }) }) as never;
  const tenant = new TenantContext();

  it('keeps members off staff routes and staff off the portal', () => {
    expect(() => new DietStaffGuard(tenant).canActivate(ctx(member('m', 'c')))).toThrow(
      expect.objectContaining({ code: 'FORBIDDEN_ROLE' }),
    );
    expect(new DietStaffGuard(tenant).canActivate(ctx(owner))).toBe(true);
    expect(() => new DietMemberGuard(tenant).canActivate(ctx(owner))).toThrow(
      expect.objectContaining({ code: 'DIET_PORTAL_FORBIDDEN' }),
    );
    expect(new DietMemberGuard(tenant).canActivate(ctx(member('m', 'c')))).toBe(true);
  });
});
