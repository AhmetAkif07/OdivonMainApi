import { Injectable, Logger, Optional } from '@nestjs/common';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { ROOT_COLLECTION, TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { reportError } from '../../../shared/monitoring/sentry-reporter';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { HairNotificationsService } from '../notifications/hair-notifications.service';
import { HairAppointmentSmsService } from '../notifications/sms/hair-appointment-sms.service';
import { HairSmsService } from '../notifications/sms/hair-sms.service';
import { HairReviewsService } from '../reviews/hair-reviews.service';
import { addDays, isOpenStatus } from '../shared/appointment-plan';
import { normalizePhone } from '../shared/hair-phone';
import { HairDoc } from '../shared/hair-store';
import { HairStore } from '../shared/hair-store';
import { dateIdInTz } from '../shared/hair-time';
import { live, str } from '../shared/hair-tx';

const SYSTEM_USER = 'system:hair-jobs';
const REMINDABLE = ['pending', 'confirmed'];

export interface HairJobResult {
  tenants: number;
  remindersSent: number;
  remindersFailed: number;
  packagesExpired: number;
  reviewRequests: number;
  rebookReminders: number;
  membershipNotices: number;
}

const MEMBERSHIP_NOTICE_DAYS = 3;

/**
 * Scheduled hair jobs (cron / POST /hair/jobs/run): appointment reminders `reminderHoursBefore`
 * ahead and marking customer packages past their end date as expired. Both are idempotent: an
 * appointment is claimed (`reminderSent`) in a transaction before its SMS goes out.
 */
@Injectable()
export class HairJobsService {
  private readonly logger = new Logger(HairJobsService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
    private readonly store: HairStore,
    private readonly appointmentSms: HairAppointmentSmsService,
    @Optional() private readonly reviews?: HairReviewsService,
    @Optional() private readonly sms?: HairSmsService,
    @Optional() private readonly notifications?: HairNotificationsService,
  ) {}

  async runAll(now = new Date()): Promise<HairJobResult> {
    const results = await this.forEachHairTenant(async () => ({
      reminders: await this.sendReminders(now),
      expired: await this.expirePackages(now),
      reviews: await this.requestReviews(now),
      rebook: await this.sendRebookReminders(now),
      memberships: await this.membershipRenewalNotices(now),
    }));
    const total = {
      tenants: results.length,
      remindersSent: results.reduce((sum, r) => sum + r.reminders.sent, 0),
      remindersFailed: results.reduce((sum, r) => sum + r.reminders.failed, 0),
      packagesExpired: results.reduce((sum, r) => sum + r.expired, 0),
      reviewRequests: results.reduce((sum, r) => sum + r.reviews, 0),
      rebookReminders: results.reduce((sum, r) => sum + r.rebook, 0),
      membershipNotices: results.reduce((sum, r) => sum + r.memberships, 0),
    };
    this.logger.log(`Hair jobs: ${JSON.stringify(total)}`);
    return total;
  }

  async runReminders(now = new Date()) {
    const results = await this.forEachHairTenant(() => this.sendReminders(now));
    return {
      tenants: results.length,
      remindersSent: results.reduce((sum, r) => sum + r.sent, 0),
      remindersFailed: results.reduce((sum, r) => sum + r.failed, 0),
    };
  }

  async runPackageExpiry(now = new Date()) {
    const results = await this.forEachHairTenant(() => this.expirePackages(now));
    return { tenants: results.length, packagesExpired: results.reduce((sum, n) => sum + n, 0) };
  }

  /** Current tenant: SMS reminders for open appointments starting within `reminderHoursBefore`. */
  async sendReminders(now = new Date()): Promise<{ sent: number; failed: number }> {
    const settings = await this.store.settings();
    const hours = settings.reminderHoursBefore;
    if (!hours || !settings.smsTemplates.reminder.enabled || !this.appointmentSms.isConfigured()) {
      return { sent: 0, failed: 0 };
    }
    const until = new Date(now.getTime() + hours * 3_600_000);
    const due = await this.store.rows(TENANT_COLLECTION.hairAppointments, undefined, {
      field: 'startAt',
      from: now.toISOString(),
      to: until.toISOString(),
    });
    let sent = 0;
    let failed = 0;
    for (const candidate of due) {
      if (!REMINDABLE.includes(str(candidate['status'])) || candidate['reminderSent'] === true) continue;
      const ref = this.store.ref(TENANT_COLLECTION.hairAppointments, candidate.id);
      const claimed = await this.store.runTransaction(async (tx) => {
        const current = live(await tx.get(ref));
        if (!current || !REMINDABLE.includes(str(current['status'])) || current['reminderSent'] === true) return null;
        tx.update(ref, { reminderSent: true, reminderSentAt: new Date().toISOString() });
        return current;
      });
      if (!claimed) continue;
      if (await this.appointmentSms.notify(claimed, 'reminder')) {
        sent++;
      } else {
        failed++;
        // Release the claim so the next run retries while the appointment is still ahead.
        await ref.update({ reminderSent: false, reminderSentAt: null, reminderError: new Date().toISOString() });
      }
    }
    return { sent, failed };
  }

  /**
   * Current tenant: review links for appointments completed 2–26 hours ago (one per appointment;
   * `reviewRequestedAt` marks it). Only when the salon turned it on and SMS is configured.
   */
  async requestReviews(now = new Date()): Promise<number> {
    const settings = await this.store.settings();
    if (!settings.reviewRequestEnabled || !this.reviews || !this.appointmentSms.isConfigured()) return 0;
    const done = await this.store.rows(TENANT_COLLECTION.hairAppointments, undefined, {
      field: 'completedAt',
      from: new Date(now.getTime() - 26 * 3_600_000).toISOString(),
      to: new Date(now.getTime() - 2 * 3_600_000).toISOString(),
    });
    let sent = 0;
    for (const appointment of done) {
      if (appointment['status'] !== 'completed' || appointment['reviewRequestedAt']) continue;
      try {
        if ((await this.reviews.request(appointment.id, true)).smsSent) sent++;
      } catch (error) {
        this.logger.warn(`Review request for ${appointment.id} skipped: ${(error as Error).message}`);
      }
    }
    return sent;
  }

  /**
   * Current tenant: "time for your next colour" SMS. For each service with `rebookAfterDays`, the
   * customers whose completed appointment with it was exactly that many days ago and who have no
   * upcoming appointment get one commercial SMS (İYS consent only; the gateway filters İYS too).
   * A customer is reminded once per day (`rebookReminderAt`).
   */
  async sendRebookReminders(now = new Date()): Promise<number> {
    const settings = await this.store.settings();
    if (!settings.rebookReminderEnabled || !this.sms?.isConfigured()) return 0;
    const today = dateIdInTz(settings.timezone, now);
    const services = (await this.store.rows(TENANT_COLLECTION.hairServices)).filter((s) => Number(s['rebookAfterDays']) > 0);
    if (!services.length) return 0;
    const upcoming = await this.store.rows(TENANT_COLLECTION.hairAppointments, { field: 'date', op: '>=', value: today });
    const booked = new Set(upcoming.filter((a) => isOpenStatus(a['status'])).map((a) => str(a['customerId'])));
    const branch = (await this.store.rows(TENANT_COLLECTION.hairBranches)).find((b) => b['active'] !== false && str(b['slug']));
    const link = branch ? `${(process.env['HAIR_PUBLIC_URL'] || 'https://hair.odivon.com').replace(/\/$/, '')}/r/${str(branch['slug'])}` : '';
    const reminded = new Set<string>();
    let sent = 0;
    for (const service of services) {
      const date = addDays(today, -Number(service['rebookAfterDays']));
      const done = await this.store.rows(TENANT_COLLECTION.hairAppointments, { field: 'date', op: '==', value: date });
      const customerIds = [...new Set(done
        .filter((a) => a['status'] === 'completed' && rebookServiceIds(a).includes(service.id))
        .map((a) => str(a['customerId'])))]
        .filter((id) => id && !booked.has(id) && !reminded.has(id));
      const recipients: { to: string; customerId: string }[] = [];
      for (const customerId of customerIds) {
        const customer = await this.store.find(TENANT_COLLECTION.hairCustomers, customerId);
        if (!customer || customer['active'] === false || customer['consentCommercialIys'] !== true) continue;
        if (str(customer['rebookReminderAt']).slice(0, 10) === today) continue;
        const to = normalizePhone(str(customer['phone']));
        if (!to) continue;
        recipients.push({ to, customerId });
        reminded.add(customerId);
      }
      if (!recipients.length) continue;
      const salon = str(branch?.['name']);
      const text = `${salon ? salon + ': ' : ''}${str(service['name'])} zamanınız geldi! Size uygun saati seçin: ${link}`.trim();
      const result = await this.sms.sendCampaign({ campaignId: `rebook_${service.id}_${today}`, text, recipients });
      sent += result.sent;
      const stamp = new Date().toISOString();
      const batch = this.store.db.batch();
      for (const r of recipients) batch.update(this.store.ref(TENANT_COLLECTION.hairCustomers, r.customerId), { rebookReminderAt: stamp });
      await batch.commit();
    }
    return sent;
  }

  /**
   * Current tenant: one in-app notice per period for memberships ending within
   * MEMBERSHIP_NOTICE_DAYS days, so the front desk can renew them (`renewalNoticeAt` marks it).
   */
  async membershipRenewalNotices(now = new Date()): Promise<number> {
    if (!this.notifications) return 0;
    const today = dateIdInTz(await this.store.timeZone(), now);
    const until = addDays(today, MEMBERSHIP_NOTICE_DAYS);
    const active = await this.store.rows(TENANT_COLLECTION.hairCustomerPackages, { field: 'status', op: '==', value: 'active' });
    const due = active.filter(
      (p) => p['kind'] === 'membership' && !p['renewalNoticeAt'] && str(p['endDate']) >= today && str(p['endDate']) <= until,
    );
    const stamp = new Date().toISOString();
    for (const p of due) {
      const [y, m, d] = str(p['endDate']).split('-');
      await this.notifications.notifyStaff({
        branchId: str(p['branchId']) || null,
        type: 'membershipRenewal',
        title: 'Üyelik yenileme',
        body: `${str(p['customerName'])} · ${str(p['packageName'])} üyeliği ${d}.${m}.${y} tarihinde bitiyor.`,
        link: '/packages',
      });
      await this.store.ref(TENANT_COLLECTION.hairCustomerPackages, p.id).update({ renewalNoticeAt: stamp });
    }
    return due.length;
  }

  /** Current tenant: active packages whose end date has passed become `expired`. */
  async expirePackages(now = new Date()): Promise<number> {
    const today = dateIdInTz(await this.store.timeZone(), now);
    const active = await this.store.rows(TENANT_COLLECTION.hairCustomerPackages, { field: 'status', op: '==', value: 'active' });
    const stale = active.filter((pkg) => str(pkg['endDate']) && str(pkg['endDate']) < today);
    const stamp = new Date().toISOString();
    for (let i = 0; i < stale.length; i += 400) {
      const batch = this.store.db.batch();
      for (const pkg of stale.slice(i, i + 400)) {
        batch.update(this.store.ref(TENANT_COLLECTION.hairCustomerPackages, pkg.id), {
          status: 'expired',
          expiredAt: stamp,
          updatedAt: stamp,
          updatedBy: SYSTEM_USER,
        });
      }
      await batch.commit();
    }
    return stale.length;
  }

  /** Runs `run` once per active tenant with the hair module, as a system user; one failure never stops the rest. */
  async forEachHairTenant<T>(run: () => Promise<T>): Promise<T[]> {
    const snapshot = await this.firebase.db.collection(ROOT_COLLECTION.tenants).where('modules', 'array-contains', 'hair').get();
    const results: T[] = [];
    for (const doc of snapshot.docs) {
      const tenant = doc.data() as { status?: string };
      if (tenant.status && tenant.status !== 'active') continue;
      try {
        results.push(
          await this.tenantContext.run({ tenantId: doc.id, userId: SYSTEM_USER, role: 'owner', modules: ['hair'], email: '' }, run),
        );
      } catch (error) {
        this.logger.error(`Hair job failed for tenant ${doc.id}`, error as Error);
        reportError({ error, tags: { tenantId: doc.id, module: 'hair', job: 'hair-jobs' } });
      }
    }
    return results;
  }
}

function rebookServiceIds(appointment: HairDoc): string[] {
  return Array.isArray(appointment['services']) ? (appointment['services'] as HairDoc[]).map((s) => str(s['serviceId'])) : [];
}
