import { randomBytes } from 'crypto';
import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { BaseDocument, createBaseFields, isDeleted, omitUndefined } from '../../../shared/firestore/base-document';
import { GymMember } from '../members/member.entity';
import { AccessSyncService } from '../access/access-sync.service';
import { MembersRepository } from '../members/members.repository';
import { GymPackage } from '../packages/package.entity';
import { PackagesRepository } from '../packages/packages.repository';
import { StaffRepository } from '../staff/staff.repository';
import { CreateMemberRequestDto, CreateProgramRequestDto, toProgramRequest } from '../ops/program-request.dto';
import { GymStore } from '../shared/gym-store';
import { buildLiveSession } from '../shared/live-session';
import { isOpenRequest, MemberRequestType, nextRequestStatus, REQUEST_LABELS, requestStatus, requestType } from '../shared/member-requests';
import { nextPlanDay, PlanProgress, planProgress, statsFromSessions } from '../shared/plan-progress';
import { loadPlanStats, savePlanStats } from '../shared/plan-progress.store';
import { planContent } from '../shared/workout-plan.normalize';
import { presenceFromLogs, PresenceState, presenceView } from '../signals/presence.rules';
import { GymPresenceService } from '../signals/presence.service';
import { GymPushService } from '../signals/push.service';
import { packageCredits } from '../shared/membership';
import { creditsLeft, istanbulDate, nextSessionDate } from '../ops/class-booking.math';
import {
  CancelMobileAppointmentDto,
  CreateMealLogDto,
  CreateMeasurementDto,
  CreateMobileAppointmentDto,
  CreateProgressPhotoDto,
  CreateWaterLogDto,
  CompleteWorkoutSessionDto,
  CreateWorkoutLogDto,
  PatchMobileMeDto,
  StartWorkoutSessionDto,
  PaymentIntentDto,
  RegisterDeviceDto,
  RenewMembershipDto,
  SendMessageDto,
  UpdateSessionProgressDto,
} from './mobile.dto';
import { ACHIEVEMENT_DEFS, computeBmi, computeStreak } from './mobile.stats';
import { settleWorkoutSession } from './workout-session.math';

const QR_TTL_MS = 45_000;
const DEFAULT_WEEKLY_TARGET = 3;
/** Enough rows for a month of visits (entry and exit) with room to spare. */
const ACCESS_LOG_LIMIT = 200;
const OPEN_REQUEST_MESSAGE: Record<MemberRequestType, string> = {
  program: 'Bekleyen bir program talebin var.',
  program_change: 'Bekleyen bir program değişikliği talebin var.',
  floor_help: 'Antrenöre zaten haber verildi.',
  measurement: 'Bekleyen bir ölçüm talebin var.',
};
/** Weeks start on Monday in Türkiye time (UTC+3, no DST). */
const WEEK_TZ_OFFSET_MS = 3 * 3_600_000;
type Doc = BaseDocument & Record<string, unknown>;

@Injectable()
export class GymMobileService {
  constructor(
    private readonly store: GymStore,
    private readonly members: MembersRepository,
    private readonly packages: PackagesRepository,
    private readonly staff: StaffRepository,
    private readonly accessSync: AccessSyncService,
    private readonly presenceStore: GymPresenceService,
    private readonly push: GymPushService,
  ) {}

  async home() {
    const member = await this.currentMember();
    const userId = member.uid;
    const [workouts, appointments, measurements, logs, announcements, sessions] = await Promise.all([
      // Only this member's rows (every member's used to be read for each home screen).
      this.store.listBy<Doc>(TENANT_COLLECTION.gymWorkoutPlans, 'userId', userId),
      this.store.listBy<Doc>(TENANT_COLLECTION.gymPtAppointments, 'userId', userId),
      this.store.listBy<Doc>(TENANT_COLLECTION.gymMeasurements, 'userId', userId),
      // Only this member's events (all of them used to be read for every home screen).
      this.store.memberAccessLogs<Doc>(userId),
      this.listAnnouncements(),
      this.store.listBy<Doc>(TENANT_COLLECTION.gymWorkoutSessions, 'userId', userId),
    ]);
    await this.ensureExpiryNotifications(member);

    const myWorkouts = workouts.filter((item) => item['userId'] === userId && item['status'] === 'active');
    const completedSessions = sessions
      .filter((item) => item['userId'] === userId && item['status'] === 'completed')
      .sort((left, right) => String(right['completedAt'] ?? '').localeCompare(String(left['completedAt'] ?? '')));
    const today = pickTodayWorkout(myWorkouts, completedSessions);
    const todayPlan = today ? myWorkouts.find((item) => item.id === today.planId) : undefined;
    const todayWorkout = today
      ? { ...today, progress: todayPlan ? planProgress(todayPlan, statsFromSessions(todayPlan.id, completedSessions)) : null }
      : null;
    const week = summarizeWeek(completedSessions, member.weeklyWorkoutTarget ?? DEFAULT_WEEKLY_TARGET);
    const lastSession = completedSessions[0] ? toWorkoutSession(completedSessions[0], null) : null;

    const now = Date.now();
    const nextAppointment = appointments
      .filter((item) => item['userId'] === userId && item['status'] === 'booked')
      .map((item) => ({
        id: item.id,
        at: String(item['appointmentTime'] ?? ''),
        type: String(item['type'] ?? 'PT'),
        trainerName: String(item['trainerName'] ?? ''),
      }))
      .filter((item) => {
        const time = new Date(item.at).getTime();
        return !Number.isNaN(time) && time >= now;
      })
      .sort((left, right) => left.at.localeCompare(right.at))[0] ?? null;

    const lastMeasurementDoc = measurements
      .filter((item) => item['userId'] === userId)
      .sort((left, right) => String(right['date'] ?? right.createdAt).localeCompare(String(left['date'] ?? left.createdAt)))[0];

    const lastMeasurement = lastMeasurementDoc
      ? {
          weightKg: numberOrNull(lastMeasurementDoc['weight']),
          at: String(lastMeasurementDoc['date'] ?? lastMeasurementDoc.createdAt),
        }
      : null;

    const visitsThisMonth = countVisitsThisMonth(logs, userId);
    const monthlyProgress = await this.monthlyProgressFor(userId, visitsThisMonth, measurements);
    const [presence, requests, notifications] = await Promise.all([
      this.presenceState(userId, logs.filter((item) => item['userId'] === userId)),
      this.store.listBy<Doc>(TENANT_COLLECTION.gymProgramRequests, 'userId', userId),
      this.store.memberNotifications<Doc>(userId),
    ]);

    return {
      member: {
        uid: member.uid,
        firstName: firstName(member.displayName),
        displayName: member.displayName,
        photoURL: member.photoURL,
      },
      membership: this.membershipSummary(member),
      todayWorkout,
      weeklyGoal: { target: week.target, done: week.done },
      week: { volumeKg: week.volumeKg, activeDurationMs: week.activeDurationMs },
      streak: monthlyProgress.streak,
      lastSession,
      nextAppointment,
      lastMeasurement,
      visitsThisMonth,
      monthlyProgress,
      announcements: announcements.slice(0, 5),
      presence: presenceView(presence, now),
      trainer: member.trainerId || member.trainerName ? { id: member.trainerId, name: member.trainerName } : null,
      openRequests: requests.filter((item) => isOpenRequest(item, now)).length,
      unreadNotifications: notifications.filter((item) => !item['readAt']).length,
    };
  }

  async me() {
    const member = await this.currentMember();
    return {
      uid: member.uid,
      email: member.email,
      displayName: member.displayName,
      photoURL: member.photoURL,
      phone: member.phone,
      gender: member.gender,
      birthDate: member.birthDate,
      language: member.language,
      branchName: member.branchName,
      trainerId: member.trainerId,
      trainerName: member.trainerName,
      emergencyContactName: member.emergencyContactName,
      emergencyContactPhone: member.emergencyContactPhone,
      emergencyContactRelation: member.emergencyContactRelation,
      memberNumber: member.memberNumber,
      walletBalance: member.walletBalance ?? 0,
      autoRenew: Boolean((member as GymMember & { autoRenew?: boolean }).autoRenew),
      weeklyWorkoutTarget: member.weeklyWorkoutTarget ?? DEFAULT_WEEKLY_TARGET,
      membership: this.membershipSummary(member),
    };
  }

  async updateMe(dto: PatchMobileMeDto) {
    const member = await this.currentMember();
    await this.members.save({
      ...member,
      photoURL: dto.photoURL !== undefined ? dto.photoURL : member.photoURL,
      phone: dto.phone !== undefined ? dto.phone : member.phone,
      emergencyContactName:
        dto.emergencyContactName !== undefined ? dto.emergencyContactName : member.emergencyContactName,
      emergencyContactPhone:
        dto.emergencyContactPhone !== undefined ? dto.emergencyContactPhone : member.emergencyContactPhone,
      emergencyContactRelation:
        dto.emergencyContactRelation !== undefined
          ? dto.emergencyContactRelation
          : member.emergencyContactRelation,
      language: dto.language !== undefined ? dto.language : member.language,
      autoRenew: dto.autoRenew !== undefined ? dto.autoRenew : (member as GymMember & { autoRenew?: boolean }).autoRenew,
      weeklyWorkoutTarget: dto.weeklyWorkoutTarget ?? member.weeklyWorkoutTarget,
    });
    return this.me();
  }

