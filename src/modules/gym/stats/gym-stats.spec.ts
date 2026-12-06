import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { buildBranchReport, UNASSIGNED } from '../reports/branch-report.math';
import { checkInsByDay, financeByMonth, lastDays, memberStatus, salesByDay } from '../reports/dashboard-summary.math';
import { branchMemberCounts, memberCountsUsable, memberStatusCounts } from '../reports/member-counts';
import { hourlyFromCounts, hourlyOccupancy } from '../reports/reports.math';
import {
  addRecord,
  branchResolver,
  checkInsFromStats,
  counterFields,
  coveringDocs,
  financeFromStats,
  hourCountsFromStats,
  NO_BRANCH,
  salesFromStats,
  StatsCounters,
  statsDelta,
  StatsRecord,
} from './gym-stats.math';
import { rebuildStats } from './gym-stats.writer';

const LOGS = TENANT_COLLECTION.gymAccessLogs;
const SALES = TENANT_COLLECTION.gymShopSales;
const ENTRIES = TENANT_COLLECTION.gymAccountingEntries;
const at = (local: string) => new Date(`${local}+03:00`).toISOString(); // Istanbul wall clock

const members = [
  { uid: 'm1', branchId: 'b1', membershipStatus: 'active', membershipEndsAt: '2026-12-30T00:00:00.000Z', createdAt: at('2026-11-02T10:00:00'), isArchived: false, deletedAt: null },
  { uid: 'm2', branchId: 'b2', membershipStatus: 'active', membershipEndsAt: '2026-11-20T00:00:00.000Z', createdAt: at('2026-06-01T10:00:00'), isArchived: false, deletedAt: null },
  { uid: 'm3', branchId: null, membershipStatus: 'trial', membershipEndsAt: null, createdAt: at('2026-11-15T10:00:00'), isArchived: false, deletedAt: null },
  { uid: 'm4', branchId: 'b1', membershipStatus: 'active', membershipEndsAt: '2026-12-05T00:00:00.000Z', createdAt: at('2026-01-01T10:00:00'), isArchived: false, deletedAt: null },
  { uid: 'm5', branchId: 'b2', membershipStatus: 'cancelled', membershipEndsAt: null, createdAt: at('2026-02-01T10:00:00'), isArchived: true, deletedAt: null },
  { uid: 'm6', branchId: 'b1', membershipStatus: 'expired', membershipEndsAt: null, createdAt: at('2026-03-01T10:00:00'), isArchived: false, deletedAt: null },
];
const events: StatsRecord[] = [
  { userId: 'm1', direction: 'in', status: 'granted', createdAt: at('2026-11-30T07:10:00') },
  { userId: 'm1', direction: 'out', status: 'granted', createdAt: at('2026-11-30T08:10:00') },
  { userId: 'm2', direction: 'in', status: 'unknown', timestamp: at('2026-11-30T23:50:00'), createdAt: at('2026-12-01T00:05:00') },
  { userId: 'm3', direction: 'in', status: 'denied', createdAt: at('2026-12-01T09:00:00') },
  { userId: null, direction: 'in', status: 'granted', branchId: 'b2', createdAt: at('2026-12-01T18:30:00') },
  { userId: 'm4', direction: 'in', status: 'granted', createdAt: at('2026-12-01T00:30:00') },
];
const sales: StatsRecord[] = [
  { totalAmount: 120.5, saleDate: at('2026-11-30T12:00:00'), status: 'completed' },
  { totalAmount: '30', createdAt: at('2026-12-01T12:00:00'), status: 'completed' },
  { totalAmount: 99, saleDate: at('2026-12-01T13:00:00'), status: 'refunded' },
];
const entries: StatsRecord[] = [
  { type: 'income', amount: 1000, userId: 'm1', entryDate: at('2026-11-03T10:00:00') },
  { type: 'income', amount: '250.25', branchId: 'b2', entryDate: at('2026-12-01T10:00:00') },
  { type: 'expense', amount: 300, entryDate: at('2026-10-15T10:00:00') },
  { type: 'income', amount: 75, userId: 'm3', createdAt: at('2026-12-01T22:00:00') },
  { type: 'income', amount: -5, entryDate: at('2026-12-01T10:00:00') },
];

