import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { ROOT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { PaymentEventsService } from '../../payments/monitoring/payment-events.service';
import {
  PaytrLinkCurrency,
  PaytrLinkType,
  createPaytrLink,
  deletePaytrLink,
  normalizeTrCellPhone,
  sendPaytrLinkEmail,
  sendPaytrLinkSms,
  verifyPaytrLinkCallbackHash,
} from '../../payments/paytr-link.client';
import { PaytrProvider } from '../../payments/paytr.provider';
import { PlatformAuditService } from '../audit/platform-audit.service';
import { PlatformAdminUser } from '../platform-admin.guard';
import { CreatePaymentLinkDto, PaymentLinksQuery, SendPaymentLinkDto } from './dto';

export const PAYMENT_LINKS_COLLECTION = 'paymentLinks';
const MAX_STORED_PAYMENTS = 200;
const MAX_STORED_SENDS = 50;
const ISTANBUL_OFFSET_MS = 3 * 3600 * 1000;

export type PaymentLinkStatus = 'active' | 'paid' | 'cancelled';

export interface PaymentLinkPayment {
  merchantOid: string;
  totalAmountMinor: number;
  paymentAmountMinor: number;
  quantity: number;
  paymentType: string | null;
  currency: string | null;
  testMode: boolean;
  paidAt: string;
}

export interface PaymentLinkSend {
  channel: 'sms' | 'email';
  to: string;
  by: string;
  at: string;
}

export interface PaymentLinkDoc {
  id: string;
  paytrId: string;
  url: string;
  qrPngBase64: string | null;
  name: string;
  amountMinor: number;
  currency: PaytrLinkCurrency;
  linkType: PaytrLinkType;
  maxInstallment: number;
  lang: 'tr' | 'en';
  email: string | null;
  maxCount: number | null;
  expiresAt: string | null;
  tenantId: string | null;
  tenantName: string | null;
  customerName: string | null;
  customerPhone: string | null;
  note: string | null;
  status: PaymentLinkStatus;
  paidCount: number;
  paidQuantity: number;
  paidTotalMinor: number;
  lastPaidAt: string | null;
  payments: PaymentLinkPayment[];
  sends: PaymentLinkSend[];
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  cancelledAt: string | null;
  cancelledBy: string | null;
  cancelReason: string | null;
}

/** What the panel sees: `expired` is derived from `expiresAt` at read time. */
export type PaymentLinkView = Omit<PaymentLinkDoc, 'status'> & { status: PaymentLinkStatus | 'expired' };

/** `2026-12-31 23:59:00` in Turkey time (UTC+3, no DST), the format PayTR's `expiry_date` expects. */
export function paytrExpiryDate(iso: string): string {
  const shifted = new Date(new Date(iso).getTime() + ISTANBUL_OFFSET_MS).toISOString();
  return `${shifted.slice(0, 10)} ${shifted.slice(11, 19)}`;
}

export function effectiveStatus(link: Pick<PaymentLinkDoc, 'status' | 'expiresAt'>, now = Date.now()): PaymentLinkView['status'] {
  if (link.status === 'active' && link.expiresAt && Date.parse(link.expiresAt) <= now) return 'expired';
  return link.status;
}

function clampInt(value: string | undefined, fallback: number, min: number, max: number): number {
  const number = Math.floor(Number(value));
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

/**
 * Ödeme linki oluşturucu: the panel creates PayTR "Link ile Ödeme" links with the platform merchant
 * keys, sends them by SMS / e-mail through PayTR and sees each payment that PayTR reports to
 * `POST /api/v1/payments/callback/paytr-link`. Links live in the root `paymentLinks` collection.
 */
@Injectable()
export class PlatformPaymentLinksService {
  private readonly logger = new Logger(PlatformPaymentLinksService.name);
  private readonly paytr = new PaytrProvider();

  constructor(
    private readonly firebase: FirebaseService,
    private readonly events: PaymentEventsService,
    private readonly audit: PlatformAuditService,
  ) {}

  private links() {
    return this.firebase.db.collection(PAYMENT_LINKS_COLLECTION);
  }

  private callbackUrl(): string {
    return `${process.env.PAYMENT_PUBLIC_BASE_URL ?? 'https://mainapi.odivon.com'}/api/v1/payments/callback/paytr-link`;
  }

  private view(link: PaymentLinkDoc): PaymentLinkView {
    return { ...link, status: effectiveStatus(link) };
  }

  private async get(id: string): Promise<PaymentLinkDoc> {
    const snapshot = await this.links().doc(id).get();
    const link = snapshot.data() as PaymentLinkDoc | undefined;
    if (!link) throw new AppException(ErrorCode.INVALID_STATUS, 'Ödeme linki bulunamadı');
    return link;
  }

  config() {
    return {
      configured: this.paytr.configured(),
      callbackUrl: this.callbackUrl(),
      currencies: ['TL', 'USD', 'EUR', 'GBP'],
    };
  }

  async list(query: PaymentLinksQuery) {
    const limit = clampInt(query.limit, 200, 1, 500);
    const snapshot = await this.links().orderBy('createdAt', 'desc').limit(limit).get();
    const now = Date.now();
    const q = query.q?.trim().toLocaleLowerCase('tr');
    const items = snapshot.docs
      .map((doc) => doc.data() as PaymentLinkDoc)
      .map((link) => ({ ...link, status: effectiveStatus(link, now) }) as PaymentLinkView)
      .filter((link) => !query.status || query.status === 'all' || link.status === query.status)
      .filter((link) => !query.tenantId || link.tenantId === query.tenantId)
      .filter((link) => !q || [link.name, link.email, link.customerName, link.customerPhone, link.tenantName, link.paytrId, link.note]
        .some((value) => value?.toLocaleLowerCase('tr').includes(q)));
    const summary = { total: 0, active: 0, paid: 0, expired: 0, cancelled: 0, paidTotalMinorByCurrency: {} as Record<string, number> };
    for (const link of snapshot.docs.map((doc) => doc.data() as PaymentLinkDoc)) {
      summary.total += 1;
      summary[effectiveStatus(link, now)] += 1;
      if (link.paidTotalMinor) {
        summary.paidTotalMinorByCurrency[link.currency] = (summary.paidTotalMinorByCurrency[link.currency] ?? 0) + link.paidTotalMinor;
      }
    }
    // The QR image is only needed on the detail view.
    return { items: items.map(({ qrPngBase64: _qr, ...rest }) => ({ ...rest, qrPngBase64: null })), summary, config: this.config() };
  }

  async detail(id: string) {
    return this.view(await this.get(id));
  }

  async create(dto: CreatePaymentLinkDto, admin: PlatformAdminUser): Promise<PaymentLinkView> {
    const linkType = dto.linkType ?? 'collection';
    const email = dto.email?.trim() || null;
    if (linkType === 'collection' && !email) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Tahsilat linki için müşterinin e-posta adresi gerekli');
    }
    if (email && /[^\x20-\x7E]/.test(email)) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'E-posta adresinde Türkçe karakter olamaz');
    }
    if (dto.expiresAt && Date.parse(dto.expiresAt) <= Date.now() + 60_000) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Son geçerlilik tarihi ileri bir zaman olmalı');
    }
    const customerPhone = dto.customerPhone?.trim() ? normalizeTrCellPhone(dto.customerPhone) : null;
    if (dto.customerPhone?.trim() && !customerPhone) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Telefon 05XX XXX XX XX biçiminde olmalı');
    }
    const tenantName = dto.tenantId ? await this.tenantName(dto.tenantId) : null;
    const credentials = this.paytr.platformCredentials();
    const id = randomUUID().replace(/-/g, '');
    const amountMinor = Math.round(dto.amount * 100);
    const currency = dto.currency ?? 'TL';
    const maxInstallment = dto.maxInstallment ?? 1;
    const lang = dto.lang ?? 'tr';
    const name = dto.name.trim();
    const actor = admin.email || admin.uid;

    let created;
    try {
      created = await createPaytrLink(credentials, {
        name, amountMinor, currency, maxInstallment, linkType, lang,
        minCount: 1, email: email ?? undefined,
        maxCount: linkType === 'product' ? dto.maxCount ?? null : null,
        expiryDate: dto.expiresAt ? paytrExpiryDate(dto.expiresAt) : null,
        callbackLink: this.callbackUrl(), callbackId: id,
      });
    } catch (error) {
      await this.events.record({ type: 'checkout_failed', level: 'error', provider: 'paytr', source: 'payment_link',
        tenantId: dto.tenantId ?? null, amountKurus: amountMinor,
        message: `Ödeme linki oluşturulamadı: ${(error as Error).message}`, detail: { name, by: actor } });
      throw error;
    }

    const at = new Date().toISOString();
    const link: PaymentLinkDoc = {
      id, paytrId: created.paytrId, url: created.url, qrPngBase64: created.qrPngBase64,
      name, amountMinor, currency, linkType, maxInstallment, lang, email,
      maxCount: linkType === 'product' ? dto.maxCount ?? null : null,
      expiresAt: dto.expiresAt ? new Date(dto.expiresAt).toISOString() : null,
      tenantId: dto.tenantId ?? null, tenantName,
      customerName: dto.customerName?.trim() || null, customerPhone, note: dto.note?.trim() || null,
      status: 'active', paidCount: 0, paidQuantity: 0, paidTotalMinor: 0, lastPaidAt: null, payments: [], sends: [],
      createdAt: at, createdBy: actor, updatedAt: at, cancelledAt: null, cancelledBy: null, cancelReason: null,
    };
    await this.links().doc(id).set(link);
    await this.audit.record({
      adminUid: admin.uid, adminEmail: admin.email, action: 'PAYMENT_LINK_CREATED', targetType: 'payment', targetId: `link:${id}`,
      tenantId: link.tenantId ?? undefined, after: { paytrId: link.paytrId, name, amountMinor, currency, linkType, email },
    });
    await this.events.record({ type: 'link_created', provider: 'paytr', source: 'payment_link', orderId: id, tenantId: link.tenantId,
      amountKurus: amountMinor, message: `Ödeme linki oluşturuldu: ${name}`, detail: { paytrId: link.paytrId, url: link.url, currency, by: actor } });
    return this.view(link);
  }

  async send(id: string, dto: SendPaymentLinkDto, admin: PlatformAdminUser) {
    const link = await this.get(id);
    const status = effectiveStatus(link);
    if (status !== 'active') throw new AppException(ErrorCode.INVALID_STATUS, 'Yalnızca aktif linkler gönderilebilir');
    const credentials = this.paytr.platformCredentials();
    let to = dto.to.trim();
    if (dto.channel === 'sms') {
      const phone = normalizeTrCellPhone(to);
      if (!phone) throw new AppException(ErrorCode.VALIDATION_ERROR, 'Telefon 05XX XXX XX XX biçiminde olmalı');
      to = phone;
      await sendPaytrLinkSms(credentials, link.paytrId, to);
    } else {
      if (!/^[\x21-\x7E]+@[\x21-\x7E]+\.[A-Za-z]{2,}$/.test(to)) throw new AppException(ErrorCode.VALIDATION_ERROR, 'Geçerli bir e-posta girin');
      await sendPaytrLinkEmail(credentials, link.paytrId, to);
    }
    const actor = admin.email || admin.uid;
    const entry: PaymentLinkSend = { channel: dto.channel, to, by: actor, at: new Date().toISOString() };
    const sends = [entry, ...(link.sends ?? [])].slice(0, MAX_STORED_SENDS);
    await this.links().doc(id).update({ sends, updatedAt: entry.at });
    await this.events.record({ type: 'link_sent', provider: 'paytr', source: 'payment_link', orderId: id, tenantId: link.tenantId,
      amountKurus: link.amountMinor, message: `Ödeme linki ${dto.channel === 'sms' ? 'SMS' : 'e-posta'} ile gönderildi`,
      detail: { channel: dto.channel, by: actor } });
    return { sent: true, sends };
  }

  async cancel(id: string, reason: string | undefined, admin: PlatformAdminUser) {
    const link = await this.get(id);
    if (link.status !== 'active') throw new AppException(ErrorCode.INVALID_STATUS, 'Link zaten kapalı');
    const credentials = this.paytr.platformCredentials();
    try {
      await deletePaytrLink(credentials, link.paytrId);
    } catch (error) {
      // Already deleted / expired on PayTR's side: still close it here.
      if (!/deleted|silin|invalid id|geçersiz/i.test((error as Error).message)) throw error;
    }
    const actor = admin.email || admin.uid;
    const at = new Date().toISOString();
    await this.links().doc(id).update({ status: 'cancelled', cancelledAt: at, cancelledBy: actor, cancelReason: reason ?? null, updatedAt: at });
    await this.audit.record({
      adminUid: admin.uid, adminEmail: admin.email, action: 'PAYMENT_LINK_CANCELLED', targetType: 'payment', targetId: `link:${id}`,
      tenantId: link.tenantId ?? undefined, before: { status: link.status }, after: { status: 'cancelled' }, reason: reason ?? null,
    });
    await this.events.record({ type: 'link_deleted', level: 'warn', provider: 'paytr', source: 'payment_link', orderId: id,
      tenantId: link.tenantId, amountKurus: link.amountMinor, message: `Ödeme linki iptal edildi: ${link.name}`, detail: { by: actor, reason: reason ?? null } });
    return this.view({ ...link, status: 'cancelled', cancelledAt: at, cancelledBy: actor, cancelReason: reason ?? null, updatedAt: at });
  }

  /**
   * PayTR's link notification (successful payments only). The signed hash is the proof; repeated
   * notifications for the same `merchant_oid` are no-ops. Returns normally (→ "OK") once stored.
   */
  async handleCallback(body: Record<string, string | undefined>): Promise<{ applied: boolean }> {
    const callbackId = String(body['callback_id'] ?? '');
    const merchantOid = String(body['merchant_oid'] ?? '');
    const status = String(body['status'] ?? '');
    const totalAmount = String(body['total_amount'] ?? '');
    const credentials = this.paytr.platformCredentials();
    const detail = {
      callback_id: callbackId, merchant_oid: merchantOid, status, total_amount: totalAmount,
      payment_amount: body['payment_amount'], payment_type: body['payment_type'], currency: body['currency'], test_mode: body['test_mode'],
    };
    if (!verifyPaytrLinkCallbackHash(credentials, { callbackId, merchantOid, status, totalAmount, hash: String(body['hash'] ?? '') })) {
      await this.events.record({ type: 'notification_rejected', level: 'error', provider: 'paytr', source: 'payment_link',
        message: 'PayTR link bildirimi imza (hash) doğrulamasından geçmedi', detail });
      throw new AppException(ErrorCode.FINANCE_INVALID, 'PayTR link notification could not be verified');
    }
    if (status !== 'success') return { applied: false };
    const ref = /^[A-Za-z0-9]{1,64}$/.test(callbackId) ? this.links().doc(callbackId) : null;
    let outcome: { applied: boolean; link?: PaymentLinkDoc; payment?: PaymentLinkPayment } = { applied: false };
    if (ref) {
      await this.firebase.db.runTransaction(async (tx) => {
        outcome = { applied: false };
        const link = (await tx.get(ref)).data() as PaymentLinkDoc | undefined;
        if (!link) return;
        if ((link.payments ?? []).some((payment) => payment.merchantOid === merchantOid)) {
          outcome = { applied: false, link };
          return;
        }
        const paymentAmountMinor = Number(body['payment_amount'] ?? 0) || Number(totalAmount) || 0;
        const quantity = link.linkType === 'product' && link.amountMinor > 0 ? Math.max(1, Math.round(paymentAmountMinor / link.amountMinor)) : 1;
        const payment: PaymentLinkPayment = {
          merchantOid, totalAmountMinor: Number(totalAmount) || 0, paymentAmountMinor, quantity,
          paymentType: body['payment_type'] ?? null, currency: body['currency'] ?? null, testMode: body['test_mode'] === '1',
          paidAt: new Date().toISOString(),
        };
        const paidQuantity = (link.paidQuantity ?? 0) + quantity;
        const soldOut = link.linkType === 'collection' || (link.maxCount !== null && paidQuantity >= link.maxCount);
        const update = {
          payments: [payment, ...(link.payments ?? [])].slice(0, MAX_STORED_PAYMENTS),
          paidCount: (link.paidCount ?? 0) + 1,
          paidQuantity,
          paidTotalMinor: (link.paidTotalMinor ?? 0) + payment.totalAmountMinor,
          lastPaidAt: payment.paidAt,
          status: soldOut && link.status === 'active' ? 'paid' : link.status,
          updatedAt: payment.paidAt,
        };
        tx.update(ref, update);
        outcome = { applied: true, link, payment };
      });
    }
    const { link, payment } = outcome;
    if (!link) {
      // Genuine (signed) but not ours to apply: acknowledge so PayTR stops retrying, and leave a trace.
      this.logger.error(`PayTR link payment ${merchantOid} for unknown callback_id ${callbackId}`);
      await this.events.record({ type: 'notification_rejected', level: 'error', provider: 'paytr', source: 'payment_link',
        message: 'PayTR link ödemesi bilinmeyen bir linke ait (ödeme alındı, panelde eşleşmedi)', detail });
      return { applied: false };
    }
    if (outcome.applied && payment) {
      await this.events.record({ type: 'link_paid', provider: 'paytr', source: 'payment_link', orderId: link.id, tenantId: link.tenantId,
        mode: payment.testMode ? 'sandbox' : 'live', amountKurus: payment.totalAmountMinor,
        message: `Ödeme linki ile ödeme alındı: ${link.name}${payment.testMode ? ' (TEST)' : ''}`, detail });
    }
    return { applied: outcome.applied };
  }

  private async tenantName(tenantId: string): Promise<string> {
    const snapshot = await this.firebase.db.collection(ROOT_COLLECTION.tenants).doc(tenantId).get();
    if (!snapshot.exists) throw new AppException(ErrorCode.TENANT_NOT_FOUND, 'Tenant bulunamadı');
    return String(snapshot.data()?.['name'] ?? tenantId);
  }
}
