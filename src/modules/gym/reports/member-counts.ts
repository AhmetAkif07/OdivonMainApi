import type { CollectionReference, Query } from 'firebase-admin/firestore';
import { BranchTotals, emptyBranchTotals, UNASSIGNED } from './branch-report.math';

/**
 * Member figures from Firestore count() aggregations: one read per 1,000 matching index entries
 * instead of one read per member document. Needs the gymMembers composite indexes in
 * firestore.indexes.json; callers fall back to reading the members when a query fails.
 */

const DAY_MS = 86_400_000;
const USABLE_CACHE_MS = 10 * 60_000;
const usableCache = new Map<string, number>();

export function resetMemberCountsCache(): void {
  usableCache.clear();
}

async function count(query: Query): Promise<number> {
  const snapshot = await query.count().get();
  return snapshot.data().count;
}

/** Builds every query before running any, so a bad query cannot leave others' failures unhandled. */
const countAll = (queries: Query[]) => Promise.all(queries.map(count));

/** Members that are not soft-deleted and not archived (needs both fields stored on every member). */
const live = (members: CollectionReference) => members.where('deletedAt', '==', null).where('isArchived', '==', false);

/**
 * True when every member stores `deletedAt` (null or a date) and `isArchived` (a boolean), so the
 * equality filters above see all of them. A stats rebuild fills the missing fields.
 */
export async function memberCountsUsable(members: CollectionReference): Promise<boolean> {
  const path = members.path;
  if (path) {
    const cachedAt = usableCache.get(path);
    if (cachedAt && Date.now() - cachedAt < USABLE_CACHE_MS) return true;
  }
  const [all, notDeleted, deleted, notArchived, archived] = await countAll([
    members,
    members.where('deletedAt', '==', null),
    members.where('deletedAt', '>', ''),
    members.where('isArchived', '==', false),
    members.where('isArchived', '==', true),
  ]);
  const ok = all === notDeleted + deleted && all === notArchived + archived;
  if (ok && path) usableCache.set(path, Date.now());
  return ok;
}

/** Same result as dashboard-summary.math `memberStatus`, from six count queries. */
export async function memberStatusCounts(members: CollectionReference, now: Date) {
  const nowIso = now.toISOString();
  const soonIso = new Date(now.getTime() + 7 * DAY_MS).toISOString();
  const base = live(members);
  const active = base.where('membershipStatus', '==', 'active');
  const [total, activeAll, activeEnded, activeEnding, trial, cancelled] = await countAll([
    base,
    active,
    active.where('membershipEndsAt', '<', nowIso),
    active.where('membershipEndsAt', '>=', nowIso).where('membershipEndsAt', '<=', soonIso),
    base.where('membershipStatus', '==', 'trial'),
    base.where('membershipStatus', '==', 'cancelled'),
  ]);
  return {
    active: activeAll - activeEnded - activeEnding,
    expiringSoon: activeEnding,
    // Any other status (expired, frozen, pending...) counts as expired, like the raw-data path.
    expired: activeEnded + (total - activeAll - trial - cancelled),
    trial,
    cancelled,
  };
}

/**
 * Member columns of the branch report: total, active (status active and not past its end date)
 * and joined between `fromIso` and `toIso`, per known branch; the rest goes to `unassigned`.
 */
export async function branchMemberCounts(
  members: CollectionReference,
  branchIds: string[],
  fromIso: string,
  toIso: string,
  now: Date,
): Promise<Map<string, BranchTotals>> {
  const nowIso = now.toISOString();
  const figures = async (base: Query) => {
    const active = base.where('membershipStatus', '==', 'active');
    const [total, activeAll, activeEnded, joined] = await countAll([
      base,
      active,
      active.where('membershipEndsAt', '<', nowIso),
      base.where('createdAt', '>=', fromIso).where('createdAt', '<', toIso),
    ]);
    return { ...emptyBranchTotals(), totalMembers: total, activeMembers: activeAll - activeEnded, newMembers: joined };
  };
  const base = live(members);
  const bases = [base, ...branchIds.map((id) => base.where('branchId', '==', id))];
  const [all, ...perBranch] = await Promise.all(bases.map(figures));
  const result = new Map<string, BranchTotals>();
  const rest = { ...all };
  branchIds.forEach((id, index) => {
    const figure = perBranch[index];
    result.set(id, figure);
    rest.totalMembers -= figure.totalMembers;
    rest.activeMembers -= figure.activeMembers;
    rest.newMembers -= figure.newMembers;
  });
  if (rest.totalMembers || rest.activeMembers || rest.newMembers) result.set(UNASSIGNED, rest);
  return result;
}