function countersOf(): { byDay: Map<string, StatsCounters>; byMonth: Map<string, StatsCounters> } {
  const branchOf = branchResolver(new Map(members.map((m) => [m.uid, m.branchId])));
  const all = new Map<string, StatsCounters>();
  events.forEach((record) => addRecord(all, LOGS, record, branchOf));
  sales.forEach((record) => addRecord(all, SALES, record, branchOf));
  entries.forEach((record) => addRecord(all, ENTRIES, record, branchOf));
  const byDay = new Map<string, StatsCounters>();
  const byMonth = new Map<string, StatsCounters>();
  for (const [id, counters] of all) (id.startsWith('d-') ? byDay : byMonth).set(id.slice(2), counters);
  return { byDay, byMonth };
}

describe('report counters give the raw-data numbers', () => {
  const { byDay, byMonth } = countersOf();
  const days = lastDays('2026-12-01', 7);
  const months = ['2026-10', '2026-11', '2026-12'];

  it('check-ins, sales and finance', () => {
    expect(checkInsFromStats(days, byDay)).toEqual(checkInsByDay(events, days));
    expect(salesFromStats(days, byDay)).toEqual(salesByDay(sales, days));
    expect(financeFromStats(months, byMonth)).toEqual(financeByMonth(entries, months));
  });

  it('hourly occupancy', () => {
    expect(hourlyFromCounts(hourCountsFromStats(byDay, '2026-11-25', '2026-12-01'), '2026-11-25', '2026-12-01')).toEqual(
      hourlyOccupancy(events, '2026-11-25', '2026-12-01'),
    );
  });

  it('branch revenue, expense and check-ins', () => {
    const raw = buildBranchReport({
      branches: [
        { id: 'b1', name: 'Merkez' },
        { id: 'b2', name: 'Şube 2' },
      ],
      members,
      entries,
      events,
      from: '2026-11-01',
      to: '2026-12-01',
      months,
    });
    const range = coveringDocs('2026-11-01', '2026-12-01');
    const docs = [...range.months.map((m) => byMonth.get(m)), ...range.days.map((d) => byDay.get(d))].filter(Boolean) as StatsCounters[];
    const sum = (field: 'incomeByBranch' | 'checkInsByBranch', key: string) => docs.reduce((total, doc) => total + (doc[field][key] ?? 0), 0);
    const row = (id: string) => raw.rows.find((item) => item.branchId === id)!;
    expect(sum('incomeByBranch', 'b1')).toBe(row('b1').revenue);
    expect(sum('incomeByBranch', 'b2')).toBe(row('b2').revenue);
    expect(sum('incomeByBranch', NO_BRANCH)).toBe(row(UNASSIGNED).revenue);
    expect(sum('checkInsByBranch', 'b1') + sum('checkInsByBranch', 'b2')).toBe(row('b1').checkIns + row('b2').checkIns);
    expect(sum('checkInsByBranch', 'b2')).toBe(row('b2').checkIns);
  });
});

describe('statsDelta', () => {
  const branchOf = branchResolver(new Map());

  it('moves a sale out of the totals when it is refunded or deleted', () => {
    const sale = { totalAmount: 50, saleDate: at('2026-12-01T10:00:00'), status: 'completed' };
    const refund = statsDelta([{ collection: SALES, before: sale, after: { ...sale, status: 'refunded' } }], branchOf);
    expect(refund.get('d-2026-12-01')).toMatchObject({ salesAmount: -50, salesCount: -1 });
    const removed = statsDelta([{ collection: SALES, before: sale, after: { ...sale, deletedAt: at('2026-12-02T10:00:00') } }], branchOf);
    expect(removed.get('m-2026-12')).toMatchObject({ salesAmount: -50, salesCount: -1 });
  });

  it('moves an edited accounting entry to its new day and amount', () => {
    const before = { type: 'income', amount: 100, entryDate: at('2026-11-30T10:00:00') };
    const delta = statsDelta([{ collection: ENTRIES, before, after: { ...before, amount: 120, entryDate: at('2026-12-01T10:00:00') } }], branchOf);
    expect(delta.get('d-2026-11-30')?.income).toBe(-100);
    expect(delta.get('d-2026-12-01')?.income).toBe(120);
    expect(delta.get('m-2026-11')?.incomeByBranch).toEqual({ [NO_BRANCH]: -100 });
  });

  it('writes nothing for an edit that does not change the counters', () => {
    const entry = { type: 'income', amount: 100, entryDate: at('2026-11-30T10:00:00') };
    expect(statsDelta([{ collection: ENTRIES, before: entry, after: { ...entry, description: 'x' } }], branchOf).size).toBe(0);
    expect(statsDelta([{ collection: TENANT_COLLECTION.gymMembers, after: entry }], branchOf).size).toBe(0);
  });

  it('stores only non-zero fields', () => {
    const delta = statsDelta([{ collection: LOGS, after: events[0] }], branchOf);
    expect(counterFields('d-2026-11-30', delta.get('d-2026-11-30')!, (n) => n)).toEqual({
      day: '2026-11-30',
      checkIns: 1,
      checkInsByBranch: { [NO_BRANCH]: 1 },
      hours: { '07': 1 },
    });
    expect(counterFields('m-2026-11', delta.get('m-2026-11')!, (n) => n)).toEqual({ month: '2026-11', checkIns: 1, checkInsByBranch: { [NO_BRANCH]: 1 } });
  });
});

