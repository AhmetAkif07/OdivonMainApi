import { planReminder, reminderTemplates } from './beauty-appointment-notifier.service';
import { gatewayFor } from './beauty-sms-gateway';
import { formatInZone, renderTemplate, smsParts } from './beauty-sms-templates';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-29T09:15:00Z');

const templates = reminderTemplates([
  { id: 'a', templateKey: 'appointment_reminder_24h', isAutoSend: true, timingHours: 24, content: '24 {{musteri_adi}}' },
  { id: 'b', templateKey: 'appointment_reminder_2h', isAutoSend: true, timingHours: 2, content: '2 {{musteri_adi}}' },
  { id: 'c', templateKey: 'appointment_reminder_off', isAutoSend: false, timingHours: 5 },
  { id: 'd', templateKey: 'appointment_created', isAutoSend: true },
]);

function appt(startInHours: number, extra: Record<string, unknown> = {}) {
  return {
    id: 'x',
    status: 'confirmed',
    startAt: new Date(NOW + startInHours * HOUR).toISOString(),
    createdAt: new Date(NOW - 72 * HOUR).toISOString(),
    remindersSent: [],
    ...extra,
  };
}

describe('beauty reminder planning', () => {
  it('keeps only auto-send reminder templates, closest first', () => {
    expect(templates.map((t) => t.key)).toEqual(['appointment_reminder_2h', 'appointment_reminder_24h']);
  });

  it('sends the 24h reminder inside its window, nothing outside', () => {
    expect(planReminder(appt(30), templates, NOW)).toBeNull();
    const plan = planReminder(appt(20), templates, NOW);
    expect(plan?.template.key).toBe('appointment_reminder_24h');
    expect(plan?.skipOnly).toBe(false);
  });

  it('sends the 2h reminder after the 24h one, claiming both', () => {
    const plan = planReminder(appt(1.5, { remindersSent: ['appointment_reminder_24h'] }), templates, NOW);
    expect(plan?.template.key).toBe('appointment_reminder_2h');
    expect(plan?.claim).toEqual(['appointment_reminder_2h']);
    const late = planReminder(appt(1.5), templates, NOW);
    expect(late?.claim).toEqual(['appointment_reminder_2h', 'appointment_reminder_24h']);
  });

  it('never repeats a reminder and skips cancelled or past appointments', () => {
    expect(planReminder(appt(1, { remindersSent: ['appointment_reminder_2h'] }), templates, NOW)).toBeNull();
    expect(planReminder(appt(1, { status: 'cancelled' }), templates, NOW)).toBeNull();
    expect(planReminder(appt(-1), templates, NOW)).toBeNull();
    expect(planReminder(appt(1, { deletedAt: '2026-12-28T00:00:00Z' }), templates, NOW)).toBeNull();
  });

  it('only marks (does not send) a reminder for appointments booked inside its window', () => {
    const plan = planReminder(appt(10, { createdAt: new Date(NOW - HOUR).toISOString() }), templates, NOW);
    expect(plan?.skipOnly).toBe(true);
    expect(plan?.claim).toEqual(['appointment_reminder_24h']);
  });

  it('reads online-booking start times with an offset', () => {
    const plan = planReminder(appt(0, { startAt: '2026-12-29T13:00:00+03:00' }), templates, NOW);
    expect(plan?.template.key).toBe('appointment_reminder_2h');
  });
});

describe('beauty SMS templates', () => {
  it('fills {{placeholders}} and drops unknown ones', () => {
    expect(renderTemplate('Sayın {{musteri_adi}}, saat {{randevu_saati}} {{yok}}.', { musteri_adi: 'Ayşe', randevu_saati: '14:30' })).toBe(
      'Sayın Ayşe, saat 14:30.',
    );
  });

  it('formats the time in the branch time zone', () => {
    expect(formatInZone('2026-12-29T07:00:00.000Z', 'Europe/Istanbul')).toEqual({ date: '29.12.2026', time: '10:00' });
  });

  it('counts SMS parts', () => {
    expect(smsParts('a'.repeat(160))).toBe(1);
    expect(smsParts('a'.repeat(161))).toBe(2);
    expect(smsParts('ş'.repeat(70))).toBe(1);
    expect(smsParts('ş'.repeat(71))).toBe(2);
  });
});

describe('beauty SMS gateway', () => {
  const platform = { name: 'netgsm', isConfigured: () => false, send: jest.fn() };

  it('reports missing credentials instead of sending', async () => {
    const gw = gatewayFor({ providerId: 'netgsm', providerName: 'Netgsm', username: 'u', originator: 'SALON' }, platform);
    expect(gw.problem).toMatch(/eksik/);
    expect((await gw.send('+905321234567', 'x')).ok).toBe(false);
  });

  it('needs a successful connection test before automatic sending', () => {
    const row = { providerId: 'netgsm', providerName: 'Netgsm', username: 'u', password: 'p', originator: 'SALON' };
    expect(gatewayFor(row, platform, undefined, { requireVerified: true }).problem).toMatch(/doğrulanmadı/);
    expect(gatewayFor({ ...row, credentialsVerifiedAt: '2026-12-28T10:00:00Z' }, platform, undefined, { requireVerified: true }).problem).toBeNull();
  });

  it('does not pretend to support VatanSMS', () => {
    const gw = gatewayFor({ providerId: 'vatansms', providerName: 'VatanSMS', username: 'u', password: 'p', originator: 'S' }, platform);
    expect(gw.problem).toMatch(/desteklenmiyor/);
  });

  it('maps panel fields onto the adapter and reports its result', async () => {
    const adapter = {
      send: jest.fn().mockResolvedValue({ success: true, sentCount: 1, batchId: 'J1', totalRequested: 1, failedCount: 0, provider: 'netgsm' }),
      getBalance: jest.fn(),
    };
    const factory = jest.fn().mockReturnValue(adapter);
    const gw = gatewayFor(
      { providerId: 'netgsm', providerName: 'Netgsm', username: '850', password: 'pw', originator: 'SALON' },
      platform,
      factory,
    );
    expect(gw.problem).toBeNull();
    expect(factory).toHaveBeenCalledWith('netgsm', { usercode: '850', password: 'pw', header: 'SALON' });
    expect(await gw.send('+905321234567', 'Merhaba')).toEqual({ ok: true, providerMessageId: 'J1' });
    expect(adapter.send).toHaveBeenCalledWith({ recipients: ['+905321234567'], message: 'Merhaba', header: 'SALON' });
  });

  it('uses the platform account for Odivon SMS Bulutu', async () => {
    const send = jest.fn().mockResolvedValue({ ok: true, providerMessageId: 'P1' });
    const gw = gatewayFor({ providerId: 'odivon_cloud' }, { name: 'netgsm', isConfigured: () => true, send });
    expect(gw.problem).toBeNull();
    expect(await gw.send('+905321234567', 'x')).toEqual({ ok: true, providerMessageId: 'P1' });
  });
});
