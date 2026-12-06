import { MembersRepository } from './members.repository';
import { GymMember } from './member.entity';
import { MembersService } from './members.service';
import { ListMembersQueryDto } from './member.dto';

/** Fake collection that answers where(membershipEndsAt, >=|<=).orderBy().get() and counts the documents read. */
function fakeCollection(docs: Partial<GymMember>[], reads: { count: number }) {
  const build = (filters: ((d: Partial<GymMember>) => boolean)[]) => ({
    where: (field: string, op: string, value: string) =>
      build([...filters, (d) => {
        const v = (d as Record<string, unknown>)[field];
        return typeof v === 'string' && (op === '>=' ? v >= value : v <= value);
      }]),
    orderBy: () => build(filters),
    get: async () => {
      const rows = docs
        .filter((d) => filters.every((f) => f(d)))
        .sort((a, b) => String(a.membershipEndsAt).localeCompare(String(b.membershipEndsAt)));
      reads.count += rows.length;
      return { docs: rows.map((d) => ({ id: d.id!, data: () => d })) };
    },
  });
  return build([]);
}

describe('MembersService.list endsAfter/endsBefore', () => {
  const day = (offset: number) => new Date(Date.UTC(2026, 11, 10 + offset)).toISOString();
  const docs: Partial<GymMember>[] = [
    { id: 'a', membershipStatus: 'active', membershipEndsAt: day(5), deletedAt: null },
    { id: 'b', membershipStatus: 'active', membershipEndsAt: day(1), deletedAt: null },
    { id: 'c', membershipStatus: 'cancelled', membershipEndsAt: day(2), deletedAt: null },
    { id: 'd', membershipStatus: 'active', membershipEndsAt: day(3), deletedAt: day(0) },
    { id: 'e', membershipStatus: 'active', membershipEndsAt: day(40), deletedAt: null },
    { id: 'f', membershipStatus: 'active', membershipEndsAt: null, deletedAt: null },
  ];

  it('reads only members ending in the range, soonest first, still applying the status filter', async () => {
    const reads = { count: 0 };
    const repo = new MembersRepository({} as never, {} as never, {} as never);
    jest.spyOn<any, any>(repo, 'collection').mockReturnValue(fakeCollection(docs, reads));
    const service = new MembersService(repo, {} as never, {} as never);

    const page = await service.list(Object.assign(new ListMembersQueryDto(), { status: 'active', endsAfter: day(0), endsBefore: day(7) }));

    expect(page.items.map((m) => m.id)).toEqual(['b', 'a']);
    expect(reads.count).toBe(4); // a, b, c, d: never e or f
  });
});
