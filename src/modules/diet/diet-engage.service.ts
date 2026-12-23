import { randomInt } from 'crypto';
import { Injectable } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { runInBackground } from '../../shared/http/background';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { DietDomainService, normalizeDomain } from './diet-domain.service';
import { DietMediaService } from './diet-media.service';
import { DietNotifyService } from './diet-notify.service';
import { DietNotificationsService } from './diet-notifications.service';
import {
  AdjustDietLoyaltyDto,
  CreateDietMealLogDto,
  CreateDietPostDto,
  CreateDietVoucherDto,
  ListDietMealLogsQueryDto,
  RedeemDietVoucherDto,
  ReviewDietMealLogDto,
  SignDietConsentDto,
  SubmitDietSurveyDto,
  UpdateDietBookingDto,
  UpdateDietOrderDto,
  UpdateDietPostDto,
  UpdateDietSiteDto,
} from './diet-engage.dto';
import {
  DEFAULT_CONSENT_TEXT,
  DEFAULT_LOYALTY_RULES,
  DietBooking,
  DietConsentForm,
  DietLoyalty,
  DietMealLog,
  DietOrder,
  DietPost,
  DietSite,
  DietSurvey,
  DietVoucher,
} from './diet-engage.types';
import { DietPortalService } from './diet-portal.service';
import { DIET_COLLECTIONS as C } from './diet.constants';
import { DietRepository } from './diet.repository';
import { DietService, fullName } from './diet.service';
import { DietClient, DietConsultation } from './diet.types';

/** Root collection: public site slug → tenant. */
export const DIET_PUBLIC_SITES = 'dietPublicSites';
const SITE_ID = 'site';
const MEAL_LOG_LIMIT = 60;

const RATING_LABELS: Record<DietMealLog['rating'] & string, string> = {
  great: 'Harika 👏',
  ok: 'İdare eder 👍',
  attention: 'Dikkat ⚠️',
};
const SLOT_LABELS: Record<DietMealLog['slot'], string> = {
  breakfast: 'Kahvaltı',
  snack_am: 'Kuşluk',
  lunch: 'Öğle',
  snack_pm: 'İkindi',
  dinner: 'Akşam',
  night: 'Gece',
};

function invalid(message: string): AppException {
  return new AppException(ErrorCode.DIET_RECORD_INVALID, message);
}

function notFound(message: string): AppException {
  return new AppException(ErrorCode.DIET_RECORD_NOT_FOUND, message);
}

function conflict(message: string): AppException {
  return new AppException(ErrorCode.DIET_PORTAL_CONFLICT, message);
}

/** Readable, unambiguous code: `ODV-7K3Q-M9TX`. */
export function randomCode(prefix: string, groups = 2): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const parts: string[] = [];
  for (let g = 0; g < groups; g++) {
    let part = '';
    for (let i = 0; i < 4; i++) part += alphabet[randomInt(alphabet.length)];
    parts.push(part);
  }
  return `${prefix}-${parts.join('-')}`;
}

export function defaultSite(name = ''): Omit<DietSite, 'id' | 'createdAt' | 'updatedAt' | 'createdBy' | 'updatedBy' | 'deletedAt'> {
  return {
    slug: '',
    enabled: false,
    customDomain: '',
    title: name,
    tagline: 'Bilimsel, sürdürülebilir ve size özel beslenme danışmanlığı',
    about: '',
    dietitianName: '',
    credentials: '',
    phone: '',
    whatsapp: '',
    email: '',
    address: '',
    city: '',
    mapsUrl: '',
    instagram: '',
    googleReviewUrl: '',
    primaryColor: '#7c3aed',
    bookingEnabled: true,
    workDays: [1, 2, 3, 4, 5],
    workStart: '09:00',
    workEnd: '18:00',
    slotMinutes: 45,
    channels: ['clinic', 'video'],
    services: [
      {
        id: 'ilk-gorusme',
        title: 'İlk görüşme ve vücut analizi',
        description: 'Anamnez, vücut analizi ve kişisel beslenme planı.',
        durationMin: 60,
        priceTl: null,
        sessions: 1,
        sellOnline: false,
      },
      {
        id: 'kontrol',
        title: 'Kontrol görüşmesi',
        description: 'Ölçüm, plan güncellemesi ve motivasyon.',
        durationMin: 30,
        priceTl: null,
        sessions: 1,
        sellOnline: false,
      },
    ],
    salesEnabled: false,
    iban: '',
    bankName: '',
    accountHolder: '',
    consentTitle: 'Beslenme Danışmanlığı Bilgilendirilmiş Onam Formu',
    consentText: DEFAULT_CONSENT_TEXT,
    consentVersion: '1',
    loyalty: { ...DEFAULT_LOYALTY_RULES },
  };
}

