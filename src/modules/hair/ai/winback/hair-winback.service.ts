import { Injectable, Logger } from '@nestjs/common';
import { TENANT_COLLECTION } from '../../../../shared/firebase/firestore-path';
import { TenantService } from '../../../tenant/tenant.service';
import { HairSmsService } from '../../notifications/sms/hair-sms.service';
import { addDays, isOpenStatus } from '../../shared/appointment-plan';
import { hairInvalid, hairPrecondition } from '../../shared/hair-errors';
import { normalizePhone } from '../../shared/hair-phone';
import { HairStore } from '../../shared/hair-store';
import { dateIdInTz } from '../../shared/hair-time';
import { num, str } from '../../shared/hair-tx';
import { HairAiService, textOf } from '../hair-ai.service';
import { HairWinbackDraftDto, HairWinbackSendDto } from './winback.dto';
import { IYS_OPT_OUT, templateWinbackMessage, winbackCandidates, WinbackCandidate } from './winback-candidates';

/** Results ("AI şu kadar müşteri geri getirdi") look back this many days. */
const RESULT_WINDOW_DAYS = 60;
const LOST_STATUSES = ['cancelled', 'noShow'];

const DRAFT_SYSTEM = [
  'Sen Türkiye\'deki bir kuaför / güzellik salonu adına, bir süredir gelmeyen müşterilere kişisel "sizi özledik" mesajı yazan asistansın.',
  'Her müşteri için ayrı, kısa ve samimi bir mesaj yaz. Kurallar:',
  '- Yalnızca Türkçe, "siz" hitabıyla, imla kurallarına uygun yaz.',
  '- Müşterinin adını ve verildiyse her zamanki hizmetini doğal biçimde an; "sizi özledik" duygusunu abartmadan ver.',
  '- Salon sahibinin vermediği indirim, tarih veya fiyat uydurma. Teklif verildiyse aynen kullan.',
  '- Randevu linki verildiyse aynen ekle, verilmediyse link uydurma.',
  '- Baskıcı veya suçlayıcı olma ("neden gelmediniz" gibi ifadeler kullanma).',
  '- Mesajın sonuna salon adını ekle.',
].join('\n');

const CHANNEL_RULE = {
  sms: 'Kanal SMS: en fazla 150 karakter, emoji yok, tek paragraf.',
  whatsapp: 'Kanal WhatsApp: 2-3 kısa cümle, en fazla 1 emoji.',
} as const;

/**
 * Lost-customer win-back: finds customers late for their own visit rhythm, drafts personal
 * messages (AI, or a template without AI), sends them by SMS to customers with İYS consent and
 * reports how many came back afterwards.
 */
@Injectable()
export class HairWinbackService {
  private readonly logger = new Logger(HairWinbackService.name);

  constructor(
    private readonly store: HairStore,
    private readonly ai: HairAiService,
    private readonly sms: HairSmsService,
    private readonly tenants: TenantService,
  ) {}

  async list() {
    await this.store.actorOrThrow();
    const settings = await this.store.settings();
    const today = dateIdInTz(settings.timezone);
    const [customers, completed, upcoming] = await Promise.all([
      this.store.rows(TENANT_COLLECTION.hairCustomers),
      this.store.rows(TENANT_COLLECTION.hairAppointments, { field: 'status', op: '==', value: 'completed' }),
      this.store.rows(TENANT_COLLECTION.hairAppointments, undefined, { field: 'date', from: today }),
    ]);
    const upcomingCustomerIds = new Set(
      upcoming.filter((a) => isOpenStatus(a['status'])).map((a) => str(a['customerId'])),
    );
    const items = winbackCandidates({
      today,
      defaultIntervalDays: settings.reengagementDays,
      customers,
      completed,
      upcomingCustomerIds,
    });
    return {
      today,
      defaultIntervalDays: settings.reengagementDays,
      smsConfigured: this.sms.isConfigured(),
      aiEnabled: this.ai.isEnabled(),
      summary: {
        total: items.length,
        due: items.filter((i) => i.level === 'due').length,
        risk: items.filter((i) => i.level === 'risk').length,
        lost: items.filter((i) => i.level === 'lost').length,
        potentialRevenue: round(items.filter((i) => i.level !== 'lost').reduce((sum, i) => sum + i.avgTicket, 0)),
      },
      results: await this.results(today, customers),
      items,
    };
  }

