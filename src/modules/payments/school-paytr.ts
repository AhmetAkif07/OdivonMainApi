import { timingSafeEqual } from 'node:crypto';
import { Body, Controller, Headers, HttpCode, Injectable, Logger, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { PaytrProvider, paytrSign } from './paytr.provider';

/**
 * OdivonSchool (school.odivon.com, its own Firebase project) takes its PayTR payments through
 * the platform PayTR store here, so the merchant keys and the TEST / CANLI mode live only in MainApi.
 *
 * 1. The School Worker prices the order and writes its own payment record, then calls
 *    POST /api/v1/school-payments/paytr-token with the shared key. MainApi signs the iFrame
 *    token request with the platform keys and returns the token.
 * 2. PayTR posts the result to the one Bildirim URL (/api/v1/payments/callback/paytr). Orders whose
 *    merchant_oid has the School format (OS<ms><6 chars>) are hash-checked there and forwarded
 *    to <SCHOOL_APP_URL>/api/paytrResult with the same key. School answers "OK" once it applied
 *    the result (idempotent); anything else fails the notification so PayTR retries.
 *
 * Secret: SCHOOL_PAYMENT_KEY (same value as the School Worker's MAINAPI_SCHOOL_KEY, 32+ chars).
 * Vars:   SCHOOL_APP_URL (default https://school.odivon.com), SCHOOL_PAYTR_MODE (sandbox | live,
 *         default PAYTR_MODE).
 */

export const SCHOOL_KEY_HEADER = 'x-odivon-school-key';
const SCHOOL_OID = /^OS\d{10,16}[A-Z0-9]{6}$/;
const GET_TOKEN_URL = 'https://www.paytr.com/odeme/api/get-token';

export function isSchoolMerchantOid(merchantOid: string): boolean {
  return SCHOOL_OID.test(merchantOid);
}

export function schoolAppUrl(): string {
  return (process.env.SCHOOL_APP_URL || 'https://school.odivon.com').replace(/\/+$/, '');
}

function schoolKey(): string {
  const key = process.env.SCHOOL_PAYMENT_KEY ?? '';
  if (key.length < 32) throw new AppException(ErrorCode.INVALID_STATUS, 'School payments are not configured');
  return key;
}

export function schoolKeyMatches(received: string | undefined): boolean {
  const expected = Buffer.from(schoolKey());
  const got = Buffer.from(String(received ?? ''));
  return expected.length === got.length && timingSafeEqual(expected, got);
}

export function schoolMode(paytr: PaytrProvider): 'sandbox' | 'live' {
  const value = process.env.SCHOOL_PAYTR_MODE;
  if (value === 'live' || value === 'sandbox') return value;
  return paytr.mode();
}

function field(body: Record<string, unknown>, name: string, max: number): string {
  const value = body[name];
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function invalid(message: string): never {
  throw new AppException(ErrorCode.VALIDATION_ERROR, message);
}

/** Forwards a hash-verified PayTR notification of a School order; throws unless School applied it. */
export async function forwardSchoolNotification(body: Record<string, string | undefined>): Promise<void> {
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(body)) {
    if (key !== 'hash' && value !== undefined && value !== null) form.set(key, String(value).slice(0, 500));
  }
  let response: Response;
  try {
    response = await fetch(`${schoolAppUrl()}/api/paytrResult`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', [SCHOOL_KEY_HEADER]: schoolKey() },
      body: form,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new AppException(ErrorCode.FINANCE_INVALID, 'OdivonSchool is unavailable');
  }
  const text = (await response.text().catch(() => '')).trim();
  if (!response.ok || text !== 'OK') {
    throw new AppException(ErrorCode.FINANCE_INVALID, `OdivonSchool did not accept the notification (HTTP ${response.status}: ${text.slice(0, 120)})`);
  }
}

@Injectable()
export class SchoolPaytrService {
  constructor(private readonly paytr: PaytrProvider) {}

  async createToken(body: Record<string, unknown>) {
    if (!this.paytr.configured()) throw new AppException(ErrorCode.INVALID_STATUS, 'PayTR credentials are not configured');
    const credentials = this.paytr.platformCredentials();

    const merchantOid = field(body, 'merchant_oid', 64);
    if (!isSchoolMerchantOid(merchantOid)) invalid('merchant_oid is not a School order');
    const email = field(body, 'email', 100);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) invalid('email is invalid');
    const paymentAmount = field(body, 'payment_amount', 12);
    const amount = Number(paymentAmount);
    if (!/^\d+$/.test(paymentAmount) || amount < 100 || amount > 10_000_000) invalid('payment_amount is invalid');
    const userBasket = field(body, 'user_basket', 2000);
    if (!userBasket) invalid('user_basket is required');
    const noInstallment = field(body, 'no_installment', 1) === '0' ? '0' : '1';
    const maxInstallment = String(Math.min(12, Math.max(0, Number.parseInt(field(body, 'max_installment', 2), 10) || 0)));
    const userIp = field(body, 'user_ip', 39) || '127.0.0.1';
    const userPhone = field(body, 'user_phone', 20).replace(/[^\d+]/g, '');
    if (userPhone.replace(/\D/g, '').length < 10) invalid('user_phone is invalid');
    const home = schoolAppUrl();
    const okUrl = field(body, 'merchant_ok_url', 300);
    const failUrl = field(body, 'merchant_fail_url', 300);
    if (!okUrl.startsWith(`${home}/`) || !failUrl.startsWith(`${home}/`)) invalid('Return URLs must be on the School site');

    const currency = 'TL';
    const mode = schoolMode(this.paytr);
    const testMode = mode === 'live' ? '0' : '1';
    const paytrToken = paytrSign(credentials.merchantKey,
      credentials.merchantId + userIp + merchantOid + email + paymentAmount + userBasket +
      noInstallment + maxInstallment + currency + testMode + credentials.merchantSalt);

    const form = new URLSearchParams({
      merchant_id: credentials.merchantId, user_ip: userIp, merchant_oid: merchantOid, email,
      payment_amount: paymentAmount, paytr_token: paytrToken, user_basket: userBasket, debug_on: '0',
      no_installment: noInstallment, max_installment: maxInstallment,
      user_name: field(body, 'user_name', 60) || email, user_address: field(body, 'user_address', 400) || 'Türkiye',
      user_phone: userPhone, merchant_ok_url: okUrl, merchant_fail_url: failUrl,
      timeout_limit: '30', currency, test_mode: testMode, lang: 'tr',
    });

    let response: Response;
    try {
      response = await fetch(GET_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new AppException(ErrorCode.FINANCE_INVALID, 'PayTR is unavailable');
    }
    const result = (await response.json().catch(() => ({}))) as { status?: string; token?: string; reason?: string };
    if (result.status !== 'success' || !result.token) {
      throw new AppException(ErrorCode.FINANCE_INVALID, `PayTR checkout could not be initialized${result.reason ? `: ${result.reason}` : ''}`);
    }
    return { token: result.token, testMode: testMode === '1' };
  }
}

@ApiTags('payments')
@Controller('school-payments')
export class SchoolPaymentsController {
  private readonly logger = new Logger(SchoolPaymentsController.name);

  constructor(private readonly school: SchoolPaytrService) {}

  @Post('paytr-token')
  @HttpCode(200)
  @ApiOperation({ summary: 'OdivonSchool server: PayTR iFrame token signed with the platform store (shared key)' })
  async token(@Headers(SCHOOL_KEY_HEADER) key: string | undefined, @Body() body: Record<string, unknown>) {
    if (!schoolKeyMatches(key)) throw new AppException(ErrorCode.AUTH_REQUIRED, 'School key is missing or wrong');
    try {
      return await this.school.createToken(body ?? {});
    } catch (error) {
      this.logger.warn(`School PayTR token failed: ${(error as Error).message}`);
      throw error;
    }
  }
}
