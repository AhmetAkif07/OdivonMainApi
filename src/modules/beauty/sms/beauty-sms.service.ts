import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { FieldValue } from 'firebase-admin/firestore';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { createBaseFields, isDeleted } from '../../../shared/firestore/base-document';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { maskPhone, normalizePhone } from '../../hair/shared/hair-phone';
import { BeautySmsGateway, gatewayFor, ODIVON_CLOUD } from './beauty-sms-gateway';
import { smsParts } from './beauty-sms-templates';

export const SMS_PROVIDERS_COLLECTION = 'beautySmsProviders';
export const SMS_TEMPLATES_COLLECTION = 'beautySmsTemplates';
export const SMS_LOGS_COLLECTION = 'beautySmsLogs';
/** `{YYYY-MM}` -> { cloudSent }: Odivon SMS Bulutu usage against the monthly quota. */
export const SMS_USAGE_COLLECTION = 'beautySmsUsage';

export interface BeautySmsMessage {
  phone: string;
  text: string;
  recipientName?: string;
  templateKey?: string;
  templateTitle?: string;
  branchId?: string | null;
  customerId?: string | null;
  appointmentId?: string | null;
  /** Who started it: a user id, or `system:beauty-reminders`. */
  createdBy?: string;
}

export interface BeautySmsResult {
  ok: boolean;
  logId: string;
  error?: string;
  log: Record<string, unknown>;
}

export type TemplateRow = Record<string, unknown> & { id: string };

/**
 * Real SMS for the beauty panel: picks the salon's default active provider row
 * (`beautySmsProviders`, edited on /sms-settings), sends through it and writes every attempt to
 * `beautySmsLogs` (status delivered|failed) in the shape the panel's log tab reads.
 * All methods work on the tenant of the current TenantContext.
 */
@Injectable()
export class BeautySmsService {
  private readonly logger = new Logger(BeautySmsService.name);
  /** Tests swap the gateway factory. */
  gatewayFactory: (row: Record<string, unknown>, requireVerified?: boolean) => BeautySmsGateway = (row, requireVerified = true) =>
    gatewayFor(row, undefined, undefined, { requireVerified });

  constructor(
    private readonly firebase: FirebaseService,
    private readonly context: TenantContext,
  ) {}

  private col(name: string) {
    return this.firebase.db.collection(tenantCollectionPath(this.context.getTenantId(), name));
  }