/**
 * Engagement features shared by the web panel, the member portal and the mobile app: photo meal
 * diary with dietitian feedback, satisfaction surveys (with the Google review link for happy
 * clients), signed consent forms, loyalty card, and the staff side of the public website.
 */
@Injectable()
export class DietEngageService {
  constructor(
    private readonly repo: DietRepository,
    private readonly diet: DietService,
    private readonly portal: DietPortalService,
    private readonly tenant: TenantContext,
    private readonly firebase: FirebaseService,
    private readonly notify: DietNotifyService,
    private readonly domains: DietDomainService,
    private readonly media: DietMediaService,
    private readonly notifications: DietNotificationsService,
  ) {}

  // ---------- meal diary ----------

  async memberMealLogs() {
    const client = await this.portal.memberClient();
    return this.sortedLogs(await this.repo.where<DietMealLog>(C.mealLogs, 'clientId', client.id));
  }

  async addMealLog(dto: CreateDietMealLogDto) {
    const client = await this.portal.memberClient();
    const note = dto.note?.trim() ?? '';
    if (!dto.photo && !note) throw invalid('Fotoğraf ya da not ekleyin.');
    const log = await this.repo.create<DietMealLog>(
      C.mealLogs,
      {
        clientId: client.id,
        date: dto.date,
        slot: dto.slot,
        time: dto.time ?? null,
        note,
        photo: await this.media.store('meal-logs', dto.photo),
        rating: null,
        comment: '',
        reviewedAt: null,
        reviewedBy: null,
      },
      { audit: false },
    );
    await this.diet.postMessage(
      client.id,
      'member',
      fullName(client),
      `📸 Öğün günlüğü: ${SLOT_LABELS[log.slot]}${log.time ? ` (${log.time})` : ''}${note ? ` · ${note}` : ''}`,
    );
    await this.notifications.record({
      clientId: client.id,
      clientName: fullName(client),
      kind: 'meal_log',
      title: log.photo ? `${SLOT_LABELS[log.slot]} fotoğrafı gönderdi` : `${SLOT_LABELS[log.slot]} notu gönderdi`,
      body: [log.date, log.time, note].filter(Boolean).join(' · '),
      refId: log.id,
      image: log.photo,
    });
    return this.presentLog(log);
  }

  async staffMealLogs(query: ListDietMealLogsQueryDto) {
    let items = query.clientId
      ? await this.repo.where<DietMealLog>(C.mealLogs, 'clientId', query.clientId)
      : await this.repo.all<DietMealLog>(C.mealLogs);
    if (query.since) items = items.filter((l) => l.date >= query.since!);
    if (query.pending === 'true') items = items.filter((l) => !l.rating);
    return this.sortedLogs(items);
  }