  async membership() {
    const member = await this.currentMember();
    const pkg = await this.findPackage(member);
    const logs = await this.store.memberAccessLogs<Doc>(member.uid);
    const visits = countVisitsSince(logs, member.uid, member.membershipStartsAt);
    const freezeUsed = countFreezeNotes(member.notes);
    const sessionCount = pkg?.sessionCount ?? null;
    const unlimited = pkg?.isUnlimitedSessions ?? false;
    return {
      ...this.membershipSummary(member),
      packageName: member.packageLabel,
      packagePrice: member.packagePrice,
      startsAt: member.membershipStartsAt,
      endsAt: member.membershipEndsAt,
      features: pkg?.features ?? [],
      maxFreeze: pkg?.maxFreeze ?? 0,
      freezeUsed,
      freezeRemaining: Math.max(0, (pkg?.maxFreeze ?? 0) - freezeUsed),
      sessionCount,
      isUnlimitedSessions: unlimited,
      sessionsUsed: visits,
      sessionsRemaining: unlimited || sessionCount == null ? null : Math.max(0, sessionCount - visits),
      checkInStartTime: pkg?.checkInStartTime ?? null,
      checkInEndTime: pkg?.checkInEndTime ?? null,
      allowedDays: pkg?.allowedDays ?? null,
      ptPackage: null,
      groupClassCredits:
        member.classCreditsTotal == null
          ? null
          : { total: member.classCreditsTotal, used: member.classCreditsUsed ?? 0, left: creditsLeft(member) },
      trainerName: member.trainerName,
    };
  }

  async createQrToken() {
    const member = await this.currentMember();
    const token = randomBytes(24).toString('base64url');
    const now = Date.now();
    const expiresAt = new Date(now + QR_TTL_MS).toISOString();
    const ref = this.store.collection(TENANT_COLLECTION.gymQrTokens).doc(token);
    const item = {
      ...createBaseFields(token, member.uid),
      tenantId: this.store.tenantId(),
      token,
      userId: member.uid,
      expiresAt,
      usedAt: null as string | null,
    };
    await ref.set(item);
    return {
      token,
      expiresAt,
      expiresInSeconds: Math.round(QR_TTL_MS / 1000),
      qrPayload: JSON.stringify({
        app: 'odivon_pass',
        ver: 2,
        token,
        exp: now + QR_TTL_MS,
      }),
    };
  }

  /** Whether the member is in the gym right now; one small read, safe to poll from the home screen. */
  async presence() {
    return presenceView(await this.presenceState(this.store.userId()), Date.now());
  }

  async checkIns() {
    const member = await this.currentMember();
    const logs = await this.memberAccessLogs(member.uid);
    const granted = logs.filter((item) => item['status'] === 'granted');
    const lastIn = granted.find((item) => item['direction'] === 'in') ?? null;
    const lastOut = granted.find((item) => item['direction'] === 'out') ?? null;
    const openCheckIn = Boolean(
      lastIn &&
        (!lastOut ||
          String(lastIn['timestamp'] ?? lastIn.createdAt) > String(lastOut['timestamp'] ?? lastOut.createdAt)),
    );
    return {
      items: logs.slice(0, 50).map(toCheckInItem),
      visitsThisMonth: countVisitsThisMonth(logs, member.uid),
      lastCheckIn: lastIn ? toCheckInItem(lastIn) : null,
      lastCheckOut: lastOut ? toCheckInItem(lastOut) : null,
      openCheckIn,
      presence: presenceView(await this.presenceState(member.uid, logs), Date.now()),
    };
  }

  async listWorkouts() {
    const plans = await this.store.listBy<Doc>(TENANT_COLLECTION.gymWorkoutPlans, 'userId', this.store.userId());
    return Promise.all(
      plans.map(async (plan) => toWorkoutSummary(plan, planProgress(plan, await loadPlanStats(this.store, plan)))),
    );
  }

  async getWorkout(id: string) {
    const plan = await this.ownWorkout(id);
    const { history: mine, sessions } = await this.performanceHistory();
    const { days, exercises } = planContent(plan);
    const withPrevious = <T extends { name: string; exerciseId?: string }>(exercise: T) => ({
      ...exercise,
      previous: previousSet(mine, exercise.name, undefined, exercise.exerciseId),
      last: lastSet(mine, exercise.name, undefined, exercise.exerciseId),
    });
    return {
      ...toWorkoutSummary(plan, planProgress(plan, statsFromSessions(plan.id, sessions))),
      description: (plan['description'] as string | null) ?? null,
      notes: (plan['notes'] as string | null) ?? null,
      days: days.map((day) => ({ ...day, exercises: day.exercises.map(withPrevious) })),
      exercises: exercises.map((exercise) => ({
        id: exercise.id,
        exerciseId: exercise.exerciseId ?? null,
        name: exercise.name,
        muscleGroup: exercise.muscleGroup ?? null,
        equipmentName: exercise.equipmentName ?? null,
        dayName: exercise.dayName ?? null,
        sets: exercise.sets ?? null,
        reps: exercise.reps ?? null,
        weight: exercise.weight ?? null,
        restSeconds: exercise.restSeconds ?? null,
        notes: exercise.notes ?? null,
        previous: previousSet(mine, exercise.name, undefined, exercise.exerciseId),
        last: lastSet(mine, exercise.name, undefined, exercise.exerciseId),
      })),
    };
  }

  async listWorkoutLogs() {
    const userId = this.store.userId();
    const logs = (await this.store.listBy<Doc>(TENANT_COLLECTION.gymWorkoutLogs, 'userId', userId)).filter(
      (item) => item['userId'] === userId,
    );
    return logs.map((item) => ({
      ...toWorkoutLog(item),
      previous: previousSet(
        logs.filter((other) => other.id !== item.id),
        String(item['exerciseName'] ?? ''),
        String(item['performedAt'] ?? item.createdAt),
      ),
    }));
  }

  async createWorkoutLog(dto: CreateWorkoutLogDto) {
    const plan = await this.ownWorkout(dto.planId);
    const userId = this.store.userId();
    const performedAt = dto.performedAt || new Date().toISOString();
    const created = await this.store.create<Doc>(TENANT_COLLECTION.gymWorkoutLogs, {
      userId,
      planId: plan.id,
      planTitle: plan['title'] ?? null,
      exerciseId: dto.exerciseId ?? null,
      exerciseName: dto.exerciseName.trim(),
      performedAt,
      sets: dto.sets.map((set) => ({
        setIndex: set.setIndex,
        kg: set.kg,
        reps: set.reps,
        completed: set.completed ?? true,
      })),
    });
    const logs = (await this.store.listBy<Doc>(TENANT_COLLECTION.gymWorkoutLogs, 'userId', userId)).filter(
      (item) => item['userId'] === userId && item.id !== created.id,
    );
    await this.unlockAchievements();
    return {
      ...toWorkoutLog(created),
      previous: previousSet(logs, dto.exerciseName.trim(), performedAt),
    };
  }

  async startWorkoutSession(dto: StartWorkoutSessionDto) {
    const plan = await this.ownWorkout(dto.planId);
    const userId = this.store.userId();
    const ref = this.store.collection(TENANT_COLLECTION.gymWorkoutSessions).doc(dto.sessionId);
    const existing = await ref.get();
    const current = existing.exists ? (existing.data() as Doc) : null;
    if (current && !current.deletedAt) {
      return toWorkoutSession(current, null);
    }
    const item = {
      ...createBaseFields(dto.sessionId, userId),
      tenantId: this.store.tenantId(),
      userId,
      planId: plan.id,
      planTitle: (plan['title'] as string | null) ?? null,
      dayId: dto.dayId ?? null,
      dayName: dto.dayId ? (planContent(plan).days.find((day) => day.id === dto.dayId)?.name ?? null) : null,
      startedAt: dto.startedAt,
      status: 'active',
      settled: false,
    };
    await ref.set(item);
    return toWorkoutSession(item as Doc, null);
  }

  /**
   * Stores where the member is in a running workout so the trainer can follow it. A view only:
   * nothing is settled from it, and a workout that already ended ignores it.
   */
  async updateWorkoutSessionProgress(id: string, dto: UpdateSessionProgressDto) {
    const current = await this.ownSession(id);
    if (current['status'] !== 'active') {
      return { id, live: false };
    }
    const nowIso = new Date().toISOString();
    await this.store
      .collection(TENANT_COLLECTION.gymWorkoutSessions)
      .doc(id)
      .update({ live: buildLiveSession({ ...dto }, nowIso), updatedAt: nowIso });
    return { id, live: true };
  }