  /** One message per customer; AI when enabled, otherwise the template. Nothing is sent here. */
  async drafts(dto: HairWinbackDraftDto) {
    await this.store.actorOrThrow();
    const { items: all } = await this.list();
    const byId = new Map(all.map((c) => [c.customerId, c]));
    const chosen = dto.customerIds.map((id) => byId.get(id)).filter((c): c is WinbackCandidate => Boolean(c));
    if (!chosen.length) throw hairInvalid('Seçilen müşteriler geri kazanım listesinde değil.');
    const salonName = dto.salonName?.trim() || (await this.tenantName());
    const template = (c: WinbackCandidate) =>
      templateWinbackMessage({
        firstName: c.firstName,
        salonName,
        topService: c.topService,
        offer: dto.offer,
        bookingUrl: dto.bookingUrl,
        channel: dto.channel,
      });

    if (!this.ai.isEnabled()) {
      return { source: 'template' as const, drafts: chosen.map((c) => ({ customerId: c.customerId, text: template(c) })) };
    }

    // Only first names and visit facts go to the model (KVKK): no phone, surname or spend.
    const facts = chosen.map((c, i) => ({
      no: i + 1,
      ad: c.firstName || 'Değerli müşterimiz',
      herZamankiHizmet: c.topService ?? null,
      sevdigiPersonel: c.favouriteStaff?.split(/\s+/)[0] ?? null,
      sonZiyaretGunOnce: c.daysSince,
      genelZiyaretAraligiGun: c.intervalDays,
    }));
    try {
      const response = await this.ai.generate({
        max_tokens: 6000,
        system: DRAFT_SYSTEM,
        output_config: {
          effort: 'low',
          format: {
            type: 'json_schema',
            schema: {
              type: 'object',
              properties: {
                messages: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: { no: { type: 'integer' }, text: { type: 'string' } },
                    required: ['no', 'text'],
                    additionalProperties: false,
                  },
                },
              },
              required: ['messages'],
              additionalProperties: false,
            },
          },
        },
        messages: [
          {
            role: 'user',
            content: [
              CHANNEL_RULE[dto.channel],
              `Salon adı: ${salonName}`,
              dto.bookingUrl ? `Randevu linki: ${dto.bookingUrl}` : 'Randevu linki yok.',
              dto.offer ? `Salonun teklifi: <teklif>${dto.offer}</teklif>` : 'Teklif yok; indirim önerme.',
              '',
              'Müşteriler (her biri için "no" ile eşleşen bir mesaj yaz):',
              JSON.stringify(facts),
            ].join('\n'),
          },
        ],
      });
      const parsed = JSON.parse(textOf(response)) as { messages?: { no?: number; text?: string }[] };
      const texts = new Map((parsed.messages ?? []).map((m) => [num(m.no), str(m.text).trim()]));
      return {
        source: 'ai' as const,
        drafts: chosen.map((c, i) => {
          const text = texts.get(i + 1);
          const body = text || template(c);
          return {
            customerId: c.customerId,
            text: dto.channel === 'sms' && text && !body.includes('RET') ? `${body} ${IYS_OPT_OUT}` : body,
          };
        }),
      };
    } catch (error) {
      this.logger.warn(`Win-back AI drafts failed, using template: ${(error as Error).message}`);
      return { source: 'template' as const, drafts: chosen.map((c) => ({ customerId: c.customerId, text: template(c) })) };
    }
  }

  /**
   * SMS to each customer with İYS commercial consent (ticari ileti). Others are skipped; the salon
   * can still message them by hand from its own WhatsApp. Marks `winbackSentAt` for the results.
   */
  async send(dto: HairWinbackSendDto) {
    await this.store.actorOrThrow();
    if (!this.sms.isConfigured()) throw hairPrecondition('SMS sağlayıcısı tanımlı değil; mesajları WhatsApp ile gönderebilirsiniz.');
    let sent = 0;
    let failed = 0;
    const skipped: { customerId: string; reason: string }[] = [];
    const now = new Date().toISOString();
    for (const item of dto.items) {
      const customer = await this.store.find(TENANT_COLLECTION.hairCustomers, item.customerId);
      const phone = normalizePhone(str(customer?.['phone']));
      if (!customer || !phone) {
        skipped.push({ customerId: item.customerId, reason: 'Telefon yok' });
        continue;
      }
      if (customer['consentCommercialIys'] !== true) {
        skipped.push({ customerId: item.customerId, reason: 'İYS (ticari ileti) izni yok' });
        continue;
      }
      const result = await this.sms.send({ to: phone, text: item.text.trim(), type: 'winback', customerId: customer.id });
      if (!result.ok) {
        failed++;
        continue;
      }
      sent++;
      await this.store
        .ref(TENANT_COLLECTION.hairCustomers, customer.id)
        .update({ winbackSentAt: now, winbackCount: num(customer['winbackCount']) + 1 })
        .catch((error) => this.logger.warn(`winbackSentAt not saved: ${(error as Error).message}`));
    }
    return { sent, failed, skipped };
  }

  /** Marks customers as contacted when the salon sent the message itself (WhatsApp from its phone). */
  async markContacted(customerIds: string[]) {
    await this.store.actorOrThrow();
    const now = new Date().toISOString();
    let marked = 0;
    for (const id of customerIds) {
      const customer = await this.store.find(TENANT_COLLECTION.hairCustomers, id);
      if (!customer) continue;
      await this.store
        .ref(TENANT_COLLECTION.hairCustomers, id)
        .update({ winbackSentAt: now, winbackCount: num(customer['winbackCount']) + 1 });
      marked++;
    }
    return { marked };
  }

  /** Customers messaged in the last RESULT_WINDOW_DAYS who booked again afterwards. */
  private async results(today: string, customers: Awaited<ReturnType<HairStore['rows']>>) {
    const since = addDays(today, -RESULT_WINDOW_DAYS);
    const contacted = customers.filter((c) => str(c['winbackSentAt']).slice(0, 10) >= since);
    if (!contacted.length) return { windowDays: RESULT_WINDOW_DAYS, contacted: 0, returned: 0, revenue: 0 };
    const recent = await this.store.rows(TENANT_COLLECTION.hairAppointments, undefined, {
      field: 'createdAt',
      from: `${since}T00:00:00.000Z`,
    });
    const sentAt = new Map(contacted.map((c) => [c.id, str(c['winbackSentAt'])]));
    const returned = new Set<string>();
    let revenue = 0;
    for (const appointment of recent) {
      const at = sentAt.get(str(appointment['customerId']));
      if (!at || str(appointment.createdAt) <= at || LOST_STATUSES.includes(str(appointment['status']))) continue;
      returned.add(str(appointment['customerId']));
      revenue += num(appointment['totalPrice']);
    }
    return { windowDays: RESULT_WINDOW_DAYS, contacted: contacted.length, returned: returned.size, revenue: round(revenue) };
  }

  private async tenantName(): Promise<string> {
    const tenant = await this.tenants.getById(this.store.tenantId()).catch(() => null);
    return tenant?.name ?? '';
  }
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