  async reviewMealLog(id: string, dto: ReviewDietMealLogDto) {
    const log = await this.repo.find<DietMealLog>(C.mealLogs, id);
    if (!log) throw notFound('Öğün kaydı bulunamadı.');
    const comment = dto.comment?.trim() ?? '';
    const saved = await this.repo.save(C.mealLogs, {
      ...log,
      rating: dto.rating,
      comment,
      reviewedAt: new Date().toISOString(),
      reviewedBy: this.repo.userId(),
    });
    const user = this.tenant.getStore();
    await this.diet.postMessage(
      log.clientId,
      'dietitian',
      user.displayName?.trim() || user.email,
      `🍽️ ${SLOT_LABELS[log.slot]} (${log.date}) öğününüz: ${RATING_LABELS[dto.rating]}${comment ? ` · "${comment}"` : ''}`,
    );
    return this.presentLog(saved);
  }

  private sortedLogs(items: DietMealLog[]) {
    return items
      .sort((a, b) => `${b.date}${b.time ?? ''}${b.createdAt}`.localeCompare(`${a.date}${a.time ?? ''}${a.createdAt}`))
      .slice(0, MEAL_LOG_LIMIT)
      .map((l) => this.presentLog(l));
  }

  private presentLog(log: DietMealLog): DietMealLog {
    return { ...log, photo: this.media.url(log.photo) };
  }

  /** A post as clients get it: stored images become links. */
  presentPost<T extends Pick<DietPost, 'image' | 'beforeImage' | 'afterImage'>>(post: T): T {
    return { ...post, image: this.media.url(post.image), beforeImage: this.media.url(post.beforeImage), afterImage: this.media.url(post.afterImage) };
  }

  // ---------- surveys ----------

  /** The member's latest finished consultation that has no survey yet. */
  async pendingSurvey() {
    const client = await this.portal.memberClient();
    const [consultations, surveys] = await Promise.all([
      this.repo.where<DietConsultation>(C.consultations, 'clientId', client.id),
      this.repo.where<DietSurvey>(C.surveys, 'clientId', client.id),
    ]);
    const answered = new Set(surveys.map((s) => s.consultationId));
    const last = consultations
      .filter((c) => c.status === 'done' && !answered.has(c.id))
      .sort((a, b) => b.at.localeCompare(a.at))[0];
    return last ? { consultationId: last.id, at: last.at } : null;
  }

  async submitSurvey(dto: SubmitDietSurveyDto) {
    const client = await this.portal.memberClient();
    if (dto.consultationId) {
      const existing = await this.repo.where<DietSurvey>(C.surveys, 'clientId', client.id);
      if (existing.some((s) => s.consultationId === dto.consultationId)) throw conflict('Bu görüşmeyi zaten değerlendirdiniz.');
    }
    const site = await this.site();
    const reviewOffered = dto.score >= 4 && !!site.googleReviewUrl;
    const survey = await this.repo.create<DietSurvey>(C.surveys, {
      clientId: client.id,
      clientName: fullName(client),
      consultationId: dto.consultationId ?? null,
      score: dto.score,
      comment: dto.comment?.trim() ?? '',
      reviewOffered,
    });
    if (site.loyalty.enabled && site.loyalty.pointsPerSurvey > 0) {
      await this.addLoyalty(client.id, site.loyalty.pointsPerSurvey, 0, 'Memnuniyet anketi');
    }
    await this.notifications.record({
      clientId: client.id,
      clientName: fullName(client),
      kind: 'survey',
      title: `Memnuniyet anketi: ${survey.score}/5`,
      body: survey.comment,
      refId: survey.id,
    });
    return { survey, googleReviewUrl: reviewOffered ? site.googleReviewUrl : null };
  }

  async surveys() {
    const items = await this.repo.all<DietSurvey>(C.surveys);
    const sorted = items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const avg = sorted.length ? sorted.reduce((s, i) => s + i.score, 0) / sorted.length : null;
    const promoters = sorted.filter((s) => s.score >= 5).length;
    const detractors = sorted.filter((s) => s.score <= 3).length;
    return {
      items: sorted,
      summary: {
        count: sorted.length,
        average: avg === null ? null : Math.round(avg * 10) / 10,
        nps: sorted.length ? Math.round(((promoters - detractors) / sorted.length) * 100) : null,
        reviewOffers: sorted.filter((s) => s.reviewOffered).length,
      },
    };
  }

