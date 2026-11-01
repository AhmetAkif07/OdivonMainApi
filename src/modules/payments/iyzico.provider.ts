import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { CheckoutInput, CheckoutResult, IyzicoCredentials, PaymentProvider, PaymentSource, VerifiedPayment } from './payment-provider';

const BASKET_NAMES: Record<PaymentSource, string> = {
  saas_subscription: 'Odivon SaaS abonelik',
  vet_sale: 'Odivon Vet tahsilat',
  gym_receivable: 'Spor salonu taksit ödemesi',
  gym_member_package: 'Spor salonu üyelik paketi',
  gym_wallet_topup: 'Spor salonu cüzdan yüklemesi',
  rentacar_reservation: 'Araç kiralama rezervasyonu',
  diet_order: 'Beslenme danışmanlığı paketi / hediye çeki',
  hair_booking_deposit: 'Kuaför randevu kaporası',
};

const SANDBOX_URL = 'https://sandbox-api.iyzipay.com';
const LIVE_URL = 'https://api.iyzipay.com';
/** Hosts iyzico serves its checkout form from (sandbox and live). */
const PAGE_HOSTS = ['sandbox-api.iyzipay.com', 'sandbox-cpp.iyzipay.com', 'api.iyzipay.com', 'cpp.iyzipay.com'];
const INITIALIZE = '/payment/iyzipos/checkoutform/initialize/auth/ecom';
const RETRIEVE = '/payment/iyzipos/checkoutform/auth/ecom/detail';
const BIN_CHECK = '/payment/bin/check';

interface IyzicoResponse {
  status?: string;
  errorMessage?: string;
  conversationId?: string;
  token?: string;
  signature?: string;
  paymentPageUrl?: string;
  paymentStatus?: string;
  paymentId?: string;
  currency?: string;
  basketId?: string;
  paidPrice?: number | string;
  price?: number | string;
  fraudStatus?: number;
}

export function iyzicoAuthorization(apiKey: string, secretKey: string, nonce: string, path: string, body: string): string {
  const signature = createHmac('sha256', secretKey).update(nonce + path + body).digest('hex');
  return `IYZWSv2 ${Buffer.from(`apiKey:${apiKey}&randomKey:${nonce}&signature:${signature}`).toString('base64')}`;
}

export function verifyIyzicoSignature(secretKey: string, fields: Array<string | number | undefined>, signature: string | undefined): boolean {
  if (!signature || !/^[a-f0-9]{64}$/i.test(signature) || fields.some((value) => value === undefined)) return false;
  const normalized = fields.map((value, index) =>
    fields.length === 8 && (index === 5 || index === 6) ? String(Number(value)) : String(value));
  const expected = createHmac('sha256', secretKey).update(normalized.join(':')).digest();
  return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
}

@Injectable()
export class IyzicoProvider implements PaymentProvider {
  readonly id = 'iyzico' as const;

  /**
   * Platform keys (SaaS subscription payments only) come from Worker secrets: IYZICO_API_KEY /
   * IYZICO_SECRET_KEY (or the older IYZICO_SANDBOX_* names); IYZICO_BASE_URL=https://api.iyzipay.com
   * selects live. Gym member payments pass the gym's own keys instead.
   */
  private platformCredentials(): IyzicoCredentials {
    const apiKey = process.env.IYZICO_API_KEY ?? process.env.IYZICO_SANDBOX_API_KEY;
    const secretKey = process.env.IYZICO_SECRET_KEY ?? process.env.IYZICO_SANDBOX_SECRET_KEY;
    if (!apiKey || !secretKey) {
      throw new AppException(ErrorCode.INVALID_STATUS, 'iyzico credentials are not configured');
    }
    return { apiKey, secretKey, mode: this.mode() };
  }

  mode(): 'sandbox' | 'live' {
    return process.env.IYZICO_BASE_URL === LIVE_URL ? 'live' : 'sandbox';
  }

  configured(): boolean {
    return Boolean((process.env.IYZICO_API_KEY ?? process.env.IYZICO_SANDBOX_API_KEY) && (process.env.IYZICO_SECRET_KEY ?? process.env.IYZICO_SANDBOX_SECRET_KEY));
  }

