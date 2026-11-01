import { DisabledWhatsAppProvider, MetaWhatsAppProvider, whatsAppProviderFromEnv, whatsAppTemplateNames } from './whatsapp-provider';

describe('WhatsApp provider', () => {
  it('is disabled without credentials', () => {
    expect(whatsAppProviderFromEnv({})).toBeInstanceOf(DisabledWhatsAppProvider);
    expect(whatsAppProviderFromEnv({ WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_NUMBER_ID: '1' }).isConfigured()).toBe(true);
  });

  it('sends an approved template with body parameters to Meta Cloud API', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const http = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.1' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const provider = new MetaWhatsAppProvider({ token: 'tok', phoneNumberId: '123', language: 'tr' }, http);
    const result = await provider.sendTemplate('+905321234567', 'odivon_randevu_hatirlatma', ['Ayşe', 'Salon', '02.11.2026', '14:00']);
    expect(result).toEqual({ ok: true, providerMessageId: 'wamid.1' });
    expect(calls[0].url).toBe('https://graph.facebook.com/v21.0/123/messages');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.to).toBe('905321234567');
    expect(body.template.name).toBe('odivon_randevu_hatirlatma');
    expect(body.template.components[0].parameters.map((p: { text: string }) => p.text)).toEqual(['Ayşe', 'Salon', '02.11.2026', '14:00']);
  });

  it('reports Meta errors without throwing', async () => {
    const http = (async () =>
      new Response(JSON.stringify({ error: { message: 'Template not found', code: 132001 } }), { status: 400 })) as unknown as typeof fetch;
    const provider = new MetaWhatsAppProvider({ token: 'tok', phoneNumberId: '123', language: 'tr' }, http);
    const result = await provider.sendTemplate('+905321234567', 'x', []);
    expect(result.ok).toBe(false);
    expect(result.error).toContain('Template not found');
  });

  it('uses default template names unless overridden', () => {
    expect(whatsAppTemplateNames({}).reminder).toBe('odivon_randevu_hatirlatma');
    expect(whatsAppTemplateNames({ WHATSAPP_TEMPLATE_REMINDER: 'custom' }).reminder).toBe('custom');
  });
});