  // ---------- consent form ----------

  async memberConsentForm() {
    const client = await this.portal.memberClient();
    const site = await this.site();
    const signed = await this.latestConsent(client.id);
    return {
      title: site.consentTitle,
      text: site.consentText,
      version: site.consentVersion,
      signed: signed && signed.formVersion === site.consentVersion ? this.consentSummary(signed) : null,
    };
  }

  async signConsent(dto: SignDietConsentDto, userAgent: string | null) {
    const client = await this.portal.memberClient();
    const site = await this.site();
    if (dto.formVersion !== site.consentVersion) throw conflict('Onam formu güncellendi, sayfayı yenileyip tekrar imzalayın.');
    const existing = await this.latestConsent(client.id);
    if (existing && existing.formVersion === site.consentVersion) return this.consentSummary(existing);
    const signedAt = new Date().toISOString();
    const form = await this.repo.create<DietConsentForm>(C.consentForms, {
      clientId: client.id,
      fullName: dto.fullName.trim(),
      formTitle: site.consentTitle,
      formText: site.consentText,
      formVersion: site.consentVersion,
      signature: (await this.media.store('consents', dto.signature)) ?? dto.signature,
      signedAt,
      userAgent: userAgent?.slice(0, 300) ?? null,
    });
    if (!client.consentAt) await this.repo.save(C.clients, { ...client, consentAt: signedAt });
    await this.diet.postMessage(client.id, 'system', 'Odivon', `✍️ ${form.fullName} "${form.formTitle}" belgesini dijital olarak imzaladı.`);
    await this.notifications.record({
      clientId: client.id,
      clientName: fullName(client),
      kind: 'consent',
      title: 'Onam formunu imzaladı',
      body: form.formTitle,
      refId: form.id,
    });
    return this.consentSummary(form);
  }

  async consentForms(clientId?: string) {
    const items = clientId
      ? await this.repo.where<DietConsentForm>(C.consentForms, 'clientId', clientId)
      : await this.repo.all<DietConsentForm>(C.consentForms);
    return items.sort((a, b) => b.signedAt.localeCompare(a.signedAt)).map((f) => ({ ...f, signature: this.media.url(f.signature) ?? '' }));
  }

  private async latestConsent(clientId: string) {
    const forms = await this.repo.where<DietConsentForm>(C.consentForms, 'clientId', clientId);
    return forms.sort((a, b) => b.signedAt.localeCompare(a.signedAt))[0] ?? null;
  }

  private consentSummary(form: DietConsentForm) {
    return { id: form.id, fullName: form.fullName, signedAt: form.signedAt, formVersion: form.formVersion };
  }

  // ---------- loyalty ----------

  async memberLoyalty() {
    const client = await this.portal.memberClient();
    const site = await this.site();
    return { rules: site.loyalty, card: await this.loyaltyCard(client.id) };
  }

  async loyaltyCards() {
    const site = await this.site();
    return { rules: site.loyalty, cards: await this.repo.all<DietLoyalty>(C.loyalty) };
  }

  async adjustLoyalty(clientId: string, dto: AdjustDietLoyaltyDto) {
    await this.repo.get<DietClient>(C.clients, clientId);
    return this.addLoyalty(clientId, dto.points, dto.stamps ?? 0, dto.reason.trim());
  }

  private async loyaltyCard(clientId: string): Promise<DietLoyalty> {
    return (
      (await this.repo.find<DietLoyalty>(C.loyalty, clientId)) ?? {
        id: clientId,
        clientId,
        points: 0,
        stamps: 0,
        rewardsEarned: 0,
        history: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        createdBy: this.repo.userId(),
        updatedBy: this.repo.userId(),
        deletedAt: null,
      }
    );
  }

