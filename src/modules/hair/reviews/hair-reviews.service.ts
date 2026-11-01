import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { Injectable } from '@nestjs/common';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { HairSmsService } from '../notifications/sms/hair-sms.service';
import { hairNotFound, hairPrecondition } from '../shared/hair-errors';
import { HairListQueryDto } from '../shared/hair-list.dto';
import { HairDoc, HairStore } from '../shared/hair-store';
import { live, num, str } from '../shared/hair-tx';
import { SubmitReviewDto } from './review.dto';

const NOT_FOUND = 'Değerlendirme bulunamadı.';
const PANEL_URL = () => (process.env['HAIR_PUBLIC_URL'] || 'https://hair.odivon.com').replace(/\/$/, '');

/** "Ayşe Kaya" → "Ayşe K." (public pages never show full names). */
export function publicName(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] ?? 'Müşteri';
  return `${parts.slice(0, -1).join(' ')} ${parts[parts.length - 1][0].toLocaleUpperCase('tr-TR')}.`;
}

export function reviewSummary(reviews: HairDoc[]) {
  const rated = reviews.filter((r) => r['status'] === 'submitted');
  const total = rated.reduce((sum, r) => sum + num(r['rating']), 0);
  const counts = [1, 2, 3, 4, 5].map((stars) => rated.filter((r) => num(r['rating']) === stars).length);
  return { count: rated.length, average: rated.length ? Math.round((total / rated.length) * 10) / 10 : 0, counts };
}

/**
 * Customer reviews: a review link per completed appointment (random token, only its hash is
 * stored), the customer's 1–5 rating and comment, and the salon's list with hide / show.
 */
@Injectable()
export class HairReviewsService {
  constructor(
    private readonly store: HairStore,
    private readonly sms: HairSmsService,
  ) {}

  /** Creates (or reuses) the review request of a completed appointment; optionally texts the link. */
  async request(appointmentId: string, sendSms = true): Promise<{ id: string; link: string; smsSent: boolean }> {
    const appointment = await this.store.find(TENANT_COLLECTION.hairAppointments, appointmentId);
    if (!appointment) throw hairNotFound('Randevu bulunamadı.');
    if (appointment['status'] !== 'completed') throw hairPrecondition('Yalnızca tamamlanan randevular değerlendirilebilir.');
    const branch = await this.store.find(TENANT_COLLECTION.hairBranches, str(appointment['branchId']));
    const slug = str(branch?.['slug']);
    if (!slug) throw hairPrecondition('Şubenin online randevu bağlantısı yok.');
    const token = randomBytes(18).toString('base64url');
    const reviewRef = this.store.ref(TENANT_COLLECTION.hairReviews, `apt_${appointmentId}`);
    const created = await this.store.runTransaction(async (tx) => {
      const existing = live(await tx.get(reviewRef));
      if (existing?.['status'] === 'submitted') throw hairPrecondition('Bu randevu zaten değerlendirildi.');
      const services = Array.isArray(appointment['services']) ? (appointment['services'] as HairDoc[]) : [];
      tx.set(reviewRef, this.store.stamp(reviewRef, {
        appointmentId,
        customerId: str(appointment['customerId']),
        customerName: str(appointment['customerName']),
        staffId: str(appointment['staffId']) || null,
        staffName: str(appointment['staffName']) || null,
        branchId: str(appointment['branchId']),
        serviceNames: services.map((s) => str(s['serviceName'])),
        date: str(appointment['date']),
        tokenHash: hashToken(token),
        status: 'requested',
        rating: null,
        comment: null,
        hidden: false,
        requestedAt: new Date().toISOString(),
      }));
      tx.update(this.store.ref(TENANT_COLLECTION.hairAppointments, appointmentId), { reviewRequestedAt: new Date().toISOString() });
      return true;
    });
    const link = `${PANEL_URL()}/booking/${encodeURIComponent(slug)}/review?id=${reviewRef.id}&token=${token}`;
    let smsSent = false;
    if (created && sendSms && this.sms.isConfigured() && str(appointment['customerPhone'])) {
      const salon = str(branch?.['name']);
      const result = await this.sms.send({
        to: str(appointment['customerPhone']),
        type: 'reviewRequest',
        customerId: str(appointment['customerId']),
        branchId: str(appointment['branchId']),
        appointmentId,
        text: `${salon ? salon + ': ' : ''}Bizi tercih ettiğiniz için teşekkürler! Hizmetimizi değerlendirir misiniz? ${link}`,
      });
      smsSent = result.ok;
    }
    return { id: reviewRef.id, link, smsSent };
  }

