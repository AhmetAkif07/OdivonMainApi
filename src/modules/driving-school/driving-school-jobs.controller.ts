import { timingSafeEqual } from 'node:crypto';
import { CanActivate, Controller, ExecutionContext, Injectable, Logger, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { DrivingSchoolService } from './driving-school.service';

@Injectable()
export class DrivingSchoolJobGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<{ headers?: Record<string, string | string[] | undefined> }>();
    const raw = req.headers?.['x-job-secret'];
    const given = Array.isArray(raw) ? raw[0] : raw;
    const expected = (process.env.DRIVING_SCHOOL_JOB_SECRET || process.env.CRON_SECRET || '').trim();
    if (!expected || !given) {
      throw new AppException(ErrorCode.JOB_UNAUTHORIZED, 'Geçersiz zamanlanmış görev anahtarı.');
    }
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new AppException(ErrorCode.JOB_UNAUTHORIZED, 'Geçersiz zamanlanmış görev anahtarı.');
    }
    return true;
  }
}

/**
 * Scheduled job endpoint invoked by Cloudflare Cron / Cloud Scheduler every hour.
 * Scans active driving-school tenants with `autoRemindersEnabled: true` and dispatches
 * deduplicated upcoming-lesson & overdue-installment reminders via Email / SMS.
 */
@ApiExcludeController()
@UseGuards(DrivingSchoolJobGuard)
@Controller('driving-school/jobs')
export class DrivingSchoolJobsController {
  private readonly logger = new Logger(DrivingSchoolJobsController.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenant: TenantContext,
    private readonly service: DrivingSchoolService,
  ) {}

  @Post('dispatch-reminders')
  async dispatchReminders() {
    const tenantsSnap = await this.firebase.db.collection('tenants').where('modules', 'array-contains', 'drivingschool').limit(200).get();
    let scannedTenants = 0;
    let sentCount = 0;
    const cutoffIso = new Date(Date.now() - 24 * 3_600_000).toISOString();

    for (const doc of tenantsSnap.docs) {
      const tData = doc.data() as { membershipStatus?: string; deletedAt?: string | null; email?: string };
      if (tData.deletedAt || (tData.membershipStatus && !['active', 'trial'].includes(tData.membershipStatus))) continue;
      scannedTenants += 1;

      try {
        await this.tenant.run(
          {
            tenantId: doc.id,
            userId: 'system:cron',
            email: tData.email ?? 'system@odivon.com',
            role: 'owner',
            modules: ['drivingschool'],
          },
          async () => {
            const settings = await this.service.getSettings();
            if (!settings.autoRemindersEnabled) return;
            const channels: ('email' | 'sms')[] = settings.autoReminderChannels?.length ? settings.autoReminderChannels : ['email'];
            const [candidates, history] = await Promise.all([
              this.service.reminderCandidates(),
              this.service.reminderHistory(),
            ]);
            const recentKeys = new Set(
              history.filter((h) => h.sentAt >= cutoffIso).map((h) => `${h.channel}:${h.category}:${h.targetId}`),
            );

            for (const c of candidates) {
              if (c.category !== 'lesson' && c.category !== 'installment' && c.category !== 'exam') continue;
              for (const channel of channels) {
                if (channel === 'email' && !c.recipientEmail) continue;
                if (channel === 'sms' && !c.recipientPhone) continue;
                const dedupKey = `${channel}:${c.category}:${c.targetId}`;
                if (recentKeys.has(dedupKey)) continue;
                const rec = await this.service.sendReminder({
                  channel,
                  category: c.category,
                  recipientName: c.recipientName,
                  recipientEmail: c.recipientEmail || undefined,
                  recipientPhone: c.recipientPhone || undefined,
                  subject: c.subject,
                  message: c.message,
                  targetId: c.targetId,
                });
                if (rec.status === 'sent') sentCount += 1;
                recentKeys.add(dedupKey);
              }
            }
          },
        );
      } catch (error) {
        this.logger.warn(`Cron reminders failed for tenant ${doc.id}: ${String(error)}`);
      }
    }

    return { scannedTenants, sentCount, ranAt: new Date().toISOString() };
  }
}
