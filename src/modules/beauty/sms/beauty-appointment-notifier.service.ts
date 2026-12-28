import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { FieldValue } from 'firebase-admin/firestore';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { ROOT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { isDeleted } from '../../../shared/firestore/base-document';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { normalizePhone } from '../../hair/shared/hair-phone';
import { BeautyWhatsappService } from '../ai-assistant/beauty-whatsapp.service';
import { BeautySmsService, TemplateRow } from './beauty-sms.service';
import {
  CONFIRMATION_TEMPLATE_KEY,
  DEFAULT_TEMPLATE_TEXT,
  formatInZone,
  REMINDER_TEMPLATE_PREFIX,
  renderTemplate,
} from './beauty-sms-templates';

const SYSTEM_USER = 'system:beauty-reminders';
const REMINDABLE = ['pending', 'confirmed'];
const HOUR = 3_600_000;
/** Online bookings store `…+03:00`, the panel stores `…Z`: widen the string range, filter on real time. */
const RANGE_SLACK = 4 * HOUR;

type Doc = Record<string, unknown> & { id: string };

export interface ReminderRunResult {
  tenants: number;
  sent: number;
  failed: number;
  skipped: number;
}

interface ReminderTemplate {
  key: string;
  title: string;
  text: string;
  hours: number;
  channel: 'sms' | 'whatsapp';
  whatsappTemplate: string;
  whatsappLanguage: string;
}

const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/**
 * Appointment messages from the salon's templates on /sms-settings:
 *  - `appointment_created`: right after an appointment is booked (panel or online link);
 *  - `appointment_reminder_*` with `timingHours`: the hourly cron sends each reminder once.
 * Only templates with `isAutoSend` go out. Each appointment remembers sent keys in `remindersSent`.
 */
@Injectable()
export class BeautyAppointmentNotifierService {
  private readonly logger = new Logger(BeautyAppointmentNotifierService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly context: TenantContext,
    private readonly sms: BeautySmsService,
    private readonly moduleRef: ModuleRef,
  ) {}

  /** Resolved lazily: WhatsApp -> AI assistant -> booking -> this service would be a cycle. */
  private get whatsapp(): BeautyWhatsappService {
    return this.moduleRef.get(BeautyWhatsappService, { strict: false });
  }

  private col(name: string) {
    return this.firebase.db.collection(tenantCollectionPath(this.context.getTenantId(), name));
  }

  // ---------- Confirmation ----------

  /** Best effort: never throws. Call inside the tenant's context. */
  async sendConfirmation(appointment: Record<string, unknown>): Promise<boolean> {
    try {
      const templates = await this.sms.templateRows();
      const row = templates.find((t) => t['templateKey'] === CONFIRMATION_TEMPLATE_KEY);
      if (!row || row['isAutoSend'] !== true) return false;
      const appt = { ...appointment, id: str(appointment['id']) } as Doc;
      const vars = await this.vars(appt);
      if (!vars) return false;
      const text = renderTemplate(str(row['content']) || DEFAULT_TEMPLATE_TEXT[CONFIRMATION_TEMPLATE_KEY], vars.values);
      const result = await this.sms.send({
        phone: vars.phone,
        text,
        recipientName: vars.values['musteri_adi'],
        templateKey: CONFIRMATION_TEMPLATE_KEY,
        templateTitle: str(row['title']) || 'Randevu Onay Bildirimi',
        branchId: str(appt['branchId']) || null,
        customerId: str(appt['customerId']) || null,
        appointmentId: appt.id || null,
        createdBy: SYSTEM_USER,
      });
      return result.ok;
    } catch (error) {
      this.logger.error('Beauty confirmation SMS failed', error as Error);
      return false;
    }
  }

  // ---------- Reminders (hourly cron) ----------

  async runAllTenants(now = new Date()): Promise<ReminderRunResult> {
    const snapshot = await this.firebase.db
      .collection(ROOT_COLLECTION.tenants)
      .where('modules', 'array-contains', 'beauty')
      .get();
    const total: ReminderRunResult = { tenants: 0, sent: 0, failed: 0, skipped: 0 };
    for (const doc of snapshot.docs) {
      const tenant = doc.data() as { status?: string };
      if (tenant.status && tenant.status !== 'active') continue;
      try {
        const result = await this.context.run(
          { tenantId: doc.id, userId: SYSTEM_USER, role: 'owner', modules: ['beauty'], email: '' },
          () => this.sendReminders(now),
        );
        total.tenants++;
        total.sent += result.sent;
        total.failed += result.failed;
        total.skipped += result.skipped;
      } catch (error) {
        this.logger.error(`Beauty reminders failed for tenant ${doc.id}`, error as Error);
      }
    }
    if (total.sent || total.failed) this.logger.log(`Beauty reminders: ${JSON.stringify(total)}`);
    return total;
  }

  /** Current tenant. Idempotent: an appointment's reminder key is claimed in a transaction first. */
  async sendReminders(now = new Date()): Promise<{ sent: number; failed: number; skipped: number }> {
    const counts = { sent: 0, failed: 0, skipped: 0 };
    const templates = reminderTemplates(await this.sms.templateRows());
    if (!templates.length) return counts;
    const status = await this.sms.status();
    const anyWhatsapp = templates.some((t) => t.channel === 'whatsapp');
    if (!status.configured && !anyWhatsapp) return counts;

    const maxHours = Math.max(...templates.map((t) => t.hours));
    const nowMs = now.getTime();
    const snap = await this.col('beautyAppointments')
      .where('startAt', '>=', new Date(nowMs - RANGE_SLACK).toISOString())
      .where('startAt', '<=', new Date(nowMs + maxHours * HOUR + RANGE_SLACK).toISOString())
      .limit(1000)
      .get();

    for (const docSnap of snap.docs) {
      const appt = { id: docSnap.id, ...docSnap.data() } as Doc;
      const plan = planReminder(appt, templates, nowMs);
      if (!plan) continue;
      if (plan.skipOnly) {
        // Booked inside the reminder window: the confirmation already went out, just mark it.
        await docSnap.ref.update({ remindersSent: FieldValue.arrayUnion(...plan.claim) });
        counts.skipped++;
        continue;
      }
      const claimed = await this.firebase.db.runTransaction(async (tx) => {
        const current = await tx.get(docSnap.ref);
        const data = current.data();
        if (!data || isDeleted(data) || !REMINDABLE.includes(str(data['status']))) return false;
        const sent = Array.isArray(data['remindersSent']) ? (data['remindersSent'] as string[]) : [];
        if (sent.includes(plan.template.key)) return false;
        tx.update(docSnap.ref, {
          remindersSent: FieldValue.arrayUnion(...plan.claim),
          lastReminderAt: new Date().toISOString(),
        });
        return true;
      });
      if (!claimed) continue;
      // A failed send is not retried (it is in the SMS log); retrying hourly would spam a broken gateway.
      if (await this.deliver(appt, plan.template)) counts.sent++;
      else counts.failed++;
    }
    return counts;
  }

  private async deliver(appt: Doc, template: ReminderTemplate): Promise<boolean> {
    const vars = await this.vars(appt);
    if (!vars) return false;
    const branchId = str(appt['branchId']);
    const text = renderTemplate(template.text, vars.values);
    const message = {
      phone: vars.phone,
      text,
      recipientName: vars.values['musteri_adi'],
      templateKey: template.key,
      templateTitle: template.title,
      branchId: branchId || null,
      customerId: str(appt['customerId']) || null,
      appointmentId: appt.id,
      createdBy: SYSTEM_USER,
    };
    const e164 = normalizePhone(vars.phone);
    if (template.channel === 'whatsapp' && template.whatsappTemplate && e164) {
      const ok = await this.whatsapp
        .sendTemplate(this.context.getTenantId(), branchId, e164, template.whatsappTemplate, template.whatsappLanguage, [
          vars.values['musteri_adi'] || '-',
          vars.values['sube_adi'] || vars.values['salon_adi'] || '-',
          vars.values['randevu_tarihi'] || '-',
          vars.values['randevu_saati'] || '-',
        ])
        .catch(() => false);
      if (ok) {
        await this.sms.recordDelivered(message, 'WhatsApp').catch(() => undefined);
        return true;
      }
    }
    if (!e164) return false;
    const result = await this.sms.send(message);
    return result.ok;
  }

  /** Template variables; null when the customer has no usable phone or opted out of SMS. */
  private async vars(appt: Doc): Promise<{ phone: string; values: Record<string, string> } | null> {
    const get = async (collection: string, id: string) => {
      if (!id) return null;
      const snap = await this.col(collection).doc(id).get();
      return snap.exists ? (snap.data() as Record<string, unknown>) : null;
    };
    const serviceIds = Array.isArray(appt['serviceIds']) ? (appt['serviceIds'] as string[]).slice(0, 5) : [];
    const [customer, branch, staff, tenant, ...services] = await Promise.all([
      get('beautyCustomers', str(appt['customerId'])),
      get('beautyBranches', str(appt['branchId'])),
      str(appt['staffName']) ? Promise.resolve(null) : get('beautyStaff', str(appt['staffId'])),
      this.firebase.db.collection(ROOT_COLLECTION.tenants).doc(this.context.getTenantId()).get(),
      ...(str(appt['serviceName']) ? [] : serviceIds.map((id) => get('beautyServices', id))),
    ]);
    if (customer?.['smsOptOut'] === true) return null;
    const phone = str(appt['customerPhone']) || str(customer?.['phone']);
    if (!phone) return null;
    const { date, time } = formatInZone(str(appt['startAt']), str(branch?.['timeZone']) || 'Europe/Istanbul');
    const salon = str((tenant.data() ?? {})['name']);
    return {
      phone,
      values: {
        musteri_adi:
          str(appt['customerName']) ||
          str(customer?.['fullName']) ||
          str(customer?.['name']) ||
          [str(customer?.['firstName']), str(customer?.['lastName'])].filter(Boolean).join(' '),
        randevu_tarihi: date,
        randevu_saati: time,
        uzman_adi: str(appt['staffName']) || str(staff?.['fullName']) || str(staff?.['name']),
        hizmet_adi:
          str(appt['serviceName']) ||
          services.map((s) => str((s as Record<string, unknown> | null)?.['name'])).filter(Boolean).join(', '),
        sube_adi: str(branch?.['name']) || salon,
        sube_telefon: str(branch?.['phone']),
        salon_adi: salon,
      },
    };
  }
}

/** Auto-send reminder templates with a positive `timingHours`, closest first. */
export function reminderTemplates(rows: TemplateRow[]): ReminderTemplate[] {
  return rows
    .filter((row) => str(row['templateKey']).startsWith(REMINDER_TEMPLATE_PREFIX) && row['isAutoSend'] === true)
    .map((row) => {
      const key = str(row['templateKey']);
      return {
        key,
        title: str(row['title']) || 'Randevu Hatırlatması',
        text: str(row['content']) || DEFAULT_TEMPLATE_TEXT[key] || DEFAULT_TEMPLATE_TEXT['appointment_reminder_24h'],
        hours: Number(row['timingHours']),
        channel: (row['channel'] === 'whatsapp' ? 'whatsapp' : 'sms') as 'sms' | 'whatsapp',
        whatsappTemplate: str(row['whatsappTemplate']),
        whatsappLanguage: str(row['whatsappLanguage']) || 'tr',
      };
    })
    .filter((t) => Number.isFinite(t.hours) && t.hours > 0 && t.hours <= 168)
    .sort((a, b) => a.hours - b.hours);
}

/**
 * Which reminder (if any) an appointment gets now: the closest template whose window it is in.
 * Wider templates that are also due are claimed with it so they never go out late. If the
 * appointment was booked inside that window, nothing is sent (it just got its confirmation).
 */
export function planReminder(
  appt: Record<string, unknown>,
  templates: ReminderTemplate[],
  nowMs: number,
): { template: ReminderTemplate; claim: string[]; skipOnly: boolean } | null {
  if (isDeleted(appt as { deletedAt?: string | null }) || !REMINDABLE.includes(str(appt['status']))) return null;
  const startMs = new Date(str(appt['startAt'])).getTime();
  if (!Number.isFinite(startMs) || startMs <= nowMs) return null;
  const due = templates.filter((t) => startMs - nowMs <= t.hours * HOUR);
  if (!due.length) return null;
  const sent = Array.isArray(appt['remindersSent']) ? (appt['remindersSent'] as string[]) : [];
  const template = due[0];
  if (sent.includes(template.key)) return null;
  const claim = due.map((t) => t.key).filter((key) => !sent.includes(key));
  const createdMs = new Date(str(appt['createdAt'])).getTime();
  const bookedInsideWindow = Number.isFinite(createdMs) && startMs - createdMs <= template.hours * HOUR;
  return { template, claim, skipOnly: bookedInsideWindow };
}
