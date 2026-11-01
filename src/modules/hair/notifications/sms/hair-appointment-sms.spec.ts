import { HairAppointmentSmsService } from './hair-appointment-sms.service';
import { mergeSmsTemplates } from './sms-templates';

function setup(opts: { whatsappEnabled: boolean; waOk: boolean; waConfigured?: boolean; smsConfigured?: boolean }) {
  const sent: string[] = [];
  const store = {
    settings: async () => ({ smsTemplates: mergeSmsTemplates(), whatsappEnabled: opts.whatsappEnabled }),
    tenantId: () => 't1',
    find: async () => ({ id: 'b1', name: 'Merkez' }),
  };
  const sms = {
    isConfigured: () => opts.smsConfigured ?? true,
    send: async () => {
      sent.push('sms');
      return { ok: true, logId: 'l' };
    },
  };
  const whatsapp = {
    isConfigured: () => opts.waConfigured ?? true,
    send: async () => {
      sent.push('whatsapp');
      return { ok: opts.waOk };
    },
  };
  const tenants = { getById: async () => ({ name: 'Salon' }) };
  const service = new HairAppointmentSmsService(store as never, sms as never, tenants as never, whatsapp as never);
  const appointment = { id: 'a1', customerPhone: '05321234567', customerName: 'Ayşe', date: '2026-11-02', startTime: '14:00', branchId: 'b1' };
  return { service, sent, appointment };
}

describe('appointment messages channel choice', () => {
  it('sends WhatsApp only when the salon enabled it and it succeeds', async () => {
    const { service, sent, appointment } = setup({ whatsappEnabled: true, waOk: true });
    expect(await service.notify(appointment as never, 'reminder')).toBe(true);
    expect(sent).toEqual(['whatsapp']);
  });

  it('falls back to SMS when WhatsApp fails', async () => {
    const { service, sent, appointment } = setup({ whatsappEnabled: true, waOk: false });
    expect(await service.notify(appointment as never, 'reminder')).toBe(true);
    expect(sent).toEqual(['whatsapp', 'sms']);
  });

  it('uses SMS when the salon has WhatsApp off', async () => {
    const { service, sent, appointment } = setup({ whatsappEnabled: false, waOk: true });
    await service.notify(appointment as never, 'confirmation');
    expect(sent).toEqual(['sms']);
  });

  it('works with WhatsApp alone when no SMS gateway is set', async () => {
    const { service, sent, appointment } = setup({ whatsappEnabled: true, waOk: true, smsConfigured: false });
    expect(service.isConfigured()).toBe(true);
    expect(await service.notify(appointment as never, 'reminder')).toBe(true);
    expect(sent).toEqual(['whatsapp']);
  });
});
