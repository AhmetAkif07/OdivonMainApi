import { getSmsAdapter, ISmsAdapter } from '../../gym/ops/sms/sms-adapters';
import { NetgsmSmsProvider, smsProviderFromEnv, SmsProvider } from '../../hair/notifications/sms/sms-provider';

/** Providers the panel offers (OdivonProBeauty `SmsProviderId`). */
export const BEAUTY_SMS_PROVIDER_IDS = ['netgsm', 'iletimerkezi', 'mutlucell', 'vatansms', 'twilio', 'odivon_cloud'] as const;
/** Odivon's own Netgsm account (Worker secrets NETGSM_*), no credentials from the salon. */
export const ODIVON_CLOUD = 'odivon_cloud';
const UNSUPPORTED = new Set(['vatansms']);

export interface GatewaySendResult {
  ok: boolean;
  providerMessageId?: string;
  error?: string;
}

export interface GatewayBalance {
  ok: boolean;
  balance?: number;
  message?: string;
}

/** One salon's SMS gateway, built from its `beautySmsProviders` row. */
export interface BeautySmsGateway {
  readonly providerId: string;
  readonly providerName: string;
  readonly senderTitle: string;
  /** Why it cannot send (missing credentials, unsupported provider); null when it can. */
  readonly problem: string | null;
  send(to: string, text: string): Promise<GatewaySendResult>;
  balance(): Promise<GatewayBalance>;
}

const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** Builds the gateway for a provider row; `platform` is injectable for tests. */
export function gatewayFor(
  row: Record<string, unknown>,
  platform: SmsProvider = smsProviderFromEnv(),
  adapterFactory: (provider: string, config: Record<string, unknown>) => ISmsAdapter = getSmsAdapter,
  options: { requireVerified?: boolean } = {},
): BeautySmsGateway {
  const providerId = str(row['providerId']) || str(row['id']);
  const providerName = str(row['providerName']) || str(row['name']) || providerId;
  const senderTitle = str(row['originator']);

  if (providerId === ODIVON_CLOUD) {
    return {
      providerId,
      providerName: providerName || 'Odivon SMS Bulutu',
      senderTitle: process.env['NETGSM_HEADER'] ?? '',
      problem: platform.isConfigured() ? null : 'Odivon SMS Bulutu henüz etkin değil. Kendi SMS sağlayıcınızı bağlayın.',
      async send(to, text) {
        const result = await platform.send(to, text);
        return { ok: result.ok, providerMessageId: result.providerMessageId, error: result.error };
      },
      async balance() {
        return platform.isConfigured()
          ? { ok: true, message: 'Odivon SMS Bulutu etkin.' }
          : { ok: false, message: 'Odivon SMS Bulutu henüz etkin değil.' };
      },
    };
  }

  const config = credentialsFor(providerId, row);
  const problem = UNSUPPORTED.has(providerId)
    ? `${providerName} için gerçek gönderim henüz desteklenmiyor. Netgsm, İleti Merkezi, Mutlucell veya Twilio kullanın.`
    : !BEAUTY_SMS_PROVIDER_IDS.includes(providerId as (typeof BEAUTY_SMS_PROVIDER_IDS)[number])
      ? 'Bilinmeyen SMS sağlayıcısı.'
      : (missingCredentials(providerId, config) ??
        (options.requireVerified && !str(row['credentialsVerifiedAt'])
          ? `${providerName} bağlantısı doğrulanmadı. SMS ayarlarında "Bağlantıyı Test Et" ile doğrulayın.`
          : null));
  const adapter = problem ? null : adapterFactory(providerId, config);
  // Netgsm: REST v2 with Turkish encoding for sending (the legacy GET adapter only checks balance).
  const netgsm =
    !problem && providerId === 'netgsm' && adapterFactory === getSmsAdapter
      ? new NetgsmSmsProvider({ usercode: String(config['usercode']), password: String(config['password']), header: String(config['header']) })
      : null;

  return {
    providerId,
    providerName,
    senderTitle,
    problem,
    async send(to, text) {
      if (!adapter) return { ok: false, error: problem ?? 'SMS sağlayıcısı yapılandırılmamış.' };
      if (netgsm) {
        const sent = await netgsm.send(to, text);
        return { ok: sent.ok, providerMessageId: sent.providerMessageId, error: sent.error };
      }
      const result = await adapter.send({ recipients: [to], message: text, header: senderTitle || undefined });
      return result.success && result.sentCount > 0
        ? { ok: true, providerMessageId: result.batchId }
        : { ok: false, error: result.message || 'SMS gönderilemedi.' };
    },
    async balance() {
      if (!adapter) return { ok: false, message: problem ?? 'SMS sağlayıcısı yapılandırılmamış.' };
      const result = await adapter.getBalance();
      return { ok: result.success, balance: result.success ? result.balance : undefined, message: result.message };
    },
  };
}

/** Maps the panel's generic credential fields onto what each adapter reads. */
function credentialsFor(providerId: string, row: Record<string, unknown>): Record<string, unknown> {
  const username = str(row['username']);
  const password = str(row['password']);
  const apiKey = str(row['apiKey']);
  const apiSecret = str(row['apiSecret']);
  const originator = str(row['originator']);
  switch (providerId) {
    case 'netgsm':
      return { usercode: username, password, header: originator };
    case 'iletimerkezi':
      return { apiKey: apiKey || username, apiHash: apiSecret || password, sender: originator };
    case 'mutlucell':
      return { username, password, originator };
    case 'twilio':
      return { accountSid: str(row['accountSid']) || username, authToken: str(row['authToken']) || password, fromNumber: originator };
    default:
      return {};
  }
}

function missingCredentials(providerId: string, config: Record<string, unknown>): string | null {
  const required: Record<string, string[]> = {
    netgsm: ['usercode', 'password', 'header'],
    iletimerkezi: ['apiKey', 'apiHash', 'sender'],
    mutlucell: ['username', 'password', 'originator'],
    twilio: ['accountSid', 'authToken', 'fromNumber'],
  };
  const missing = (required[providerId] ?? []).filter((key) => !config[key]);
  return missing.length ? 'SMS sağlayıcısının bilgileri eksik (kullanıcı, şifre/anahtar ve gönderici başlığı gerekli).' : null;
}
