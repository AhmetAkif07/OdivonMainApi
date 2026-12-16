import { createHmac, timingSafeEqual } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ROOT_COLLECTION, TENANT_COLLECTION } from '../../../../shared/firebase/firestore-path';
import { TenantContext } from '../../../../shared/tenancy/tenant.context';
import { TenantService } from '../../../tenant/tenant.service';
import { HairNotificationsService } from '../../notifications/hair-notifications.service';
import { HairWhatsAppService } from '../../notifications/whatsapp/hair-whatsapp.service';
import { hairInvalid, hairNotFound, hairPrecondition } from '../../shared/hair-errors';
import { maskPhone, normalizePhone } from '../../shared/hair-phone';
import { HairDoc, HairStore } from '../../shared/hair-store';
import { dateIdInTz } from '../../shared/hair-time';
import { live, num, str } from '../../shared/hair-tx';
import { HairAiService } from '../hair-ai.service';
import { HairWaAgentService, WaAgentAction } from './hair-wa-agent.service';
import { HairWaChatMessageDto, HairWaSettingsDto, HairWaSimulateDto } from './wa-ai.dto';

const CONFIG_ID = 'whatsapp';
const WA_USER = 'whatsapp-ai';
/** Messages kept per conversation document. */
const MAX_MESSAGES = 60;
const MAX_SEEN_IDS = 80;
const WINDOW_MS = 24 * 3_600_000;
const NON_TEXT_REPLY =
  'Şu an yalnızca yazılı mesajları okuyabiliyorum. Size nasıl yardımcı olabilirim? Randevu almak için hizmeti ve uygun gününüzü yazabilirsiniz. 😊';

export type WaRole = 'customer' | 'ai' | 'staff';

export interface WaMessage {
  role: WaRole;
  text: string;
  at: string;
  /** WhatsApp message id (incoming) or provider id (outgoing). */
  id?: string;
  failed?: boolean;
  by?: string;
}

interface IncomingMessage {
  id?: string;
  from?: string;
  type?: string;
  text?: { body?: string };
  button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
}

/**
 * WhatsApp AI inbox: per-salon settings (own WhatsApp Business number), the Meta webhook,
 * conversation storage, staff take-over and replies, and the panel test chat.
 */
@Injectable()
export class HairWaInboxService {
  private readonly logger = new Logger(HairWaInboxService.name);

  constructor(
    private readonly store: HairStore,
    private readonly tenantContext: TenantContext,
    private readonly tenants: TenantService,
    private readonly ai: HairAiService,
    private readonly agent: HairWaAgentService,
    private readonly whatsapp: HairWhatsAppService,
    private readonly notifications: HairNotificationsService,
  ) {}

  // ── panel ──

  async status() {
    await this.store.actorOrThrow();
    const config = await this.config();
    return {
      settings: publicConfig(config),
      aiEnabled: this.ai.isEnabled(),
      whatsappConnected: Boolean(process.env['WHATSAPP_TOKEN']?.trim()),
      verifyTokenSet: Boolean(process.env['WHATSAPP_VERIFY_TOKEN']?.trim()),
      webhookUrl: `${(process.env['PUBLIC_API_URL'] || 'https://mainapi.odivon.com').replace(/\/+$/, '')}/api/v1/hair/public/whatsapp/webhook`,
      stats: await this.stats(),
    };
  }

  async saveSettings(dto: HairWaSettingsDto) {
    await this.store.actorOrThrow();
    const tenantId = this.store.tenantId();
    const current = await this.config();
    const branchId = dto.branchId || str(current['branchId']) || (await this.defaultBranchId());
    if (!branchId) throw hairPrecondition('Önce bir şube oluşturun.');
    const branch = await this.store.find(TENANT_COLLECTION.hairBranches, branchId);
    if (!branch) throw hairNotFound('Şube bulunamadı.');
    const phoneNumberId = dto.phoneNumberId?.trim() || '';
    if (dto.enabled && !phoneNumberId) throw hairInvalid('Asistanı açmak için WhatsApp telefon numarası kimliğini girin.');

    const numbers = this.store.db.collection(ROOT_COLLECTION.hairWhatsAppNumbers);
    const previous = str(current['phoneNumberId']);
    await this.store.runTransaction(async (tx) => {
      if (phoneNumberId) {
        const mapping = await tx.get(numbers.doc(phoneNumberId));
        const owner = mapping.exists ? str(mapping.data()?.['tenantId']) : '';
        if (owner && owner !== tenantId) throw hairPrecondition('Bu WhatsApp numarası başka bir işletmeye bağlı.');
        tx.set(numbers.doc(phoneNumberId), { tenantId, branchId, updatedAt: new Date().toISOString() });
      }
      if (previous && previous !== phoneNumberId) {
        const old = await tx.get(numbers.doc(previous));
        if (old.exists && str(old.data()?.['tenantId']) === tenantId) tx.delete(numbers.doc(previous));
      }
      tx.set(this.store.ref(TENANT_COLLECTION.hairAiConfig, CONFIG_ID), {
        id: CONFIG_ID,
        enabled: dto.enabled,
        phoneNumberId: phoneNumberId || null,
        displayPhone: dto.displayPhone?.trim() || null,
        branchId,
        instructions: dto.instructions?.trim() || '',
        updatedAt: new Date().toISOString(),
        updatedBy: this.store.userId(),
        deletedAt: null,
      });
    });
    return this.status();
  }

