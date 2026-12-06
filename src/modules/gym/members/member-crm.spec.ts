import { crmTimeline, generateTemporaryPassword, MemberMessageDoc, ReminderLogDoc } from './member-crm.rules';
import { MemberCrmService } from './member-crm.service';

const base = (id: string, createdAt: string) => ({ id, createdAt, updatedAt: createdAt, createdBy: 'u', updatedBy: 'u' }) as any;

describe('crmTimeline', () => {
  it('merges logged messages and reminders newest first; only a welcome e-mail is resendable', () => {
    const messages: MemberMessageDoc[] = [
      { ...base('w1', '2026-11-01T10:00:00Z'), memberId: 'm1', channel: 'email', kind: 'welcome', to: 'a@b.com', subject: 'Hoş geldin', status: 'sent', error: null, trigger: 'signup', actorEmail: null },
      { ...base('c1', '2026-11-03T10:00:00Z'), memberId: 'm1', channel: 'whatsapp', kind: 'contact', to: '555', subject: null, status: 'opened', error: null, trigger: 'manual', actorEmail: 'x@y.com' },
    ];
    const reminders: ReminderLogDoc[] = [
      { ...base('r1', '2026-11-02T08:00:00Z'), type: 'membership_expiring', userId: 'm1', phone: '555', title: 'Bitiyor', body: '3 gün', inApp: true, sms: 'sent' },
      { ...base('r2', '2026-11-04T08:00:00Z'), type: 'debt_overdue', userId: 'm1', phone: null, title: 'Borç', body: 'öde', inApp: true, sms: 'no_phone' },
      { ...base('r3', '2026-11-05T08:00:00Z'), type: 'birthday', userId: 'm1', phone: '555', title: 'İyi ki', body: '', inApp: true, sms: 'disabled' },
    ];
    const rows = crmTimeline(messages, reminders);
    expect(rows.map((r) => r.id)).toEqual(['r3:in_app', 'r2:sms', 'r2:in_app', 'c1', 'r1:sms', 'r1:in_app', 'w1']);
    expect(rows.find((r) => r.id === 'r2:sms')).toMatchObject({ status: 'skipped', error: 'no_phone' });
    expect(rows.filter((r) => r.resendable).map((r) => r.id)).toEqual(['w1']);
  });
});

describe('generateTemporaryPassword', () => {
  it('is 10 chars, has a digit, no look-alikes', () => {
    for (let i = 0; i < 50; i++) {
      const p = generateTemporaryPassword();
      expect(p).toHaveLength(10);
      expect(p).toMatch(/\d/);
      expect(p).not.toMatch(/[0O1lI]/);
    }
  });
});

describe('MemberCrmService', () => {
  const member = { uid: 'm1', id: 'm1', email: 'a@b.com', displayName: 'Ali', memberNumber: '7', phone: '555' };
  function setup(opts: { templateEnabled?: boolean; mailOk?: boolean } = {}) {
    const created: any[] = [];
    const store = {
      listBy: jest.fn(async () => []),
      create: jest.fn(async (_c: string, f: any) => {
        const doc = { ...base(`d${created.length}`, '2026-11-28T00:00:00Z'), ...f };
        created.push(doc);
        return doc;
      }),
    };
    const mail = { sendMemberWelcomeEmail: jest.fn(async () => opts.mailOk !== false) };
    const services = new Map<any, any>();
    const { GymInfoService } = jest.requireActual('../info/gym-info.service');
    const { GymMailTemplateService } = jest.requireActual('../mail-template/gym-mail-template.service');
    const { MailService } = jest.requireActual('../../../shared/mail/mail.service');
    services.set(GymInfoService, { get: async () => ({ businessName: 'Salon' }) });
    services.set(GymMailTemplateService, { getTemplate: async () => ({ enabled: opts.templateEnabled !== false, subject: '{{tenantName}} hoş geldin', includeCredentials: true }) });
    services.set(MailService, mail);
    const auth = { updateUser: jest.fn(async () => undefined) };
    const service = new MemberCrmService(
      { getByIdOrThrow: jest.fn(async () => member) } as any,
      store as any,
      { auth } as any,
      { tryGetStore: () => ({ email: 'staff@x.com' }) } as any,
      { get: (t: any) => services.get(t) } as any,
    );
    return { service, store, mail, auth, created };
  }

  it('manual resend goes out even when the automatic welcome is off, and is logged', async () => {
    const { service, mail, created, auth } = setup({ templateEnabled: false });
    const result = await service.resendWelcome('m1', false);
    expect(result.status).toBe('sent');
    expect(mail.sendMemberWelcomeEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'a@b.com', password: undefined }));
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(created[0]).toMatchObject({ channel: 'email', kind: 'welcome', trigger: 'manual', subject: 'Salon hoş geldin', status: 'sent', actorEmail: 'staff@x.com' });
  });

  it('sign-up welcome is skipped when the template is off', async () => {
    const { service, mail } = setup({ templateEnabled: false });
    const result = await service.sendWelcome(member as any, { trigger: 'signup' });
    expect(result.status).toBe('skipped');
    expect(mail.sendMemberWelcomeEmail).not.toHaveBeenCalled();
  });

  it('resetPassword sets a new password, mails it, and never logs the password', async () => {
    const { service, mail, auth, created } = setup();
    const result = await service.resendWelcome('m1', true);
    const password = (auth.updateUser.mock.calls[0] as any[])[1].password;
    expect(password).toHaveLength(10);
    expect(mail.sendMemberWelcomeEmail).toHaveBeenCalledWith(expect.objectContaining({ password }));
    expect(JSON.stringify(created)).not.toContain(password);
    expect(JSON.stringify(result)).not.toContain(password);
    expect(created[0]).toMatchObject({ passwordReset: true, withCredentials: true });
  });

  it('a failed delivery is logged as failed', async () => {
    const { service, created } = setup({ mailOk: false });
    const result = await service.resendWelcome('m1', false);
    expect(result).toMatchObject({ status: 'failed', reason: 'provider_failed' });
    expect(created[0].status).toBe('failed');
  });
});