  /**
   * Checks keys with a harmless authenticated call (card BIN lookup): no payment, no charge.
   * Returns iyzico's error message when the keys are rejected.
   */
  async testCredentials(credentials: IyzicoCredentials): Promise<{ ok: boolean; message: string | null }> {
    const response = await this.post(BIN_CHECK, { locale: 'tr', conversationId: randomUUID(), binNumber: '554960' }, credentials);
    return response.status === 'success' ? { ok: true, message: null } : { ok: false, message: response.errorMessage ?? 'iyzico anahtarları reddetti' };
  }

  async createCheckout(input: CheckoutInput, credentials = this.platformCredentials()): Promise<CheckoutResult> {
    const price = (input.amountKurus / 100).toFixed(2);
    const body = {
      locale: 'tr', conversationId: input.id, price, paidPrice: price, currency: 'TRY',
      basketId: input.id, paymentGroup: 'PRODUCT', callbackUrl: input.callbackUrl,
      buyer: {
        id: input.buyer.id, name: input.buyer.name, surname: input.buyer.surname,
        identityNumber: input.buyer.identityNumber, email: input.buyer.email,
        gsmNumber: input.buyer.gsmNumber, registrationAddress: input.buyer.address,
        city: input.buyer.city, country: input.buyer.country, ip: input.buyer.ip,
      },
      billingAddress: {
        contactName: `${input.buyer.name} ${input.buyer.surname}`, address: input.buyer.address,
        city: input.buyer.city, country: input.buyer.country,
      },
      basketItems: [{ id: input.id, name: BASKET_NAMES[input.source],
        category1: 'Service', itemType: 'VIRTUAL', price }],
    };
    const response = await this.post(INITIALIZE, body, credentials);
    const { secretKey } = credentials;
    if (response.status !== 'success' || !response.token || !response.paymentPageUrl ||
      response.conversationId !== input.id ||
      !verifyIyzicoSignature(secretKey, [response.conversationId, response.token], response.signature)) {
      throw new AppException(ErrorCode.FINANCE_INVALID, 'iyzico checkout could not be initialized or verified');
    }
    let page: URL;
    try { page = new URL(response.paymentPageUrl); }
    catch { throw new AppException(ErrorCode.FINANCE_INVALID, 'iyzico returned an invalid checkout URL'); }
    if (page.protocol !== 'https:' || !PAGE_HOSTS.includes(page.hostname)) {
      throw new AppException(ErrorCode.FINANCE_INVALID, 'iyzico returned an invalid checkout URL');
    }
    return { token: response.token, paymentPageUrl: page.toString() };
  }

  async verifyCheckout(token: string, input: Pick<CheckoutInput, 'id' | 'amountKurus'>, credentials = this.platformCredentials()): Promise<VerifiedPayment> {
    const response = await this.post(RETRIEVE, { locale: 'tr', conversationId: input.id, token }, credentials);
    const { secretKey } = credentials;
    if (response.status !== 'success' || response.conversationId !== input.id || response.token !== token ||
      response.basketId !== input.id || response.currency !== 'TRY' ||
      Math.round(Number(response.paidPrice) * 100) !== input.amountKurus ||
      Math.round(Number(response.price) * 100) !== input.amountKurus ||
      !verifyIyzicoSignature(secretKey, [response.paymentStatus, response.paymentId, response.currency,
        response.basketId, response.conversationId, response.paidPrice, response.price, response.token], response.signature)) {
      throw new AppException(ErrorCode.FINANCE_INVALID, 'iyzico payment result could not be verified');
    }
    return {
      status: response.paymentStatus === 'SUCCESS'
        ? (response.fraudStatus === 1 ? 'succeeded' : 'pending')
        : 'failed',
      providerPaymentId: response.paymentId ?? null,
    };
  }

  private async post(path: string, payload: object, credentials: IyzicoCredentials): Promise<IyzicoResponse> {
    const { apiKey, secretKey } = credentials;
    const body = JSON.stringify(payload);
    const nonce = randomUUID();
    let response: Response;
    try {
      response = await fetch(`${credentials.mode === 'live' ? LIVE_URL : SANDBOX_URL}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: iyzicoAuthorization(apiKey, secretKey, nonce, path, body),
          'x-iyzi-rnd': nonce,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new AppException(ErrorCode.FINANCE_INVALID, 'iyzico is unavailable');
    }
    if (!response.ok) throw new AppException(ErrorCode.FINANCE_INVALID, `iyzico returned HTTP ${response.status}`);
    try { return await response.json() as IyzicoResponse; }
    catch { throw new AppException(ErrorCode.FINANCE_INVALID, 'iyzico returned an invalid response'); }
  }
}
