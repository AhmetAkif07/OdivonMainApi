import { Injectable, Logger } from '@nestjs/common';

export type DrivingSchoolSmsProvider = 'none' | 'netgsm' | 'iletimerkezi';

export interface SendSmsInput {
  phone: string;
  message: string;
  provider?: DrivingSchoolSmsProvider;
  header?: string;
}

/**
 * Lightweight Turkish SMS provider adapter (NetGSM & İletiMerkezi) using standard fetch()
 * so it runs cleanly on both Node.js and Cloudflare Workers.
 */
@Injectable()
export class DrivingSchoolSmsService {
  private readonly logger = new Logger(DrivingSchoolSmsService.name);

  async send(input: SendSmsInput): Promise<{ sent: boolean; provider: string; reason?: string }> {
    const provider = input.provider && input.provider !== 'none'
      ? input.provider
      : process.env.NETGSM_USERCODE
        ? 'netgsm'
        : process.env.ILETIMERKEZI_KEY
          ? 'iletimerkezi'
          : 'none';

    const phone = normalizeSmsPhone(input.phone);
    if (!phone) return { sent: false, provider, reason: 'invalid_phone' };
    if (provider === 'none') return { sent: false, provider, reason: 'not_configured' };

    if (provider === 'netgsm') {
      const usercode = process.env.NETGSM_USERCODE?.trim();
      const password = process.env.NETGSM_PASSWORD?.trim();
      const msgheader = input.header?.trim() || process.env.NETGSM_MSGHEADER?.trim() || 'ODIVON';
      if (!usercode || !password) return { sent: false, provider, reason: 'missing_credentials' };
      try {
        const params = new URLSearchParams({
          usercode,
          password,
          gsmno: phone,
          message: input.message.slice(0, 612),
          msgheader,
          dil: 'TR',
        });
        const res = await fetch(`https://api.netgsm.com.tr/sms/send/get?${params.toString()}`, {
          method: 'GET',
          signal: AbortSignal.timeout(10_000),
        });
        const body = (await res.text()).trim();
        const ok = res.ok && (body.startsWith('00') || body.startsWith('01') || body.startsWith('02'));
        if (!ok) this.logger.warn(`NetGSM rejected SMS to ${phone}: ${body}`);
        return { sent: ok, provider, reason: ok ? undefined : body.slice(0, 60) };
      } catch (error) {
        this.logger.error(`NetGSM error: ${String(error)}`);
        return { sent: false, provider, reason: 'network_error' };
      }
    }

    // İletiMerkezi JSON API v1
    const key = process.env.ILETIMERKEZI_KEY?.trim();
    const hash = process.env.ILETIMERKEZI_HASH?.trim();
    const sender = input.header?.trim() || process.env.ILETIMERKEZI_SENDER?.trim() || 'ODIVON';
    if (!key || !hash) return { sent: false, provider, reason: 'missing_credentials' };
    try {
      const res = await fetch('https://api.iletimerkezi.com/v1/send-sms/json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          request: {
            authentication: { key, hash },
            order: {
              sender,
              iys: '1',
              iysList: 'BIREYSEL',
              message: {
                text: input.message.slice(0, 612),
                receipents: { number: [phone] },
              },
            },
          },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const ok = res.ok;
      return { sent: ok, provider, reason: ok ? undefined : `http_${res.status}` };
    } catch (error) {
      this.logger.error(`İletiMerkezi error: ${String(error)}`);
      return { sent: false, provider, reason: 'network_error' };
    }
  }
}

function normalizeSmsPhone(raw: string): string {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('90') && digits.length === 12) return digits;
  if (digits.startsWith('0') && digits.length === 11) return `9${digits}`;
  if (digits.length === 10) return `90${digits}`;
  return digits.length >= 10 ? digits : '';
}
