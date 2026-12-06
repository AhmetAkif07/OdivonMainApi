import { Injectable, Logger } from '@nestjs/common';
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { ROOT_COLLECTION, TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { BaseDocument, createBaseFields } from '../../../shared/firestore/base-document';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { GymOpsService } from '../ops/ops.service';
import { gymToday } from '../ops/receivables.math';
import { GymStore } from '../shared/gym-store';
import { ReminderSettingsDto } from './reminders.dto';
import {
  expiringReminders,
  inactiveReminders,
  mergeSettings,
  overdueReminders,
  ReminderCandidate,
  ReminderMember,
  ReminderPlan,
  ReminderSettings,
  ReminderType,
  render,
} from './reminders.rules';

export interface GymReminder extends BaseDocument {
  tenantId: string;
  type: ReminderType;
  userId: string;
  memberName: string;
  phone: string | null;
  milestone: number;
  /** Gym-local calendar day of the run that created it. */
  day: string;
  title: string;
  body: string;
  inApp: boolean;
  sms: 'disabled' | 'no_phone' | 'sent' | 'failed';
  smsBatchId: string | null;
}

export interface ReminderRunResult {
  tenantId: string;
  day: string;
  dryRun: boolean;
  enabled: boolean;
  candidates: number;
  created: number;
  skippedExisting: number;
  byType: Record<ReminderType, number>;
  preview?: Pick<GymReminder, 'type' | 'userId' | 'memberName' | 'title' | 'body'>[];
}

const SYSTEM_USER = 'system:reminders';
const DAY_MS = 86_400_000;
/** The daily cron runs three jobs over the same gym tenants: one query serves all of them. */
const GYM_TENANTS_TTL_MS = 10 * 60_000;
/** Check-ins read per page when looking for a visit between an old reminder and the window. */
const VISIT_PAGE = 20;
/** Members checked at once for a visit since their last reminder. */
const VISIT_CHECKS_AT_ONCE = 10;

type AccessLog = { userId?: string; status?: string; direction?: string; createdAt?: string; timestamp?: string };
const isVisit = (log: AccessLog) => log.status === 'granted' && log.direction !== 'out';
const visitAt = (log: AccessLog) => String(log.timestamp ?? log.createdAt ?? '');

@Injectable()
export class GymRemindersService {
  private readonly logger = new Logger(GymRemindersService.name);
  private gymTenants: { at: number; docs: Promise<QueryDocumentSnapshot[]> } | null = null;

  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
    private readonly store: GymStore,
    private readonly ops: GymOpsService,
  ) {}

  async getSettings(): Promise<ReminderSettings> {
    const stored = await this.store.getSingleton<BaseDocument & Partial<ReminderSettings>>(TENANT_COLLECTION.gymReminderSettings);
    return mergeSettings(stored);
  }

  async saveSettings(dto: ReminderSettingsDto): Promise<ReminderSettings> {
    const current = await this.getSettings();
    const next = mergeSettings({
      ...current,
      ...dto,
      templates: {
        membership_expiring: { ...current.templates.membership_expiring, ...dto.templates?.membership_expiring },
        installment_overdue: { ...current.templates.installment_overdue, ...dto.templates?.installment_overdue },
        inactive_member: { ...current.templates.inactive_member, ...dto.templates?.inactive_member },
      },
    });
    await this.store.upsertSingleton(TENANT_COLLECTION.gymReminderSettings, next);
    return next;
  }

  /** Reminders of one gym-local day, for the staff "today's reminders" list. */
  async list(day = gymToday(), type?: ReminderType) {
    const snapshot = await this.store.collection(TENANT_COLLECTION.gymReminders).where('day', '==', day).get();
    return snapshot.docs
      .map((doc) => doc.data() as GymReminder)
      .filter((item) => !type || item.type === type)
      .sort((a, b) => a.type.localeCompare(b.type) || a.memberName.localeCompare(b.memberName, 'tr'));
  }

  /**
   * Finds today's due reminders for the current tenant and records each exactly once: the
   * document id is the reminder key and is written with `create()`, so a second run (or a second
   * isolate running the same cron) cannot send it again.
   */
  async runForTenant(options: { day?: string; dryRun?: boolean } = {}): Promise<ReminderRunResult> {
    const day = options.day ?? gymToday();
    const dryRun = options.dryRun ?? false;
    const tenantId = this.tenantContext.getTenantId();
    const settings = await this.getSettings();
    const byType: Record<ReminderType, number> = { membership_expiring: 0, installment_overdue: 0, inactive_member: 0 };
    const result: ReminderRunResult = { tenantId, day, dryRun, enabled: settings.enabled, candidates: 0, created: 0, skippedExisting: 0, byType };
    if (!settings.enabled && !dryRun) return result;

    const candidates = await this.collect(day, settings);
    result.candidates = candidates.length;
    const reminders = this.store.collection(TENANT_COLLECTION.gymReminders);
    const existing = new Set(
      candidates.length
        ? (await this.firebase.db.getAll(...candidates.map((c) => reminders.doc(c.key)))).filter((s) => s.exists).map((s) => s.id)
        : [],
    );
    const fresh = candidates.filter((c) => !existing.has(c.key));
    result.skippedExisting = candidates.length - fresh.length;

    if (dryRun) {
      result.preview = fresh.map((c) => ({ type: c.type, userId: c.userId, memberName: c.memberName, ...this.message(c, settings) }));
      fresh.forEach((c) => (byType[c.type] += 1));
      return result;
    }

    for (const candidate of fresh) {
      const { title, body } = this.message(candidate, settings);
      const ref = reminders.doc(candidate.key);
      const doc: GymReminder = {
        ...createBaseFields(candidate.key, SYSTEM_USER),
        tenantId,
        type: candidate.type,
        userId: candidate.userId,
        memberName: candidate.memberName,
        phone: candidate.phone,
        milestone: candidate.milestone,
        day,
        title,
        body,
        inApp: true,
        sms: settings.smsEnabled ? (candidate.phone ? 'sent' : 'no_phone') : 'disabled',
        smsBatchId: null,
      };
      try {
        await ref.create(doc);
      } catch {
        result.skippedExisting += 1; // created concurrently by another run
        continue;
      }
      await this.store.createNotification({
        userId: candidate.userId,
        // Same type as the member app's lazy expiry notice, so it is not shown twice.
        type: candidate.type === 'membership_expiring' ? `membership_expiry_${candidate.milestone}` : candidate.type,
        title,
        body,
        readAt: null,
        reminderKey: candidate.key,
      });
      if (doc.sms === 'sent') {
        try {
          const sms = await this.ops.sendSms({ recipients: [candidate.phone as string], message: body });
          await ref.update({ smsBatchId: sms.batchId, sms: sms.sentCount > 0 ? 'sent' : 'failed' });
        } catch (error) {
          this.logger.warn(`SMS for reminder ${candidate.key} failed: ${(error as Error).message}`);
          await ref.update({ sms: 'failed' });
        }
      }
      result.created += 1;
      byType[candidate.type] += 1;
    }
    return result;
  }

  /** Daily cron entry: every active tenant with the gym module, each in its own tenant context. */
  async runAllTenants(day = gymToday()): Promise<ReminderRunResult[]> {
    const results = await this.forEachGymTenant('reminders', () => this.runForTenant({ day }));
    this.logger.log(`Reminder run ${day}: ${results.reduce((sum, r) => sum + r.created, 0)} created in ${results.length} gyms`);
    return results;
  }

  /**
   * Runs a daily job once per active tenant with the gym module, inside that tenant's context (as a
   * system user). A failure in one gym is logged and does not stop the others.
   */
  async forEachGymTenant<T>(job: string, run: () => Promise<T>): Promise<T[]> {
    const results: T[] = [];
    for (const doc of await this.gymTenantDocs()) {
      const tenant = doc.data() as { status?: string };
      if (tenant.status && tenant.status !== 'active') continue;
      try {
        results.push(
          await this.tenantContext.run({ tenantId: doc.id, userId: SYSTEM_USER, role: 'owner', modules: ['gym'], email: '' }, run),
        );
      } catch (error) {
        this.logger.error(`Daily job ${job} failed for tenant ${doc.id}`, error as Error);
      }
    }
    return results;
  }

  private gymTenantDocs(): Promise<QueryDocumentSnapshot[]> {
    const now = Date.now();
    if (!this.gymTenants || now - this.gymTenants.at >= GYM_TENANTS_TTL_MS) {
      const docs = this.firebase.db
        .collection(ROOT_COLLECTION.tenants)
        .where('modules', 'array-contains', 'gym')
        .get()
        .then((snapshot) => snapshot.docs);
      const entry = { at: now, docs };
      docs.catch(() => {
        if (this.gymTenants === entry) this.gymTenants = null;
      });
      this.gymTenants = entry;
    }
    return this.gymTenants.docs;
  }

  private message(candidate: ReminderCandidate, settings: ReminderSettings) {
    const template = settings.templates[candidate.type];
    return { title: render(template.title, candidate.vars), body: render(template.body, candidate.vars) };
  }

  private async collect(day: string, settings: ReminderSettings): Promise<ReminderCandidate[]> {
    // Only active members get expiry or inactivity reminders, only open plans overdue ones: two
    // equality reads instead of every member and every plan ever.
    const [active, plans] = await Promise.all([
      this.store.listBy<BaseDocument & ReminderMember>(TENANT_COLLECTION.gymMembers, 'membershipStatus', 'active'),
      this.store.listBy<BaseDocument & ReminderPlan>(TENANT_COLLECTION.gymReceivables, 'status', 'open'),
    ]);
    const members = active.filter((member) => !member.isArchived);
    const inactive = await this.inactiveInputs(day, settings, members);
    return [
      ...expiringReminders(members, day, settings),
      ...overdueReminders(plans, day, settings),
      ...inactiveReminders(members, day, settings, inactive.recentVisitors, inactive.lastReminderAt, inactive.visitedSince),
    ];
  }

  /**
   * Check-ins of the last `inactiveDays` (recent visitors), plus, only for members still away whose
   * previous inactivity reminder predates that window, whether they came back in between: a
   * per-member (userId, createdAt) query instead of every check-in since the oldest reminder.
   */
  private async inactiveInputs(day: string, settings: ReminderSettings, members: ReminderMember[]) {
    const windowStart = new Date(Date.parse(`${day}T00:00:00+03:00`) - settings.inactiveDays * DAY_MS).toISOString();
    const tenantId = this.store.tenantId();
    const [previous, logs] = await Promise.all([
      this.store.collection(TENANT_COLLECTION.gymReminders).where('type', '==', 'inactive_member').get(),
      this.store.accessLogs.range(tenantId, windowStart),
    ]);
    const lastReminderAt = new Map<string, string>();
    for (const doc of previous.docs) {
      const item = doc.data() as GymReminder;
      if ((lastReminderAt.get(item.userId) ?? '') < item.createdAt) lastReminderAt.set(item.userId, item.createdAt);
    }
    const recentVisitors = new Set<string>();
    const visitedSince = new Set<string>();
    const memberIds = new Set(members.map((m) => m.uid));
    const note = (log: AccessLog) => {
      if (!log.userId || !memberIds.has(log.userId) || !isVisit(log)) return;
      const at = visitAt(log);
      if (at >= windowStart) recentVisitors.add(log.userId);
      const reminded = lastReminderAt.get(log.userId);
      if (reminded && at > reminded) visitedSince.add(log.userId);
    };
    logs.forEach((log) => note(log as unknown as AccessLog));

    const away = members
      .map((m) => m.uid)
      .filter((uid) => !recentVisitors.has(uid) && !visitedSince.has(uid) && (lastReminderAt.get(uid) ?? windowStart) < windowStart);
    try {
      for (let i = 0; i < away.length; i += VISIT_CHECKS_AT_ONCE) {
        await Promise.all(
          away.slice(i, i + VISIT_CHECKS_AT_ONCE).map(async (uid) => {
            if (await this.visitedBetween(uid, lastReminderAt.get(uid)!, windowStart)) visitedSince.add(uid);
          }),
        );
      }
    } catch (error) {
      // Without the (userId, createdAt) index: read the check-ins since the oldest such reminder.
      this.logger.warn(`Per-member check-in lookup failed, reading the range instead: ${(error as Error).message}`);
      const earliest = away.map((uid) => lastReminderAt.get(uid)!).sort()[0];
      const older = await this.store.accessLogs.range(tenantId, earliest, windowStart);
      older.forEach((log) => note(log as unknown as AccessLog));
    }
    return { recentVisitors, lastReminderAt, visitedSince };
  }

  /** Whether the member checked in after `after` and before `before`, newest check-ins first. */
  private async visitedBetween(userId: string, after: string, before: string): Promise<boolean> {
    const tenantId = this.store.tenantId();
    const moved = await this.store.accessLogs.movedAt(tenantId);
    if (moved) {
      // D1 first: one indexed query. Firestore only holds events from before the move.
      const fresh = await this.store.accessLogs.range(tenantId, after > moved ? after : moved, before, userId);
      if (fresh.some((log) => isVisit(log as unknown as AccessLog) && visitAt(log as unknown as AccessLog) > after)) return true;
      if (after >= moved) return false;
    }
    let query = this.store
      .collection(TENANT_COLLECTION.gymAccessLogs)
      .where('userId', '==', userId)
      .where('createdAt', '>=', after)
      .where('createdAt', '<', before)
      .orderBy('createdAt', 'desc')
      .limit(VISIT_PAGE);
    for (;;) {
      const page = await query.get();
      if (page.docs.some((doc) => {
        const log = doc.data() as AccessLog;
        return isVisit(log) && visitAt(log) > after;
      })) return true;
      if (page.docs.length < VISIT_PAGE) return false;
      query = query.startAfter(page.docs[page.docs.length - 1]);
    }
  }
}
