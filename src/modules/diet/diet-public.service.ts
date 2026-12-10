import { createHash } from 'crypto';
import { Injectable } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { runInBackground } from '../../shared/http/background';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { PaymentsService } from '../payments/payments.service';
import { TenantService } from '../tenant/tenant.service';
import { PublicDietBookingDto, PublicDietOrderDto } from './diet-engage.dto';
import { DIET_PUBLIC_SITES, DietEngageService, isoToIstanbul, randomCode } from './diet-engage.service';
import { DietBooking, DietOrder, DietPost, DietSite, DietVoucher } from './diet-engage.types';
import { DIET_COLLECTIONS as C } from './diet.constants';
import { DIET_PUBLIC_DOMAINS, normalizeDomain } from './diet-domain.service';
import { DietNotifyService } from './diet-notify.service';
import { DietRepository } from './diet.repository';
import { DietConsultation } from './diet.types';

const PUBLIC_USER = 'public-site';
const MAX_DAYS_AHEAD = 60;
const MAX_BOOKINGS_PER_PHONE = 3;
const MAX_BOOKINGS_PER_IP_PER_DAY = 10;
const MAX_ORDERS_PER_IP_PER_DAY = 10;
const POST_LIMIT = 40;

function notFound(message = 'Sayfa bulunamadı.'): AppException {
  return new AppException(ErrorCode.DIET_RECORD_NOT_FOUND, message);
}

function invalid(message: string): AppException {
  return new AppException(ErrorCode.DIET_RECORD_INVALID, message);
}

function conflict(message: string): AppException {
  return new AppException(ErrorCode.DIET_PORTAL_CONFLICT, message);
}

function toMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}

function toTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function normalizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