  private async addLoyalty(clientId: string, points: number, stamps: number, reason: string) {
    const site = await this.site();
    const card = await this.loyaltyCard(clientId);
    let totalStamps = Math.max(0, card.stamps + stamps);
    let rewards = card.rewardsEarned;
    const goal = Math.max(2, site.loyalty.stampsForReward);
    while (totalStamps >= goal) {
      totalStamps -= goal;
      rewards += 1;
    }
    const event = { at: new Date().toISOString(), points, stamps, reason };
    const next: DietLoyalty = {
      ...card,
      points: Math.max(0, card.points + points),
      stamps: totalStamps,
      rewardsEarned: rewards,
      history: [event, ...card.history].slice(0, 100),
    };
    const exists = await this.repo.find<DietLoyalty>(C.loyalty, clientId);
    const saved = exists
      ? await this.repo.save(C.loyalty, next, { audit: false })
      : await this.repo.create<DietLoyalty>(
          C.loyalty,
          { clientId, points: next.points, stamps: next.stamps, rewardsEarned: next.rewardsEarned, history: next.history },
          { id: clientId, audit: false },
        );
    if (rewards > card.rewardsEarned) {
      await this.diet.postMessage(clientId, 'system', 'Odivon', `🎁 Tebrikler! Sadakat kartınız doldu: ${site.loyalty.rewardText}.`);
    }
    return saved;
  }

  // ---------- site (staff) ----------

  async site(): Promise<DietSite> {
    const saved = await this.repo.find<DietSite>(C.site, SITE_ID);
    const defaults = defaultSite();
    if (!saved) {
      const now = new Date().toISOString();
      return { id: SITE_ID, ...defaults, createdAt: now, updatedAt: now, createdBy: '', updatedBy: '', deletedAt: null };
    }
    return { ...defaults, ...saved, loyalty: { ...defaults.loyalty, ...(saved.loyalty ?? {}) } };
  }

  async updateSite(dto: UpdateDietSiteDto) {
    const current = await this.site();
    const next: DietSite = { ...current, ...(dto as Partial<DietSite>) };
    next.customDomain = dto.customDomain === undefined ? (current.customDomain ?? '') : normalizeDomain(dto.customDomain);
    if (dto.consentText !== undefined && dto.consentText.trim() !== current.consentText.trim()) {
      next.consentVersion = String((Number(current.consentVersion) || 1) + 1);
    }
    if (next.workStart >= next.workEnd) throw invalid('Çalışma bitiş saati başlangıçtan sonra olmalı.');
    if (next.enabled && !next.slug) throw invalid('Siteyi yayınlamak için bir adres (slug) seçin.');
    next.services = (next.services ?? []).map((s) => ({
      ...s,
      description: s.description ?? '',
      priceTl: s.priceTl ?? null,
      sessions: s.sessions ?? null,
      sellOnline: s.sellOnline ?? false,
    }));
    if (next.slug !== current.slug) await this.moveSlug(current.slug, next.slug);
    else if (next.slug) await this.claimSlug(next.slug);
    if (next.customDomain !== (current.customDomain ?? '')) await this.domains.move(current.customDomain ?? '', next.customDomain);
    const exists = await this.repo.find<DietSite>(C.site, SITE_ID);
    if (exists) return this.repo.save(C.site, next);
    const { id: _id, createdAt: _c, updatedAt: _u, createdBy: _cb, updatedBy: _ub, deletedAt: _d, ...fields } = next;
    return this.repo.create<DietSite>(C.site, fields, { id: SITE_ID });
  }

  /** DNS / certificate state of the clinic's own domain. */
  async domainStatus() {
    const site = await this.site();
    return this.domains.status(site.customDomain ?? '');
  }

  private slugRef(slug: string) {
    return this.firebase.db.collection(DIET_PUBLIC_SITES).doc(slug);
  }

  private async claimSlug(slug: string) {
    const tenantId = this.tenant.getTenantId();
    const ref = this.slugRef(slug);
    const snap = await ref.get();
    const owner = snap.exists ? (snap.data()?.['tenantId'] as string | undefined) : undefined;
    if (owner && owner !== tenantId) throw conflict('Bu site adresi başka bir klinik tarafından kullanılıyor.');
    if (!owner) await ref.set({ tenantId, updatedAt: new Date().toISOString() });
  }

