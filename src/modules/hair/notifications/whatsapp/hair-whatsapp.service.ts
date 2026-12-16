import { Injectable, Logger } from '@nestjs/common';
import { TENANT_COLLECTION } from '../../../../shared/firebase/firestore-path';
import { maskPhone } from '../../shared/hair-phone';
import { HairStore } from '../../shared/hair-store';
import { SMS_LOG_KIND } from '../sms/hair-sms.service';
import { WhatsAppProvider, whatsAppProviderFromEnv } from './whatsapp-provider';

export interface WhatsAppMessage {
  /** E.164 phone. */
  to: string;
  template: string;
  params: string[];
  /** Shown in the send log, e.g. the rendered SMS text of the same message. */
  preview: string;
  type: string;
  customerId?: string | null;
  branchId?: string | null;
  appointmentId?: string | null;
}

/**
 * Sends WhatsApp template messages for the current tenant (env: WHATSAPP_*) and records every
 * attempt next to the SMS log (`hairNotifications`, `kind: smsLog`, `channel: whatsapp`).
 */
@Injectable()
export class HairWhatsAppService {
  private readonly logger = new Logger(HairWhatsAppService.name);
  private provider: WhatsAppProvider = whatsAppProviderFromEnv();

  constructor(private readonly store: HairStore) {}

  useProvider(provider: WhatsAppProvider): void {
    this.provider = provider;
  }

  isConfigured(): boolean {
    return this.provider.isConfigured();
  }

  status() {
    return { configured: this.provider.isConfigured(), provider: this.provider.name };
  }

  async send(message: WhatsAppMessage): Promise<{ ok: boolean; error?: string }> {
    const result = await this.provider.sendTemplate(message.to, message.template, message.params);
    return this.log(message, result);
  }

  /**
   * Free-text message (AI assistant answer, staff reply) inside the 24-hour customer service window,
   * from the salon's own number when `fromPhoneNumberId` is given. Logged like template messages.
   */
  async sendText(message: {
    to: string;
    text: string;
    type: string;
    fromPhoneNumberId?: string;
    customerId?: string | null;
    branchId?: string | null;
  }): Promise<{ ok: boolean; error?: string; providerMessageId?: string }> {
    const result = await this.provider.sendText(message.to, message.text, message.fromPhoneNumberId);
    const logged = await this.log({ ...message, template: '', params: [], preview: message.text }, result);
    return { ...logged, providerMessageId: result.providerMessageId };
  }

  private async log(
    message: WhatsAppMessage,
    result: { ok: boolean; error?: string; providerMessageId?: string },
  ): Promise<{ ok: boolean; error?: string }> {
    if (!result.ok) this.logger.warn(`WhatsApp ${message.type} failed: ${result.error}`);
    const ref = this.store.newRef(TENANT_COLLECTION.hairNotifications);
    const now = new Date().toISOString();
    try {
      await ref.set(
        this.store.stamp(ref, {
          kind: SMS_LOG_KIND,
          recipientId: null,
          channel: 'whatsapp',
          type: message.type,
          customerId: message.customerId ?? null,
          branchId: message.branchId ?? null,
          appointmentId: message.appointmentId ?? null,
          to: message.to,
          toMasked: maskPhone(message.to),
          title: message.type,
          body: message.preview,
          provider: this.provider.name,
          providerMessageId: result.providerMessageId ?? null,
          status: result.ok ? 'sent' : 'failed',
          error: result.error ?? null,
          sentAt: result.ok ? now : null,
          readAt: null,
        }),
      );
    } catch (error) {
      this.logger.error(`Failed to log WhatsApp ${message.type}`, error as Error);
    }
    return { ok: result.ok, error: result.error };
  }
}
