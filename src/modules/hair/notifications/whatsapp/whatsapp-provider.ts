/** Result of handing one WhatsApp message to the provider. */
export interface WhatsAppSendResult {
  ok: boolean;
  providerMessageId?: string;
  error?: string;
}

/**
 * A WhatsApp Business gateway. Messages a business starts must use a template approved by Meta,
 * so the provider sends a template name with its body parameters, not free text.
 */
export interface WhatsAppProvider {
  readonly name: string;
  isConfigured(): boolean;
  /** `to` is E.164 (`+905321234567`). */
  sendTemplate(to: string, template: string, params: string[]): Promise<WhatsAppSendResult>;
  /**
   * Free-text reply. Meta only delivers it inside the 24-hour customer service window (the customer
   * wrote last within 24 h). `fromPhoneNumberId` sends from a salon's own number instead of the default.
   */
  sendText(to: string, text: string, fromPhoneNumberId?: string): Promise<WhatsAppSendResult>;
}

export class DisabledWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'none';

  isConfigured(): boolean {
    return false;
  }

  async sendTemplate(): Promise<WhatsAppSendResult> {
    return { ok: false, error: 'WhatsApp sağlayıcısı yapılandırılmamış.' };
  }

  async sendText(): Promise<WhatsAppSendResult> {
    return { ok: false, error: 'WhatsApp sağlayıcısı yapılandırılmamış.' };
  }
}

export interface MetaWhatsAppConfig {
  /** Permanent system-user access token from Meta Business. */
  token: string;
  /** WhatsApp Business phone number id (not the phone number itself). */
  phoneNumberId: string;
  /** Template language code, e.g. `tr`. */
  language: string;
  apiVersion?: string;
}

const META_TIMEOUT_MS = 10_000;

/** Meta WhatsApp Cloud API: `POST https://graph.facebook.com/{version}/{phoneNumberId}/messages`. */
export class MetaWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'meta';

  constructor(
    private readonly config: MetaWhatsAppConfig,
    private readonly http: typeof fetch = fetch,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.config.token && this.config.phoneNumberId);
  }

  async sendTemplate(to: string, template: string, params: string[]): Promise<WhatsAppSendResult> {
    if (!this.isConfigured()) return { ok: false, error: 'WhatsApp yapılandırılmamış.' };
    return this.post(this.config.phoneNumberId, {
      messaging_product: 'whatsapp',
      to: to.replace(/^\+/, ''),
      type: 'template',
      template: {
        name: template,
        language: { code: this.config.language || 'tr' },
        components: params.length
          ? [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text: text || '-' })) }]
          : [],
      },
    });
  }

  async sendText(to: string, text: string, fromPhoneNumberId?: string): Promise<WhatsAppSendResult> {
    const from = fromPhoneNumberId || this.config.phoneNumberId;
    if (!this.config.token || !from) return { ok: false, error: 'WhatsApp yapılandırılmamış.' };
    return this.post(from, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: to.replace(/^\+/, ''),
      type: 'text',
      text: { preview_url: true, body: text.slice(0, 4096) },
    });
  }

  private async post(phoneNumberId: string, payload: unknown): Promise<WhatsAppSendResult> {
    const version = this.config.apiVersion || 'v21.0';
    const url = `https://graph.facebook.com/${version}/${encodeURIComponent(phoneNumberId)}/messages`;
    try {
      const response = await this.http(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.config.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(META_TIMEOUT_MS),
      });
      const body = (await response.json().catch(() => ({}))) as {
        messages?: { id?: string }[];
        error?: { message?: string; code?: number };
      };
      const id = body.messages?.[0]?.id;
      if (response.ok && id) return { ok: true, providerMessageId: id };
      const reason = body.error?.message ?? `HTTP ${response.status}`;
      return { ok: false, error: `WhatsApp hatası: ${reason}${body.error?.code ? ` (${body.error.code})` : ''}` };
    } catch (error) {
      return { ok: false, error: `WhatsApp isteği başarısız: ${(error as Error).message}` };
    }
  }
}

/** `WHATSAPP_PROVIDER=meta` with `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`; otherwise disabled. */
export function whatsAppProviderFromEnv(env: NodeJS.ProcessEnv = process.env): WhatsAppProvider {
  const provider = (env['WHATSAPP_PROVIDER'] ?? (env['WHATSAPP_TOKEN'] ? 'meta' : '')).trim().toLowerCase();
  if (provider === 'meta') {
    return new MetaWhatsAppProvider({
      token: env['WHATSAPP_TOKEN'] ?? '',
      phoneNumberId: env['WHATSAPP_PHONE_NUMBER_ID'] ?? '',
      language: env['WHATSAPP_TEMPLATE_LANG'] ?? 'tr',
      apiVersion: env['WHATSAPP_API_VERSION'],
    });
  }
  return new DisabledWhatsAppProvider();
}

/**
 * Meta template names per appointment message. Each approved template takes four body
 * parameters in this order: {{1}} customer name, {{2}} salon name, {{3}} date, {{4}} time.
 */
export function whatsAppTemplateNames(env: NodeJS.ProcessEnv = process.env) {
  return {
    confirmation: env['WHATSAPP_TEMPLATE_CONFIRMATION'] || 'odivon_randevu_onay',
    reminder: env['WHATSAPP_TEMPLATE_REMINDER'] || 'odivon_randevu_hatirlatma',
    cancellation: env['WHATSAPP_TEMPLATE_CANCELLATION'] || 'odivon_randevu_iptal',
  } as const;
}
