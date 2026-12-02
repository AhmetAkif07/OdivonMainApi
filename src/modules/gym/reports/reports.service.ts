import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { isDeleted } from '../../../shared/firestore/base-document';
import { runInBackground } from '../../../shared/http/background';
import { BranchesRepository } from '../branches/branches.repository';
import { MembersRepository } from '../members/members.repository';
import { gymToday } from '../ops/receivables.math';
import { GymStore } from '../shared/gym-store';
import {
  checkInsFromStats,
  coveringDocs,
  dayDocId,
  financeFromStats,
  hourCountsFromStats,
  monthDocId,
  readCounters,
  salesFromStats,
  StatsCounters,
  StatsMeta,
  sumCounters,
} from '../stats/gym-stats.math';
import { readStatsMeta, rebuildStats, statsCollection } from '../stats/gym-stats.writer';
import {
  AccessEvent,
  ChurnMember,
  churnByMonth,
  hourlyFromCounts,
  hourlyOccupancy,
  lastMonths,
  occupancyNow,
} from './reports.math';
import { BranchTotals, buildBranchReport, emptyBranchTotals, finalizeBranchReport, ReportBranch, ReportEntry, ReportMember, UNASSIGNED } from './branch-report.math';
import {
  checkInsByDay,
  financeByMonth,
  lastDays,
  memberStatus,
  salesByDay,
  SummaryEntry,
  SummaryMember,
  SummarySale,
} from './dashboard-summary.math';
import { branchMemberCounts, memberCountsUsable, memberStatusCounts } from './member-counts';
import { cachedReport } from './report-cache';
import { hasPermission, PermissionResource } from '../../../shared/authorization/permissions';
import { TenantStore } from '../../../shared/tenancy/tenant.context';

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 92;
const MAX_BRANCH_REPORT_DAYS = 366;
const TREND_MONTHS = 6;
/** Reports may be this old (seconds). */
const REPORT_TTL = 300;
/** "Who is inside now" goes stale faster. */
const OCCUPANCY_TTL = 60;
/** How often the counters' readiness is re-checked (seconds). */
const META_TTL = 60;
/** A rebuild that started longer ago than this is treated as dead and started again. */
const REBUILD_STALE_MS = 15 * 60_000;
/** Istanbul has no DST since 2016: a gym-local day starts at 21:00 UTC the previous day. */
const dayStart = (day: string) => new Date(`${day}T00:00:00+03:00`).toISOString();
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const round2 = (value: number) => Math.round(value * 100) / 100;

/** Tenants whose counter rebuild this isolate has already started. */
const rebuilding = new Set<string>();

/**
 * Gym reports. Each result is cached for 5 minutes (see report-cache). Figures come from the
 * daily/monthly counter documents (gymStats, kept up to date on writes) and from count()
 * queries; until a tenant's counters are built (automatically, on its first report request)
 * or when a range starts before them, the report is computed from the raw records as before.
 */
@Injectable()
export class GymReportsService {
  private readonly logger = new Logger(GymReportsService.name);

  constructor(
    private readonly store: GymStore,
    private readonly members: MembersRepository,
    private readonly branches: BranchesRepository,
    private readonly firebase: FirebaseService,
  ) {}

  private key(...parts: (string | number)[]) {
    return ['gym-reports', this.store.tenantId(), ...parts].join(':');
  }

  /** People in the gym now, from today's turnstile events (no sample data). */
  occupancyNow(now = new Date()) {
    return cachedReport(this.key('occupancy', gymToday(now)), OCCUPANCY_TTL, async () => {
      const today = gymToday(now);
      const events = await this.events(dayStart(today), now.toISOString());
      const capacity = (await this.branches.list())
        .filter((b) => b.status === 'active')
        .reduce((sum, b) => sum + (Number(b.capacity) || 0), 0);
      return { ...occupancyNow(events, now), capacity: capacity || null, day: today, asOf: now.toISOString() };
    });
  }

