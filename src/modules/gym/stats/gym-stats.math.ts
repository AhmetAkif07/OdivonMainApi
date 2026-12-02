import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { isDeleted } from '../../../shared/firestore/base-document';
import { safeDay } from '../reports/dashboard-summary.math';
import { AccessEvent, emptyHourCounts, eventTime, localParts, weekdayOf } from '../reports/reports.math';

/**
 * Report counters kept in `tenants/{t}/gymStats`, so report pages read a handful of summary
 * documents instead of every member, sale, accounting entry and turnstile event:
 *
 * - `d-YYYY-MM-DD`: one gym-local (Europe/Istanbul) day, with check-ins per hour.
 * - `m-YYYY-MM`: the same counters for a whole month (no hours).
 * - `_meta`: when the counters were last rebuilt from raw data and from which day they are complete.
 *
 * Each counter follows exactly the rule the raw-data report uses (see dashboard-summary.math and
 * branch-report.math), so both paths give the same numbers.
 */
export const STATS_META_ID = '_meta';
/** Branch key of records with no branch of their own and no member branch. */
export const NO_BRANCH = '_none';
export const dayDocId = (day: string) => `d-${day}`;
export const monthDocId = (month: string) => `m-${month}`;

export interface StatsCounters {
  /** Turnstile entries that passed (granted/unknown, not exits). */
  checkIns: number;
  checkInsByBranch: Record<string, number>;
  /** Entries per gym-local hour ("00".."23"); day documents only. */
  hours: Record<string, number>;
  /** Shop sales that are not refunded. */
  salesAmount: number;
  salesCount: number;
  /** Accounting entries with a positive amount. */
  income: number;
  expense: number;
  incomeByBranch: Record<string, number>;
  expenseByBranch: Record<string, number>;
}

export interface StatsMeta {
  /** First gym-local day whose check-ins are complete (older turnstile logs were not rebuilt). */
  coveredFrom: string;
  rebuiltAt: string;
  status: 'building' | 'ready';
  startedAt?: string;
}

type CounterField = 'checkIns' | 'salesAmount' | 'salesCount' | 'income' | 'expense';
type MapField = 'checkInsByBranch' | 'hours' | 'incomeByBranch' | 'expenseByBranch';
const COUNTER_FIELDS: CounterField[] = ['checkIns', 'salesAmount', 'salesCount', 'income', 'expense'];
const MAP_FIELDS: MapField[] = ['checkInsByBranch', 'hours', 'incomeByBranch', 'expenseByBranch'];

export const emptyCounters = (): StatsCounters => ({
  checkIns: 0,
  checkInsByBranch: {},
  hours: {},
  salesAmount: 0,
  salesCount: 0,
  income: 0,
  expense: 0,
  incomeByBranch: {},
  expenseByBranch: {},
});

/** Collections whose writes move the counters. */
export const STATS_SOURCES = new Set<string>([
  TENANT_COLLECTION.gymAccessLogs,
  TENANT_COLLECTION.gymShopSales,
  TENANT_COLLECTION.gymAccountingEntries,
]);

export type StatsRecord = Record<string, unknown>;

/** Branch of a record: its own `branchId`, else its member's branch, else NO_BRANCH. */
export type BranchResolver = (record: StatsRecord) => string;

export function branchResolver(memberBranches: Map<string, string | null | undefined>): BranchResolver {
  return (record) => {
    const own = record['branchId'];
    if (typeof own === 'string' && own) return own;
    const userId = record['userId'];
    const viaMember = typeof userId === 'string' ? memberBranches.get(userId) : null;
    return viaMember || NO_BRANCH;
  };
}

const passedIn = (event: AccessEvent) => (event.status === 'granted' || event.status === 'unknown') && event.direction !== 'out';
const bump = (map: Record<string, number>, key: string, value: number) => {
  map[key] = (map[key] ?? 0) + value;
};
const countersFor = (into: Map<string, StatsCounters>, id: string) => {
  let current = into.get(id);
  if (!current) {
    current = emptyCounters();
    into.set(id, current);
  }
  return current;
};