  private async moveSlug(previous: string, next: string) {
    if (next) await this.claimSlug(next);
    if (previous) {
      const ref = this.slugRef(previous);
      const snap = await ref.get();
      if (snap.exists && snap.data()?.['tenantId'] === this.tenant.getTenantId()) await ref.delete();
    }
  }

  // ---------- posts ----------

  async posts() {
    const items = await this.repo.all<DietPost>(C.posts);
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((p) => this.presentPost(p));
  }

  async createPost(dto: CreateDietPostDto) {
    const published = dto.published ?? false;
    const [image, beforeImage, afterImage] = await Promise.all([
      this.media.store('posts', dto.image),
      this.media.store('posts', dto.beforeImage),
      this.media.store('posts', dto.afterImage),
    ]);
    const post = await this.repo.create<DietPost>(C.posts, {
      type: dto.type,
      title: dto.title.trim(),
      summary: dto.summary?.trim() ?? '',
      body: dto.body ?? '',
      image,
      beforeImage,
      afterImage,
      kcal: dto.kcal ?? null,
      prepMinutes: dto.prepMinutes ?? null,
      published,
      publishedAt: published ? new Date().toISOString() : null,
    });
    return this.presentPost(post);
  }

  async updatePost(id: string, dto: UpdateDietPostDto) {
    const post = await this.repo.find<DietPost>(C.posts, id);
    if (!post) throw notFound('Yazı bulunamadı.');
    const next = { ...post, ...(dto as Partial<DietPost>) };
    for (const field of ['image', 'beforeImage', 'afterImage'] as const) {
      if (dto[field] !== undefined) next[field] = await this.media.store('posts', dto[field]);
    }
    if (next.published && !post.published) next.publishedAt = new Date().toISOString();
    return this.presentPost(await this.repo.save(C.posts, next));
  }

  async deletePost(id: string) {
    const post = await this.repo.find<DietPost>(C.posts, id);
    if (!post) throw notFound('Yazı bulunamadı.');
    await this.repo.softDelete(C.posts, post);
    return { id };
  }

  // ---------- bookings ----------

  async bookings() {
    const items = await this.repo.all<DietBooking>(C.bookings);
    return items
      .map(({ ipHash: _ip, ...rest }) => rest)
      .sort((a, b) => `${b.date}${b.time}`.localeCompare(`${a.date}${a.time}`));
  }

  async updateBooking(id: string, dto: UpdateDietBookingDto) {
    const booking = await this.repo.find<DietBooking>(C.bookings, id);
    if (!booking) throw notFound('Randevu talebi bulunamadı.');
    const next: DietBooking = { ...booking, status: dto.status, clientId: dto.clientId ?? booking.clientId };
    if (dto.status === 'confirmed' && !next.clientId) {
      // Known person (same phone or e-mail) → link; otherwise open a client record if asked.
      const match = await this.findClientForBooking(booking);
      if (match) next.clientId = match.id;
      else if (dto.newClient) {
        const words = booking.name.trim().split(/\s+/);
        const lastName = words.length > 1 ? words.pop()! : '';
        const created = await this.diet.createClient({
          firstName: words.join(' '),
          lastName,
          email: booking.email || undefined,
          phone: booking.phone,
          sex: dto.newClient.sex,
          heightCm: dto.newClient.heightCm,
          startWeightKg: dto.newClient.startWeightKg,
          targetWeightKg: dto.newClient.targetWeightKg,
          program: dto.newClient.program,
          clinicalNotes: booking.note ? `Online randevu notu: ${booking.note}` : undefined,
        });
        next.clientId = created.id;
      }
    }
    if (dto.status === 'confirmed' && next.clientId && !next.consultationId) {
      // Linked to a MainAPI client: the confirmed slot becomes a scheduled consultation.
      const consultation = await this.diet.createConsultation({
        clientId: next.clientId,
        at: istanbulToIso(booking.date, booking.time),
        durationMin: booking.durationMin,
        channel: booking.channel,
        status: 'scheduled',
      });
      next.consultationId = consultation.id;
    }
    const { ipHash: _ip, ...saved } = await this.repo.save(C.bookings, next);
    if (booking.status !== dto.status && (dto.status === 'confirmed' || dto.status === 'rejected')) {
      const site = await this.site();
      void runInBackground(this.notify.bookingDecided(site, saved).catch(() => undefined));
    }
    return saved;
  }

