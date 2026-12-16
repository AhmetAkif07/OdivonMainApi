import { Injectable, Logger } from '@nestjs/common';
import type Anthropic from '@anthropic-ai/sdk';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { HairAppointmentsService } from '../appointments/hair-appointments.service';
import { HairReportsService } from '../reports/hair-reports.service';
import { hairPrecondition } from '../shared/hair-errors';
import { HairStore } from '../shared/hair-store';
import { dateIdInTz } from '../shared/hair-time';
import { num } from '../shared/hair-tx';
import { AiChannel, AiTone, HairAiAssistantDto, HairAiCampaignTextDto } from './hair-ai.dto';
import { HairAiModel, hairAiModelFromEnv } from './hair-ai.model';
import { redactForAi } from './hair-ai.redact';

type BetaMessageParam = Anthropic.Beta.BetaMessageParam;
type BetaTool = Anthropic.Beta.BetaTool;

/** Tool rounds per assistant question before we stop and answer with what we have. */
const MAX_TOOL_ROUNDS = 6;
/** Tool results longer than this are cut (the model sees a note that the list was shortened). */
const MAX_TOOL_RESULT_CHARS = 24_000;
const NOT_CONFIGURED = 'Yapay zeka özelliği henüz etkin değil. Lütfen daha sonra tekrar deneyin.';

const CHANNEL_RULES: Record<AiChannel, string> = {
  sms: 'SMS: her metin en fazla 155 karakter (Türkçe karakterler dahil), emoji yok, tek paragraf. Salon adını sona ekle.',
  whatsapp: 'WhatsApp: 2-4 kısa cümle, en fazla 2 uygun emoji, sıcak ve kişisel. Salon adını sona ekle.',
  instagram: 'Instagram gönderi metni: dikkat çekici ilk satır, 3-6 cümle, uygun emojiler, sonda 4-8 Türkçe hashtag.',
};

const TONE_RULES: Record<AiTone, string> = {
  samimi: 'Ton: samimi, sıcak, "siz" hitabıyla.',
  resmi: 'Ton: kibar ve resmi.',
  enerjik: 'Ton: enerjik ve heyecanlı, harekete geçiren.',
};

const CAMPAIGN_SYSTEM = [
  'Sen Türkiye\'deki kuaför ve güzellik salonları için kampanya metni yazan bir pazarlama yazarısın.',
  'Salon sahibinin anlattığı kampanyadan müşterilere gönderilecek 3 farklı metin yaz.',
  'Kurallar:',
  '- Yalnızca Türkçe yaz, imla ve noktalama kurallarına uy.',
  '- Salon sahibinin vermediği indirim oranı, tarih veya fiyat uydurma.',
  '- Randevu linki verildiyse metne aynen ekle, verilmediyse link uydurma.',
  '- Abartılı veya yanıltıcı vaat (garanti, "en iyi" gibi) kullanma.',
  '- Her metin farklı bir yaklaşım denesin (ör. fayda, aciliyet, samimiyet).',
].join('\n');

const ASSISTANT_SYSTEM = [
  'Sen Odivon ProHair salon yönetim panelindeki yardımcı asistansın ("Odivon AI").',
  'Salon sahibi ve çalışanlarının işletmeleriyle ilgili sorularını, sana verilen araçlarla gerçek verileri okuyarak cevaplarsın.',
  'Kurallar:',
  '- Her zaman Türkçe, kısa ve net cevap ver. Gerekirse kısa madde işaretleri kullan; uzun tablolar yapma.',
  '- Rakam veya isim uydurma: yalnızca araçların döndürdüğü veriye dayan. Veri yoksa açıkça söyle.',
  '- Para tutarlarını Türk lirası olarak yaz (ör. 1.250 ₺).',
  '- Hiçbir kaydı değiştiremezsin; randevu oluşturma, iptal veya mesaj gönderme istenirse bunun panelden nasıl yapılacağını söyle.',
  '- Salon yönetimi dışındaki konularda kibarca yardımcı olamayacağını belirt.',
  '- Müşteri telefon numarası veya e-posta gibi kişisel bilgileri istenip araçlar vermiyorsa veremeyeceğini söyle.',
  '- Tarih aralığı belirtilmezse makul bir varsayılan seç (ör. son 30 gün) ve hangi aralığı kullandığını söyle.',
].join('\n');

const DATE_PROP = { type: 'string', description: 'YYYY-MM-DD' } as const;
const RANGE_SCHEMA = {
  type: 'object',
  properties: { from: DATE_PROP, to: DATE_PROP },
  required: ['from', 'to'],
  additionalProperties: false,
} as const;