  async conversations() {
    await this.store.actorOrThrow();
    const rows = await this.store.rows(TENANT_COLLECTION.hairWaConversations);
    return rows
      .sort((a, b) => str(b['lastMessageAt']).localeCompare(str(a['lastMessageAt'])))
      .slice(0, 200)
      .map((c) => {
        const messages = (Array.isArray(c['messages']) ? c['messages'] : []) as WaMessage[];
        const last = messages[messages.length - 1];
        return {
          id: c.id,
          phone: str(c['phone']),
          phoneMasked: maskPhone(str(c['phone'])),
          name: str(c['customerName']) || str(c['profileName']) || maskPhone(str(c['phone'])),
          customerId: str(c['customerId']) || null,
          mode: str(c['mode'], 'ai'),
          needsAttention: c['needsAttention'] === true,
          unread: num(c['unread']),
          lastMessageAt: str(c['lastMessageAt']),
          lastText: last ? last.text.slice(0, 140) : '',
          lastRole: last?.role ?? null,
          bookings: num(c['bookings']),
        };
      });
  }

  async conversation(id: string) {
    await this.store.actorOrThrow();
    const ref = this.store.ref(TENANT_COLLECTION.hairWaConversations, id);
    const doc = live(await ref.get());
    if (!doc) throw hairNotFound('Sohbet bulunamadı.');
    if (num(doc['unread']) || doc['needsAttention']) await ref.update({ unread: 0, needsAttention: false });
    return this.view(doc);
  }

  /** Staff reply from the panel (inside the 24-hour window). Takes the conversation over from the AI. */
  async reply(id: string, text: string) {
    await this.store.actorOrThrow();
    const config = await this.config();
    const ref = this.store.ref(TENANT_COLLECTION.hairWaConversations, id);
    const doc = live(await ref.get());
    if (!doc) throw hairNotFound('Sohbet bulunamadı.');
    if (Date.now() - Date.parse(str(doc['lastCustomerMessageAt'])) > WINDOW_MS) {
      throw hairPrecondition('Müşterinin son mesajının üzerinden 24 saat geçti; WhatsApp kuralları gereği serbest mesaj gönderilemez.');
    }
    const sent = await this.whatsapp.sendText({
      to: str(doc['phone']),
      text,
      type: 'whatsappStaffReply',
      fromPhoneNumberId: str(config['phoneNumberId']) || undefined,
      customerId: str(doc['customerId']) || null,
      branchId: str(config['branchId']) || null,
    });
    if (!sent.ok) throw hairPrecondition(sent.error || 'Mesaj gönderilemedi.');
    await this.append(id, [{ role: 'staff', text, at: new Date().toISOString(), id: sent.providerMessageId, by: this.store.userId() }], {
      mode: 'human',
      needsAttention: false,
      unread: 0,
    });
    return this.conversation(id);
  }

  async setMode(id: string, mode: 'ai' | 'human') {
    await this.store.actorOrThrow();
    const ref = this.store.ref(TENANT_COLLECTION.hairWaConversations, id);
    if (!(await ref.get()).exists) throw hairNotFound('Sohbet bulunamadı.');
    await ref.update({ mode, needsAttention: false, updatedAt: new Date().toISOString() });
    return this.conversation(id);
  }