  private async findClientForBooking(booking: DietBooking): Promise<DietClient | null> {
    const phone = booking.phone.replace(/\D/g, '').slice(-10);
    const email = booking.email.trim().toLowerCase();
    const clients = await this.repo.all<DietClient>(C.clients);
    return (
      clients.find((c) => phone.length === 10 && (c.phone ?? '').replace(/\D/g, '').slice(-10) === phone) ??
      clients.find((c) => !!email && (c.email ?? '').toLowerCase() === email) ??
      null
    );
  }

  // ---------- orders & vouchers ----------

  async orders() {
    const items = await this.repo.all<DietOrder>(C.orders);
    return items.map(({ ipHash: _ip, ...rest }) => rest).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async updateOrder(id: string, dto: UpdateDietOrderDto) {
    const order = await this.repo.find<DietOrder>(C.orders, id);
    if (!order) throw notFound('Sipariş bulunamadı.');
    if (order.status === 'paid' && dto.status !== 'paid') throw conflict('Ödenmiş sipariş geri alınamaz.');
    const next: DietOrder = { ...order, status: dto.status };
    if (dto.status === 'paid' && order.status !== 'paid') {
      next.paidAt = new Date().toISOString();
      if (order.kind === 'voucher' && !order.voucherCode) {
        const voucher = await this.issueVoucher(order.amountTl, order.title, order.recipientName, order.id);
        next.voucherCode = voucher.code;
      }
    }
    const { ipHash: _ip, ...saved } = await this.repo.save(C.orders, next);
    if (dto.status === 'paid' && order.status !== 'paid') {
      const site = await this.site();
      void runInBackground(this.notify.orderPaid(site, saved).catch(() => undefined));
    }
    return saved;
  }

  async vouchers() {
    const items = await this.repo.all<DietVoucher>(C.vouchers);
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  createVoucher(dto: CreateDietVoucherDto) {
    return this.issueVoucher(dto.amountTl, dto.title?.trim() || 'Hediye çeki', dto.recipientName?.trim() ?? '', null);
  }

  async redeemVoucher(code: string, dto: RedeemDietVoucherDto) {
    const voucher = (await this.repo.where<DietVoucher>(C.vouchers, 'code', code.trim().toUpperCase()))[0];
    if (!voucher) throw notFound('Hediye çeki bulunamadı.');
    if (voucher.status !== 'active') throw conflict('Bu hediye çeki kullanılmış ya da iptal edilmiş.');
    return this.repo.save(C.vouchers, {
      ...voucher,
      status: 'redeemed' as const,
      redeemedAt: new Date().toISOString(),
      redeemedClientId: dto.clientId ?? null,
    });
  }

  private async issueVoucher(amountTl: number, title: string, recipientName: string, orderId: string | null) {
    return this.repo.create<DietVoucher>(C.vouchers, {
      code: randomCode('HDY'),
      amountTl,
      title,
      recipientName,
      orderId,
      status: 'active',
      redeemedAt: null,
      redeemedClientId: null,
    });
  }
}

/** Turkey has no DST since 2016: local time is always UTC+3. */
export function istanbulToIso(date: string, time: string): string {
  return new Date(`${date}T${time}:00+03:00`).toISOString();
}

export function isoToIstanbul(iso: string): { date: string; time: string } {
  const local = new Date(new Date(iso).getTime() + 3 * 3_600_000).toISOString();
  return { date: local.slice(0, 10), time: local.slice(11, 16) };
}