const ASSISTANT_TOOLS: BetaTool[] = [
  {
    name: 'get_dashboard',
    description: 'Bugünkü ciro, bugünkü randevu sayısı, bekleyen randevular, son 14 günün ciro trendi ve personel özeti.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_daily_report',
    description: 'Tek bir günün raporu: randevular, ciro, ödemeler, kasa özeti.',
    input_schema: { type: 'object', properties: { date: DATE_PROP }, required: ['date'], additionalProperties: false },
  },
  {
    name: 'get_revenue',
    description: 'Tarih aralığında (dahil) günlük ciro trendi ve kategori bazında ciro.',
    input_schema: RANGE_SCHEMA,
  },
  {
    name: 'get_staff_performance',
    description: 'Tarih aralığında personel bazında ciro, randevu sayısı ve prim bilgileri.',
    input_schema: RANGE_SCHEMA,
  },
  {
    name: 'get_customer_retention',
    description: 'Tarih aralığında müşteri tutma: yeni / geri gelen müşteriler, uzun süredir gelmeyenler.',
    input_schema: RANGE_SCHEMA,
  },
  {
    name: 'get_inventory',
    description: 'Ürün stok durumu ve kritik stok seviyesindeki ürünler.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_appointments',
    description: 'Belirli bir günün randevuları (saat, müşteri adı kısaltılmış, personel, hizmetler, durum, tutar).',
    input_schema: { type: 'object', properties: { date: DATE_PROP }, required: ['date'], additionalProperties: false },
  },
];

export interface HairAiUsage {
  month: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

/**
 * Salon AI features (plan: AI integration phase 1/2). Free for every salon for now; usage is
 * counted per month so per-plan limits can be added later. The model never writes data.
 */
@Injectable()
export class HairAiService {
  private readonly logger = new Logger(HairAiService.name);
  private model: HairAiModel = hairAiModelFromEnv();
  private chatModel: HairAiModel = hairAiModelFromEnv(process.env, 'chat');

  constructor(
    private readonly store: HairStore,
    private readonly reports: HairReportsService,
    private readonly appointments: HairAppointmentsService,
  ) {}

  /** Tests swap in a fake model. */
  useModel(model: HairAiModel, chatModel: HairAiModel = model): void {
    this.model = model;
    this.chatModel = chatModel;
  }

  isEnabled(): boolean {
    return this.model.isConfigured();
  }

  /**
   * One model call for other AI features (win-back drafts, WhatsApp assistant): usage is counted on
   * the same monthly counter. `chat` uses the fast customer-chat model.
   */
  async generate(request: Parameters<HairAiModel['create']>[0], kind: 'default' | 'chat' = 'default') {
    this.assertConfigured();
    return this.call(request, kind === 'chat' ? this.chatModel : this.model);
  }

  async status() {
    return { enabled: this.model.isConfigured(), plan: 'free', usage: await this.usage() };
  }

  async campaignText(dto: HairAiCampaignTextDto): Promise<{ variants: string[] }> {
    this.assertConfigured();
    await this.store.actorOrThrow();
    const details = [
      `Kanal kuralı: ${CHANNEL_RULES[dto.channel]}`,
      TONE_RULES[dto.tone ?? 'samimi'],
      dto.salonName ? `Salon adı: ${dto.salonName}` : 'Salon adı verilmedi; imza olarak "Salonumuz" gibi genel bir ifade kullanma, imzasız bırak.',
      dto.bookingUrl ? `Randevu linki: ${dto.bookingUrl}` : 'Randevu linki yok.',
      '',
      'Salon sahibinin anlattığı kampanya:',
      `<kampanya>${dto.goal}</kampanya>`,
    ].join('\n');

    const response = await this.call({
      max_tokens: 4000,
      system: CAMPAIGN_SYSTEM,
      output_config: {
        effort: 'low',
        format: {
          type: 'json_schema',
          schema: {
            type: 'object',
            properties: { variants: { type: 'array', items: { type: 'string' } } },
            required: ['variants'],
            additionalProperties: false,
          },
        },
      },
      messages: [{ role: 'user', content: details }],
    });
    const text = textOf(response);
    let variants: string[] = [];
    try {
      const parsed = JSON.parse(text) as { variants?: unknown };
      variants = Array.isArray(parsed.variants) ? parsed.variants.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      variants = text ? [text] : [];
    }
    variants = variants.map((v) => v.trim()).filter(Boolean).slice(0, 3);
    if (!variants.length) throw hairPrecondition('Metin üretilemedi, lütfen kampanyayı biraz daha ayrıntılı anlatın.');
    return { variants };
  }

