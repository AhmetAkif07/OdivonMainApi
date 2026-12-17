import { MembersRepository } from './members.repository';
import { GymMember } from './member.entity';
import { MembersService, decodeMemberCursor, encodeMemberCursor } from './members.service';
import { ListMembersQueryDto } from './member.dto';

/** Fake collection supporting orderBy(documentId).limit(n).startAfter(id).get() and get(). */
function fakeCollection(docs: { id: string; data: Partial<GymMember> }[], reads: { count: number }) {
  const sorted = [...docs].sort((a, b) => a.id.localeCompare(b.id));
  const build = (limit: number, after?: string) => ({
    startAfter: (id: string) => build(limit, id),
    limit: (n: number) => build(n, after),
    get: async () => {
      const rows = sorted.filter((d) => (after ? d.id > after : true)).slice(0, limit);
      reads.count += rows.length;
      return { docs: rows.map((d) => ({ id: d.id, data: () => d.data })) };
    },
  });
  return {
    orderBy: () => build(Number.MAX_SAFE_INTEGER),
    get: async () => {
      reads.count += sorted.length;
      return { docs: sorted.map((d) => ({ id: d.id, data: () => d.data })) };
    },
  };
}

function setup(total: number, deleted: (index: number) => boolean = () => false) {
  const docs = Array.from({ length: total }, (_, i) => {
    const id = `m${String(i).padStart(4, '0')}`;
    return {
      id,
      data: {
        id,
        uid: id,
        displayName: `Uye ${i}`,
        email: `${id}@x.com`,
        memberNumber: String(i),
        membershipStatus: 'active',
        createdAt: '2026-01-01T00:00:00.000Z',
        deletedAt: deleted(i) ? '2026-02-01T00:00:00.000Z' : null,
      } as Partial<GymMember>,
    };
  });
  const reads = { count: 0 };
  const repo = new MembersRepository({} as never, {} as never, {} as never);
  jest.spyOn<any, any>(repo, 'collection').mockReturnValue(fakeCollection(docs, reads));
  const service = new MembersService(repo, {} as never, {} as never);
  return { service, reads };
}

async function readAll(service: MembersService, limit = 100) {
  const all: GymMember[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 100; guard += 1) {
    const page = await service.list(Object.assign(new ListMembersQueryDto(), { limit, cursor }));
    all.push(...page.items);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return all;
}

describe('MembersService.list paging', () => {
  it('returns every member across pages, not only the first 100', async () => {
    const { service, reads } = setup(250);
    const all = await readAll(service);
    expect(all).toHaveLength(250);
    expect(new Set(all.map((m) => m.id)).size).toBe(250);
    // Reads about one page of documents per request instead of the whole collection.
    expect(reads.count).toBeLessThanOrEqual(250 + 3);
  });

  it('skips soft-deleted members without ending the list early', async () => {
    const { service } = setup(400, (i) => i >= 50 && i < 300);
    const all = await readAll(service);
    expect(all).toHaveLength(150);
    expect(all.every((m) => !m.deletedAt)).toBe(true);
  });

  it('does not over-read a full page when a few soft-deleted members appear in a page', async () => {
    // 255 total docs with 8 soft-deleted scattered across pages 1 and 2 (mirrors production).
    const deletedIndexes = new Set([5, 19, 44, 88, 112, 145, 178, 210]);
    const { service, reads } = setup(255, (i) => deletedIndexes.has(i));
    const all = await readAll(service);
    expect(all).toHaveLength(247);
    expect(all.every((m) => !m.deletedAt)).toBe(true);
    // Previously this read ~450+ docs because each refill queried limit+1 (101) instead of remaining.
    expect(reads.count).toBeLessThanOrEqual(255 + 3);
  });

  it('keeps search on the filtered path', async () => {
    const { service } = setup(120);
    const page = await service.list(Object.assign(new ListMembersQueryDto(), { limit: 30, q: 'uye 11' }));
    expect(page.items.map((m) => m.memberNumber).sort()).toEqual(['11', '110', '111', '112', '113', '114', '115', '116', '117', '118', '119']);
  });

  it('round-trips the member cursor and ignores other cursors', () => {
    expect(decodeMemberCursor(encodeMemberCursor('abc'))).toBe('abc');
    expect(decodeMemberCursor(Buffer.from(JSON.stringify({ createdAt: 'x', id: 'y' })).toString('base64url'))).toBeNull();
    expect(decodeMemberCursor('%%%')).toBeNull();
  });
});
