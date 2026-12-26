import { timingSafeEqual } from 'node:crypto';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { PaytrCredentials, paytrSign } from './paytr.provider';

/**
 * PayTR "Link ile Ödeme" API (https://dev.paytr.com/link-api). A link is a hosted PayTR page that
 * the customer opens from SMS, e-mail or WhatsApp; PayTR posts only successful payments to the
 * link's `callback_link`, signed with `callback_id`.
 */
const LINK_API = 'https://www.paytr.com/odeme/api/link';

export type PaytrLinkType = 'product' | 'collection';
export type PaytrLinkCurrency = 'TL' | 'USD' | 'EUR' | 'GBP';

export interface PaytrLinkCreateInput {
  name: string;
  /** Amount in the smallest unit (kuruş / cent): PayTR's `price` is amount × 100. */
  amountMinor: number;
  currency: PaytrLinkCurrency;
  /** 1 = tek çekim, 2–12 = taksit. */
  maxInstallment: number;
  linkType: PaytrLinkType;
  lang: 'tr' | 'en';
  /** Required for `product` links (minimum quantity per purchase). */
  minCount?: number;
  /** Required for `collection` links: the payer's e-mail. */
  email?: string;
  /** Stock limit for `product` links; the link closes when sold out. */
  maxCount?: number | null;
  /** `YYYY-MM-DD HH:mm:ss` in Turkey time. */
  expiryDate?: string | null;
  callbackLink?: string | null;
  callbackId?: string | null;
}

export interface PaytrLinkCreated {
  paytrId: string;
  url: string;
  qrPngBase64: string | null;
}

interface PaytrLinkResponse {
  status?: string;
  id?: string | number;
  link?: string;
  base64_qr?: string;
  qr?: string;
  reason?: string;
  err_msg?: string;
}

/** `paytr_token` of link/create: HMAC(name + price + currency + max_installment + link_type + lang + required + salt). */
export function paytrLinkCreateToken(credentials: PaytrCredentials, input: PaytrLinkCreateInput): string {
  const required = input.linkType === 'product' ? String(input.minCount ?? 1) : String(input.email ?? '');
  return paytrSign(credentials.merchantKey,
    input.name + String(input.amountMinor) + input.currency + String(input.maxInstallment) + input.linkType + input.lang + required + credentials.merchantSalt);
}

/** Callback `hash`: base64(HMAC(callback_id + merchant_oid + merchant_salt + status + total_amount, merchant_key)). */
export function verifyPaytrLinkCallbackHash(credentials: PaytrCredentials, fields: {
  callbackId: string; merchantOid: string; status: string; totalAmount: string; hash: string;
}): boolean {
  if (!fields.hash) return false;
  const expected = Buffer.from(paytrSign(credentials.merchantKey,
    fields.callbackId + fields.merchantOid + credentials.merchantSalt + fields.status + fields.totalAmount));
  const received = Buffer.from(fields.hash);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

async function post(path: string, form: Record<string, string>): Promise<PaytrLinkResponse> {
  let response: Response;
  try {
    response = await fetch(`${LINK_API}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AppException(ErrorCode.FINANCE_INVALID, 'PayTR\'a ulaşılamadı');
  }
  if (!response.ok) throw new AppException(ErrorCode.FINANCE_INVALID, `PayTR HTTP ${response.status} döndü`);
  let body: PaytrLinkResponse;
  try { body = await response.json() as PaytrLinkResponse; }
  catch { throw new AppException(ErrorCode.FINANCE_INVALID, 'PayTR geçersiz yanıt döndü'); }
  if (body.status !== 'success') {
    const reason = body.reason ?? body.err_msg;
    throw new AppException(ErrorCode.FINANCE_INVALID, `PayTR işlemi reddetti${reason ? `: ${reason}` : ''}`);
  }
  return body;
}

export async function createPaytrLink(credentials: PaytrCredentials, input: PaytrLinkCreateInput): Promise<PaytrLinkCreated> {
  const form: Record<string, string> = {
    merchant_id: credentials.merchantId,
    name: input.name,
    price: String(input.amountMinor),
    currency: input.currency,
    max_installment: String(input.maxInstallment),
    link_type: input.linkType,
    lang: input.lang,
    get_qr: '1',
    debug_on: '1',
    paytr_token: paytrLinkCreateToken(credentials, input),
  };
  if (input.linkType === 'product') {
    form['min_count'] = String(input.minCount ?? 1);
    if (input.maxCount) form['max_count'] = String(input.maxCount);
  } else {
    form['email'] = String(input.email ?? '');
  }
  if (input.expiryDate) form['expiry_date'] = input.expiryDate;
  if (input.callbackLink && input.callbackId) {
    form['callback_link'] = input.callbackLink;
    form['callback_id'] = input.callbackId;
  }
  const body = await post('create', form);
  if (body.id === undefined || !body.link) throw new AppException(ErrorCode.FINANCE_INVALID, 'PayTR link bilgisi dönmedi');
  const qr = body.base64_qr ?? body.qr ?? null;
  return { paytrId: String(body.id), url: body.link, qrPngBase64: qr && qr.length < 200_000 ? qr : null };
}

export async function deletePaytrLink(credentials: PaytrCredentials, paytrId: string): Promise<void> {
  await post('delete', {
    merchant_id: credentials.merchantId, id: paytrId, debug_on: '1',
    paytr_token: paytrSign(credentials.merchantKey, paytrId + credentials.merchantId + credentials.merchantSalt),
  });
}

export async function sendPaytrLinkSms(credentials: PaytrCredentials, paytrId: string, cellPhone: string): Promise<void> {
  await post('send-sms', {
    merchant_id: credentials.merchantId, id: paytrId, cell_phone: cellPhone, debug_on: '1',
    paytr_token: paytrSign(credentials.merchantKey, paytrId + credentials.merchantId + cellPhone + credentials.merchantSalt),
  });
}

export async function sendPaytrLinkEmail(credentials: PaytrCredentials, paytrId: string, email: string): Promise<void> {
  await post('send-email', {
    merchant_id: credentials.merchantId, id: paytrId, email, debug_on: '1',
    paytr_token: paytrSign(credentials.merchantKey, paytrId + credentials.merchantId + email + credentials.merchantSalt),
  });
}

/** PayTR wants `05XXXXXXXXX`; accepts +90 / 90 / 5XX forms and spaces from the panel. */
export function normalizeTrCellPhone(value: string): string | null {
  let digits = value.replace(/\D/g, '');
  if (digits.startsWith('90') && digits.length === 12) digits = digits.slice(2);
  if (digits.length === 10 && digits.startsWith('5')) digits = `0${digits}`;
  return /^05\d{9}$/.test(digits) ? digits : null;
}