describe('coveringDocs', () => {
  it('uses month documents for whole months and day documents for the edges', () => {
    const range = coveringDocs('2026-10-30', '2026-12-02');
    expect(range.months).toEqual(['2026-11']);
    expect(range.days).toEqual(['2026-10-30', '2026-10-31', '2026-12-01', '2026-12-02']);
    expect(coveringDocs('2026-02-01', '2026-02-28')).toEqual({ months: ['2026-02'], days: [] });
  });
});

describe('member counts', () => {
  const now = new Date('2026-12-01T12:00:00Z');
  const seed = (db: FakeFirestore, list: Record<string, unknown>[]) =>
    list.forEach((member) => db.docs.set(`tenants/t/gymMembers/${member['uid']}`, member));

  it('match the raw-data member status and branch columns', async () => {
    const db = new FakeFirestore();
    seed(db, members);
    const collection = db.collection('tenants/t/gymMembers') as never;
    expect(await memberCountsUsable(collection)).toBe(true);
    expect(await memberStatusCounts(collection, now)).toEqual(memberStatus(members, now));
    const counts = await branchMemberCounts(collection, ['b1', 'b2'], at('2026-11-01T00:00:00'), at('2026-12-02T00:00:00'), now);
    const raw = buildBranchReport({
      branches: [
        { id: 'b1', name: 'Merkez' },
        { id: 'b2', name: 'Şube 2' },
      ],
      members,
      entries: [],
      events: [],
      from: '2026-11-01',
      to: '2026-12-01',
      months: [],
      now,
    });
    for (const row of raw.rows) {
      expect(counts.get(row.branchId)).toMatchObject({
        totalMembers: row.totalMembers,
        activeMembers: row.activeMembers,
        newMembers: row.newMembers,
      });
    }
  });

  it('are not used while some members lack isArchived', async () => {
    const db = new FakeFirestore();
    seed(db, [...members, { uid: 'legacy', membershipStatus: 'active', deletedAt: null }]);
    expect(await memberCountsUsable(db.collection('tenants/t/gymMembers') as never)).toBe(false);
  });
});

describe('rebuildStats', () => {
  it('rebuilds counters from raw records, drops stale ones and fills member fields', async () => {
    const db = new FakeFirestore();
    db.docs.set('tenants/t/gymMembers/m1', { uid: 'm1', branchId: 'b1', membershipStatus: 'active' });
    db.docs.set('tenants/t/gymAccountingEntries/e1', { type: 'income', amount: 40, userId: 'm1', entryDate: at('2026-11-30T10:00:00'), deletedAt: null });
    db.docs.set('tenants/t/gymAccessLogs/l1', { userId: 'm1', direction: 'in', status: 'granted', createdAt: at('2026-11-30T09:00:00') });
    db.docs.set('tenants/t/gymStats/d-2026-01-01', { day: '2026-01-01', checkIns: 3 });

    const result = await rebuildStats(db as never, 't', new Date('2026-12-01T12:00:00Z'));

    expect(result).toMatchObject({ documents: 2, removed: 1, normalizedMembers: 1 });
    expect(db.docs.get('tenants/t/gymStats/d-2026-11-30')).toMatchObject({
      day: '2026-11-30',
      income: 40,
      incomeByBranch: { b1: 40 },
      checkIns: 1,
      hours: { '09': 1 },
    });
    expect(db.docs.has('tenants/t/gymStats/d-2026-01-01')).toBe(false);
    expect(db.docs.get('tenants/t/gymStats/_meta')).toMatchObject({ status: 'ready', coveredFrom: '2026-08-04' });
    expect(db.docs.get('tenants/t/gymMembers/m1')).toMatchObject({ isArchived: false, deletedAt: null });
  });
});
