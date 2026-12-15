import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { ForbiddenException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { runInBackground } from '../../../shared/http/background';
import { metaAppSecret, webhookVerifyToken } from './whatsapp.config';
import { WaNumber, WhatsappRepository } from './whatsapp.repository';

// ---- Meta webhook payload (only the fields we read) ---------------------------------------------

interface WaInboundRaw {
  id?: string;
  from?: string;
  from_user_id?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  button?: { payload?: string; text?: string };
  interactive?: {
    type?: string;
    button_reply?: { id?: string; title?: string };
    list_reply?: { id?: string; title?: string };
  };
  context?: { id?: string };
}

interface WaStatusRaw {
  id?: string;
  status?: string;
  recipient_id?: string;
  pricing?: { billable?: boolean; category?: string };
  errors?: { code?: number; title?: string; error_data?: { details?: string } }[];
}

interface WaChangeValue {
  metadata?: { phone_number_id?: string; display_phone_number?: string };
  contacts?: { wa_id?: string; user_id?: string; profile?: { name?: string } }[];
  messages?: WaInboundRaw[];
  statuses?: WaStatusRaw[];
  [key: string]: unknown;
}

export interface WaWebhookBody {
  object?: string;
  entry?: { id?: string; time?: number; changes?: { field?: string; value?: WaChangeValue }[] }[];
}

// ---- What products receive ----------------------------------------------------------------------

export interface WhatsappInboundMessage {
  tenantId: string;
  branchId: string | null;
  product: string;
  phoneNumberId: string;
  wabaId: string | null;
  wamid: string;
  /** Sender's WhatsApp id (phone digits), or their business-scoped user id when they use a username. */
  from: string;
  profileName: string | null;
  type: string;
  /** Text of a text message, or the title of the button / list row the user tapped. */
  text: string | null;
  /** Quick-reply payload, or the id of the reply button / list row. */
  replyId: string | null;
  /** Our message this one answers, if any. */
  contextWamid: string | null;
  receivedAt: string;
}

export type WhatsappInboundHandler = (message: WhatsappInboundMessage) => Promise<void>;

/**
 * Finds a number that is not in wa_numbers yet (mappings kept elsewhere before this module).
 * The webhook stores what it returns, so the lookup runs once per number.
 */
export type WhatsappNumberResolver = (
  phoneNumberId: string,
) => Promise<Omit<WaNumber, 'createdAt' | 'updatedAt'> | null>;

export interface WebhookSummary {
  messages: number;
  routed: number;
  statuses: number;
  events: number;
  duplicates: number;
  unknownNumbers: number;
}

/** Marketing messages stopped by the user (they blocked marketing or opted out). */
const MARKETING_OPT_OUT_ERROR = 131050;

/**
 * The single webhook of the Meta app. Every connected account's events arrive here; numbers map
 * to a tenant and the product that receives their messages (wa_numbers.inbound_product).
 * The POST is answered as soon as the signature checks out; processing continues in the background.
 * Firestore is not touched: lookups, de-duplication and status rows are all in D1.
 */
@Injectable()
export class WhatsappWebhookService {
  private readonly logger = new Logger(WhatsappWebhookService.name);
  private readonly handlers = new Map<string, WhatsappInboundHandler>();
  private readonly resolvers: WhatsappNumberResolver[] = [];

  constructor(private readonly repo: WhatsappRepository) {}

  /** A product receives the incoming messages of numbers whose inbound_product is its code. */
  onInbound(product: string, handler: WhatsappInboundHandler): void {
    this.handlers.set(product, handler);
  }

  addNumberResolver(resolver: WhatsappNumberResolver): void {
    this.resolvers.push(resolver);
  }

  verify(mode?: string, token?: string, challenge?: string): string {
    const expected = webhookVerifyToken();
    if (!expected) throw new ServiceUnavailableException('WhatsApp bağlantısı yapılandırılmadı.');
    if (mode !== 'subscribe' || !token || !challenge || !safeEqual(token, expected)) {
      throw new ForbiddenException('Doğrulama başarısız.');
    }
    return challenge;
  }

  /** X-Hub-Signature-256: HMAC-SHA256 of the raw body with the App Secret. */
  checkSignature(rawBody: Buffer | undefined, signature: string | undefined): void {
    const secret = metaAppSecret();
    if (!secret) throw new ServiceUnavailableException('WhatsApp bağlantısı yapılandırılmadı.');
    if (!this.repo.available()) throw new ServiceUnavailableException('WhatsApp için operasyon veritabanı (D1) gerekli.');
    if (!rawBody || !signature?.startsWith('sha256=')) throw new ForbiddenException('İmza eksik.');
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    if (!safeEqual(signature.slice('sha256='.length), expected)) throw new ForbiddenException('İmza geçersiz.');
  }

  /** Starts processing without making Meta wait (the caller answers 200 right away). */
  accept(body: WaWebhookBody): void {
    void runInBackground(
      this.process(body).catch((error: Error) => this.logger.error(`WhatsApp webhook işlenemedi: ${error.message}`)),
    );
  }

  async process(body: WaWebhookBody): Promise<WebhookSummary> {
    const summary: WebhookSummary = { messages: 0, routed: 0, statuses: 0, events: 0, duplicates: 0, unknownNumbers: 0 };
    if (body?.object !== 'whatsapp_business_account') return summary;
    for (const entry of body.entry ?? []) {
      const wabaId = entry?.id ? String(entry.id) : null;
      for (const change of entry?.changes ?? []) {
        try {
          await this.processChange(wabaId, entry?.time ?? null, change?.field ?? '', change?.value ?? {}, summary);
        } catch (error) {
          this.logger.error(`WhatsApp olayı işlenemedi (${change?.field}): ${(error as Error).message}`);
        }
      }
    }
    return summary;
  }

  private async processChange(
    wabaId: string | null,
    time: number | null,
    field: string,
    value: WaChangeValue,
    summary: WebhookSummary,
  ) {
    if (field === 'messages') {
      for (const status of value.statuses ?? []) await this.processStatus(value, status, summary);
      for (const message of value.messages ?? []) await this.processMessage(wabaId, value, message, summary);
      return;
    }
    // Other fields carry one event each, without an id: the hash of the event is its key.
    const key = `chg:${createHash('sha256').update(`${field}|${wabaId}|${time}|${JSON.stringify(value)}`).digest('hex')}`;
    if (!(await this.repo.claimEvent(key))) {
      summary.duplicates++;
      return;
    }
    summary.events++;
    if (!wabaId) return;
    const v = value as Record<string, unknown>;
    const s = (k: string) => (v[k] === undefined || v[k] === null ? null : String(v[k]));
    switch (field) {
      case 'message_template_status_update': {
        const name = s('message_template_name');
        const language = s('message_template_language');
        if (!name || !language) return;
        const disable = v['disable_info'] as { disable_date?: string } | undefined;
        const info = v['other_info'] as { title?: string } | undefined;
        await this.repo.upsertTemplate({
          wabaId,
          name,
          language,
          templateId: s('message_template_id'),
          category: s('message_template_category'),
          status: s('event'),
          reason: [s('reason'), info?.title, disable?.disable_date].filter((x) => x && x !== 'NONE').join(' · ') || null,
        });
        return;
      }
      case 'message_template_quality_update': {
        const name = s('message_template_name');
        const language = s('message_template_language');
        if (!name || !language) return;
        await this.repo.upsertTemplate({
          wabaId,
          name,
          language,
          templateId: s('message_template_id'),
          quality: s('new_quality_score'),
        });
        return;
      }
      case 'template_category_update': {
        const name = s('message_template_name');
        const language = s('message_template_language');
        if (!name || !language) return;
        // First notice names the category it will get (correct_category), the second the new one.
        await this.repo.upsertTemplate({
          wabaId,
          name,
          language,
          templateId: s('message_template_id'),
          category: s('new_category'),
          reason: s('correct_category') ? `Kategori değişecek: ${s('correct_category')}` : null,
        });
        return;
      }
      case 'phone_number_quality_update': {
        const display = s('display_phone_number');
        if (!display) return;
        await this.repo.updateNumberLimit(wabaId, display, { messagingLimit: s('current_limit') });
        return;
      }
      case 'account_update': {
        const event = s('event');
        if (!event) return;
        const account = await this.repo.findAccount(wabaId);
        if (!account) return;
        // The customer removed our access to their account: the stored token no longer works.
        await this.repo.setAccountStatus(wabaId, event === 'PARTNER_REMOVED' ? 'disconnected' : null, event);
        return;
      }
      default:
        return;
    }
  }

  private async processStatus(value: WaChangeValue, status: WaStatusRaw, summary: WebhookSummary) {
    if (!status.id || !status.status) return;
    if (!(await this.repo.claimEvent(`st:${status.id}:${status.status}`))) {
      summary.duplicates++;
      return;
    }
    summary.statuses++;
    const error = status.errors?.[0];
    await this.repo.applyStatus(status.id, {
      status: status.status,
      pricingCategory: status.pricing?.category ?? null,
      billable: status.pricing?.billable ?? null,
      errorCode: error?.code ?? null,
      errorDetail: error ? (error.error_data?.details ?? error.title ?? null) : null,
    });
    const phoneNumberId = value.metadata?.phone_number_id;
    if (error?.code === MARKETING_OPT_OUT_ERROR && phoneNumberId && status.recipient_id) {
      const number = await this.repo.findNumber(phoneNumberId);
      if (number) await this.repo.setMarketingOptOut(phoneNumberId, status.recipient_id, number.tenantId, true);
    }
  }

  private async processMessage(
    wabaId: string | null,
    value: WaChangeValue,
    message: WaInboundRaw,
    summary: WebhookSummary,
  ) {
    const phoneNumberId = String(value.metadata?.phone_number_id ?? '');
    const from = message.from ?? message.from_user_id;
    if (!phoneNumberId || !message.id || !from) return;
    if (!(await this.repo.claimEvent(`msg:${message.id}`))) {
      summary.duplicates++;
      return;
    }
    summary.messages++;
    const number = await this.findNumber(phoneNumberId);
    if (!number) {
      summary.unknownNumbers++;
      this.logger.warn(`Eşlenmemiş WhatsApp numarası: ${phoneNumberId}`);
      return;
    }
    const contact = value.contacts?.find((c) => c.wa_id === from || c.user_id === from) ?? value.contacts?.[0];
    const seconds = Number(message.timestamp);
    const receivedAt = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : new Date().toISOString();
    await this.repo.touchContact({
      phoneNumberId,
      waId: from,
      tenantId: number.tenantId,
      profileName: contact?.profile?.name ?? null,
      at: receivedAt,
    });
    const product = number.inboundProduct;
    const handler = product ? this.handlers.get(product) : undefined;
    if (!product || !handler) return;
    const reply = message.interactive?.button_reply ?? message.interactive?.list_reply;
    await handler({
      tenantId: number.tenantId,
      branchId: number.branchId,
      product,
      phoneNumberId,
      wabaId: number.wabaId ?? wabaId,
      wamid: message.id,
      from,
      profileName: contact?.profile?.name ?? null,
      type: message.type ?? 'unknown',
      text: message.text?.body ?? reply?.title ?? message.button?.text ?? null,
      replyId: reply?.id ?? message.button?.payload ?? null,
      contextWamid: message.context?.id ?? null,
      receivedAt,
    });
    summary.routed++;
  }

  private async findNumber(phoneNumberId: string): Promise<WaNumber | null> {
    const stored = await this.repo.findNumber(phoneNumberId);
    if (stored) return stored;
    for (const resolve of this.resolvers) {
      const found = await resolve(phoneNumberId);
      if (found) {
        await this.repo.upsertNumber(found);
        return this.repo.findNumber(phoneNumberId);
      }
    }
    return null;
  }
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