  /** Panel test chat: the real assistant with the salon's data; nothing is booked, cancelled or sent. */
  async simulate(dto: HairWaSimulateDto) {
    await this.store.actorOrThrow();
    if (!this.ai.isEnabled()) throw hairPrecondition('Yapay zeka henüz etkin değil.');
    const config = await this.config();
    const branchId = dto.branchId || str(config['branchId']) || (await this.defaultBranchId());
    const branch = branchId ? await this.store.find(TENANT_COLLECTION.hairBranches, branchId) : null;
    if (!branch) throw hairPrecondition('Önce bir şube oluşturun.');
    const result = await this.agent.respond({
      branch,
      salonName: await this.tenantName(),
      settings: await this.store.settings(),
      instructions: str(config['instructions']) || undefined,
      phone: null,
      history: dto.messages.map((m: HairWaChatMessageDto) => ({ role: m.role, text: m.text })),
      dryRun: true,
    });
    return result;
  }

  // ── webhook (no auth; routed by the salon's phone number id) ──

  /** `X-Hub-Signature-256` check when `WHATSAPP_APP_SECRET` is set. */
  verifySignature(rawBody: Buffer | undefined, header: string | undefined): boolean {
    const secret = process.env['WHATSAPP_APP_SECRET']?.trim();
    if (!secret) return true;
    if (!rawBody || !header?.startsWith('sha256=')) return false;
    const expected = Buffer.from(`sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`);
    const given = Buffer.from(header);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  verifyToken(token: string | undefined): boolean {
    const expected = process.env['WHATSAPP_VERIFY_TOKEN']?.trim();
    return Boolean(expected && token && token === expected);
  }

  async handleWebhook(body: unknown): Promise<void> {
    const entries = (body as { entry?: unknown[] })?.entry;
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      const changes = (entry as { changes?: unknown[] })?.changes;
      if (!Array.isArray(changes)) continue;
      for (const change of changes as { field?: string; value?: Record<string, unknown> }[]) {
        if (change?.field !== 'messages' || !change.value) continue;
        const value = change.value;
        const phoneNumberId = str((value['metadata'] as Record<string, unknown> | undefined)?.['phone_number_id']);
        const contacts = (Array.isArray(value['contacts']) ? value['contacts'] : []) as { wa_id?: string; profile?: { name?: string } }[];
        const names = new Map(contacts.map((c) => [str(c.wa_id), str(c.profile?.name)]));
        const messages = (Array.isArray(value['messages']) ? value['messages'] : []) as IncomingMessage[];
        for (const message of messages) {
          try {
            await this.handleIncoming(phoneNumberId, message, names.get(str(message.from)));
          } catch (error) {
            this.logger.error(`WhatsApp message ${message.id} failed`, error as Error);
          }
        }
      }
    }
  }