  async providerRows(): Promise<TemplateRow[]> {
    const snap = await this.col(SMS_PROVIDERS_COLLECTION).limit(50).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as TemplateRow).filter((row) => !isDeleted(row as { deletedAt?: string | null }));
  }

  async templateRows(): Promise<TemplateRow[]> {
    const snap = await this.col(SMS_TEMPLATES_COLLECTION).limit(100).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }) as TemplateRow).filter((row) => !isDeleted(row as { deletedAt?: string | null }));
  }

  /** The default active provider, else the first active one; null when the salon has none. */
  async gateway(providerId?: string): Promise<BeautySmsGateway | null> {
    const rows = await this.providerRows();
    const pick = providerId
      ? rows.find((row) => row['providerId'] === providerId || row.id === providerId)
      : (rows.find((row) => row['isDefault'] === true && row['isActive'] !== false) ??
        rows.find((row) => row['isActive'] === true));
    return pick ? this.gatewayFactory(pick) : null;
  }

  /** What the panel shows: can the salon send, through which provider, and why not. */
  async status() {
    const gateway = await this.gateway();
    return {
      configured: Boolean(gateway && !gateway.problem),
      providerId: gateway?.providerId ?? null,
      providerName: gateway?.providerName ?? null,
      problem: gateway ? gateway.problem : 'Varsayılan SMS sağlayıcısı seçilmemiş.',
    };
  }

  /** Checks the credentials by asking the provider for its balance and stores the result on the row. */
  async testProvider(providerId: string) {
    const rows = await this.providerRows();
    const row = rows.find((r) => r['providerId'] === providerId || r.id === providerId);
    if (!row) throw new BadRequestException('Önce sağlayıcı ayarlarını kaydedin.');
    const gateway = this.gatewayFactory(row, false);
    const result = gateway.problem ? { ok: false, message: gateway.problem } : await gateway.balance();
    const now = new Date().toISOString();
    const patch: Record<string, unknown> = {
      lastTestedAt: now,
      lastTestStatus: result.ok ? 'success' : 'failed',
      lastTestMessage: result.message ?? null,
      credentialsVerifiedAt: result.ok ? now : null,
      updatedAt: now,
    };
    if (result.ok && typeof result.balance === 'number' && Number.isFinite(result.balance)) patch['balance'] = result.balance;
    await this.col(SMS_PROVIDERS_COLLECTION).doc(row.id).update(patch);
    return { ok: result.ok, balance: patch['balance'] ?? null, message: result.message ?? null, testedAt: now };
  }

  /** Sends one SMS through the salon's provider (or `providerId`) and logs it. Never throws on gateway errors. */
  async send(message: BeautySmsMessage, providerId?: string): Promise<BeautySmsResult> {
    const phone = normalizePhone(message.phone);
    const text = message.text.trim();
    if (!phone) throw new BadRequestException('Geçerli bir telefon numarası girin.');
    if (!text) throw new BadRequestException('Mesaj boş olamaz.');
    const gateway = await this.gateway(providerId);
    let result: { ok: boolean; providerMessageId?: string; error?: string };
    if (!gateway) result = { ok: false, error: 'Varsayılan SMS sağlayıcısı seçilmemiş.' };
    else if (gateway.problem) result = { ok: false, error: gateway.problem };
    else if (gateway.providerId === ODIVON_CLOUD && (await this.cloudQuotaLeft()) <= 0) {
      result = { ok: false, error: 'Odivon SMS Bulutu aylık kotanız doldu. Kendi SMS sağlayıcınızı bağlayabilirsiniz.' };
    } else {
      try {
        result = await gateway.send(phone, text);
      } catch (error) {
        result = { ok: false, error: (error as Error).message || 'SMS gönderilemedi.' };
      }
      if (result.ok && gateway.providerId === ODIVON_CLOUD) {
        await this.col(SMS_USAGE_COLLECTION)
          .doc(new Date().toISOString().slice(0, 7))
          .set({ cloudSent: FieldValue.increment(smsParts(text)), updatedAt: new Date().toISOString() }, { merge: true })
          .catch((error: Error) => this.logger.error('Failed to count cloud SMS', error));
      }
    }
    if (!result.ok) this.logger.warn(`Beauty SMS ${message.templateKey ?? 'manual'} failed: ${result.error}`);
    return this.writeLog(phone, text, message, result, gateway ? gateway : null);
  }

  /** Logs a message that went out over another channel (WhatsApp template) in the same log tab. */
  async recordDelivered(message: BeautySmsMessage, channelName: string): Promise<void> {
    const phone = normalizePhone(message.phone) ?? message.phone;
    await this.writeLog(phone, message.text.trim(), message, { ok: true }, {
      providerId: channelName.toLowerCase(),
      providerName: channelName,
      senderTitle: '',
    });
  }

  private async writeLog(
    phone: string,
    text: string,
    message: BeautySmsMessage,
    result: { ok: boolean; providerMessageId?: string; error?: string },
    gateway: Pick<BeautySmsGateway, 'providerId' | 'providerName' | 'senderTitle'> | null,
  ): Promise<BeautySmsResult> {
    const ref = this.col(SMS_LOGS_COLLECTION).doc();
    const now = new Date().toISOString();
    const log: Record<string, unknown> = {
      ...createBaseFields(ref.id, message.createdBy ?? this.safeUserId()),
      recipientPhone: phone,
      recipientMasked: maskPhone(phone),
      recipientName: message.recipientName?.trim() || 'Alıcı',
      messageContent: text,
      providerId: gateway?.providerId ?? null,
      providerName: gateway?.providerName ?? 'SMS sağlayıcısı yok',
      providerMessageId: result.providerMessageId ?? null,
      senderTitle: gateway?.senderTitle ?? '',
      status: result.ok ? 'delivered' : 'failed',
      error: result.error ?? null,
      smsCount: smsParts(text),
      templateKey: message.templateKey ?? null,
      templateTitle: message.templateTitle ?? null,
      branchId: message.branchId ?? null,
      customerId: message.customerId ?? null,
      appointmentId: message.appointmentId ?? null,
      sentAt: now,
    };
    try {
      await ref.set(log);
    } catch (error) {
      this.logger.error('Failed to write beauty SMS log', error as Error);
    }
    return { ok: result.ok, logId: ref.id, error: result.error, log: { id: ref.id, ...log } };
  }

  /** Odivon SMS Bulutu messages left this month (env BEAUTY_CLOUD_SMS_MONTHLY_LIMIT, default 300). */
  async cloudQuotaLeft(now = new Date()): Promise<number> {
    const limit = Number(process.env['BEAUTY_CLOUD_SMS_MONTHLY_LIMIT'] ?? 300);
    const snap = await this.col(SMS_USAGE_COLLECTION).doc(now.toISOString().slice(0, 7)).get();
    return limit - Number(snap.data()?.['cloudSent'] ?? 0);
  }

  private safeUserId(): string {
    try {
      return this.context.getStore().userId || 'system';
    } catch {
      return 'system';
    }
  }
}
