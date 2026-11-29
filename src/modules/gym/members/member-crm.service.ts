import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { MailService } from '../../../shared/mail/mail.service';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { GymInfoService } from '../info/gym-info.service';
import { GymMailTemplateService } from '../mail-template/gym-mail-template.service';
import { GymStore } from '../shared/gym-store';
import { GymMember } from './member.entity';
import { MembersRepository } from './members.repository';
import {
  crmTimeline,
  generateTemporaryPassword,
  MemberCrmEntry,
  MemberMessageChannel,
  MemberMessageDoc,
  MemberMessageKind,
  ReminderLogDoc,
} from './member-crm.rules';

export type WelcomeTrigger = 'signup' | 'manual';

export interface WelcomeResult {
  status: 'sent' | 'failed' | 'skipped';
  /** Why it was not sent (no e-mail, mail provider down, auto welcome turned off). */
  reason: string | null;
  passwordReset: boolean;
  entry: MemberCrmEntry | null;
}

/**
 * Member CRM tab: what the gym sent to one member (welcome e-mails, reminders with their SMS
 * status, WhatsApp/phone contacts staff logged) and the "send the welcome e-mail again" action.
 */
@Injectable()
export class MemberCrmService {
  private readonly logger = new Logger(MemberCrmService.name);

  constructor(
    private readonly members: MembersRepository,
    private readonly store: GymStore,
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
    private readonly moduleRef: ModuleRef,
  ) {}

  async timeline(memberId: string): Promise<{ items: MemberCrmEntry[]; smsLive: boolean }> {
    await this.members.getByIdOrThrow(memberId);
    const [messages, reminders] = await Promise.all([
      this.store.listBy<MemberMessageDoc>(TENANT_COLLECTION.gymMemberMessages, 'memberId', memberId),
      this.store.listBy<ReminderLogDoc>(TENANT_COLLECTION.gymReminders, 'userId', memberId),
    ]);
    // SMS sending is still simulated on the server (GymOpsService.sendSms); the tab says so.
    return { items: crmTimeline(messages, reminders), smsLive: false };
  }

  /** Staff pressed "Tekrar gönder". `resetPassword` sets a new temporary password and mails it. */
  async resendWelcome(memberId: string, resetPassword: boolean): Promise<WelcomeResult> {
    const member = await this.members.getByIdOrThrow(memberId);
    if (!member.email) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Üyenin e-posta adresi yok.');
    }
    let password: string | undefined;
    if (resetPassword) {
      password = generateTemporaryPassword();
      await this.firebase.auth.updateUser(member.uid, { password });
    }
    return this.sendWelcome(member, { password, trigger: 'manual', passwordReset: resetPassword });
  }

  /**
   * Sends the welcome e-mail and records it. On sign-up an automatic welcome turned off in the
   * mail template is skipped (as before); a manual resend always goes out.
   */
  async sendWelcome(
    member: GymMember,
    options: { password?: string; trigger: WelcomeTrigger; passwordReset?: boolean },
  ): Promise<WelcomeResult> {
    const passwordReset = options.passwordReset === true;
    if (!member.email) {
      return { status: 'skipped', reason: 'no_email', passwordReset, entry: null };
    }
    const gymInfo = this.moduleRef.get(GymInfoService, { strict: false });
    const templates = this.moduleRef.get(GymMailTemplateService, { strict: false });
    const mail = this.moduleRef.get(MailService, { strict: false });

    const [info, template] = await Promise.all([
      gymInfo?.get().catch(() => null),
      templates?.getTemplate().catch(() => null),
    ]);
    if (options.trigger === 'signup' && template && !template.enabled) {
      return { status: 'skipped', reason: 'template_disabled', passwordReset, entry: null };
    }
    const tenantName = info?.businessName || 'Spor Salonu';
    let sent = false;
    let reason: string | null = null;
    try {
      sent = (await mail?.sendMemberWelcomeEmail({
        to: member.email,
        displayName: member.displayName || 'Değerli Üyemiz',
        tenantName,
        password: options.password,
        memberNumber: member.memberNumber || member.id,
        template,
      })) === true;
      if (!sent) reason = 'provider_failed';
    } catch (error) {
      reason = 'provider_failed';
      this.logger.error(`Hoş geldin e-postası gönderilemedi (${member.email}): ${(error as Error)?.message || error}`);
    }
    const subject = (template?.subject?.trim() || '{{tenantName}} Ailesine Hoş Geldiniz!').replace(
      /\{\{\s*tenantName\s*\}\}/gi,
      tenantName,
    );
    const entry = await this.record({
      memberId: member.uid,
      channel: 'email',
      kind: 'welcome',
      to: member.email,
      subject,
      status: sent ? 'sent' : 'failed',
      error: reason,
      trigger: options.trigger,
      passwordReset,
      withCredentials: Boolean(options.password) && template?.includeCredentials !== false,
    }).catch((error) => {
      this.logger.warn(`Hoş geldin e-postası kaydı yazılamadı (${member.uid}): ${(error as Error)?.message}`);
      return null;
    });
    return { status: sent ? 'sent' : 'failed', reason, passwordReset, entry };
  }

  /** Staff opened WhatsApp or called the member from the detail screen. */
  async logContact(memberId: string, channel: Extract<MemberMessageChannel, 'whatsapp' | 'phone'>, note?: string) {
    const member = await this.members.getByIdOrThrow(memberId);
    const entry = await this.record({
      memberId: member.uid,
      channel,
      kind: 'contact',
      to: member.phone ?? null,
      subject: null,
      body: note?.trim() || null,
      status: 'opened',
      error: null,
      trigger: 'manual',
    });
    return { entry };
  }

  private async record(fields: {
    memberId: string;
    channel: MemberMessageChannel;
    kind: MemberMessageKind;
    to: string | null;
    subject: string | null;
    body?: string | null;
    status: MemberMessageDoc['status'];
    error: string | null;
    trigger: WelcomeTrigger;
    passwordReset?: boolean;
    withCredentials?: boolean;
  }): Promise<MemberCrmEntry> {
    const actorEmail = this.tenantContext.tryGetStore()?.email || null;
    const doc = await this.store.create<MemberMessageDoc>(TENANT_COLLECTION.gymMemberMessages, {
      ...fields,
      actorEmail,
    });
    return crmTimeline([doc], [])[0];
  }
}