  async listWorkoutSessions() {
    const userId = this.store.userId();
    const items = (await this.store.listBy<Doc>(TENANT_COLLECTION.gymWorkoutSessions, 'userId', userId))
      .filter((item) => item['userId'] === userId)
      .sort((left, right) =>
        String(right['completedAt'] ?? right['startedAt'] ?? right.createdAt).localeCompare(
          String(left['completedAt'] ?? left['startedAt'] ?? left.createdAt),
        ),
      );
    return items.map((item) => toWorkoutSession(item, null));
  }

  async getWorkoutSession(id: string) {
    const item = await this.ownSession(id);
    return toWorkoutSession(item, null);
  }

  async completeWorkoutSession(id: string, dto: CompleteWorkoutSessionDto) {
    const current = await this.ownSession(id);
    if (current['status'] === 'completed' && current['settled'] === true) {
      const stats = await this.buildStats();
      return toWorkoutSession(current, stats.streak);
    }
    const userId = this.store.userId();
    const [logs, measurements, sessions] = await Promise.all([
      this.store.listBy<Doc>(TENANT_COLLECTION.gymWorkoutLogs, 'userId', userId),
      this.store.listBy<Doc>(TENANT_COLLECTION.gymMeasurements, 'userId', userId),
      this.store.listBy<Doc>(TENANT_COLLECTION.gymWorkoutSessions, 'userId', userId),
    ]);
    const priorBestKg: Record<string, number> = {};
    const history = [
      ...logs.filter((item) => item['userId'] === userId),
      ...sessionPerformance(sessions.filter((item) => item.id !== id), userId),
    ];
    for (const log of history) {
      const name = String(log['exerciseName'] ?? '');
      const at = new Date(String(log['performedAt'] ?? log.createdAt)).getTime();
      if (Number.isNaN(at) || at >= new Date(dto.startedAt).getTime()) continue;
      const sets = Array.isArray(log['sets']) ? (log['sets'] as Record<string, unknown>[]) : [];
      for (const set of sets) {
        if (set['completed'] === false) continue;
        const kg = numberOrNull(set['kg']);
        if (kg == null) continue;
        if (priorBestKg[name] == null || kg > priorBestKg[name]) priorBestKg[name] = kg;
      }
    }
    const mine = measurements
      .filter((item) => item['userId'] === userId)
      .sort((left, right) => String(right['date'] ?? right.createdAt).localeCompare(String(left['date'] ?? left.createdAt)));
    const settled = settleWorkoutSession({
      startedAt: dto.startedAt,
      completedAt: dto.completedAt,
      pausedDurationMs: dto.pausedDurationMs,
      restDurationMs: dto.restDurationMs,
      sets: dto.sets.map((set) => ({
        exerciseName: set.exerciseName,
        weight: set.weight,
        reps: set.reps,
        status: set.status,
      })),
      priorBestKg,
      measurementKg: numberOrNull(mine[0]?.['weight']),
    });
    const updated = await this.store.update<Doc>(
      TENANT_COLLECTION.gymWorkoutSessions,
      id,
      ErrorCode.GYM_WORKOUT_NOT_FOUND,
      'Session not found',
      {
        status: 'completed',
        settled: true,
        startedAt: dto.startedAt,
        completedAt: dto.completedAt,
        pausedDurationMs: dto.pausedDurationMs,
        restDurationMs: dto.restDurationMs,
        // Plain copies: Firestore rejects the DTO class instances the validation pipe creates.
        sets: dto.sets.map((set) => omitUndefined({ ...set })),
        volumeKg: settled.volumeKg,
        prCount: settled.prCount,
        activeDurationMs: settled.activeDurationMs,
        calories: settled.calories,
        weekVolumeDeltaPercent: weekVolumeDelta(sessions, userId, String(current['planId'] ?? ''), settled.volumeKg, dto.completedAt),
        live: null,
      },
    );
    await this.refreshPlanProgress(String(current['planId'] ?? ''), [...sessions.filter((item) => item.id !== id), updated]);
    await this.unlockAchievements();
    const stats = await this.buildStats();
    return toWorkoutSession(updated, stats.streak);
  }

  async listAppointments() {
    const userId = this.store.userId();
    const items = await this.store.listBy<Doc>(TENANT_COLLECTION.gymPtAppointments, 'userId', userId);
    return items
      .filter((item) => item['userId'] === userId)
      .map(toAppointment)
      .sort((left, right) => right.at.localeCompare(left.at));
  }

  async cancelAppointment(id: string, dto: CancelMobileAppointmentDto) {
    const item = await this.store.getOrThrow<Doc>(
      TENANT_COLLECTION.gymPtAppointments,
      id,
      ErrorCode.GYM_PT_NOT_FOUND,
      'Appointment not found',
    );
    if (item['userId'] !== this.store.userId()) {
      throw new AppException(ErrorCode.GYM_PT_NOT_FOUND, 'Appointment not found');
    }
    if (item['status'] === 'cancelled') {
      return toAppointment(item);
    }
    const updated = await this.store.update<Doc>(
      TENANT_COLLECTION.gymPtAppointments,
      id,
      ErrorCode.GYM_PT_NOT_FOUND,
      'Appointment not found',
      {
        status: 'cancelled',
        cancellationReason: dto.cancellationReason ?? '',
      },
    );
    return toAppointment(updated);
  }

