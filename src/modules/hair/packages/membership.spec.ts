import { HairJobsService } from '../jobs/hair-jobs.service';
import { nextMembershipPeriod } from './hair-packages.service';

describe('memberships', () => {
  it('continues a running membership from its end date', () => {
    expect(nextMembershipPeriod({ endDate: '2026-11-10' }, 30, '2026-11-01')).toEqual({ startDate: '2026-11-10', endDate: '2026-12-10' });
  });

  it('starts a lapsed membership today', () => {
    expect(nextMembershipPeriod({ endDate: '2026-10-01' }, 30, '2026-11-01')).toEqual({ startDate: '2026-11-01', endDate: '2026-12-01' });
    expect(nextMembershipPeriod({}, 7, '2026-11-01')).toEqual({ startDate: '2026-11-01', endDate: '2026-11-08' });
  });

  it('notifies staff once about memberships ending within three days', async () => {
    const rows = [
      { id: 'm1', kind: 'membership', status: 'active', endDate: '2026-11-03', customerName: 'Ayşe', packageName: 'Aylık Fön', branchId: 'b1' },
      { id: 'm2', kind: 'membership', status: 'active', endDate: '2026-11-20' },
      { id: 'm3', kind: 'membership', status: 'active', endDate: '2026-11-02', renewalNoticeAt: 'x' },
      { id: 'p1', kind: 'package', status: 'active', endDate: '2026-11-02' },
    ];
    const updated: string[] = [];
    const notices: { body: string }[] = [];
    const store = {
      timeZone: async () => 'Europe/Istanbul',
      rows: async () => rows,
      ref: (_c: string, id: string) => ({ update: async () => updated.push(id) }),
    };
    const notifications = { notifyStaff: async (n: { body: string }) => notices.push(n) };
    const jobs = new HairJobsService({} as never, {} as never, store as never, {} as never, undefined, undefined, notifications as never);
    expect(await jobs.membershipRenewalNotices(new Date('2026-11-01T09:00:00Z'))).toBe(1);
    expect(updated).toEqual(['m1']);
    expect(notices[0].body).toContain('03.11.2026');
  });
});