/** Adds (`sign` 1) or removes (`sign` -1) one record's contribution to day and month counters. */
export function addRecord(
  into: Map<string, StatsCounters>,
  collection: string,
  record: StatsRecord | null | undefined,
  branchOf: BranchResolver,
  sign: 1 | -1 = 1,
): void {
  if (!record || isDeleted(record as { deletedAt?: string | null })) return;
  if (collection === TENANT_COLLECTION.gymAccessLogs) {
    const event = record as AccessEvent;
    if (!passedIn(event)) return;
    const at = eventTime(event);
    const day = safeDay(at);
    if (!day) return;
    const branch = branchOf(record);
    const dayCounters = countersFor(into, dayDocId(day));
    const monthCounters = countersFor(into, monthDocId(day.slice(0, 7)));
    bump(dayCounters.hours, String(localParts(at).hour).padStart(2, '0'), sign);
    for (const counters of [dayCounters, monthCounters]) {
      counters.checkIns += sign;
      bump(counters.checkInsByBranch, branch, sign);
    }
    return;
  }
  if (collection === TENANT_COLLECTION.gymShopSales) {
    if (record['status'] === 'refunded') return;
    const day = safeDay(record['saleDate'] || record['createdAt']);
    if (!day) return;
    const amount = Number(record['totalAmount'] ?? 0) || 0;
    for (const counters of [countersFor(into, dayDocId(day)), countersFor(into, monthDocId(day.slice(0, 7)))]) {
      counters.salesAmount += sign * amount;
      counters.salesCount += sign;
    }
    return;
  }
  if (collection === TENANT_COLLECTION.gymAccountingEntries) {
    const amount = Number(record['amount'] ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) return;
    const day = safeDay(record['entryDate'] || record['createdAt']);
    if (!day) return;
    const isExpense = String(record['type'] ?? 'income').toLowerCase() === 'expense';
    const branch = branchOf(record);
    for (const counters of [countersFor(into, dayDocId(day)), countersFor(into, monthDocId(day.slice(0, 7)))]) {
      if (isExpense) {
        counters.expense += sign * amount;
        bump(counters.expenseByBranch, branch, sign * amount);
      } else {
        counters.income += sign * amount;
        bump(counters.incomeByBranch, branch, sign * amount);
      }
    }
  }
}

const isZero = (value: number) => Math.abs(value) < 1e-9;

/** Drops zero counters (and documents left with none), e.g. after an edit that changed nothing. */
export function pruneZeros(delta: Map<string, StatsCounters>): Map<string, StatsCounters> {
  for (const [id, counters] of delta) {
    let empty = true;
    for (const field of COUNTER_FIELDS) if (!isZero(counters[field])) empty = false;
    for (const field of MAP_FIELDS) {
      for (const [key, value] of Object.entries(counters[field])) {
        if (isZero(value)) delete counters[field][key];
        else empty = false;
      }
    }
    if (empty) delta.delete(id);
  }
  return delta;
}

/** Counter changes of one write: the new version added, the previous version removed. */
export function statsDelta(
  changes: { collection: string; before?: StatsRecord | null; after?: StatsRecord | null }[],
  branchOf: BranchResolver,
): Map<string, StatsCounters> {
  const delta = new Map<string, StatsCounters>();
  for (const change of changes) {
    if (!STATS_SOURCES.has(change.collection)) continue;
    addRecord(delta, change.collection, change.after, branchOf, 1);
    addRecord(delta, change.collection, change.before, branchOf, -1);
  }
  return pruneZeros(delta);
}

/**
 * Firestore fields for a counter document: `wrap` turns each number into the stored value
 * (`FieldValue.increment` for deltas, the plain number for a rebuild). Zero values are left out.
 */
