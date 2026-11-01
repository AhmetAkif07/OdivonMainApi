import { HairAppointmentSmsService } from '../sms/hair-appointment-sms.service';
import { mergeSmsTemplates } from '../sms/sms-templates';
import { buildAppointmentEmail } from './appointment-email';
import { maskEmail, validEmail } from './hair-email.service';

function setup(opts: { emailEnabled: boolean; customer?: Record<string, unknown> | null; smsOk?: boolean }) {
  const sent: { channel: string; to: string }[] = [];
  const store = {
    settings: async () => ({ smsTemplates: mergeSmsTemplates(), whatsappEnabled: false, emailNotificationsEnabled: opts.emailEnabled }),
    tenantId: () => 't1',
    find: async (collection: string) => (collection.includes('ustomer') ? (opts.customer ?? null) : { id: 'b1', name: 'Merkez', address: 'Kadıköy' }),
  };
  const sms = {
    isConfigured: () => true,
    send: async (m: { to: string }) => {
      sent.push({ channel: 'sms', to: m.to });
      return { ok: opts.smsOk ?? true, logId: 'l' };
    },
  };
  const email = {
    isConfigured: () => true,
    send: async (m: { to: string }) => {
      sent.push({ channel: 'email', to: m.to });
      return true;
    },
  };
  const tenants = { getById: async () => ({ name: 'Salon <b>' }) };
  const service = new HairAppointmentSmsService(store as never, sms as never, tenants as never, undefined, email as never);
  const appointment = { id: 'a1', customerId: 'c1', customerPhone: '05321234567', customerName: 'Ayşe', date: '2026-11-02', startTime: '14:00', branchId: 'b1' };
  return { service, sent, appointment };
}

describe('appointment e-mails', () => {
  it('e-mails the customer next to the SMS when the salon turned it on', async () => {
    const { service, sent, appointment } = setup({ emailEnabled: true, customer: { email: 'Ayse@Example.com' } });
    expect(await service.notify(appointment as never, 'confirmation')).toBe(true);
    expect(sent.map((s) => s.channel).sort()).toEqual(['email', 'sms']);
    expect(sent.find((s) => s.channel === 'email')?.to).toBe('ayse@example.com');
  });

  it('skips e-mail when off, when the customer has no address or refused e-mail', async () => {
    for (const opts of [
      { emailEnabled: false, customer: { email: 'a@b.co' } },
      { emailEnabled: true, customer: { email: '' } },
      { emailEnabled: true, customer: { email: 'a@b.co', consentEmail: false } },
    ]) {
      const { service, sent, appointment } = setup(opts);
      await service.notify(appointment as never, 'reminder');
      expect(sent.map((s) => s.channel)).toEqual(['sms']);
    }
  });

  it('counts as delivered when only the e-mail went out', async () => {
    const { service, appointment } = setup({ emailEnabled: true, customer: { email: 'a@b.co' }, smsOk: false });
    expect(await service.notify(appointment as never, 'reminder')).toBe(true);
  });

  it('escapes salon text in the HTML', () => {
    const { subject, html } = buildAppointmentEmail('cancellation', 'İptal <script>', { salonName: 'A&B', date: '02.11.2026', time: '14:00' });
    expect(subject).toBe('A&B: Randevunuz iptal edildi');
    expect(html).toContain('A&amp;B');
    expect(html).toContain('İptal &lt;script&gt;');
    expect(html).not.toContain('<script>');
  });

  it('validates and masks addresses', () => {
    expect(validEmail('a@b.co')).toBe(true);
    expect(validEmail('a@b')).toBe(false);
    expect(maskEmail('ayse.k@example.com')).toBe('ay***@example.com');
  });
});
