import { Injectable } from '@nestjs/common';
import { graphBaseUrl, metaAppSecret } from './whatsapp.config';

const TIMEOUT_MS = 10_000;

/** Meta error codes worth retrying later: throughput, per-user pacing, rate limits. */
const RETRYABLE_CODES = new Set([4, 80007, 130429, 131056]);

/**
 * A failed Graph API call. Meta's errors always carry `error.code`; `error_data.details` explains
 * it. code 0 means the request never got an answer from Meta (timeout, network).
 */
export class WhatsappGraphError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly httpStatus: number,
    readonly details: string | null = null,
    readonly fbtraceId: string | null = null,
  ) {
    super(message);
    this.name = 'WhatsappGraphError';
  }

  /** The token is invalid or expired: the customer has to connect again. */
  get tokenInvalid(): boolean {
    return this.code === 190;
  }

  get retryable(): boolean {
    return this.code === 0 || this.httpStatus >= 500 || RETRYABLE_CODES.has(this.code);
  }
}

interface GraphErrorBody {
  error?: {
    message?: string;
    code?: number;
    error_data?: { details?: string };
    fbtrace_id?: string;
  };
}

export interface GraphRequest {
  method?: 'GET' | 'POST' | 'DELETE';
  /** Path after the version, e.g. `/123/messages`. */
  path: string;
  /** Bearer token; omitted for calls authenticated by query parameters (code exchange). */
  token?: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
}

export interface SentMessage {
  wamid: string;
  waId: string | null;
  /** Only for paced templates: accepted, held_for_quality_assessment or paused. */
  messageStatus: string | null;
}

export interface PhoneNumberInfo {
  id: string;
  display_phone_number?: string;
  verified_name?: string;
  name_status?: string;
  quality_rating?: string;
  status?: string;
  whatsapp_business_manager_messaging_limit?: string;
}

export interface TokenInfo {
  type: string | null;
  appId: string | null;
  isValid: boolean;
  /** ISO time, or null when the token does not expire (expires_at 0). */
  expiresAt: string | null;
  scopes: string[];
  /** target_ids of whatsapp_business_management: the WABAs the token reaches. */
  wabaIds: string[];
}

/** Thin Graph API client for WhatsApp. Every call has a timeout and throws WhatsappGraphError. */
@Injectable()
export class WhatsappGraphClient {
  async request<T>(input: GraphRequest): Promise<T> {
    const url = new URL(`${graphBaseUrl()}${input.path}`);
    for (const [key, value] of Object.entries(input.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = {};
    if (input.token) headers['Authorization'] = `Bearer ${input.token}`;
    if (input.body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await fetch(url, {
        method: input.method ?? 'GET',
        headers,
        body: input.body === undefined ? undefined : JSON.stringify(input.body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new WhatsappGraphError(0, `Meta isteği başarısız: ${(error as Error).message}`, 0);
    }
    const body = (await res.json().catch(() => ({}))) as T & GraphErrorBody;
    if (!res.ok || body.error) {
      const err = body.error ?? {};
      throw new WhatsappGraphError(
        Number(err.code ?? 0) || res.status,
        err.message ?? `Meta isteği başarısız (${res.status})`,
        res.status,
        err.error_data?.details ?? null,
        err.fbtrace_id ?? null,
      );
    }
    return body;
  }

  async sendMessage(phoneNumberId: string, token: string, payload: Record<string, unknown>): Promise<SentMessage> {
    const res = await this.request<{
      contacts?: { wa_id?: string }[];
      messages?: { id?: string; message_status?: string }[];
    }>({
      method: 'POST',
      path: `/${encodeURIComponent(phoneNumberId)}/messages`,
      token,
      body: { messaging_product: 'whatsapp', recipient_type: 'individual', ...payload },
    });
    const wamid = res.messages?.[0]?.id;
    if (!wamid) throw new WhatsappGraphError(0, 'Meta mesaj kimliği döndürmedi', 200);
    return { wamid, waId: res.contacts?.[0]?.wa_id ?? null, messageStatus: res.messages?.[0]?.message_status ?? null };
  }

  /** Marks an incoming message (and the earlier ones) as read. */
  async markRead(phoneNumberId: string, token: string, wamid: string): Promise<void> {
    await this.request({
      method: 'POST',
      path: `/${encodeURIComponent(phoneNumberId)}/messages`,
      token,
      body: { messaging_product: 'whatsapp', status: 'read', message_id: wamid },
    });
  }

  getPhoneNumber(phoneNumberId: string, token: string): Promise<PhoneNumberInfo> {
    return this.request<PhoneNumberInfo>({
      path: `/${encodeURIComponent(phoneNumberId)}`,
      token,
      query: {
        fields:
          'display_phone_number,verified_name,name_status,quality_rating,status,whatsapp_business_manager_messaging_limit',
      },
    });
  }

  /**
   * Account summary. primary_funding_id (payment method) is not asked for: Meta answers it only to
   * Solution Partners and fails the whole request with error 10 for a Tech Provider's app.
   */
  getAccount(
    wabaId: string,
    token: string,
  ): Promise<{ id: string; name?: string; account_review_status?: string; business_verification_status?: string }> {
    return this.request({
      path: `/${encodeURIComponent(wabaId)}`,
      token,
      query: { fields: 'id,name,account_review_status,business_verification_status' },
    });
  }

  /** Embedded Signup: exchanges the one-time code for the customer's business token. */
  async exchangeCode(code: string): Promise<string> {
    const appId = process.env.META_APP_ID;
    const secret = metaAppSecret();
    if (!appId || !secret) throw new WhatsappGraphError(0, 'META_APP_ID / META_APP_SECRET tanımlı değil', 0);
    const res = await this.request<{ access_token?: string }>({
      path: '/oauth/access_token',
      query: { client_id: appId, client_secret: secret, code },
    });
    if (!res.access_token) throw new WhatsappGraphError(0, 'Meta erişim anahtarı döndürmedi', 200);
    return res.access_token;
  }

  /** Subscribes our app to the account's webhooks; without it no event of the account reaches us. */
  async subscribeApp(wabaId: string, token: string): Promise<void> {
    await this.request({ method: 'POST', path: `/${encodeURIComponent(wabaId)}/subscribed_apps`, token });
  }

  /** Registers a number for Cloud API with a 6-digit two-step verification PIN. */
  async registerNumber(phoneNumberId: string, token: string, pin: string): Promise<void> {
    await this.request({
      method: 'POST',
      path: `/${encodeURIComponent(phoneNumberId)}/register`,
      token,
      body: { messaging_product: 'whatsapp', pin },
    });
  }

  async debugToken(token: string): Promise<TokenInfo> {
    const res = await this.request<{
      data?: {
        type?: string;
        app_id?: string;
        is_valid?: boolean;
        expires_at?: number;
        scopes?: string[];
        granular_scopes?: { scope?: string; target_ids?: string[] }[];
      };
    }>({ path: '/debug_token', token, query: { input_token: token } });
    const data = res.data ?? {};
    const management = data.granular_scopes?.find((s) => s.scope === 'whatsapp_business_management');
    return {
      type: data.type ?? null,
      appId: data.app_id ?? null,
      isValid: Boolean(data.is_valid),
      expiresAt: data.expires_at ? new Date(data.expires_at * 1000).toISOString() : null,
      scopes: data.scopes ?? [],
      wabaIds: management?.target_ids ?? [],
    };
  }
}