  async createAppointment(dto: CreateMobileAppointmentDto) {
    const member = await this.currentMember();
    const start = new Date(dto.appointmentTime).getTime();
    if (Number.isNaN(start)) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Invalid appointment time');
    }
    const duration = dto.duration ?? 60;
    const end = start + duration * 60_000;
    const trainerId = member.trainerId;
    const existing = trainerId
      ? await this.store.listBy<Doc>(TENANT_COLLECTION.gymPtAppointments, 'trainerId', trainerId)
      : await this.store.listBy<Doc>(TENANT_COLLECTION.gymPtAppointments, 'userId', member.uid);
    const conflict = existing.some((item) => {
      if (item['trainerId'] !== trainerId) return false;
      if (item['status'] === 'cancelled') return false;
      const otherStart = new Date(String(item['appointmentTime'])).getTime();
      const otherEnd = otherStart + Number(item['duration'] ?? 60) * 60_000;
      return start < otherEnd && end > otherStart;
    });
    if (conflict) {
      throw new AppException(ErrorCode.GYM_PT_CONFLICT, 'Trainer is not available at this time');
    }
    const created = await this.store.create<Doc>(TENANT_COLLECTION.gymPtAppointments, {
      userId: member.uid,
      trainerId,
      trainerName: member.trainerName,
      appointmentTime: new Date(start).toISOString(),
      duration,
      type: dto.type ?? 'PT',
      status: 'booked',
      notes: dto.notes ?? '',
    });
    return toAppointment(created);
  }

  async listNotifications() {
    const member = await this.currentMember();
    await this.ensureExpiryNotifications(member);
    const items = await this.store.memberNotifications<Doc>(member.uid);
    return items.slice(0, 100).map(toNotification);
  }

  async markAllNotificationsRead() {
    const unread = (await this.store.memberNotifications<Doc>(this.store.userId())).filter((item) => !item['readAt']);
    const readAt = new Date().toISOString();
    await this.store.patchNotifications(unread.slice(0, 200), { readAt, updatedAt: readAt });
    return { read: Math.min(unread.length, 200) };
  }

  registerDevice(dto: RegisterDeviceDto) {
    return this.push.registerDevice(this.store.tenantId(), this.store.userId(), 'member', {
      token: dto.token,
      platform: dto.platform,
      appVersion: dto.appVersion,
    });
  }

  unregisterDevice(token: string) {
    return this.push.unregisterDevice(this.store.tenantId(), this.store.userId(), token);
  }

  async markNotificationRead(id: string) {
    const item = await this.store.notification<Doc>(id);
    if (!item || item['userId'] !== this.store.userId()) {
      throw new AppException(ErrorCode.GYM_NOTIFICATION_NOT_FOUND, 'Notification not found');
    }
    const now = new Date().toISOString();
    const [updated] = await this.store.patchNotifications([item], { readAt: item['readAt'] || now, updatedAt: now, updatedBy: this.store.userId() });
    return toNotification(updated);
  }

  async listAnnouncements() {
    const items = await this.store.listBy<Doc>(TENANT_COLLECTION.gymCampaigns, 'status', 'active');
    return items
      .filter((item) => {
        if (item['status'] !== 'active') {
          return false;
        }
        const channels = Array.isArray(item['channels']) ? (item['channels'] as string[]) : [];
        return channels.includes('in_app');
      })
      .map((item) => ({
        id: item.id,
        title: String(item['title'] ?? item['name'] ?? 'Duyuru'),
        body: String(
          (item['messageTemplate'] as { inAppBody?: string } | undefined)?.inAppBody ??
            item['description'] ??
            '',
        ),
        validFrom: (item['validFrom'] as string | undefined) ?? null,
        validUntil: (item['validUntil'] as string | undefined) ?? null,
      }));
  }

  async listMeasurements() {
    const userId = this.store.userId();
    return (await this.store.listBy<Doc>(TENANT_COLLECTION.gymMeasurements, 'userId', userId))
      .filter((item) => item['userId'] === userId)
      .map(toMeasurement)
      .sort((left, right) => right.date.localeCompare(left.date));
  }

  async createMeasurement(dto: CreateMeasurementDto) {
    const created = await this.store.create<Doc>(TENANT_COLLECTION.gymMeasurements, {
      userId: this.store.userId(),
      date: dto.date || new Date().toISOString(),
      weight: dto.weight ?? null,
      height: dto.height ?? null,
      chest: dto.chest ?? null,
      waist: dto.waist ?? null,
      hips: dto.hips ?? null,
      bicep: dto.bicep ?? null,
      thigh: dto.thigh ?? null,
      calf: dto.calf ?? null,
      bodyFatPercentage: dto.bodyFatPercentage ?? null,
      muscleMassKg: dto.muscleMassKg ?? null,
      rightBicep: dto.rightBicep ?? null,
      leftBicep: dto.leftBicep ?? null,
      rightThigh: dto.rightThigh ?? null,
      leftThigh: dto.leftThigh ?? null,
      rightCalf: dto.rightCalf ?? null,
      leftCalf: dto.leftCalf ?? null,
      notes: dto.notes ?? null,
      bmi: computeBmi(dto.weight ?? null, dto.height ?? null),
    });
    return toMeasurement(created);
  }

  async listProgressPhotos() {
    const userId = this.store.userId();
    return (await this.store.listBy<Doc>(TENANT_COLLECTION.gymBodyPhotos, 'userId', userId))
      .filter((item) => item['userId'] === userId)
      .map(toPhoto)
      .sort((left, right) => right.takenAt.localeCompare(left.takenAt));
  }

  async createProgressPhoto(dto: CreateProgressPhotoDto) {
    const created = await this.store.create<Doc>(TENANT_COLLECTION.gymBodyPhotos, {
      userId: this.store.userId(),
      pose: dto.pose,
      storagePath: dto.storagePath,
      contentType: dto.contentType ?? 'image/jpeg',
      takenAt: dto.takenAt || new Date().toISOString(),
    });
    return toPhoto(created);
  }

  async deleteProgressPhoto(id: string) {
    const item = await this.store.getOrThrow<Doc>(
      TENANT_COLLECTION.gymBodyPhotos,
      id,
      ErrorCode.GYM_PHOTO_NOT_FOUND,
      'Photo not found',
    );
    if (item['userId'] !== this.store.userId()) {
      throw new AppException(ErrorCode.GYM_PHOTO_NOT_FOUND, 'Photo not found');
    }
    return this.store.softDelete(TENANT_COLLECTION.gymBodyPhotos, id, ErrorCode.GYM_PHOTO_NOT_FOUND, 'Photo not found');
  }

  /** Program requests only: the list older app builds read. */
  async listProgramRequests() {
    return (await this.listRequests()).filter((item) => item.type === 'program');
  }

  /** Everything the member asked the trainers for, newest first. */
  async listRequests() {
    const items = await this.store.listBy<Doc>(TENANT_COLLECTION.gymProgramRequests, 'userId', this.store.userId());
    return items.map((item) => toProgramRequest(item)).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  createProgramRequest(dto: CreateProgramRequestDto) {
    return this.createRequest({ type: 'program', goal: dto.goal, daysPerWeek: dto.daysPerWeek, message: dto.notes });
  }

  /**
   * A request to the gym's trainers. It goes to the member's own trainer when there is one;
   * otherwise (and always for a call for help on the floor) every trainer of the gym sees it.
   * One open request per kind at a time.
   */
  async createRequest(dto: CreateMemberRequestDto) {
    const member = await this.currentMember();
    const goal = dto.goal?.trim() ?? '';
    const message = dto.message?.trim() ?? '';
    if (dto.type === 'program' && (!goal || !dto.daysPerWeek)) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Hedef ve haftalık gün sayısı gerekli.');
    }
    if (dto.type === 'program_change' && !message) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Programda neyin değişmesini istediğini yaz.');
    }
    const existing = await this.store.listBy<Doc>(TENANT_COLLECTION.gymProgramRequests, 'userId', member.uid);
    if (existing.some((item) => requestType(item) === dto.type && isOpenRequest(item))) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, OPEN_REQUEST_MESSAGE[dto.type]);
    }
    const plan = dto.planId ? await this.ownWorkout(dto.planId).catch(() => null) : null;
    const created = await this.store.create<Doc>(TENANT_COLLECTION.gymProgramRequests, {
      userId: member.uid,
      memberName: member.displayName,
      trainerId: member.trainerId ?? null,
      trainerName: member.trainerName ?? null,
      type: dto.type,
      goal,
      daysPerWeek: dto.daysPerWeek ?? 0,
      notes: message,
      message,
      context: {
        planId: plan?.id ?? null,
        planTitle: plan ? String(plan['title'] ?? '') : null,
        dayName: dto.dayName?.trim() || null,
        exerciseName: dto.exerciseName?.trim() || null,
        sessionId: dto.sessionId ?? null,
      },
      status: 'pending',
      planId: null,
      reply: null,
      resolvedAt: null,
    });
    const urgent = dto.type === 'floor_help';
    const where = [dto.exerciseName?.trim(), dto.dayName?.trim()].filter(Boolean).join(' · ');
    this.push.notifyStaff(
      this.store.tenantId(),
      urgent || !member.trainerId ? null : await this.trainerUserIds(member.trainerId),
      {
        type: 'request_new',
        title: urgent ? `${member.displayName} yardım istiyor` : `${REQUEST_LABELS[dto.type]}: ${member.displayName}`,
        body: (urgent ? where || message : message || goal) || REQUEST_LABELS[dto.type],
        data: { requestId: created.id, memberId: member.uid, requestType: dto.type },
        urgent,
      },
    );
    return toProgramRequest(created);
  }

  /** The member withdraws a request that nobody has closed yet. */
  async cancelRequest(id: string) {
    const item = await this.store.getOrThrow<Doc>(
      TENANT_COLLECTION.gymProgramRequests,
      id,
      ErrorCode.GYM_WORKOUT_NOT_FOUND,
      'Request not found',
    );
    if (item['userId'] !== this.store.userId()) {
      throw new AppException(ErrorCode.GYM_WORKOUT_NOT_FOUND, 'Request not found');
    }
    const status = nextRequestStatus(requestStatus(item), 'cancel');
    if (!status) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Bu istek zaten sonuçlanmış.');
    }
    const updated = await this.store.update<Doc>(
      TENANT_COLLECTION.gymProgramRequests,
      id,
      ErrorCode.GYM_WORKOUT_NOT_FOUND,
      'Request not found',
      { status, resolvedAt: new Date().toISOString() },
    );
    return toProgramRequest(updated);
  }

  async trainer() {
    const member = await this.currentMember();
    if (!member.trainerId) {
      return null;
    }
    try {
      const staff = await this.staff.getByIdOrThrow(member.trainerId);
      return {
        id: staff.id,
        displayName: staff.displayName,
        title: staff.title,
        specialties: staff.specialties ?? [],
        photoURL: staff.avatarUrl,
        branchName: staff.branchName,
      };
    } catch {
      return {
        id: member.trainerId,
        displayName: member.trainerName ?? 'Antrenör',
        title: 'Antrenör',
        specialties: [] as string[],
        photoURL: null as string | null,
        branchName: member.branchName,
      };
    }
  }

  /**
   * Weekly classes with the member's state for the next session of each: booked, waitlisted and
   * how many places are taken in that session (class booking service).
   */
  async listClasses() {
    const userId = this.store.userId();
    const [schedules, bookings, waitlist] = await Promise.all([
      this.store.listBy<Doc>(TENANT_COLLECTION.gymClassSchedules, 'status', 'active'),
      // Only bookings from today on (the screen shows each class's next session).
      this.store.listFrom<Doc>(TENANT_COLLECTION.gymClassBookings, 'sessionDate', istanbulDate(new Date())),
      this.store.listBy<Doc>(TENANT_COLLECTION.gymClassWaitlist, 'userId', userId),
    ]);
    const active = (item: Doc) => item['attendanceStatus'] === 'booked' || item['attendanceStatus'] === 'checked-in';
    return schedules
      .filter((item) => item['status'] === 'active')
      .map((item) => {
        const dayOfWeek = Number(item['dayOfWeek'] ?? 1);
        const startTime = String(item['startTime'] ?? '');
        const sessionDate = nextSessionDate(dayOfWeek, startTime);
        const session = bookings.filter(
          (b) => b['classScheduleId'] === item.id && b['sessionDate'] === sessionDate && active(b),
        );
        const mine = session.find((b) => b['userId'] === userId);
        return {
          id: item.id,
          name: String(item['name'] ?? 'Ders'),
          instructorName: String(item['instructorName'] ?? ''),
          dayOfWeek,
          startTime,
          endTime: String(item['endTime'] ?? ''),
          sessionDate,
          capacity: Number(item['capacity'] ?? 0),
          taken: session.length,
          booked: !!mine,
          bookingId: mine?.id ?? null,
          waitlisted: waitlist.some(
            (w) =>
              w['userId'] === userId &&
              w['classScheduleId'] === item.id &&
              (!w['sessionDate'] || w['sessionDate'] === sessionDate),
          ),
        };
      });
  }

  async listClassBookings() {
    const userId = this.store.userId();
    return (await this.store.listBy<Doc>(TENANT_COLLECTION.gymClassBookings, 'userId', userId))
      .filter((item) => item['userId'] === userId)
      .map((item) => ({
        id: item.id,
        classScheduleId: String(item['classScheduleId'] ?? ''),
        className: String(item['className'] ?? ''),
        status: String(item['attendanceStatus'] ?? 'booked'),
        sessionDate: (item['sessionDate'] as string | undefined) ?? null,
        startTime: (item['startTime'] as string | undefined) ?? null,
        bookingDate: String(item['bookingDate'] ?? item.createdAt),
      }));
  }

  async listPayments() {
    const userId = this.store.userId();
    const [wallet, sales, accounting] = await Promise.all([
      this.store.listBy<Doc>(TENANT_COLLECTION.gymWalletTx, 'userId', userId),
      this.store.listBy<Doc>(TENANT_COLLECTION.gymShopSales, 'userId', userId),
      this.store.listBy<Doc>(TENANT_COLLECTION.gymAccountingEntries, 'userId', userId),
    ]);
    const items = [
      ...wallet
        .filter((item) => item['userId'] === userId)
        .map((item) => ({
          id: item.id,
          source: 'wallet',
          title: String(item['description'] ?? 'Cüzdan'),
          amount: Number(item['amount'] ?? 0),
          type: String(item['type'] ?? 'deposit'),
          at: item.createdAt,
        })),
      ...sales
        .filter((item) => item['userId'] === userId)
        .map((item) => ({
          id: item.id,
          source: 'shop',
          title: String(item['productName'] ?? item['description'] ?? 'Satış'),
          amount: Number(item['totalAmount'] ?? item['amount'] ?? 0),
          type: 'debit',
          at: String(item['saleDate'] ?? item.createdAt),
        })),
      ...accounting
        .filter((item) => item['userId'] === userId)
        .map((item) => ({
          id: item.id,
          source: 'membership',
          title: String(item['description'] ?? item['category'] ?? 'Üyelik'),
          amount: Number(item['amount'] ?? 0),
          type: String(item['type'] ?? 'income'),
          at: item.createdAt,
        })),
    ].sort((left, right) => right.at.localeCompare(left.at));
    const member = await this.currentMember();
    return { walletBalance: member.walletBalance ?? 0, items };
  }

  async listPackages() {
    const items = await this.packages.list({});
    return items
      .filter((item) => item.status === 'active' && !item.isHidden)
      .map((item) => ({
        id: item.id,
        name: item.name,
        price: item.price,
        durationDays: item.durationDays,
        features: item.features ?? [],
        description: item.description,
      }));
  }

  async listCampaigns() {
    return this.listAnnouncements();
  }

  async getNutrition() {
    const userId = this.store.userId();
    const plans = (await this.store.listBy<Doc>(TENANT_COLLECTION.gymNutritionPlans, 'userId', userId))
      .filter((item) => item['userId'] === userId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const plan = plans[0] ?? null;
    if (!plan) {
      return { plan: null, logs: [] as ReturnType<typeof toMealLog>[], totals: { kcal: 0, protein: 0, carbs: 0, fat: 0 } };
    }
    const today = new Date().toISOString().slice(0, 10);
    const logs = (await this.store.listBy<Doc>(TENANT_COLLECTION.gymMealLogs, 'userId', userId)).filter(
      (item) => item['userId'] === userId && String(item['date'] ?? '').startsWith(today),
    );
    const meals = Array.isArray(plan['meals']) ? (plan['meals'] as Record<string, unknown>[]) : [];
    const taken = new Set(logs.map((item) => Number(item['mealIndex'])));
    const totals = meals.reduce(
      (acc: { kcal: number; protein: number; carbs: number; fat: number }, meal, index) => {
        if (!taken.has(index)) {
          return acc;
        }
        acc.kcal += Number(meal['kcal'] ?? 0);
        acc.protein += Number(meal['protein'] ?? 0);
        acc.carbs += Number(meal['carbs'] ?? 0);
        acc.fat += Number(meal['fat'] ?? 0);
        return acc;
      },
      { kcal: 0, protein: 0, carbs: 0, fat: 0 },
    );
    return {
      plan: {
        id: plan.id,
        title: String(plan['title'] ?? 'Beslenme programı'),
        targets: {
          kcal: Number(plan['kcal'] ?? 0),
          protein: Number(plan['protein'] ?? 0),
          carbs: Number(plan['carbs'] ?? 0),
          fat: Number(plan['fat'] ?? 0),
          waterMl: Number(plan['waterMl'] ?? 2500),
        },
        meals: meals.map((meal, index) => ({
          index,
          name: String(meal['name'] ?? `Öğün ${index + 1}`),
          time: String(meal['time'] ?? ''),
          items: Array.isArray(meal['items']) ? meal['items'] : [],
          kcal: Number(meal['kcal'] ?? 0),
          protein: Number(meal['protein'] ?? 0),
          carbs: Number(meal['carbs'] ?? 0),
          fat: Number(meal['fat'] ?? 0),
          taken: taken.has(index),
        })),
      },
      logs: logs.map(toMealLog),
      totals,
    };
  }

  async logMeal(dto: CreateMealLogDto) {
    const nutrition = await this.getNutrition();
    if (!nutrition.plan) {
      throw new AppException(ErrorCode.GYM_NUTRITION_NOT_FOUND, 'Nutrition plan not found');
    }
    const created = await this.store.create<Doc>(TENANT_COLLECTION.gymMealLogs, {
      userId: this.store.userId(),
      planId: dto.planId ?? nutrition.plan.id,
      mealIndex: dto.mealIndex,
      date: (dto.date || new Date().toISOString()).slice(0, 10),
    });
    return toMealLog(created);
  }

  async listWater(date?: string) {
    const userId = this.store.userId();
    const day = (date || new Date().toISOString()).slice(0, 10);
    const items = (await this.store.listBy<Doc>(TENANT_COLLECTION.gymWaterLogs, 'userId', userId)).filter((item) => {
      if (item['userId'] !== userId) {
        return false;
      }
      return String(item['date'] ?? item.createdAt).startsWith(day);
    });
    const totalMl = items.reduce((sum, item) => sum + Number(item['amount'] ?? item['amountMl'] ?? 0), 0);
    const member = await this.currentMember();
    const targetMl = Number((member as GymMember & { waterTargetMl?: number }).waterTargetMl ?? 2500);
    return {
      date: day,
      totalMl,
      targetMl,
      items: items.map((item) => ({
        id: item.id,
        amountMl: Number(item['amount'] ?? item['amountMl'] ?? 0),
        at: String(item['date'] ?? item.createdAt),
      })),
    };
  }

  async addWater(dto: CreateWaterLogDto) {
    const created = await this.store.create<Doc>(TENANT_COLLECTION.gymWaterLogs, {
      userId: this.store.userId(),
      amount: dto.amountMl,
      amountMl: dto.amountMl,
      unit: 'ml',
      date: dto.date || new Date().toISOString(),
      notes: dto.notes,
    });
    return this.listWater(String(created['date'] ?? created.createdAt).slice(0, 10));
  }

  async stats() {
    return this.buildStats();
  }

  async listAchievements() {
    await this.unlockAchievements();
    const userId = this.store.userId();
    const unlocked = (await this.store.listBy<Doc>(TENANT_COLLECTION.gymMemberAchievements, 'userId', userId)).filter(
      (item) => item['userId'] === userId,
    );
    const byId = new Map(unlocked.map((item) => [String(item['achievementId']), item]));
    return ACHIEVEMENT_DEFS.map((def) => ({
      id: def.id,
      title: def.title,
      description: def.description,
      unlocked: byId.has(def.id),
      unlockedAt: byId.get(def.id)?.createdAt ?? null,
    }));
  }

  async getOrCreateThread() {
    const member = await this.currentMember();
    const threads = await this.store.listBy<Doc>(TENANT_COLLECTION.gymThreads, 'memberId', member.uid);
    const existing = threads.find(
      (item) => item['memberId'] === member.uid && item['trainerId'] === (member.trainerId ?? ''),
    );
    if (existing) {
      return toThread(existing);
    }
    const created = await this.store.create<Doc>(TENANT_COLLECTION.gymThreads, {
      memberId: member.uid,
      trainerId: member.trainerId,
      trainerName: member.trainerName,
      lastMessageAt: null,
    });
    return toThread(created);
  }

  async listMessages(threadId: string) {
    const thread = await this.ownThread(threadId);
    return (await this.store.listBy<Doc>(TENANT_COLLECTION.gymMessages, 'threadId', thread.id))
      .filter((item) => item['threadId'] === thread.id)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .map(toMessage);
  }

  async sendMessage(threadId: string, dto: SendMessageDto) {
    const thread = await this.ownThread(threadId);
    const body = dto.body.trim();
    if (!body) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Message cannot be empty');
    }
    const created = await this.store.create<Doc>(TENANT_COLLECTION.gymMessages, {
      threadId: thread.id,
      senderId: this.store.userId(),
      body,
    });
    await this.store.update(
      TENANT_COLLECTION.gymThreads,
      thread.id,
      ErrorCode.GYM_THREAD_NOT_FOUND,
      'Thread not found',
      { lastMessageAt: created.createdAt },
    );
    await this.store.createNotification({
      userId: this.store.userId(),
      type: 'new_message',
      title: 'Mesaj gönderildi',
      body: body.slice(0, 120),
      readAt: new Date().toISOString(),
    });
    return toMessage(created);
  }

  async renewMembership(dto: RenewMembershipDto) {
    const member = await this.currentMember();
    // Same rule as the member's package list: inactive or hidden packages cannot be bought by id.
    const pkg = (await this.packages.list({})).find(
      (item) => item.id === dto.packageId && item.status === 'active' && !item.isHidden,
    );
    if (!pkg) {
      throw new AppException(ErrorCode.GYM_PACKAGE_NOT_FOUND, 'Package not found');
    }
    const amount = Number(pkg.price ?? 0);
    const current = Number(member.walletBalance ?? 0);
    if (current < amount) {
      throw new AppException(ErrorCode.GYM_WALLET_INSUFFICIENT, 'Insufficient wallet balance');
    }
    const now = new Date();
    let base = now;
    if (member.membershipStatus === 'active' && member.membershipEndsAt) {
      const currentEnd = new Date(member.membershipEndsAt);
      if (currentEnd.getTime() > now.getTime()) {
        base = currentEnd;
      }
    }
    const ends = new Date(base.getTime());
    ends.setDate(ends.getDate() + Number(pkg.durationDays ?? 30));
    const renewed = await this.members.save({
      ...member,
      walletBalance: current - amount,
      membershipStatus: 'active',
      packageLabel: pkg.name,
      packagePrice: amount,
      membershipStartsAt: now.toISOString(),
      membershipEndsAt: ends.toISOString(),
      ...packageCredits(pkg),
    });
    await this.accessSync.syncMemberSafely(renewed);
    await this.store.create(TENANT_COLLECTION.gymWalletTx, {
      userId: member.uid,
      type: 'debit',
      amount,
      description: `${pkg.name} yenileme`,
      referenceType: 'package',
      status: 'completed',
      paymentMethod: 'wallet',
    });
    await this.store.create(TENANT_COLLECTION.gymAccountingEntries, {
      type: 'income',
      amount,
      category: 'membership',
      userId: member.uid,
      description: `${pkg.name} yenileme`,
      referenceId: pkg.id,
      referenceType: 'membership',
      paymentMethod: 'wallet',
      // The ledger reads by entryDate: without it this income never showed in the kasa period views.
      entryDate: now.toISOString(),
    });
    return this.membership();
  }

  createPaymentIntent(dto: PaymentIntentDto) {
    return {
      status: 'not_implemented',
      provider: dto.provider ?? null,
      packageId: dto.packageId,
      message: 'Kartla ödeme için POST /gym/mobile/payments/checkout kullanılır.',
    };
  }

  private currentMember() {
    return this.members.getByIdOrThrow(this.store.userId());
  }

  private async ownSession(id: string) {
    const item = await this.store.getOrThrow<Doc>(
      TENANT_COLLECTION.gymWorkoutSessions,
      id,
      ErrorCode.GYM_WORKOUT_NOT_FOUND,
      'Session not found',
    );
    if (item['userId'] !== this.store.userId()) {
      throw new AppException(ErrorCode.GYM_WORKOUT_NOT_FOUND, 'Session not found');
    }
    return item;
  }

  /** The member's per-exercise history (manual workout logs plus completed live sessions) and their sessions. */
  private async performanceHistory() {
    const userId = this.store.userId();
    const [logs, sessions] = await Promise.all([
      this.store.listBy<Doc>(TENANT_COLLECTION.gymWorkoutLogs, 'userId', userId),
      this.store.listBy<Doc>(TENANT_COLLECTION.gymWorkoutSessions, 'userId', userId),
    ]);
    return {
      history: [...logs.filter((item) => item['userId'] === userId), ...sessionPerformance(sessions, userId)],
      sessions: sessions.filter((item) => item['userId'] === userId),
    };
  }

  /** The member's own access log, newest first; reads only their rows, never the whole log. */
  private async memberAccessLogs(userId: string): Promise<Doc[]> {
    const at = (item: Doc) => String(item['timestamp'] ?? item.createdAt);
    return (await this.store.memberAccessLogs<Doc>(userId, ACCESS_LOG_LIMIT)).sort(
      (left, right) => at(right).localeCompare(at(left)),
    );
  }

  /**
   * The member's presence document. A member who has none yet (they last used the turnstile
   * before presence was tracked) gets one built from their access log, once.
   */
  private async presenceState(userId: string, knownLogs?: Doc[]): Promise<PresenceState> {
    const tenantId = this.store.tenantId();
    const stored = await this.presenceStore.get(tenantId, userId);
    if (stored) return stored;
    const state = presenceFromLogs(knownLogs ?? (await this.memberAccessLogs(userId)));
    await this.presenceStore.save(tenantId, userId, state).catch(() => undefined);
    return state;
  }

  /**
   * Recounts the plan's progress counters after a workout, and tells the member and the trainer
   * when that workout was the one that reached the plan's target. The plan itself stays as it is.
   */
  private async refreshPlanProgress(planId: string, sessions: Doc[]): Promise<void> {
    if (!planId) return;
    try {
      const userId = this.store.userId();
      const snapshot = await this.store.collection(TENANT_COLLECTION.gymWorkoutPlans).doc(planId).get();
      const plan = snapshot.exists ? (snapshot.data() as Doc) : null;
      if (!plan || isDeleted(plan)) return;
      const stats = statsFromSessions(planId, sessions.filter((item) => item['userId'] === userId));
      await savePlanStats(this.store, planId, stats);
      const progress = planProgress(plan, stats);
      if (progress.targetSessions === null || stats.completedSessions !== progress.targetSessions) return;
      const tenantId = this.store.tenantId();
      const title = String(plan['title'] ?? 'Program');
      const member = await this.currentMember();
      await this.push.notifyMember(tenantId, userId, {
        type: 'program_target_reached',
        title: 'Program hedefine ulaştın',
        body: `"${title}" programındaki ${progress.targetSessions} antrenmanı tamamladın. Devam edebilir ya da antrenöründen yeni program isteyebilirsin.`,
        data: { planId },
      });
      this.push.notifyStaff(tenantId, await this.trainerUserIds(member.trainerId, plan['trainerId'] as string | null), {
        type: 'program_target_reached',
        title: `${member.displayName} programını tamamladı`,
        body: `"${title}" · ${progress.targetSessions} antrenman. Yeni program ya da süre uzatma bekliyor olabilir.`,
        data: { memberId: userId, planId },
      });
    } catch {
      // The workout itself is saved; the counters are rebuilt the next time the plan is read.
    }
  }

  /**
   * Accounts to push to for a trainer reference: members point at the staff record, plans written
   * in the panel at the trainer's sign-in id, so both are tried.
   */
  private async trainerUserIds(...references: (string | null | undefined)[]): Promise<string[]> {
    const ids = new Set<string>();
    for (const reference of references) {
      if (!reference) continue;
      ids.add(reference);
      const staff = await this.staff.getByIdOrThrow(reference).catch(() => null);
      if (staff?.userId) ids.add(staff.userId);
    }
    return [...ids];
  }

  private async ownWorkout(id: string) {
    const plan = await this.store.getOrThrow<Doc>(
      TENANT_COLLECTION.gymWorkoutPlans,
      id,
      ErrorCode.GYM_WORKOUT_NOT_FOUND,
      'Workout not found',
    );
    if (plan['userId'] !== this.store.userId()) {
      throw new AppException(ErrorCode.GYM_WORKOUT_NOT_FOUND, 'Workout not found');
    }
    return plan;
  }

  private membershipSummary(member: GymMember) {
    const daysLeft = daysRemaining(member.membershipEndsAt);
    return {
      status: member.membershipStatus,
      type: member.packageLabel,
      daysLeft,
      endsAt: member.membershipEndsAt,
      startsAt: member.membershipStartsAt,
    };
  }

  private async findPackage(member: GymMember): Promise<GymPackage | null> {
    if (!member.packageLabel) {
      return null;
    }
    const packages = await this.packages.list({});
    return packages.find((item) => item.name === member.packageLabel) ?? null;
  }

  private async ensureExpiryNotifications(member: GymMember) {
    const daysLeft = daysRemaining(member.membershipEndsAt);
    if (daysLeft == null || ![1, 3, 7].includes(daysLeft)) {
      return;
    }
    const type = `membership_expiry_${daysLeft}`;
    // Only this member's notifications (this used to read every member's, on every app open).
    const existing = await this.store.memberNotifications<Doc>(member.uid);
    if (existing.some((item) => item['type'] === type)) {
      return;
    }
    await this.store.createNotification({
      userId: member.uid,
      type,
      title: 'Üyeliğin bitiyor',
      body: `Üyeliğinin bitmesine ${daysLeft} gün kaldı.`,
      readAt: null,
    });
  }

  private async ownThread(id: string) {
    const thread = await this.store.getOrThrow<Doc>(
      TENANT_COLLECTION.gymThreads,
      id,
      ErrorCode.GYM_THREAD_NOT_FOUND,
      'Thread not found',
    );
    if (thread['memberId'] !== this.store.userId()) {
      throw new AppException(ErrorCode.GYM_THREAD_NOT_FOUND, 'Thread not found');
    }
    return thread;
  }

  private monthlyProgressFor(userId: string, visitsThisMonth: number, measurements: Doc[]) {
    return this.buildStats(userId, visitsThisMonth, measurements);
  }

  private async buildStats(userId = this.store.userId(), visitsThisMonth?: number, measurements?: Doc[]) {
    const [access, measureDocs, sessions] = await Promise.all([
      this.store.memberAccessLogs<Doc>(userId),
      measurements ? Promise.resolve(measurements) : this.store.listBy<Doc>(TENANT_COLLECTION.gymMeasurements, 'userId', userId),
      this.store.listBy<Doc>(TENANT_COLLECTION.gymWorkoutSessions, 'userId', userId),
    ]);
    const month = monthPrefix();
    const myWorkouts = sessions.filter(
      (item) =>
        item['userId'] === userId &&
        item['status'] === 'completed' &&
        String(item['completedAt'] ?? '').startsWith(month),
    );
    const myAccess = access.filter((item) => isGrantedIn(item, userId));
    const visitsMonth = visitsThisMonth ?? countVisitsThisMonth(access, userId);
    const dates = [
      ...sessions
        .filter((item) => item['userId'] === userId && item['status'] === 'completed')
        .map((item) => String(item['completedAt'] ?? item.createdAt)),
      ...myAccess.map((item) => String(item['timestamp'] ?? item.createdAt)),
    ];
    const mine = measureDocs.filter((item) => item['userId'] === userId);
    const sorted = [...mine].sort((left, right) =>
      String(right['date'] ?? right.createdAt).localeCompare(String(left['date'] ?? left.createdAt)),
    );
    const latest = sorted[0];
    const previous = sorted[1];
    const weightDelta =
      latest && previous ? Number(latest['weight'] ?? 0) - Number(previous['weight'] ?? 0) : 0;
    const workouts = myWorkouts.length;
    const streak = computeStreak(dates);
    const goalPercent = Math.min(100, Math.round((Math.max(workouts, visitsMonth) / 20) * 100));
    return {
      workouts,
      visits: visitsMonth,
      visitsTotal: myAccess.length,
      streak,
      weightDelta: Math.round(weightDelta * 10) / 10,
      goalPercent,
    };
  }

  private async unlockAchievements() {
    const stats = await this.buildStats();
    const userId = this.store.userId();
    const existing = (await this.store.listBy<Doc>(TENANT_COLLECTION.gymMemberAchievements, 'userId', userId)).filter(
      (item) => item['userId'] === userId,
    );
    const have = new Set(existing.map((item) => String(item['achievementId'])));
    const values: Record<string, number> = {
      workouts: stats.workouts,
      streak: stats.streak,
      visitsMonth: stats.visits,
      visitsTotal: stats.visitsTotal,
    };
    for (const def of ACHIEVEMENT_DEFS) {
      if (have.has(def.id)) {
        continue;
      }
      if ((values[def.metric] ?? 0) >= def.threshold) {
        await this.store.create(TENANT_COLLECTION.gymMemberAchievements, {
          userId,
          achievementId: def.id,
        });
      }
    }
  }
}

