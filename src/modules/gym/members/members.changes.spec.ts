import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { MembersRepository } from './members.repository';
import { CHANGES_OVERLAP_MS, MAX_CHANGES, MembersService } from './members.service';

const T0 = '2026-12-05T10:00:00.000Z';
const at = (offsetMs: number) => new Date(Date.parse(T0) + offsetMs).toISOString();

function setup() {
  const db = new FakeFirestore();
  const tenant = { getTenantId: () => 't1', getUserId: () => 'staff1' };
  const repo = new MembersRepository({ db } as never, tenant as never, {} as never);
  const service = new MembersService(repo, {} as never, {} as never);
  const put = (id: string, updatedAt: string, extra: Record<string, unknown> = {}) =>
    db.docs.set(`tenants/t1/gymMembers/${id}`, { id, uid: id, displayName: id, updatedAt, deletedAt: null, ...extra });
  return { db, service, put };
}

describe('MembersService.changes (panel member cache)', () => {
  it('returns members changed since the cursor, deleted ones included, and moves the cursor', async () => {
    const { service, put } = setup();
    put('old', at(-60 * 60_000));
    put('edited', at(5_000));
    put('removed', at(9_000), { deletedAt: at(9_000) });

    const result = await service.changes(T0);
    expect(result.items.map((m) => m.id).sort()).toEqual(['edited', 'removed']);
    const removed = result.items.find((m) => m.id === 'removed');
    expect(removed?.deletedAt).toBe(at(9_000));
    // A deleted member comes back without personal data, only what the panel needs to drop it.
    expect(removed).toEqual({ id: 'removed', uid: 'removed', updatedAt: at(9_000), deletedAt: at(9_000) });
    expect(result).toMatchObject({ complete: true, cursor: at(9_000) });
  });

  it('reads again a little before the cursor (writes stamped before they committed) and keeps the cursor when nothing is newer', async () => {
    const { service, put } = setup();
    put('late', at(-CHANGES_OVERLAP_MS + 1_000));
    put('tooOld', at(-CHANGES_OVERLAP_MS - 1_000));

    const result = await service.changes(T0);
    expect(result.items.map((m) => m.id)).toEqual(['late']);
    expect(result.cursor).toBe(T0);
  });

  it('says incomplete when too much changed, so the panel reloads the whole list', async () => {
    const { service, put } = setup();
    for (let i = 0; i <= MAX_CHANGES; i++) put(`m${i}`, at(i));

    const result = await service.changes(T0);
    expect(result.complete).toBe(false);
    expect(result.items).toHaveLength(MAX_CHANGES);
  });
});
