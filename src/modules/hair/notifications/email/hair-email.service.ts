import { Injectable, Logger } from '@nestjs/common';
import { TENANT_COLLECTION } from '../../../../shared/firebase/firestore-path';
import { MailService } from '../../../../shared/mail/mail.service';
import { HairStore } from '../../shared/hair-store';
import { SMS_LOG_KIND } from '../sms/hair-sms.service';

export interface HairEmailMessage {
  to: string;
  fromName: string;
  subject: string;
  html: string;
  /** Shown in the message history instead of the HTML. */
  preview: string;
  type: string;
  customerId?: string | null;
  branchId?: string | null;
  appointmentId?: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validEmail(value: string): boolean {
  return EMAIL_RE.test(value);
}

/** Masks the local part: `ayse.k@example.com` → `ay***@example.com`. */
export function maskEmail(value: string): string {
  const [local, domain] = value.split('@');
  return `${(local ?? '').slice(0, 2)}***@${domain ?? ''}`;
}

/** Customer e-mails in the salon's name; every attempt is logged next to SMS (`channel: email`). */
@Injectable()
export class HairEmailService {
  private readonly logger = new Logger(HairEmailService.name);

  constructor(
    private readonly store: HairStore,
    private readonly mail: MailService,
  ) {}

  isConfigured(): boolean {
    return this.mail.isConfigured();
  }

  async send(message: HairEmailMessage): Promise<boolean> {
    const ok = await this.mail.sendTenantEmail(message);
    const ref = this.store.newRef(TENANT_COLLECTION.hairNotifications);
    const now = new Date().toISOString();
    try {
      await ref.set(
        this.store.stamp(ref, {
          kind: SMS_LOG_KIND,
          recipientId: null,
          channel: 'email',
          type: message.type,
          customerId: message.customerId ?? null,
          branchId: message.branchId ?? null,
          appointmentId: message.appointmentId ?? null,
          to: message.to,
          toMasked: maskEmail(message.to),
          title: message.subject,
          body: message.preview,
          provider: 'email',
          providerMessageId: null,
          status: ok ? 'sent' : 'failed',
          error: ok ? null : 'E-posta gönderilemedi.',
          sentAt: ok ? now : null,
          readAt: null,
        }),
      );
    } catch (error) {
      this.logger.error(`Failed to log e-mail ${message.type}`, error as Error);
    }
    return ok;
  }
}