  async list(query: HairListQueryDto) {
    const actor = await this.store.actorOrThrow();
    const branch = this.store.branchFilter(actor, query.branchId);
    const page = await this.store.list(TENANT_COLLECTION.hairReviews, {
      equals: { status: query.status ?? 'submitted', branchId: branch.equals, staffId: query.staffId },
      anyOf: branch.anyOf ? { field: 'branchId', values: branch.anyOf } : undefined,
      orderBy: { field: 'createdAt', dir: 'desc' },
      limit: query.limit,
      cursor: query.cursor,
    });
    return { ...page, items: page.items.map(({ tokenHash: _hidden, ...rest }) => rest) };
  }

  async summary(branchId?: string) {
    const reviews = await this.store.rows(TENANT_COLLECTION.hairReviews, { field: 'status', op: '==', value: 'submitted' });
    const scoped = branchId ? reviews.filter((r) => r['branchId'] === branchId) : reviews;
    const byStaff = new Map<string, HairDoc[]>();
    for (const r of scoped) {
      const key = str(r['staffId']);
      if (key) byStaff.set(key, [...(byStaff.get(key) ?? []), r]);
    }
    return {
      ...reviewSummary(scoped),
      byStaff: [...byStaff].map(([staffId, list]) => ({ staffId, staffName: str(list[0]['staffName']), ...reviewSummary(list) })),
    };
  }

  async setHidden(id: string, hidden: boolean) {
    await this.store.actorOrThrow();
    const review = await this.store.getOrThrow(TENANT_COLLECTION.hairReviews, id, NOT_FOUND);
    await this.store.doc(TENANT_COLLECTION.hairReviews, id).update({ hidden, updatedAt: new Date().toISOString(), updatedBy: this.store.userId() });
    await this.store.audit('hairReviews', 'update', id, { hidden: review['hidden'] }, { hidden });
    const { tokenHash: _hidden, ...rest } = { ...review, hidden } as HairDoc;
    return rest;
  }

  // ── public (inside the booking tenant context) ──

  async publicForm(id: string, token: string) {
    const review = await this.authorized(id, token);
    return publicView(review);
  }

  async submit(id: string, token: string, dto: SubmitReviewDto) {
    const ref = this.store.ref(TENANT_COLLECTION.hairReviews, id);
    const updated = await this.store.runTransaction(async (tx) => {
      const review = live(await tx.get(ref));
      if (!review || !sameHash(str(review['tokenHash']), hashToken(token))) throw hairNotFound(NOT_FOUND);
      if (review['status'] === 'submitted') throw hairPrecondition('Değerlendirmeniz zaten alındı, teşekkürler!');
      const patch = {
        status: 'submitted',
        rating: dto.rating,
        comment: dto.comment?.trim() || null,
        submittedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      tx.update(ref, patch);
      return { ...review, ...patch } as HairDoc;
    });
    return publicView(updated);
  }

  /** Published reviews of a branch for the booking page. */
  async published(branchId: string) {
    const reviews = (await this.store.rows(TENANT_COLLECTION.hairReviews, { field: 'branchId', op: '==', value: branchId }))
      .filter((r) => r['status'] === 'submitted' && r['hidden'] !== true);
    const recent = reviews
      .filter((r) => str(r['comment']))
      .sort((a, b) => str(b['submittedAt']).localeCompare(str(a['submittedAt'])))
      .slice(0, 10)
      .map((r) => ({
        rating: num(r['rating']),
        comment: str(r['comment']),
        name: publicName(str(r['customerName'])),
        staffName: str(r['staffName']) || undefined,
        date: str(r['submittedAt']).slice(0, 10),
      }));
    return { ...reviewSummary(reviews), recent };
  }

  private async authorized(id: string, token: string): Promise<HairDoc> {
    const review = await this.store.find(TENANT_COLLECTION.hairReviews, id);
    if (!review || !sameHash(str(review['tokenHash']), hashToken(token))) throw hairNotFound(NOT_FOUND);
    return review;
  }
}

function publicView(review: HairDoc) {
  return {
    id: review.id,
    status: str(review['status']),
    rating: review['rating'] ?? null,
    comment: review['comment'] ?? null,
    staffName: str(review['staffName']) || undefined,
    serviceNames: Array.isArray(review['serviceNames']) ? review['serviceNames'] : [],
    date: str(review['date']),
    customerName: publicName(str(review['customerName'])),
  };
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}