export function counterFields(id: string, counters: StatsCounters, wrap: (value: number) => unknown): Record<string, unknown> {
  const fields: Record<string, unknown> = id.startsWith('d-') ? { day: id.slice(2) } : { month: id.slice(2) };
  for (const field of COUNTER_FIELDS) if (!isZero(counters[field])) fields[field] = wrap(counters[field]);
  for (const field of MAP_FIELDS) {
    const entries = Object.entries(counters[field]).filter(([, value]) => !isZero(value));
    if (entries.length) fields[field] = Object.fromEntries(entries.map(([key, value]) => [key, wrap(value)]));
  }
  return fields;
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const numMap = (value: unknown): Record<string, number> =>
  value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, num(item)]))
    : {};

/** A stored counter document as counters (missing fields are zero). */
export function readCounters(data: unknown): StatsCounters {
  const doc = (data ?? {}) as Record<string, unknown>;
  return {
    checkIns: num(doc['checkIns']),
    checkInsByBranch: numMap(doc['checkInsByBranch']),
    hours: numMap(doc['hours']),
    salesAmount: num(doc['salesAmount']),
    salesCount: num(doc['salesCount']),
    income: num(doc['income']),
    expense: num(doc['expense']),
    incomeByBranch: numMap(doc['incomeByBranch']),
    expenseByBranch: numMap(doc['expenseByBranch']),
  };
}

export function sumCounters(list: StatsCounters[]): StatsCounters {
  const total = emptyCounters();
  for (const counters of list) {
    for (const field of COUNTER_FIELDS) total[field] += counters[field];
    for (const field of MAP_FIELDS) for (const [key, value] of Object.entries(counters[field])) bump(total[field], key, value);
  }
  return total;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

// ── Reports from counters (same output shapes as dashboard-summary.math / reports.math) ─────

export function checkInsFromStats(days: string[], byDay: Map<string, StatsCounters>) {
  return days.map((day) => ({ day, count: byDay.get(day)?.checkIns ?? 0 }));
}

export function salesFromStats(days: string[], byDay: Map<string, StatsCounters>) {
  return days.map((day) => {
    const counters = byDay.get(day);
    return { day, amount: round2(counters?.salesAmount ?? 0), count: counters?.salesCount ?? 0 };
  });
}

export function financeFromStats(months: string[], byMonth: Map<string, StatsCounters>) {
  return months.map((month) => {
    const counters = byMonth.get(month);
    return { month, income: round2(counters?.income ?? 0), expense: round2(counters?.expense ?? 0) };
  });
}

/** Entries per weekday × hour for the days `from`..`to`, from day counters. */
export function hourCountsFromStats(byDay: Map<string, StatsCounters>, from: string, to: string): number[][] {
  const counts = emptyHourCounts();
  for (const [day, counters] of byDay) {
    if (day < from || day > to) continue;
    const weekday = weekdayOf(day);
    for (const [hour, value] of Object.entries(counters.hours)) {
      const h = Number(hour);
      if (h >= 0 && h < 24) counts[weekday][h] += value;
    }
  }
  return counts;
}

/**
 * The fewest documents that cover `from`..`to`: month documents for whole months inside the
 * range, day documents for the partial months at its ends.
 */
export function coveringDocs(from: string, to: string): { months: string[]; days: string[] } {
  const months: string[] = [];
  const days: string[] = [];
  let cursor = from;
  while (cursor <= to) {
    const month = cursor.slice(0, 7);
    const [y, m] = month.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    if (cursor === `${month}-01` && last <= to) {
      months.push(month);
    } else {
      const end = last < to ? last : to;
      for (let t = Date.parse(`${cursor}T12:00:00Z`); t <= Date.parse(`${end}T12:00:00Z`); t += 86_400_000) {
        days.push(new Date(t).toISOString().slice(0, 10));
      }
    }
    cursor = new Date(Date.parse(`${last}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  }
  return { months, days };
}