/** Today in Turkey (UTC+3, no DST). */
function istanbulNow(): { date: string; minutes: number } {
  const { date, time } = isoToIstanbul(new Date().toISOString());
  return { date, minutes: toMinutes(time) };
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The clinic's public website (no auth). `:slug` resolves through the root `dietPublicSites`
 * index; every call then runs inside that tenant. Bookings and orders are requests the clinic
 * confirms in the panel; nothing here exposes client records.
 */
@Injectable()
export class DietPublicService {
  constructor(
    private readonly repo: DietRepository,
    private readonly engage: DietEngageService,
    private readonly tenantContext: TenantContext,
    private readonly tenants: TenantService,
    private readonly firebase: FirebaseService,
    private readonly notify: DietNotifyService,
    private readonly payments: PaymentsService,
  ) {
    // Card payments are confirmed by the payment provider: tell buyer and clinic afterwards.
    this.payments.onDietOrderPaid((tenantId, orderId) =>
      this.tenantContext.run({ tenantId, userId: 'system:payments', role: 'owner', modules: ['diet'], email: '' }, async () => {
        const order = await this.repo.find<DietOrder>(C.orders, orderId);
        if (!order) return;
        const site = await this.engage.site();
        await Promise.all([this.notify.orderPaid(site, order), this.notify.cardPaymentReceived(site, order)]);
      }),
    );
  }

  site(slug: string) {
    return this.withSite(slug, async (site) => {
      const cardPayments = site.salesEnabled && (await this.payments.tenantCardPaymentsEnabled());
      const posts = (await this.repo.all<DietPost>(C.posts))
        .filter((p) => p.published)
        .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
        .slice(0, POST_LIMIT)
        .map((p) => ({ ...this.publicPost(p), body: undefined }));
      return {
        slug: site.slug,
        title: site.title,
        tagline: site.tagline,
        about: site.about,
        dietitianName: site.dietitianName,
        credentials: site.credentials,
        phone: site.phone,
        whatsapp: site.whatsapp,
        email: site.email,
        address: site.address,
        city: site.city,
        mapsUrl: site.mapsUrl,
        instagram: site.instagram,
        googleReviewUrl: site.googleReviewUrl,
        primaryColor: site.primaryColor,
        bookingEnabled: site.bookingEnabled,
        workDays: site.workDays,
        workStart: site.workStart,
        workEnd: site.workEnd,
        slotMinutes: site.slotMinutes,
        channels: site.channels,
        maxDaysAhead: MAX_DAYS_AHEAD,
        salesEnabled: site.salesEnabled && (!!site.iban || cardPayments),
        bankTransfer: site.salesEnabled && !!site.iban,
        cardPayments,
        services: site.services,
        posts,
      };
    });
  }

  post(slug: string, id: string) {
    return this.withSite(slug, async () => {
      const post = await this.repo.find<DietPost>(C.posts, id);
      if (!post || !post.published) throw notFound('Yazı bulunamadı.');
      return this.publicPost(post);
    });
  }

  slots(slug: string, date: string) {
    return this.withSite(slug, async (site) => {
      this.assertBookable(site, date);
      return this.freeSlots(site, date);
    });
  }

  book(slug: string, dto: PublicDietBookingDto, clientIp: string) {
    return this.withSite(slug, async (site) => {
      this.assertBookable(site, dto.date);
      if (!site.channels.includes(dto.channel)) throw invalid('Bu görüşme türü seçilemiyor.');
      const free = await this.freeSlots(site, dto.date);
      if (!free.includes(dto.time)) throw conflict('Seçtiğiniz saat az önce doldu, lütfen başka bir saat seçin.');
      const phone = normalizePhone(dto.phone);
      if (phone.length < 10) throw invalid('Geçerli bir telefon numarası girin.');

      const today = istanbulNow().date;
      const bookings = await this.repo.all<DietBooking>(C.bookings);
      const openForPhone = bookings.filter(
        (b) => normalizePhone(b.phone) === phone && b.status === 'pending' && b.date >= today,
      );
      if (openForPhone.length >= MAX_BOOKINGS_PER_PHONE) {
        throw conflict('Bu telefon numarasıyla bekleyen randevu talepleriniz var. Klinik sizi arayacak.');
      }
      const ipHash = hash(`${clientIp}:${today}`);
      if (bookings.filter((b) => b.ipHash === ipHash).length >= MAX_BOOKINGS_PER_IP_PER_DAY) {
        throw conflict('Çok fazla talep gönderildi, lütfen daha sonra tekrar deneyin.');
      }
      const service = dto.serviceId ? site.services.find((s) => s.id === dto.serviceId) : undefined;
      const booking = await this.repo.create<DietBooking>(C.bookings, {
        name: dto.name.trim(),
        phone: dto.phone.trim(),
        email: dto.email?.trim().toLowerCase() ?? '',
        date: dto.date,
        time: dto.time,
        durationMin: service?.durationMin ?? site.slotMinutes,
        channel: dto.channel,
        serviceId: service?.id ?? null,
        serviceTitle: service?.title ?? '',
        note: dto.note?.trim() ?? '',
        status: 'pending',
        clientId: null,
        consultationId: null,
        ipHash,
      });
      void runInBackground(this.notify.bookingReceived(site, booking).catch(() => undefined));
      return {
        id: booking.id,
        date: booking.date,
        time: booking.time,
        status: booking.status,
        message: 'Randevu talebiniz alındı. Klinik onayladığında sizinle iletişime geçecek.',
      };
    });
  }

  order(slug: string, dto: PublicDietOrderDto, clientIp: string, origin?: string) {
    return this.withSite(slug, async (site) => {
      const card = dto.payWith === 'card';
      if (!site.salesEnabled) throw invalid('Bu klinik şu an online satış yapmıyor.');
      if (card ? !(await this.payments.tenantCardPaymentsEnabled()) : !site.iban) {
        throw invalid(card ? 'Bu klinik şu an kartla ödeme almıyor.' : 'Bu klinik şu an havale ile satış yapmıyor.');
      }
      const ipHash = hash(`${clientIp}:${istanbulNow().date}`);
      const orders = await this.repo.all<DietOrder>(C.orders);
      if (orders.filter((o) => o.ipHash === ipHash).length >= MAX_ORDERS_PER_IP_PER_DAY) {
        throw conflict('Çok fazla sipariş denemesi, lütfen daha sonra tekrar deneyin.');
      }
      let title: string;
      let amount: number;
      if (dto.kind === 'package') {
        const service = site.services.find((s) => s.id === dto.serviceId && s.sellOnline && s.priceTl);
        if (!service) throw invalid('Paket bulunamadı.');
        title = service.title;
        amount = service.priceTl!;
      } else {
        if (!dto.amountTl) throw invalid('Hediye çeki tutarını seçin.');
        title = `${dto.amountTl} ₺ hediye çeki`;
        amount = dto.amountTl;
      }
      const order = await this.repo.create<DietOrder>(C.orders, {
        code: randomCode('SIP'),
        kind: dto.kind,
        serviceId: dto.kind === 'package' ? (dto.serviceId ?? null) : null,
        title,
        amountTl: amount,
        buyerName: dto.buyerName.trim(),
        phone: dto.phone.trim(),
        email: dto.email?.trim().toLowerCase() ?? '',
        recipientName: dto.recipientName?.trim() ?? '',
        message: dto.message?.trim() ?? '',
        status: 'awaiting_payment',
        voucherCode: null,
        paidAt: null,
        ipHash,
      });
      if (card) {
        void runInBackground(this.notify.orderReceived(site, order).catch(() => undefined));
        // On the clinic's own domain the buyer comes back there, to the site's home page.
        const ownOrigin = site.customDomain ? `https://${site.customDomain}` : null;
        const onOwnDomain = !!ownOrigin && origin === ownOrigin;
        const session = await this.payments.createDietOrderCheckout({
          orderId: order.id,
          buyer: { name: order.buyerName, phone: order.phone, email: order.email },
          ip: clientIp,
          origin,
          trustedReturnOrigin: onOwnDomain ? ownOrigin! : undefined,
          returnPath: onOwnDomain ? '/' : `/k/${site.slug}`,
        });
        return {
          code: order.code,
          title: order.title,
          amountTl: order.amountTl,
          status: order.status,
          card: { sessionId: session.id, paymentPageUrl: session.paymentPageUrl },
          message: 'Güvenli ödeme sayfasına yönlendiriliyorsunuz.',
        };
      }
      void runInBackground(
        Promise.all([this.notify.orderReceived(site, order), this.notify.orderInstructions(site, order)]).catch(() => undefined),
      );
      return {
        code: order.code,
        title: order.title,
        amountTl: order.amountTl,
        status: order.status,
        payment: { iban: site.iban, bankName: site.bankName, accountHolder: site.accountHolder, reference: order.code },
        message: 'Siparişiniz alındı. Havale/EFT açıklamasına sipariş kodunu yazın; ödeme onaylanınca size bilgi verilecek.',
      };
    });
  }

  /** Result of a website card payment, for the page the visitor returns to. */
  payment(slug: string, sessionId: string) {
    return this.withSite(slug, async () => {
      const session = await this.payments.dietOrderSession(sessionId);
      const order = await this.repo.find<DietOrder>(C.orders, session.orderId);
      return {
        status: session.status,
        code: order?.code ?? null,
        title: order?.title ?? null,
        amountTl: order?.amountTl ?? session.amountKurus / 100,
        orderStatus: order?.status ?? null,
        voucherCode: order?.status === 'paid' ? (order.voucherCode ?? null) : null,
      };
    });
  }

  voucher(slug: string, code: string) {
    return this.withSite(slug, async () => {
      const voucher = (await this.repo.where<DietVoucher>(C.vouchers, 'code', code.trim().toUpperCase()))[0];
      if (!voucher) throw notFound('Hediye çeki bulunamadı.');
      return { code: voucher.code, amountTl: voucher.amountTl, title: voucher.title, status: voucher.status };
    });
  }

  private publicPost(post: DietPost) {
    const p = this.engage.presentPost(post);
    return {
      id: p.id,
      type: p.type,
      title: p.title,
      summary: p.summary,
      body: p.body,
      image: p.image,
      beforeImage: p.beforeImage,
      afterImage: p.afterImage,
      kcal: p.kcal,
      prepMinutes: p.prepMinutes,
      publishedAt: p.publishedAt,
    };
  }

  private assertBookable(site: DietSite, date: string) {
    if (!site.bookingEnabled) throw invalid('Bu klinik şu an online randevu almıyor.');
    const today = istanbulNow().date;
    if (date < today || date > addDays(today, MAX_DAYS_AHEAD)) throw invalid('Bu tarih için randevu alınamıyor.');
  }

  private async freeSlots(site: DietSite, date: string): Promise<string[]> {
    const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (!site.workDays.includes(weekday)) return [];
    const step = site.slotMinutes;
    const [consultations, bookings] = await Promise.all([
      this.repo.all<DietConsultation>(C.consultations),
      this.repo.where<DietBooking>(C.bookings, 'date', date),
    ]);
    const busy: Array<[number, number]> = [];
    for (const c of consultations) {
      if (c.status !== 'scheduled') continue;
      const local = isoToIstanbul(c.at);
      if (local.date !== date) continue;
      const start = toMinutes(local.time);
      busy.push([start, start + (c.durationMin || step)]);
    }
    for (const b of bookings) {
      if (b.status !== 'pending' && b.status !== 'confirmed') continue;
      const start = toMinutes(b.time);
      busy.push([start, start + (b.durationMin || step)]);
    }
    const now = istanbulNow();
    const out: string[] = [];
    for (let t = toMinutes(site.workStart); t + step <= toMinutes(site.workEnd); t += step) {
      if (date === now.date && t <= now.minutes + 60) continue;
      if (busy.some(([s, e]) => t < e && t + step > s)) continue;
      out.push(toTime(t));
    }
    return out;
  }

  /** The site slug behind a clinic's own domain (the web app on that domain renders it at `/`). */
  async domain(host: string): Promise<{ slug: string }> {
    let domain: string;
    try {
      domain = normalizeDomain(host);
    } catch {
      throw notFound();
    }
    if (!domain) throw notFound();
    const mapping = await this.firebase.db.collection(DIET_PUBLIC_DOMAINS).doc(domain).get();
    const tenantId = mapping.exists ? (mapping.data()?.['tenantId'] as string | undefined) : undefined;
    if (!tenantId) throw notFound();
    return this.tenantContext.run(
      { tenantId, userId: PUBLIC_USER, role: 'user', modules: ['diet'], email: '' },
      async () => {
        const tenant = await this.tenants.getById(tenantId).catch(() => null);
        if (!tenant || tenant.status === 'inactive' || !tenant.modules?.includes('diet')) throw notFound();
        const site = await this.engage.site();
        if (!site.enabled || !site.slug || site.customDomain !== domain) throw notFound();
        return { slug: site.slug };
      },
    );
  }

  private async withSite<T>(slug: string, fn: (site: DietSite) => Promise<T>): Promise<T> {
    const key = slug.trim().toLowerCase();
    if (!/^[a-z0-9-]{3,48}$/.test(key)) throw notFound();
    const mapping = await this.firebase.db.collection(DIET_PUBLIC_SITES).doc(key).get();
    const tenantId = mapping.exists ? (mapping.data()?.['tenantId'] as string | undefined) : undefined;
    if (!tenantId) throw notFound();
    return this.tenantContext.run(
      { tenantId, userId: PUBLIC_USER, role: 'user', modules: ['diet'], email: '' },
      async () => {
        const tenant = await this.tenants.getById(tenantId).catch(() => null);
        if (!tenant || tenant.status === 'inactive' || !tenant.modules?.includes('diet')) throw notFound();
        const site = await this.engage.site();
        if (!site.enabled || site.slug !== key) throw notFound();
        return fn(site);
      },
    );
  }
}
