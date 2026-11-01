import { Injectable, Logger } from '@nestjs/common';
import { maskPhone } from '../../shared/hair-phone';
import { HairStore } from '../../shared/hair-store';
import { SmsProvider, smsProviderFromEnv } from './sms-provider';

/** Marks SMS send-log rows in `hairNotifications` (kept out of the staff notification centre). */
export const SMS_LOG_KIND = 'smsLog';

export interface SmsMessage {
  /** E.164 phone. */
  to: string;
  text: string;
  /** `bookingOtp`, `appointmentConfirmation`, `appointmentReminder`, `appointmentCancellation`, … */
  type: string;
  customerId?: string | null;
  branchId?: string | null;
  appointmentId?: string | null;
  /** Keep the text out of the log (one-time codes). */
  redact?: boolean;
}

/**
 * Sends SMS for the current tenant through the configured gateway (env: SMS_PROVIDER / NETGSM_*)
 * and records every attempt in `hairNotifications` (`kind: smsLog`, status sent|failed).
 */
@Injectable()
export class HairSmsService {
  private readonly logger = new Logger(HairSmsService.name);
  private provider: SmsProvider = smsProviderFromEnv();

  constructor(private readonly store: HairStore) {}

  /** Tests and alternative gateways. */
  useProvider(provider: SmsProvider): void {
    this.provider = provider;
  }

  isConfigured(): boolean {
    return this.provider.isConfigured();
  }

  status() {
    return { configured: this.provider.isConfigured(), provider: this.provider.name };
  }

  /**
   * Campaign (ticari ileti) to many customers: one gateway request per 500 numbers, marked
   * commercial so the gateway filters by İYS. Every recipient gets a log row (type `campaign`).
   */
  async sendCampaign(input: { campaignId: string; text: string; recipients: { to: string; customerId: string }[] }) {
    let sent = 0;
    let failed = 0;
    const errors: string[] = [];
    for (let start = 0; start < input.recipients.length; start += 500) {
      const chunk = input.recipients.slice(start, start + 500);
      const result = this.provider.sendBulk
        ? await this.provider.sendBulk(chunk.map((r) => r.to), input.text, { commercial: true })
        : { ok: false, error: 'SMS sağlayıcısı toplu gönderimi desteklemiyor.' };
      if (result.ok) sent += chunk.length;
      else {
        failed += chunk.length;
        if (result.error) errors.push(result.error);
        this.logger.warn(`Campaign ${input.campaignId} chunk failed: ${result.error}`);
      }
      const now = new Date().toISOString();
      try {
        const batch = this.store.db.batch();
        for (const recipient of chunk) {
          const ref = this.store.newRef(TENANT_COLLECTION.hairNotifications);
          batch.set(ref, this.store.stamp(ref, {
            kind: SMS_LOG_KIND,
            recipientId: null,
            channel: 'sms',
            type: 'campaign',
            campaignId: input.campaignId,
            customerId: recipient.customerId,
            branchId: null,
            appointmentId: null,
            to: recipient.to,
            toMasked: maskPhone(recipient.to),
            title: 'campaign',
            body: input.text,
            provider: this.provider.name,
            providerMessageId: result.providerMessageId ?? null,
            status: result.ok ? 'sent' : 'failed',
            error: result.error ?? null,
            sentAt: result.ok ? now : null,
            readAt: null,
          }));
        }
        await batch.commit();
      } catch (error) {
        this.logger.error(`Failed to log campaign ${input.campaignId}`, error as Error);
      }
    }
    return { sent, failed, error: errors[0] };
  }

  async send(message: SmsMessage): Promise<{ ok: boolean; logId: string; error?: string }> {
    const result = await this.provider.send(message.to, message.text);
    if (!result.ok) this.logger.warn(`SMS ${message.type} failed: ${result.error}`);
    const now = new Date().toISOString();
    let logId = '';
    try {
      logId = (
        await this.store.createNotification(null, {
          kind: SMS_LOG_KIND,
          recipientId: null,
          channel: 'sms',
          type: message.type,
          customerId: message.customerId ?? null,
          branchId: message.branchId ?? null,
          appointmentId: message.appointmentId ?? null,
          to: message.to,
          toMasked: maskPhone(message.to),
          title: message.type,
          body: message.redact ? '[gizlendi]' : message.text,
          provider: this.provider.name,
          providerMessageId: result.providerMessageId ?? null,
          status: result.ok ? 'sent' : 'failed',
          error: result.error ?? null,
          sentAt: result.ok ? now : null,
          readAt: null,
        })
      ).id;
    } catch (error) {
      this.logger.error(`Failed to log SMS ${message.type}`, error as Error);
    }
    return { ok: result.ok, logId, error: result.error };
  }
}
