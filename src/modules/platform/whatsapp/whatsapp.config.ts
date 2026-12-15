/**
 * Settings of the one Meta app that serves every product (Worker secrets / .env):
 *  - META_APP_ID, META_APP_SECRET: the app (code exchange in Embedded Signup, webhook signatures).
 *    WHATSAPP_APP_SECRET is the older name of META_APP_SECRET and still read.
 *  - WHATSAPP_VERIFY_TOKEN: free text entered in App Dashboard > WhatsApp > Configuration.
 *  - WHATSAPP_ACCESS_TOKEN: system user token of Odivon's own portfolio ('platform' accounts).
 *  - WHATSAPP_TOKENS_ENC_KEY: 32 bytes, base64; encrypts customers' business tokens and PINs.
 *  - META_GRAPH_API_VERSION: e.g. v26.0; DEFAULT_GRAPH_VERSION when unset.
 */
export const DEFAULT_GRAPH_VERSION = 'v23.0';
const GRAPH_VERSION = /^v\d{2,3}\.\d$/;

export function graphVersion(): string {
  const value = process.env.META_GRAPH_API_VERSION?.trim();
  return value && GRAPH_VERSION.test(value) ? value : DEFAULT_GRAPH_VERSION;
}

export function graphBaseUrl(): string {
  return `https://graph.facebook.com/${graphVersion()}`;
}

export function metaAppSecret(): string | undefined {
  return process.env.META_APP_SECRET || process.env.WHATSAPP_APP_SECRET || undefined;
}

export function webhookVerifyToken(): string | undefined {
  return process.env.WHATSAPP_VERIFY_TOKEN || undefined;
}

export function platformAccessToken(): string | undefined {
  return process.env.WHATSAPP_ACCESS_TOKEN || undefined;
}

/** The webhook can check signatures and record events. */
export function webhookConfigured(): boolean {
  return Boolean(metaAppSecret() && webhookVerifyToken());
}