  /** Average entries per weekday × hour (default: the last 28 days). */
  hourly(from?: string, to?: string) {
    const end = to ?? gymToday();
    const start = from ?? addDays(end, -27);
    const span = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS;
    if (span < 0 || span >= MAX_RANGE_DAYS) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, `Date range must be 1-${MAX_RANGE_DAYS} days`);
    }
    return cachedReport(this.key('hourly', start, end), REPORT_TTL, async () => {
      if (await this.statsCover(start)) {
        const byDay = await this.readDays(lastDays(end, Math.round(span) + 1));
        return hourlyFromCounts(hourCountsFromStats(byDay, start, end), start, end);
      }
      const events = await this.events(dayStart(start), dayStart(addDays(end, 1)));
      return hourlyOccupancy(events, start, end);
    });
  }

  /** Monthly churn for the last `months` months, with the members who did not renew. */
  churn(months = 6) {
    const today = gymToday();
    return cachedReport(this.key('churn', today, months), REPORT_TTL, async () => {
      const window = lastMonths(today, months);
      const now = new Date();
      let members: ChurnMember[];
      try {
        members = await this.churnCandidates(window[0], now);
      } catch (error) {
        this.warnFallback('churn', error);
        members = (await this.members.list({})) as unknown as ChurnMember[];
      }
      return churnByMonth(members, window, now);
    });
  }

  /**
   * Consolidated report across branches for `from`..`to` (default: this month so far), with the
   * revenue of the last 6 months per branch.
   */
  branchReport(from?: string, to?: string, now = new Date()) {
    const today = gymToday(now);
    const end = to ?? today;
    const start = from ?? `${end.slice(0, 7)}-01`;
    const span = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS;
    if (span < 0 || span >= MAX_BRANCH_REPORT_DAYS) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, `Date range must be 1-${MAX_BRANCH_REPORT_DAYS} days`);
    }
    return cachedReport(this.key('branches', start, end, today), REPORT_TTL, async () => {
      if (await this.statsCover(start)) {
        try {
          return await this.branchReportFromStats(start, end, today, now);
        } catch (error) {
          this.warnFallback('branch report', error);
        }
      }
      return this.branchReportFromRaw(start, end, today, now);
    });
  }

  /**
   * Home-page charts for staff. Each section is filled only when the caller may view that data
   * (the same permission as its list endpoint), otherwise it is null; nothing here needs reports.
   */
  async dashboard(user: TenantStore, now = new Date()) {
    const can = (resource: PermissionResource) => user.role === 'owner' || hasPermission(user.permissions, resource, 'view');
    const today = gymToday(now);
    const days = lastDays(today, 7);
    const months = lastMonths(today, 6);
    const [checkIns, sales, members, finance] = await Promise.all([
      can('accessControl') ? cachedReport(this.key('dash-checkins', today), REPORT_TTL, () => this.dashboardCheckIns(days, now)) : null,
      can('shop') ? cachedReport(this.key('dash-sales', today), REPORT_TTL, () => this.dashboardSales(days)) : null,
      can('members') ? cachedReport(this.key('dash-members', today), REPORT_TTL, () => this.memberStatusNow(now)) : null,
      can('accounting') ? cachedReport(this.key('dash-finance', today), REPORT_TTL, () => this.dashboardFinance(months)) : null,
    ]);
    return { days, months, checkIns, sales, members, finance };
  }

  /** Recomputes the tenant's report counters from the raw records (also the backfill). */
  async rebuildStats() {
    const tenantId = this.store.tenantId();
    const result = await rebuildStats(this.firebase.db, tenantId);
    return { ...result, rebuiltAt: new Date().toISOString() };
  }

  // ── Dashboard sections ──────────────────────────────────────────────────────────────────────

  private async dashboardCheckIns(days: string[], now: Date) {
    if (await this.statsCover(days[0])) return checkInsFromStats(days, await this.readDays(days));
    return checkInsByDay(await this.events(dayStart(days[0]), now.toISOString()), days);
  }

  private async dashboardSales(days: string[]) {
    if (await this.statsReady()) return salesFromStats(days, await this.readDays(days));
    return salesByDay((await this.store.list(TENANT_COLLECTION.gymShopSales)) as unknown as SummarySale[], days);
  }

  private async dashboardFinance(months: string[]) {
    if (await this.statsReady()) return financeFromStats(months, await this.readMonths(months));
    return financeByMonth((await this.store.list(TENANT_COLLECTION.gymAccountingEntries)) as unknown as SummaryEntry[], months);
  }

  private async memberStatusNow(now: Date) {
    const collection = this.store.collection(TENANT_COLLECTION.gymMembers);
    try {
      if (await memberCountsUsable(collection)) return await memberStatusCounts(collection, now);
    } catch (error) {
      this.warnFallback('member counts', error);
    }
    return memberStatus((await this.members.list({})) as unknown as SummaryMember[], now);
  }

  // ── Branch report ───────────────────────────────────────────────────────────────────────────

  private async branchReportFromRaw(start: string, end: string, today: string, now: Date) {
    const [branches, members, entries, events] = await Promise.all([
      this.branches.list(),
      this.members.list({}),
      this.store.list(TENANT_COLLECTION.gymAccountingEntries),
      this.events(dayStart(start), dayStart(addDays(end, 1))),
    ]);
    return buildBranchReport({
      branches: branches as unknown as ReportBranch[],
      members: members as unknown as ReportMember[],
      entries: entries as unknown as ReportEntry[],
      events,
      from: start,
      to: end,
      months: lastMonths(today, TREND_MONTHS),
      now,
    });
  }

  private async branchReportFromStats(start: string, end: string, today: string, now: Date) {
    const membersCollection = this.store.collection(TENANT_COLLECTION.gymMembers);
    const months = lastMonths(today, TREND_MONTHS);
    const covering = coveringDocs(start, end);
    const [branchList, usable, byDay, byMonth, trend] = await Promise.all([
      this.branches.list(),
      memberCountsUsable(membersCollection),
      this.readDays(covering.days),
      this.readMonths(covering.months),
      this.readMonths(months),
    ]);
    if (!usable) throw new Error('member documents lack deletedAt/isArchived; rebuild the report counters');
    const branches = branchList as unknown as ReportBranch[];
    const known = new Set(branches.map((branch) => branch.id));
    const branchKey = (key: string) => (known.has(key) ? key : UNASSIGNED);

    const totals = await branchMemberCounts(
      membersCollection,
      branches.map((branch) => branch.id),
      dayStart(start),
      dayStart(addDays(end, 1)),
      now,
    );
    const add = (key: string, field: keyof BranchTotals, value: number) => {
      const id = branchKey(key);
      const current = totals.get(id) ?? emptyBranchTotals();
      current[field] += value;
      totals.set(id, current);
    };
    const range = sumCounters([...byDay.values(), ...byMonth.values()]);
    for (const [key, value] of Object.entries(range.incomeByBranch)) add(key, 'revenue', value);
    for (const [key, value] of Object.entries(range.expenseByBranch)) add(key, 'expense', value);
    for (const [key, value] of Object.entries(range.checkInsByBranch)) add(key, 'checkIns', value);

    const monthly = months.map((month) => {
      const revenue: Record<string, number> = {};
      for (const [key, value] of Object.entries(trend.get(month)?.incomeByBranch ?? {})) {
        const id = branchKey(key);
        revenue[id] = round2((revenue[id] ?? 0) + value);
      }
      return { month, revenue };
    });
    return finalizeBranchReport({ branches, totals, monthly, from: start, to: end });
  }

  // ── Churn ───────────────────────────────────────────────────────────────────────────────────

  /**
   * Only the members churn can count: a period that ended inside the window, or one that started
   * inside it (a renewal). Two range queries instead of reading every member.
   */
  private async churnCandidates(firstMonth: string, now: Date): Promise<ChurnMember[]> {
    const since = dayStart(`${firstMonth}-01`);
    const collection = this.store.collection(TENANT_COLLECTION.gymMembers);
    const [ended, started] = await Promise.all([
      collection.where('membershipEndsAt', '>=', since).where('membershipEndsAt', '<=', now.toISOString()).get(),
      collection.where('membershipStartsAt', '>=', since).get(),
    ]);
    const byId = new Map<string, ChurnMember>();
    for (const doc of [...ended.docs, ...started.docs]) {
      const member = doc.data() as ChurnMember & { deletedAt?: string | null };
      if (!isDeleted(member)) byId.set(doc.id, member);
    }
    return [...byId.values()];
  }

  // ── Counter documents ───────────────────────────────────────────────────────────────────────

  private statsMeta(): Promise<StatsMeta | null> {
    return cachedReport(this.key('stats-meta'), META_TTL, () => readStatsMeta(this.firebase.db, this.store.tenantId()));
  }

  /** Whether the counters are built; if not, starts building them in the background. */
  private async statsReady(): Promise<StatsMeta | null> {
    let meta: StatsMeta | null = null;
    try {
      meta = await this.statsMeta();
    } catch (error) {
      this.warnFallback('stats meta', error);
      return null;
    }
    if (meta?.status === 'ready') return meta;
    this.startRebuild(meta);
    return null;
  }

  /** Whether the counters hold complete check-ins from `day` on. */
  private async statsCover(day: string): Promise<boolean> {
    const meta = await this.statsReady();
    return !!meta && day >= meta.coveredFrom;
  }

  private startRebuild(meta: StatsMeta | null) {
    const tenantId = this.store.tenantId();
    if (rebuilding.has(tenantId)) return;
    if (meta?.status === 'building' && meta.startedAt && Date.now() - Date.parse(meta.startedAt) < REBUILD_STALE_MS) return;
    rebuilding.add(tenantId);
    void runInBackground(
      rebuildStats(this.firebase.db, tenantId)
        .then((result) => this.logger.log(`Report counters built for tenant ${tenantId}: ${result.documents} documents`))
        .catch((error: unknown) => this.warnFallback(`counter rebuild for tenant ${tenantId}`, error))
        .finally(() => rebuilding.delete(tenantId)),
    );
  }

  private async readDocs(ids: string[]): Promise<Map<string, StatsCounters>> {
    const result = new Map<string, StatsCounters>();
    if (!ids.length) return result;
    const collection = statsCollection(this.firebase.db, this.store.tenantId());
    const snapshots = await this.firebase.db.getAll(...ids.map((id) => collection.doc(id)));
    for (const snapshot of snapshots) {
      if (snapshot.exists) result.set(snapshot.id.slice(2), readCounters(snapshot.data()));
    }
    return result;
  }

  /** Day counters by `YYYY-MM-DD` (missing days are left out: zero). */
  private readDays(days: string[]) {
    return this.readDocs(days.map(dayDocId));
  }

  /** Month counters by `YYYY-MM`. */
  private readMonths(months: string[]) {
    return this.readDocs(months.map(monthDocId));
  }

  private warnFallback(what: string, error: unknown) {
    this.logger.warn(`Gym reports: ${what} failed, using raw records: ${error instanceof Error ? error.message : String(error)}`);
  }

  private async events(fromIso: string, toIso: string): Promise<AccessEvent[]> {
    const snapshot = await this.store
      .collection(TENANT_COLLECTION.gymAccessLogs)
      .where('createdAt', '>=', fromIso)
      .where('createdAt', '<', toIso)
      .get();
    return snapshot.docs.map((doc) => doc.data() as AccessEvent);
  }
}