  private async handleIncoming(phoneNumberId: string, message: IncomingMessage, profileName?: string) {
    if (!phoneNumberId || !message.from) return;
    const mapping = await this.store.db.collection(ROOT_COLLECTION.hairWhatsAppNumbers).doc(phoneNumberId).get();
    const tenantId = mapping.exists ? str(mapping.data()?.['tenantId']) : '';
    if (!tenantId) {
      this.logger.warn(`WhatsApp message for unknown number ${phoneNumberId}`);
      return;
    }
    await this.tenantContext.run({ tenantId, userId: WA_USER, role: 'user', modules: ['hair'], email: '' }, async () => {
      const tenant = await this.tenants.getById(tenantId).catch(() => null);
      if (!tenant || tenant.status === 'inactive' || !tenant.modules?.includes('hair')) return;
      const config = await this.config();
      const phone = normalizePhone(`+${message.from}`);
      if (!phone) return;
      const text = incomingText(message);
      const now = new Date().toISOString();
      const id = phone.replace(/^\+/, '');

      const conversation = await this.receive(id, phone, { role: 'customer', text: text ?? `[${message.type ?? 'mesaj'}]`, at: now, id: message.id }, profileName);
      if (!conversation) return; // duplicate delivery

      const branchId = str(config['branchId']);
      const aiOn = config['enabled'] === true && this.ai.isEnabled() && str(conversation['mode'], 'ai') === 'ai';
      if (!aiOn) {
        if (num(conversation['unread']) === 1) {
          await this.notifications.notifyStaff({
            branchId: branchId || null,
            type: 'whatsappMessage',
            title: 'Yeni WhatsApp mesajı',
            body: `${str(conversation['customerName']) || profileName || maskPhone(phone)}: ${(text ?? '').slice(0, 120)}`,
            link: `/ai/whatsapp?c=${id}`,
          });
        }
        return;
      }

      let reply: string;
      let actions: WaAgentAction[] = [];
      let handoff = false;
      if (!text) {
        reply = NON_TEXT_REPLY;
      } else {
        const branch = branchId ? await this.store.find(TENANT_COLLECTION.hairBranches, branchId) : null;
        if (!branch) return;
        try {
          const history = ((conversation['messages'] ?? []) as WaMessage[]).map((m) => ({ role: m.role, text: m.text }));
          const result = await this.agent.respond({
            branch,
            salonName: tenant.name,
            settings: await this.store.settings(),
            instructions: str(config['instructions']) || undefined,
            phone,
            profileName,
            history,
            dryRun: false,
          });
          ({ reply, actions, handoff } = result);
        } catch (error) {
          this.logger.warn(`WhatsApp AI failed: ${(error as Error).message}`);
          reply = 'Mesajınızı aldık, salonumuz en kısa sürede size dönüş yapacak. 🙏';
          handoff = true;
          actions = [{ type: 'handoff', summary: 'Yapay zeka cevap veremedi' }];
        }
      }

      const sent = await this.whatsapp.sendText({
        to: phone,
        text: reply,
        type: 'whatsappAiReply',
        fromPhoneNumberId: phoneNumberId,
        customerId: str(conversation['customerId']) || null,
        branchId: branchId || null,
      });
      const booked = actions.filter((a) => a.type === 'booked').length;
      await this.append(
        id,
        [{ role: 'ai', text: reply, at: new Date().toISOString(), id: sent.providerMessageId, failed: !sent.ok }],
        {
          ...(handoff ? { mode: 'human', needsAttention: true } : {}),
          ...(booked ? { bookings: num(conversation['bookings']) + booked } : {}),
          ...(actions.length ? { lastActions: actions } : {}),
        },
      );
      await this.count({ aiReplies: 1, handoffs: handoff ? 1 : 0, bookings: booked });
      if (handoff) {
        await this.notifications.notifyStaff({
          branchId: branchId || null,
          type: 'whatsappHandoff',
          title: 'WhatsApp sohbeti size devredildi',
          body: `${str(conversation['customerName']) || profileName || maskPhone(phone)}: ${actions.find((a) => a.type === 'handoff')?.summary ?? ''}`,
          link: `/ai/whatsapp?c=${id}`,
        });
      }
    });
  }

  /** Stores an incoming message; null when this WhatsApp message id was already processed. */
  private async receive(id: string, phone: string, message: WaMessage, profileName?: string): Promise<HairDoc | null> {
    const ref = this.store.ref(TENANT_COLLECTION.hairWaConversations, id);
    const lock = await this.store.find(TENANT_COLLECTION.hairCustomerPhones, phone);
    const customerId = lock ? str(lock['customerId']) : '';
    const customer = customerId ? await this.store.find(TENANT_COLLECTION.hairCustomers, customerId) : null;
    return this.store.runTransaction(async (tx) => {
      const current = live(await tx.get(ref));
      const seen = (Array.isArray(current?.['seenIds']) ? current!['seenIds'] : []) as string[];
      if (message.id && seen.includes(message.id)) return null;
      const messages = [...((current?.['messages'] ?? []) as WaMessage[]), message].slice(-MAX_MESSAGES);
      const next = {
        ...(current ?? { id, createdAt: message.at, mode: 'ai', bookings: 0, deletedAt: null }),
        id,
        phone,
        profileName: profileName || str(current?.['profileName']) || null,
        customerId: customer?.id ?? null,
        customerName: customer ? `${str(customer['firstName'])} ${str(customer['lastName'])}`.trim() : null,
        messages,
        seenIds: message.id ? [...seen, message.id].slice(-MAX_SEEN_IDS) : seen,
        unread: num(current?.['unread']) + 1,
        lastMessageAt: message.at,
        lastCustomerMessageAt: message.at,
        updatedAt: message.at,
      } as HairDoc;
      tx.set(ref, next);
      return next;
    });
  }

  private async append(id: string, messages: WaMessage[], patch: Record<string, unknown>) {
    const ref = this.store.ref(TENANT_COLLECTION.hairWaConversations, id);
    await this.store.runTransaction(async (tx) => {
      const current = live(await tx.get(ref));
      if (!current) return;
      const all = [...((current['messages'] ?? []) as WaMessage[]), ...messages].slice(-MAX_MESSAGES);
      tx.set(ref, { ...current, ...patch, messages: all, lastMessageAt: messages[messages.length - 1]!.at, updatedAt: new Date().toISOString() });
    });
  }