export function daysRemaining(endsAt: string | null): number | null {
  if (!endsAt) {
    return null;
  }
  const end = new Date(endsAt).getTime();
  if (Number.isNaN(end)) {
    return null;
  }
  return Math.max(0, Math.ceil((end - Date.now()) / 86_400_000));
}

function firstName(displayName: string): string {
  return displayName.trim().split(/\s+/)[0] || displayName;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function countFreezeNotes(notes: string | null): number {
  if (!notes) {
    return 0;
  }
  return (notes.match(/\[Donduruldu\]/g) ?? []).length;
}

function isGrantedIn(item: Doc, userId: string): boolean {
  return item['userId'] === userId && item['status'] === 'granted' && item['direction'] !== 'out';
}

export function countVisitsThisMonth(logs: Doc[], userId: string): number {
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  return logs.filter((item) => {
    if (!isGrantedIn(item, userId)) {
      return false;
    }
    return String(item['timestamp'] ?? item.createdAt).startsWith(month);
  }).length;
}

function countVisitsSince(logs: Doc[], userId: string, since: string | null): number {
  const start = since ? new Date(since).getTime() : 0;
  return logs.filter((item) => {
    if (!isGrantedIn(item, userId)) {
      return false;
    }
    const time = new Date(String(item['timestamp'] ?? item.createdAt)).getTime();
    return !Number.isNaN(time) && time >= start;
  }).length;
}

/**
 * Completed live-session sets as workout-log-shaped entries (one per exercise), so the
 * "previous" values and PR checks also see workouts done with the live session screen.
 */
export function sessionPerformance(sessions: Doc[], userId: string): Doc[] {
  const entries: Doc[] = [];
  for (const session of sessions) {
    if (session['userId'] !== userId || session['status'] !== 'completed') continue;
    const sets = Array.isArray(session['sets']) ? (session['sets'] as Record<string, unknown>[]) : [];
    const byExercise = new Map<string, Doc>();
    for (const set of sets) {
      const exerciseName = String(set['exerciseName'] ?? '');
      if (!exerciseName) continue;
      const exerciseId = (set['exerciseId'] as string | undefined) || null;
      const key = exerciseId ?? exerciseName;
      let entry = byExercise.get(key);
      if (!entry) {
        entry = {
          ...session,
          id: `${session.id}:${key}`,
          exerciseName,
          exerciseId,
          performedAt: String(session['completedAt'] ?? session.createdAt),
          sets: [],
        } as Doc;
        byExercise.set(key, entry);
      }
      (entry['sets'] as Record<string, unknown>[]).push({
        setIndex: set['index'],
        kg: set['weight'],
        reps: set['reps'],
        completed: set['status'] === 'completed',
      });
    }
    entries.push(...byExercise.values());
  }
  return entries;
}

/** The active plan trained most recently (else the newest), and the day after the last one trained. */
export function pickTodayWorkout(activePlans: Doc[], completedSessions: Doc[]) {
  if (!activePlans.length) return null;
  const lastSession = completedSessions.find((session) => activePlans.some((plan) => plan.id === session['planId']));
  const plan = activePlans.find((item) => item.id === lastSession?.['planId']) ?? activePlans[0];
  const { days } = planContent(plan);
  const lastForPlan = completedSessions.find((session) => session['planId'] === plan.id && session['dayId']);
  const day = nextPlanDay(days, lastForPlan ? String(lastForPlan['dayId']) : null);
  return {
    planId: plan.id,
    title: String(plan['title'] ?? 'Antrenman'),
    trainerName: (plan['trainerName'] as string | null) ?? null,
    createdByMember: plan['createdByMember'] === true,
    dayId: day?.id ?? null,
    dayName: day ? day.name || `${day.order}. Gün` : null,
    dayOrder: day?.order ?? null,
    dayCount: days.length,
    exerciseCount: day?.exercises.length ?? 0,
    muscleGroups: day ? [...new Set(day.exercises.map((exercise) => exercise.muscleGroup).filter(Boolean))] : [],
  };
}

export function weekStart(now = Date.now()): number {
  const local = new Date(now + WEEK_TZ_OFFSET_MS);
  const daysSinceMonday = (local.getUTCDay() + 6) % 7;
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return midnight - daysSinceMonday * 86_400_000 - WEEK_TZ_OFFSET_MS;
}

export function summarizeWeek(completedSessions: Doc[], target: number, now = Date.now()) {
  const start = weekStart(now);
  const thisWeek = completedSessions.filter((session) => {
    const at = new Date(String(session['completedAt'] ?? '')).getTime();
    return !Number.isNaN(at) && at >= start && at <= now;
  });
  return {
    target,
    done: thisWeek.length,
    volumeKg: Math.round(thisWeek.reduce((sum, session) => sum + (numberOrNull(session['volumeKg']) ?? 0), 0)),
    activeDurationMs: thisWeek.reduce((sum, session) => sum + (numberOrNull(session['activeDurationMs']) ?? 0), 0),
  };
}

/** The exercise's entries before `before`, matched by catalog id first, then by name. */
function exerciseHistory(logs: Doc[], exerciseName: string, before?: string, exerciseId?: string | null) {
  const cutoff = before ? new Date(before).getTime() : Number.POSITIVE_INFINITY;
  return logs
    .filter((item) =>
      exerciseId && item['exerciseId']
        ? item['exerciseId'] === exerciseId
        : String(item['exerciseName'] ?? '') === exerciseName,
    )
    .filter((item) => {
      const time = new Date(String(item['performedAt'] ?? item.createdAt)).getTime();
      return !Number.isNaN(time) && time < cutoff;
    });
}

/** Heaviest completed set ever: the weight record a new set has to beat to count as a PR. */
export function previousSet(logs: Doc[], exerciseName: string, before?: string, exerciseId?: string | null) {
  const mine = exerciseHistory(logs, exerciseName, before, exerciseId);
  let maxKg: number | null = null;
  let reps: number | null = null;
  let at: string | null = null;
  for (const item of mine) {
    const sets = Array.isArray(item['sets']) ? (item['sets'] as Record<string, unknown>[]) : [];
    for (const set of sets) {
      if (set['completed'] === false) {
        continue;
      }
      const kg = numberOrNull(set['kg']);
      if (kg == null) {
        continue;
      }
      if (maxKg == null || kg > maxKg) {
        maxKg = kg;
        reps = numberOrNull(set['reps']);
        at = String(item['performedAt'] ?? item.createdAt);
      }
    }
  }
  if (maxKg == null) {
    return null;
  }
  return { kg: maxKg, reps, at };
}

/** Top set of the most recent time the exercise was done: the weight to start from next time. */
export function lastSet(logs: Doc[], exerciseName: string, before?: string, exerciseId?: string | null) {
  const performedAt = (item: Doc) => String(item['performedAt'] ?? item.createdAt);
  const latest = exerciseHistory(logs, exerciseName, before, exerciseId).sort((left, right) =>
    performedAt(right).localeCompare(performedAt(left)),
  )[0];
  return latest ? previousSet([latest], exerciseName, undefined, exerciseId) : null;
}

export function toWorkoutSummary(item: Doc, progress: PlanProgress | null = null) {
  return {
    id: item.id,
    title: String(item['title'] ?? 'Program'),
    status: String(item['status'] ?? 'active'),
    trainerName: (item['trainerName'] as string | null) ?? null,
    startDate: (item['startDate'] as string | undefined) ?? item.createdAt,
    endDate: (item['endDate'] as string | null | undefined) ?? null,
    exerciseCount: Array.isArray(item['exercises']) ? item['exercises'].length : 0,
    dayCount: planContent(item).days.length,
    trainerId: (item['trainerId'] as string | null) ?? null,
    createdByMember: item['createdByMember'] === true,
    durationWeeks: numberOrNull(item['durationWeeks']),
    targetDaysPerWeek: numberOrNull(item['targetDaysPerWeek']),
    progress,
  };
}

export function toWorkoutSession(item: Doc, streak: number | null) {
  const calories = item['calories'];
  return {
    id: item.id,
    planId: String(item['planId'] ?? ''),
    title: (item['planTitle'] as string | null) ?? null,
    dayId: (item['dayId'] as string | null) ?? null,
    dayName: (item['dayName'] as string | null) ?? null,
    status: String(item['status'] ?? 'active'),
    startedAt: (item['startedAt'] as string | null) ?? item.createdAt,
    completedAt: (item['completedAt'] as string | null) ?? null,
    pausedDurationMs: numberOrNull(item['pausedDurationMs']) ?? 0,
    restDurationMs: numberOrNull(item['restDurationMs']) ?? 0,
    activeDurationMs: numberOrNull(item['activeDurationMs']),
    volumeKg: numberOrNull(item['volumeKg']),
    prCount: numberOrNull(item['prCount']),
    calories: calories && typeof calories === 'object' ? calories : null,
    sets: Array.isArray(item['sets']) ? item['sets'] : [],
    streak,
    weekVolumeDeltaPercent: numberOrNull(item['weekVolumeDeltaPercent']),
  };
}

function weekVolumeDelta(sessions: Doc[], userId: string, planId: string, volumeKg: number, completedAt: string): number | null {
  const end = new Date(completedAt).getTime();
  const start = end - 7 * 86_400_000;
  const previous = sessions
    .filter((item) => item['userId'] === userId && item['planId'] === planId && item['status'] === 'completed')
    .map((item) => ({ at: new Date(String(item['completedAt'] ?? '')).getTime(), volume: numberOrNull(item['volumeKg']) }))
    .filter((item) => !Number.isNaN(item.at) && item.at >= start && item.at < end && item.volume != null)
    .sort((left, right) => right.at - left.at)[0];
  if (!previous || previous.volume == null || previous.volume <= 0) return null;
  return Math.round(((volumeKg - previous.volume) / previous.volume) * 1000) / 10;
}

function toWorkoutLog(item: Doc) {
  return {
    id: item.id,
    planId: String(item['planId'] ?? ''),
    planTitle: (item['planTitle'] as string | null) ?? null,
    exerciseId: (item['exerciseId'] as string | null) ?? null,
    exerciseName: String(item['exerciseName'] ?? ''),
    performedAt: String(item['performedAt'] ?? item.createdAt),
    sets: Array.isArray(item['sets']) ? item['sets'] : [],
  };
}

export function toAppointment(item: Doc) {
  return {
    id: item.id,
    at: String(item['appointmentTime'] ?? item.createdAt),
    duration: numberOrNull(item['duration']) ?? 60,
    type: String(item['type'] ?? 'PT'),
    trainerName: String(item['trainerName'] ?? ''),
    status: String(item['status'] ?? 'booked'),
    notes: (item['notes'] as string | null) ?? null,
    cancellationReason: (item['cancellationReason'] as string | null) ?? null,
  };
}

function toNotification(item: Doc) {
  return {
    id: item.id,
    type: String(item['type'] ?? 'info'),
    title: String(item['title'] ?? ''),
    body: String(item['body'] ?? ''),
    data: item['data'] && typeof item['data'] === 'object' ? (item['data'] as Record<string, string>) : {},
    readAt: (item['readAt'] as string | null) ?? null,
    createdAt: item.createdAt,
  };
}

export function toCheckInItem(item: Doc) {
  return {
    id: item.id,
    direction: String(item['direction'] ?? 'in'),
    status: String(item['status'] ?? ''),
    gateName: String(item['gateName'] ?? 'Turnike'),
    method: String(item['method'] ?? 'qr'),
    timestamp: String(item['timestamp'] ?? item.createdAt),
    notes: (item['notes'] as string | null) ?? null,
  };
}

function monthPrefix(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

export function toMeasurement(item: Doc) {
  const weight = numberOrNull(item['weight']);
  const height = numberOrNull(item['height']);
  return {
    id: item.id,
    date: String(item['date'] ?? item.createdAt),
    weight,
    height,
    chest: numberOrNull(item['chest']),
    waist: numberOrNull(item['waist']),
    hips: numberOrNull(item['hips']),
    bicep: numberOrNull(item['bicep']),
    thigh: numberOrNull(item['thigh']),
    calf: numberOrNull(item['calf']),
    bodyFatPercentage: numberOrNull(item['bodyFatPercentage']),
    muscleMassKg: numberOrNull(item['muscleMassKg']),
    rightBicep: numberOrNull(item['rightBicep']),
    leftBicep: numberOrNull(item['leftBicep']),
    rightThigh: numberOrNull(item['rightThigh']),
    leftThigh: numberOrNull(item['leftThigh']),
    rightCalf: numberOrNull(item['rightCalf']),
    leftCalf: numberOrNull(item['leftCalf']),
    bmi: numberOrNull(item['bmi']) ?? computeBmi(weight, height),
    notes: (item['notes'] as string | null) ?? null,
  };
}

function toPhoto(item: Doc) {
  return {
    id: item.id,
    pose: String(item['pose'] ?? 'front'),
    storagePath: String(item['storagePath'] ?? ''),
    contentType: String(item['contentType'] ?? 'image/jpeg'),
    takenAt: String(item['takenAt'] ?? item.createdAt),
  };
}

function toThread(item: Doc) {
  return {
    id: item.id,
    memberId: String(item['memberId'] ?? ''),
    trainerId: (item['trainerId'] as string | null) ?? null,
    trainerName: (item['trainerName'] as string | null) ?? null,
    lastMessageAt: (item['lastMessageAt'] as string | null) ?? null,
  };
}

function toMessage(item: Doc) {
  return {
    id: item.id,
    threadId: String(item['threadId'] ?? ''),
    senderId: String(item['senderId'] ?? ''),
    body: String(item['body'] ?? ''),
    createdAt: item.createdAt,
  };
}

function toMealLog(item: Doc) {
  return {
    id: item.id,
    planId: String(item['planId'] ?? ''),
    mealIndex: Number(item['mealIndex'] ?? 0),
    date: String(item['date'] ?? item.createdAt).slice(0, 10),
  };
}

export { computeBmi, computeStreak };