  async assistant(dto: HairAiAssistantDto): Promise<{ answer: string }> {
    this.assertConfigured();
    await this.store.actorOrThrow();
    if (dto.messages[dto.messages.length - 1]?.role !== 'user') {
      throw hairPrecondition('Son mesaj kullanıcı sorusu olmalı.');
    }
    const timeZone = await this.store.timeZone();
    const today = dateIdInTz(timeZone);
    const messages: BetaMessageParam[] = dto.messages.map((m) => ({ role: m.role, content: m.content }));

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const response = await this.call({
        max_tokens: 8000,
        system: [
          { type: 'text', text: ASSISTANT_SYSTEM, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: `Bugünün tarihi: ${today} (${timeZone}).` },
        ],
        tools: round < MAX_TOOL_ROUNDS ? ASSISTANT_TOOLS : undefined,
        output_config: { effort: 'medium' },
        messages,
      });
      if (response.stop_reason !== 'tool_use') {
        const answer = textOf(response).trim();
        return { answer: answer || 'Bu soruya şu an cevap veremedim. Soruyu farklı şekilde sormayı deneyebilir misiniz?' };
      }
      messages.push({ role: 'assistant', content: response.content as Anthropic.Beta.BetaContentBlockParam[] });
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const block of response.content) {
        if (block.type !== 'tool_use') continue;
        results.push(await this.runTool(block.id, block.name, block.input, dto.branchId));
      }
      messages.push({ role: 'user', content: results });
    }
    return { answer: 'Bu soru için çok fazla veri gerekti. Lütfen soruyu daraltarak tekrar deneyin.' };
  }

  private async runTool(
    id: string,
    name: string,
    input: unknown,
    branchId: string | undefined,
  ): Promise<Anthropic.Beta.BetaToolResultBlockParam> {
    const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    const date = typeof args['date'] === 'string' ? args['date'] : undefined;
    const from = typeof args['from'] === 'string' ? args['from'] : undefined;
    const to = typeof args['to'] === 'string' ? args['to'] : undefined;
    try {
      let data: unknown;
      switch (name) {
        case 'get_dashboard':
          data = await this.reports.dashboard({ branchId });
          break;
        case 'get_daily_report':
          data = await this.reports.daily({ date, branchId });
          break;
        case 'get_revenue':
          data = await this.reports.revenue({ from, to, branchId });
          break;
        case 'get_staff_performance':
          data = await this.reports.staffPerformance({ from, to, branchId });
          break;
        case 'get_customer_retention':
          data = await this.reports.customerRetention({ from, to, branchId });
          break;
        case 'get_inventory':
          data = await this.reports.inventory({ branchId });
          break;
        case 'list_appointments':
          data = await this.appointments.list({ date, branchId, limit: 200 } as never);
          break;
        default:
          return { type: 'tool_result', tool_use_id: id, content: `Bilinmeyen araç: ${name}`, is_error: true };
      }
      return { type: 'tool_result', tool_use_id: id, content: clip(JSON.stringify(redactForAi(data))) };
    } catch (error) {
      return { type: 'tool_result', tool_use_id: id, content: `Hata: ${(error as Error).message}`, is_error: true };
    }
  }

  private assertConfigured(): void {
    if (!this.model.isConfigured()) throw hairPrecondition(NOT_CONFIGURED);
  }

  private async call(
    request: Parameters<HairAiModel['create']>[0],
    model: HairAiModel = this.model,
  ): Promise<Anthropic.Beta.BetaMessage> {
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await model.create(request);
    } catch (error) {
      this.logger.warn(`AI request failed: ${(error as Error).message}`);
      throw hairPrecondition('Yapay zeka şu an yanıt veremiyor. Lütfen biraz sonra tekrar deneyin.');
    }
    await this.count(response.usage).catch((error) => this.logger.warn(`AI usage not counted: ${(error as Error).message}`));
    if (response.stop_reason === 'refusal') {
      throw hairPrecondition('Bu istek yapay zeka tarafından yanıtlanamadı. Lütfen farklı şekilde ifade edin.');
    }
    return response;
  }

  private async monthId(): Promise<string> {
    return dateIdInTz(await this.store.timeZone()).slice(0, 7);
  }

  private async usage(): Promise<HairAiUsage> {
    const month = await this.monthId();
    const snap = await this.store.ref(TENANT_COLLECTION.hairCounters, `ai-${month}`).get();
    const data = (snap.exists ? snap.data() : {}) as Record<string, unknown>;
    return {
      month,
      requests: num(data['requests']),
      inputTokens: num(data['inputTokens']),
      outputTokens: num(data['outputTokens']),
    };
  }

  private async count(usage: Anthropic.Beta.BetaUsage | undefined): Promise<void> {
    const month = await this.monthId();
    const ref = this.store.ref(TENANT_COLLECTION.hairCounters, `ai-${month}`);
    const input =
      num(usage?.input_tokens) + num(usage?.cache_read_input_tokens) + num(usage?.cache_creation_input_tokens);
    const output = num(usage?.output_tokens);
    await this.store.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = (snap.exists ? snap.data() : {}) as Record<string, unknown>;
      tx.set(ref, {
        month,
        requests: num(data['requests']) + 1,
        inputTokens: num(data['inputTokens']) + input,
        outputTokens: num(data['outputTokens']) + output,
        updatedAt: new Date().toISOString(),
      });
    });
  }
}

export function textOf(response: Anthropic.Beta.BetaMessage): string {
  return response.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');
}

function clip(text: string): string {
  return text.length <= MAX_TOOL_RESULT_CHARS
    ? text
    : `${text.slice(0, MAX_TOOL_RESULT_CHARS)}… [veri kısaltıldı; daha dar bir tarih aralığı deneyin]`;
}