  private async count(add: { aiReplies?: number; handoffs?: number; bookings?: number }) {
    const month = dateIdInTz(await this.store.timeZone()).slice(0, 7);
    const ref = this.store.ref(TENANT_COLLECTION.hairCounters, `wa-${month}`);
    await this.store
      .runTransaction(async (tx) => {
        const data = ((await tx.get(ref)).data() ?? {}) as Record<string, unknown>;
        tx.set(ref, {
          month,
          aiReplies: num(data['aiReplies']) + (add.aiReplies ?? 0),
          handoffs: num(data['handoffs']) + (add.handoffs ?? 0),
          bookings: num(data['bookings']) + (add.bookings ?? 0),
          updatedAt: new Date().toISOString(),
        });
      })
      .catch((error) => this.logger.warn(`WhatsApp counter: ${(error as Error).message}`));
  }

  /** This month: conversations, AI replies, handoffs and the appointments the assistant booked. */
  private async stats() {
    const timeZone = await this.store.timeZone();
    const month = dateIdInTz(timeZone).slice(0, 7);
    const [counter, booked, conversations] = await Promise.all([
      this.store.ref(TENANT_COLLECTION.hairCounters, `wa-${month}`).get(),
      this.store.rows(TENANT_COLLECTION.hairAppointments, { field: 'source', op: '==', value: 'whatsapp' }),
      this.store.rows(TENANT_COLLECTION.hairWaConversations, undefined, { field: 'lastMessageAt', from: `${month}-01` }),
    ]);
    const data = (counter.data() ?? {}) as Record<string, unknown>;
    const thisMonth = booked.filter((a) => str(a.createdAt).slice(0, 7) === month && !['cancelled', 'noShow'].includes(str(a['status'])));
    return {
      month,
      conversations: conversations.length,
      aiReplies: num(data['aiReplies']),
      handoffs: num(data['handoffs']),
      bookings: thisMonth.length,
      bookedRevenue: Math.round(thisMonth.reduce((sum, a) => sum + num(a['totalPrice']), 0) * 100) / 100,
      waitingForStaff: conversations.filter((c) => c['needsAttention'] === true).length,
    };
  }

  private view(doc: HairDoc) {
    return {
      id: doc.id,
      phone: str(doc['phone']),
      name: str(doc['customerName']) || str(doc['profileName']) || maskPhone(str(doc['phone'])),
      customerId: str(doc['customerId']) || null,
      mode: str(doc['mode'], 'ai'),
      bookings: num(doc['bookings']),
      canReply: Date.now() - Date.parse(str(doc['lastCustomerMessageAt'])) <= WINDOW_MS,
      lastActions: Array.isArray(doc['lastActions']) ? doc['lastActions'] : [],
      messages: ((doc['messages'] ?? []) as WaMessage[]).map((m) => ({ role: m.role, text: m.text, at: m.at, failed: m.failed === true })),
    };
  }

  private async config(): Promise<HairDoc> {
    return (await this.store.find(TENANT_COLLECTION.hairAiConfig, CONFIG_ID)) ?? ({ id: CONFIG_ID } as HairDoc);
  }

  private async defaultBranchId(): Promise<string> {
    const branches = await this.store.rows(TENANT_COLLECTION.hairBranches);
    return branches.find((b) => b['active'] !== false)?.id ?? '';
  }

  private async tenantName(): Promise<string> {
    const tenant = await this.tenants.getById(this.store.tenantId()).catch(() => null);
    return tenant?.name ?? '';
  }
}

function publicConfig(config: HairDoc) {
  return {
    enabled: config['enabled'] === true,
    phoneNumberId: str(config['phoneNumberId']) || null,
    displayPhone: str(config['displayPhone']) || null,
    branchId: str(config['branchId']) || null,
    instructions: str(config['instructions']),
  };
}

function incomingText(message: IncomingMessage): string | null {
  switch (message.type) {
    case 'text':
      return message.text?.body?.trim() || null;
    case 'button':
      return message.button?.text?.trim() || null;
    case 'interactive':
      return (message.interactive?.button_reply?.title || message.interactive?.list_reply?.title || '').trim() || null;
    default:
      return null;
  }
}
