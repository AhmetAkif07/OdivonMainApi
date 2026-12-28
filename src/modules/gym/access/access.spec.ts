import { ErrorCode } from '../../../shared/errors/error-codes';
import { setLiveHub } from '../../../shared/live/live-hub';
import { FakeLiveHubNamespace } from '../../../shared/testing/fake-live-hub';
import { TenantContext, TenantStore } from '../../../shared/tenancy/tenant.context';
import { AccessAgentsService, clearAgentGatesCache, gatePatch } from './access-agents.service';
import {
  computeDesiredState,
  isAgentOnline,
  istanbulYmd,
  membershipValidEnd,
  parseAgentAuthorization,
  sha256Hex,
} from './access-rules';
import { AccessSyncService } from './access-sync.service';
import { AccessRepository } from './access.repository';
import { AgentAuthGuard, clearAgentAuthCache } from './agent-auth.guard';
import { AgentPrincipal } from './agent-principal';
import { Data, FakeFirestore } from '../../../shared/testing/fake-firestore';
import { setOpsDatabase } from '../../../shared/ops-db/ops-db';
import { SqliteOpsDatabase } from '../../../shared/ops-db/sqlite-ops-db';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const NOW = new Date('2026-09-28T12:00:00.000Z');

/** The queue and event suites run twice: Firestore only, and with D1 (SQLite stand-in). */
let useD1 = false;
const openDatabases: SqliteOpsDatabase[] = [];
afterEach(() => openDatabases.splice(0).forEach((ops) => ops.close()));

function setup() {
  clearAgentAuthCache();
  clearAgentGatesCache();
  const db = new FakeFirestore();
  const ops = useD1 ? new SqliteOpsDatabase() : null;
  if (ops) openDatabases.push(ops);
  setOpsDatabase(ops);
  const firebase = { db } as never;
  const context = new TenantContext();
  const repo = new AccessRepository(firebase);
  const presence = { record: jest.fn().mockResolvedValue(undefined) };
  const agents = new AccessAgentsService(repo, context, presence as never);
  const sync = new AccessSyncService(repo, context);
  const guard = new AgentAuthGuard(repo, context);
  return { db, ops, context, repo, agents, sync, guard };
}

type Env = ReturnType<typeof setup>;

async function syncDoc(env: Env, tenantId: string, id: string): Promise<Data | undefined> {
  if (!env.ops) return env.db.docs.get(`tenants/${tenantId}/gymDeviceCommands/${id}`);
  const row = await env.ops.prepare('SELECT doc_json FROM gym_device_sync WHERE tenant_id = ? AND id = ?').bind(tenantId, id).first<{ doc_json: string }>();
  return row ? (JSON.parse(row.doc_json) as Data) : undefined;
}

async function setSyncStatus(env: Env, tenantId: string, id: string, status: string) {
  if (!env.ops) {
    env.db.docs.set(`tenants/${tenantId}/gymDeviceCommands/${id}`, { ...env.db.docs.get(`tenants/${tenantId}/gymDeviceCommands/${id}`)!, status });
    return;
  }
  await env.ops
    .prepare("UPDATE gym_device_sync SET status = ?, doc_json = json_set(doc_json, '$.status', ?) WHERE tenant_id = ? AND id = ?")
    .bind(status, status, tenantId, id)
    .run();
}

async function logDoc(env: Env, tenantId: string, id: string): Promise<Data | undefined> {
  if (!env.ops) return env.db.docs.get(`tenants/${tenantId}/gymAccessLogs/${id}`);
  const row = await env.ops.prepare('SELECT doc_json FROM access_logs WHERE tenant_id = ? AND id = ?').bind(tenantId, id).first<{ doc_json: string }>();
  return row ? (JSON.parse(row.doc_json) as Data) : undefined;
}

async function hasLogs(env: Env, tenantId: string): Promise<boolean> {
  if (!env.ops) return [...env.db.docs.keys()].some((key) => key.startsWith(`tenants/${tenantId}/gymAccessLogs`));
  return (await env.ops.prepare('SELECT id FROM access_logs WHERE tenant_id = ?').bind(tenantId).first()) !== null;
}

function admin(tenantId: string): TenantStore {
  return { tenantId, userId: `owner-${tenantId}`, role: 'owner', modules: ['gym'], email: '' };
}

function seedGate(db: FakeFirestore, tenantId: string, gateId: string, extra: Data = {}) {
  db.docs.set(`tenants/${tenantId}/gymTurnstileGates/${gateId}`, {
    id: gateId,
    name: `Gate ${gateId}`,
    direction: 'in',
    protocol: 'yt-http-digest',
    host: '192.168.1.201',
    deletedAt: null,
    ...extra,
  });
}

function seedMember(db: FakeFirestore, tenantId: string, uid: string, extra: Data = {}) {
  const member = {
    uid,
    id: uid,
    displayName: `Member ${uid}`,
    memberNumber: `N-${uid}`,
    rfidCardNumber: `C-${uid}`,
    membershipStatus: 'active',
    membershipEndsAt: '2026-10-31T09:00:00.000Z',
    isArchived: false,
    archivedAt: null,
    deletedAt: null,
    photoURL: null,
    ...extra,
  };
  db.docs.set(`tenants/${tenantId}/gymMembers/${uid}`, member);
  return member as never;
}

async function pairAndEnroll(env: ReturnType<typeof setup>, tenantId: string, gateIds: string[]) {
  const { code } = await env.context.run(admin(tenantId), () => env.agents.createPairingCode({ gateIds }, NOW));
  return env.agents.enroll({ code, name: 'Agent', hostname: 'pc', agentVersion: '2.0.0' }, NOW);
}

function principal(enrolled: { agentId: string; tenantId: string; gateIds: string[] }): AgentPrincipal {
  return { agentId: enrolled.agentId, tenantId: enrolled.tenantId, gateIds: enrolled.gateIds };
}

function httpContext(authorization?: string) {
  const request = {
    header: (name: string) => (name.toLowerCase() === 'authorization' ? authorization : undefined),
  } as Record<string, unknown>;
  return { request, context: { switchToHttp: () => ({ getRequest: () => request }) } as never };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('validEnd (Europe/Istanbul, end of day)', () => {
  it('formats the Turkish calendar day of the membership end', () => {
    expect(istanbulYmd(new Date('2026-10-31T20:59:59Z'))).toBe('20261031');
    expect(istanbulYmd(new Date('2026-10-31T21:00:00Z'))).toBe('20261101');
    expect(membershipValidEnd('2026-10-31')).toBe('20261031');
    expect(membershipValidEnd('2026-10-31T00:30:00+03:00')).toBe('20261031');
    expect(membershipValidEnd(null)).toBeNull();
    expect(membershipValidEnd('not a date')).toBeNull();
  });

  it('keeps access until the end of the last day in Turkey', () => {
    const member = {
      memberNumber: '1042',
      displayName: 'Ayse',
      rfidCardNumber: null,
      membershipEndsAt: '2026-10-31T06:00:00Z',
      membershipStatus: 'active' as const,
      isArchived: false,
    };
    expect(computeDesiredState(member, new Date('2026-10-31T20:30:00Z')).enabled).toBe(true); // 23:30 TR
    expect(computeDesiredState(member, new Date('2026-10-31T21:30:00Z')).enabled).toBe(false); // 00:30 TR next day
  });

  it('disables cancelled, archived, deleted, number-less or open-ended memberships', () => {
    const base = {
      memberNumber: '1042',
      displayName: 'Ayse',
      rfidCardNumber: ' 0012 ',
      membershipEndsAt: '2026-12-31T00:00:00Z',
      membershipStatus: 'active' as const,
      isArchived: false,
    };
    expect(computeDesiredState(base, NOW)).toEqual({
      userId: '1042',
      name: 'Ayse',
      card: '0012',
      validEnd: '20261231',
      enabled: true,
    });
    expect(computeDesiredState({ ...base, membershipStatus: 'cancelled' }, NOW).enabled).toBe(false);
    expect(computeDesiredState({ ...base, isArchived: true }, NOW).enabled).toBe(false);
    expect(computeDesiredState({ ...base, deletedAt: NOW.toISOString() }, NOW).enabled).toBe(false);
    expect(computeDesiredState({ ...base, memberNumber: '' }, NOW).enabled).toBe(false);
    expect(computeDesiredState({ ...base, membershipEndsAt: null }, NOW).enabled).toBe(false);
  });
});

describe('agent enrollment', () => {
  it('stores only hashes and consumes the pairing code once', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    const { code, expiresAt } = await env.context.run(admin('t1'), () =>
      env.agents.createPairingCode({ gateIds: ['g1'] }, NOW),
    );
    expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    expect(expiresAt).toBe('2026-09-28T12:10:00.000Z');
    const stored = env.db.docs.get(`gymAgentPairingCodes/${sha256Hex(code)}`);
    expect(stored).toMatchObject({ tenantId: 't1', gateIds: ['g1'], usedAt: null });
    expect(JSON.stringify([...env.db.docs.values()])).not.toContain(code);

    const enrolled = await env.agents.enroll({ code: code.toLowerCase(), name: 'Front desk PC' }, NOW);
    expect(enrolled).toMatchObject({ tenantId: 't1', gateIds: ['g1'] });
    expect(enrolled.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const index = env.db.docs.get(`gymAgentIndex/${enrolled.agentId}`);
    expect(index).toEqual({ tenantId: 't1', tokenHash: sha256Hex(enrolled.token), revokedAt: null, createdAt: NOW.toISOString() });
    expect(JSON.stringify([...env.db.docs.values()])).not.toContain(enrolled.token);
    expect(env.db.docs.get('tenants/t1/gymTurnstileGates/g1')?.['agentId']).toBe(enrolled.agentId);

    await expect(env.agents.enroll({ code, name: 'Second' }, NOW)).rejects.toMatchObject({
      code: ErrorCode.GYM_AGENT_PAIRING_INVALID,
    });
  });

  it('rejects an expired or unknown code', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    const { code } = await env.context.run(admin('t1'), () => env.agents.createPairingCode({ gateIds: ['g1'] }, NOW));
    const later = new Date(NOW.getTime() + 10 * 60_000);
    await expect(env.agents.enroll({ code, name: 'Late' }, later)).rejects.toMatchObject({
      code: ErrorCode.GYM_AGENT_PAIRING_INVALID,
    });
    await expect(env.agents.enroll({ code: 'ABCDEFGH', name: 'Guess' }, NOW)).rejects.toMatchObject({
      code: ErrorCode.GYM_AGENT_PAIRING_INVALID,
    });
  });

  it('refuses pairing codes for gates of another tenant', async () => {
    const env = setup();
    seedGate(env.db, 't2', 'g2');
    await expect(
      env.context.run(admin('t1'), () => env.agents.createPairingCode({ gateIds: ['g2'] }, NOW)),
    ).rejects.toMatchObject({ code: ErrorCode.GYM_GATE_NOT_FOUND });
  });
});

describe('AgentAuthGuard', () => {
  it('builds the tenant context from the agent index', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    const enrolled = await pairAndEnroll(env, 't1', ['g1']);
    const { request, context } = httpContext(`Agent ${enrolled.agentId}.${enrolled.token}`);
    await env.context.run({} as never, async () => {
      await expect(env.guard.canActivate(context)).resolves.toBe(true);
      expect(env.context.getTenantId()).toBe('t1');
    });
    expect(request['accessAgent']).toEqual({ agentId: enrolled.agentId, tenantId: 't1', gateIds: ['g1'] });
  });

  it('rejects wrong tokens, Firebase bearer tokens and revoked agents', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    const enrolled = await pairAndEnroll(env, 't1', ['g1']);
    const wrong = 'x'.repeat(43);
    for (const header of [
      `Agent ${enrolled.agentId}.${wrong}`,
      `Bearer ${enrolled.token}`,
      `Agent ${enrolled.token}`,
      undefined,
    ]) {
      await expect(env.guard.canActivate(httpContext(header).context)).rejects.toMatchObject({
        code: ErrorCode.GYM_AGENT_UNAUTHORIZED,
      });
    }
    await env.context.run(admin('t1'), () => env.agents.revokeAgent(enrolled.agentId, NOW));
    expect(env.db.docs.get('tenants/t1/gymTurnstileGates/g1')?.['agentId']).toBeNull();
    await expect(
      env.guard.canActivate(httpContext(`Agent ${enrolled.agentId}.${enrolled.token}`).context),
    ).rejects.toMatchObject({ code: ErrorCode.GYM_AGENT_UNAUTHORIZED });
  });

  it('caches verified agents and forgets them on revoke', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    const enrolled = await pairAndEnroll(env, 't1', ['g1']);
    const header = `Agent ${enrolled.agentId}.${enrolled.token}`;
    await env.context.run({} as never, () => env.guard.canActivate(httpContext(header).context));
    const get = jest.spyOn(env.repo, 'agentIndexRef');
    await env.context.run({} as never, () => env.guard.canActivate(httpContext(header).context));
    expect(get).not.toHaveBeenCalled();
    await env.context.run(admin('t1'), () => env.agents.revokeAgent(enrolled.agentId, NOW));
    await expect(
      env.context.run({} as never, () => env.guard.canActivate(httpContext(header).context)),
    ).rejects.toMatchObject({ code: ErrorCode.GYM_AGENT_UNAUTHORIZED });
  });

  it('parses only the Agent scheme', () => {
    expect(parseAgentAuthorization('Agent abc123.' + 'a'.repeat(43))).toEqual({ agentId: 'abc123', token: 'a'.repeat(43) });
    expect(parseAgentAuthorization('Agent abc123')).toBeNull();
    expect(parseAgentAuthorization('Agent ../x.' + 'a'.repeat(43))).toBeNull();
  });
});

const workDeliverySuite = () => {
  async function scenario() {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    seedGate(env.db, 't1', 'g3');
    seedGate(env.db, 't2', 'g2');
    const members = ['m1', 'm2', 'm3'].map((uid) => seedMember(env.db, 't1', uid));
    const other = seedMember(env.db, 't2', 'x1');
    const a = await pairAndEnroll(env, 't1', ['g1']);
    const c = await pairAndEnroll(env, 't1', ['g3']);
    const b = await pairAndEnroll(env, 't2', ['g2']);
    for (const member of members) await env.sync.syncMember('t1', member, NOW);
    await env.sync.syncMember('t2', other, NOW);
    return { env, a: principal(a), b: principal(b), c: principal(c) };
  }

  it('leases each pending item to exactly one caller', async () => {
    const { env, a } = await scenario();
    const [first, second] = await Promise.all([env.agents.work(a, 50, NOW), env.agents.work(a, 50, NOW)]);
    const ids = [...first.items, ...second.items].map((item) => item.id).sort();
    expect(ids).toEqual(['g1_m1', 'g1_m2', 'g1_m3']);
    expect(first.devices).toEqual([
      expect.objectContaining({ gateId: 'g1', protocol: 'yt-http-digest', port: 80, capabilities: { events: true, userSync: true, doorOpen: false } }),
    ]);
    expect(first.items[0] ?? second.items[0]).toMatchObject({ userId: expect.stringMatching(/^N-m/), validEnd: '20261031', enabled: true, version: 1 });
    const doc = (await syncDoc(env, 't1', 'g1_m1'));
    expect(doc).toMatchObject({ status: 'delivered', deliveredVersion: 1, attempts: 1, leaseUntil: '2026-09-28T12:01:00.000Z' });

    expect((await env.agents.work(a, 50, new Date(NOW.getTime() + 30_000))).items).toEqual([]);
    const redelivered = await env.agents.work(a, 50, new Date(NOW.getTime() + 61_000));
    expect(redelivered.items.map((item) => item.id).sort()).toEqual(['g1_m1', 'g1_m2', 'g1_m3']);
    expect((await syncDoc(env, 't1', 'g1_m1'))?.['attempts']).toBe(2);
  });

  it('never hands out another tenant or another agent gate', async () => {
    const { env, b, c } = await scenario();
    const forB = await env.agents.work(b, 50, NOW);
    expect(forB.items.map((item) => item.id)).toEqual(['g2_x1']);
    expect(forB.devices.map((device) => device.gateId)).toEqual(['g2']);
    const forC = await env.agents.work(c, 50, NOW);
    expect(forC.items.every((item) => item.gateId === 'g3')).toBe(true);
    // A gate id smuggled into the principal is ignored unless the gate points back at the agent.
    const forged = await env.agents.work({ ...c, gateIds: ['g3', 'g1'] }, 50, NOW);
    expect(forged.items.every((item) => item.gateId === 'g3')).toBe(true);
  });

  it('refuses acks for other tenants and other agents', async () => {
    const { env, a, b, c } = await scenario();
    await env.agents.work(a, 50, NOW);
    await expect(env.agents.ack(b, 'g1_m1', { version: 1, result: 'applied', verified: true }, NOW)).rejects.toMatchObject({
      code: ErrorCode.GYM_SYNC_ITEM_NOT_FOUND,
    });
    await expect(env.agents.ack(c, 'g1_m1', { version: 1, result: 'applied', verified: true }, NOW)).rejects.toMatchObject({
      code: ErrorCode.GYM_AGENT_FORBIDDEN,
    });
    expect((await syncDoc(env, 't1', 'g1_m1'))?.['status']).toBe('delivered');
  });

  it('applies only verified results and reports superseded versions', async () => {
    const { env, a } = await scenario();
    await env.agents.work(a, 50, NOW);
    await expect(env.agents.ack(a, 'g1_m1', { version: 1, result: 'applied', verified: false }, NOW)).rejects.toMatchObject({
      code: ErrorCode.GYM_SYNC_ACK_INVALID,
    });

    // The member's card changes while version 1 is on its way to the device.
    const changed = seedMember(env.db, 't1', 'm1', { rfidCardNumber: 'NEW-CARD' });
    await env.sync.syncMember('t1', changed, NOW);
    const before = (await syncDoc(env, 't1', 'g1_m1'));
    expect(before).toMatchObject({ version: 2, status: 'pending', card: 'NEW-CARD', leaseUntil: null });
    await expect(env.agents.ack(a, 'g1_m1', { version: 1, result: 'applied', verified: true }, NOW)).resolves.toEqual({
      status: 'superseded',
      version: 2,
    });
    expect((await syncDoc(env, 't1', 'g1_m1'))).toEqual(before);

    await env.agents.work(a, 50, NOW);
    await expect(env.agents.ack(a, 'g1_m1', { version: 2, result: 'applied', verified: true }, NOW)).resolves.toMatchObject({
      status: 'applied',
    });
    expect((await syncDoc(env, 't1', 'g1_m1'))).toMatchObject({ status: 'applied', appliedVersion: 2, leaseUntil: null });

    await expect(
      env.agents.ack(a, 'g1_m2', { version: 1, result: 'error', verified: false, error: 'timeout' }, NOW),
    ).resolves.toMatchObject({ status: 'error' });
    expect((await syncDoc(env, 't1', 'g1_m2'))).toMatchObject({ status: 'error', lastError: 'timeout' });
  });
};

const desiredStateSuite = () => {
  it('writes only when the computed fields change and revokes cancelled members', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    seedGate(env.db, 't1', 'zk', { protocol: 'zk-tcp-4370' });
    const member = seedMember(env.db, 't1', 'm1');
    expect(await env.sync.syncMember('t1', member, NOW)).toBe(1);
    expect(await env.sync.syncMember('t1', { ...(member as object), notes: 'x' } as never, NOW)).toBe(0);
    expect(await syncDoc(env, 't1', 'zk_m1')).toBeUndefined();
    const gates = await env.repo.listGates('t1');
    const decorated = await env.context.run(admin('t1'), () => env.agents.decorateGates(gates, NOW.getTime()));
    const zk = decorated.find((gate) => gate.id === 'zk');
    expect(zk).toMatchObject({
      protocol: 'zk-tcp-4370',
      port: 4370,
      capabilities: { events: true, userSync: false, doorOpen: false },
      adapterStatus: 'hardware_pending',
    });

    await env.sync.syncMember('t1', { ...(member as object), membershipStatus: 'cancelled' } as never, NOW);
    expect((await syncDoc(env, 't1', 'g1_m1'))).toMatchObject({ enabled: false, version: 2, status: 'pending' });

    const stranger = seedMember(env.db, 't1', 'm2', { membershipStatus: 'expired' });
    expect(await env.sync.syncMember('t1', stranger, NOW)).toBe(0);
  });

  it('lists the most recently changed items first and counts delivered ones as pending', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    const first = seedMember(env.db, 't1', 'm1');
    const second = seedMember(env.db, 't1', 'm2');
    await env.sync.syncMember('t1', first, NOW);
    await env.sync.syncMember('t1', second, new Date(NOW.getTime() + 1000));
    await setSyncStatus(env, 't1', 'g1_m2', 'delivered');
    // m1's end date is edited later: it moves to the top although it was created first.
    await env.sync.syncMember('t1', { ...(first as object), membershipEndsAt: '2026-12-31T09:00:00.000Z' } as never, new Date(NOW.getTime() + 2000));
    const page = await env.context.run(admin('t1'), () => env.sync.list({ gateId: 'g1', status: 'pending' } as never));
    expect(page.items.map((item) => (item as Record<string, unknown>)['memberId'])).toEqual(['m1', 'm2']);
  });

  it('asks the agent to remove the old device user when the member number changes', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    const member = seedMember(env.db, 't1', 'm1');
    await env.sync.syncMember('t1', member, NOW);
    await env.sync.syncMember('t1', { ...(member as object), memberNumber: '2000' } as never, NOW);
    expect((await syncDoc(env, 't1', 'g1_m1'))).toMatchObject({ userId: '2000', replacesUserId: 'N-m1' });
  });

  it('sends members to a ZK gate only after the gym turns member sync on for that gate', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'zk', { protocol: 'zk-tcp-4370', host: '192.168.1.202' });
    const member = seedMember(env.db, 't1', 'm1');
    const agent = principal(await pairAndEnroll(env, 't1', ['zk']));
    expect(await env.sync.syncMember('t1', member, NOW)).toBe(0);
    await expect(env.context.run(admin('t1'), () => env.sync.resync('zk', NOW))).rejects.toThrow('does not support user sync');
    expect((await env.agents.work(agent, 50, NOW)).items).toEqual([]);

    env.db.docs.set('tenants/t1/gymTurnstileGates/zk', { ...env.db.docs.get('tenants/t1/gymTurnstileGates/zk')!, userSync: true });
    // Written behind the SDK here, so the write hook that drops cached agent gates does not run.
    clearAgentGatesCache();
    expect(await env.sync.syncMember('t1', member, NOW)).toBe(1);
    const work = await env.agents.work(agent, 50, NOW);
    expect(work.devices).toEqual([
      expect.objectContaining({ gateId: 'zk', protocol: 'zk-tcp-4370', capabilities: { events: true, userSync: true, doorOpen: false } }),
    ]);
    expect(work.items).toEqual([expect.objectContaining({ id: 'zk_m1', userId: 'N-m1', validEnd: '20261031', enabled: true })]);
    const zkGates = await env.repo.listGates('t1');
    const [decorated] = await env.context.run(admin('t1'), () => env.agents.decorateGates(zkGates, NOW.getTime()));
    expect(decorated).toMatchObject({ userSync: true, userSyncOptIn: true, capabilities: { userSync: true } });
    const summary = await env.context.run(admin('t1'), () => env.sync.summary());
    expect(summary).toEqual({ zk: { pending: 0, delivered: 1, applied: 0, error: 0 } });

    // A YT gate syncs without the switch and ignores it.
    seedGate(env.db, 't1', 'yt', { userSync: false });
    const gates = await env.repo.listGates('t1');
    const yt = (await env.context.run(admin('t1'), () => env.agents.decorateGates(gates, NOW.getTime()))).find((gate) => gate.id === 'yt');
    expect(yt).toMatchObject({ userSyncOptIn: false, capabilities: { userSync: true } });
  });

  it('resync queues every member, including ones to remove', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    seedMember(env.db, 't1', 'm1');
    seedMember(env.db, 't1', 'm2', { membershipStatus: 'cancelled' });
    const result = await env.context.run(admin('t1'), () => env.sync.resync('g1', NOW));
    expect(result).toEqual({ gateId: 'g1', queued: 2 });
    const summary = await env.context.run(admin('t1'), () => env.sync.summary());
    expect(summary).toEqual({ g1: { pending: 2, delivered: 0, applied: 0, error: 0 } });
  });
};

const eventsSuite = () => {
  it('stores each device event once, with unknown status when the device gave no result', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    seedGate(env.db, 't2', 'g2');
    seedMember(env.db, 't1', 'm1');
    const a = principal(await pairAndEnroll(env, 't1', ['g1']));
    const event = {
      gateId: 'g1',
      eventId: 'yt-000123',
      userId: 'N-m1',
      card: null,
      time: '2026-09-28T21:14:05+03:00',
      direction: 'in',
      result: null,
      verifyMode: 'face',
    };
    const first = await env.agents.events(
      a,
      { events: [event, { ...event }, { ...event, eventId: 'yt-9', gateId: 'g2' }, { ...event, eventId: 'yt-10', time: 'x' }] },
      NOW,
    );
    expect(first).toEqual({
      accepted: 1,
      duplicates: 1,
      rejected: [
        { eventId: 'yt-9', reason: 'gate_forbidden' },
        { eventId: 'yt-10', reason: 'invalid_time' },
      ],
    });
    expect(await env.agents.events(a, { events: [event] }, NOW)).toEqual({ accepted: 0, duplicates: 1, rejected: [] });
    expect(await logDoc(env, 't1', 'g1_yt-000123')).toMatchObject({
      status: 'unknown',
      source: 'agent',
      userId: 'm1',
      deviceUserId: 'N-m1',
      method: 'face',
      rawVerifyMode: 'face',
      timestamp: '2026-09-28T18:14:05.000Z',
    });
    expect(await hasLogs(env, 't2')).toBe(false);
  });

  it('looks up only the members named in the batch, by number (string or numeric) or card', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    seedMember(env.db, 't1', 'm1', { memberNumber: 1042 });
    seedMember(env.db, 't1', 'm2', { rfidCardNumber: '0012345678' });
    seedMember(env.db, 't1', 'm3', { memberNumber: '77', deletedAt: '2026-01-01T00:00:00Z' });
    const listAll = jest.spyOn(env.repo, 'listAllMembers');
    const a = principal(await pairAndEnroll(env, 't1', ['g1']));
    const base = { gateId: 'g1', time: '2026-09-28T21:14:05+03:00', direction: 'in', result: null, verifyMode: 'card' };
    await env.agents.events(
      a,
      {
        events: [
          { ...base, eventId: 'e1', userId: '1042', card: null },
          { ...base, eventId: 'e2', userId: null, card: '0012345678' },
          { ...base, eventId: 'e3', userId: '77', card: null },
          { ...base, eventId: 'e4', userId: null, card: '999' },
          { ...base, eventId: 'e5', userId: '1042', card: null, verifyMode: '2' },
        ],
      },
      NOW,
    );
    expect(listAll).not.toHaveBeenCalled();
    const log = (id: string) => logDoc(env, 't1', `g1_${id}`);
    expect(await log('e1')).toMatchObject({ userId: 'm1' });
    expect(await log('e2')).toMatchObject({ userId: 'm2', card: '0012345678' });
    expect(await log('e3')).toMatchObject({ userId: null, userName: '#77' });
    expect(await log('e4')).toMatchObject({ userId: null, userName: 'Kart 999' });
    expect(await log('e5')).toMatchObject({ userId: 'm1', method: 'rfid', rawVerifyMode: '2' });
  });

  it('marks gates online only while both the device and the agent report', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    seedGate(env.db, 't1', 'g9');
    const a = principal(await pairAndEnroll(env, 't1', ['g1']));
    await expect(
      env.agents.heartbeat(a, { devices: [{ gateId: 'g9', reachable: true }] }, NOW),
    ).rejects.toMatchObject({ code: ErrorCode.GYM_AGENT_FORBIDDEN });
    await env.agents.heartbeat(a, { agentVersion: '2.0.1', queueDepth: 3, devices: [{ gateId: 'g1', reachable: true }] }, NOW);

    const gates = await env.repo.listGates('t1');
    const at = (offset: number) =>
      env.context.run(admin('t1'), () => env.agents.decorateGates(gates, NOW.getTime() + offset));
    expect((await at(10_000)).find((gate) => gate.id === 'g1')).toMatchObject({ online: true, adapterStatus: 'hardware_pending' });
    expect((await at(151_000)).find((gate) => gate.id === 'g1')?.online).toBe(false);
    expect((await at(0)).find((gate) => gate.id === 'g9')?.online).toBe(false);
  });

  it('skips the gate write when an unreachable device reports nothing new', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    const a = principal(await pairAndEnroll(env, 't1', ['g1']));
    const down = { gateId: 'g1', reachable: false, lastError: 'ETIMEDOUT' };
    await env.agents.heartbeat(a, { devices: [down] }, NOW);
    const gate = () => env.db.docs.get('tenants/t1/gymTurnstileGates/g1');
    expect(gate()).toMatchObject({ lastError: 'ETIMEDOUT', lastEventAt: null, deviceTime: null });

    const updated: string[] = [];
    const batch = env.db.batch.bind(env.db);
    jest.spyOn(env.db, 'batch').mockImplementation(() => {
      const b = batch();
      const update = b.update.bind(b);
      b.update = ((ref: { path: string }, data: Data) => {
        updated.push(ref.path);
        return update(ref as never, data);
      }) as typeof b.update;
      return b;
    });
    await env.agents.heartbeat(a, { devices: [down] }, new Date(NOW.getTime() + 60_000));
    // Nothing new a minute later: no write at all; once the heartbeat time is due, only that.
    expect(updated).toEqual([]);
    await env.agents.heartbeat(a, { devices: [down] }, new Date(NOW.getTime() + 80_000));
    expect(updated).toEqual([`tenants/t1/gymAccessAgents/${a.agentId}`]);
    expect(gatePatch(gate()!, down, NOW.toISOString())).toBeNull();
    // Recovery and a new error are still written.
    expect(gatePatch(gate()!, { ...down, lastError: 'ECONNREFUSED' }, NOW.toISOString())).toMatchObject({ lastError: 'ECONNREFUSED' });
    expect(gatePatch(gate()!, { reachable: true }, 'T')).toMatchObject({ lastSeenAt: 'T', lastError: null });
  });

  it('keeps heartbeats in the live hub (no Firestore write) and still reports gates online', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    const a = principal(await pairAndEnroll(env, 't1', ['g1']));
    const hub = new FakeLiveHubNamespace();
    setLiveHub(hub);
    const panel = hub.follow('t1', ['gym.devices']);
    const before = { agent: env.db.docs.get(`tenants/t1/gymAccessAgents/${a.agentId}`), gate: env.db.docs.get('tenants/t1/gymTurnstileGates/g1') };
    const batch = jest.spyOn(env.db, 'batch');

    await env.agents.heartbeat(a, { agentVersion: '2.4.1', queueDepth: 2, devices: [{ gateId: 'g1', reachable: true }] }, NOW);
    await env.agents.heartbeat(a, { agentVersion: '2.4.1', queueDepth: 0, devices: [{ gateId: 'g1', reachable: true }] }, new Date(NOW.getTime() + 60_000));
    expect(batch).not.toHaveBeenCalled();
    expect(env.db.docs.get(`tenants/t1/gymAccessAgents/${a.agentId}`)).toEqual(before.agent);
    expect(env.db.docs.get('tenants/t1/gymTurnstileGates/g1')).toEqual(before.gate);
    // The first heartbeat is new (one signal for the agent and the gate); the second changes nothing material.
    expect(panel.messages()).toEqual([expect.objectContaining({ topic: 'gym.devices', data: { keys: [`gym-agent:${a.agentId}`, 'gym-gate:g1'] } })]);

    const gates = await env.repo.listGates('t1');
    const decorated = await env.context.run(admin('t1'), () => env.agents.decorateGates(gates, NOW.getTime() + 70_000));
    expect(decorated.find((gate) => gate.id === 'g1')).toMatchObject({ online: true, lastSeenAt: new Date(NOW.getTime() + 60_000).toISOString() });
    const agents = await env.context.run(admin('t1'), () => env.agents.listAgents(NOW.getTime() + 70_000));
    expect(agents.find((item) => item.id === a.agentId)).toMatchObject({ online: true, agentVersion: '2.4.1' });

    // A device error reaches the panel at once.
    await env.agents.heartbeat(a, { devices: [{ gateId: 'g1', reachable: false, lastError: 'ETIMEDOUT' }] }, new Date(NOW.getTime() + 120_000));
    expect(panel.sent).toHaveLength(2);
    const failing = await env.context.run(admin('t1'), () => env.agents.decorateGates(gates, NOW.getTime() + 121_000));
    expect(failing.find((gate) => gate.id === 'g1')).toMatchObject({ lastError: 'ETIMEDOUT' });
  });

  it('tells the connected agent about new work instead of waiting for its poll', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    const a = principal(await pairAndEnroll(env, 't1', ['g1']));
    await expect(env.agents.liveTicket(a)).rejects.toMatchObject({ status: 503 });
    const hub = new FakeLiveHubNamespace();
    setLiveHub(hub);
    expect((await env.agents.liveTicket(a)).path).toMatch(/^\/api\/v1\/live\/socket\?ticket=t1\.[0-9a-f]{48}$/);

    const mine = hub.follow('t1', [`gym.agent:${a.agentId}`]);
    const other = hub.follow('t1', ['gym.agent:other']);
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const member = { uid: 'm1', memberNumber: '1042', displayName: 'Ayşe', membershipStatus: 'active', membershipEndsAt: '2026-12-31T09:00:00.000Z' };
    await env.sync.syncMember('t1', member as never, NOW);
    await env.sync.syncMember('t1', member as never, NOW); // nothing changed: no signal
    await settle();
    expect(mine.messages().map((message) => message.data)).toEqual([{ kind: 'work' }]);

    // Gate settings changed in another isolate: `fresh` skips this isolate's cache.
    await env.agents.work(a, 50, NOW);
    env.db.docs.set('tenants/t1/gymTurnstileGates/g1', { ...env.db.docs.get('tenants/t1/gymTurnstileGates/g1')!, host: '10.0.0.9' });
    expect((await env.agents.work(a, 50, NOW)).devices[0].host).not.toBe('10.0.0.9');
    expect((await env.agents.work(a, 50, NOW, true)).devices[0].host).toBe('10.0.0.9');

    await env.context.run(admin('t1'), () => env.agents.revokeAgent(a.agentId, NOW));
    await settle();
    expect(mine.messages().at(-1)?.data).toEqual({ kind: 'revoked' });
    expect(other.sent).toHaveLength(0);
  });

  it('shows an agent offline once its live socket closed, until it is heard from again', () => {
    const now = NOW.getTime();
    const time = (seconds: number) => new Date(now + seconds * 1000).toISOString();
    expect(isAgentOnline({ lastHeartbeatAt: time(-10) }, now)).toBe(true);
    expect(isAgentOnline({ lastHeartbeatAt: time(-10), offlineSince: time(-5) }, now)).toBe(false);
    expect(isAgentOnline({ lastHeartbeatAt: time(-1), offlineSince: time(-5) }, now)).toBe(true);
    expect(isAgentOnline({ lastHeartbeatAt: time(-200) }, now)).toBe(false);
  });

  it('falls back to Firestore when the live hub cannot be reached', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    const a = principal(await pairAndEnroll(env, 't1', ['g1']));
    setLiveHub({ idFromName: (name: string) => name, get: () => ({ fetch: async () => new Response('down', { status: 500 }) }) });
    await env.agents.heartbeat(a, { devices: [{ gateId: 'g1', reachable: true }] }, NOW);
    expect(env.db.docs.get(`tenants/t1/gymAccessAgents/${a.agentId}`)).toMatchObject({ lastHeartbeatAt: NOW.toISOString() });
  });

  it('signals reception screens when new access events are written', async () => {
    const env = setup();
    seedGate(env.db, 't1', 'g1');
    const a = principal(await pairAndEnroll(env, 't1', ['g1']));
    const hub = new FakeLiveHubNamespace();
    setLiveHub(hub);
    const reception = hub.follow('t1', ['gym.access']);
    const event = { eventId: 'live-1', gateId: 'g1', time: NOW.toISOString(), direction: 'in', status: 'granted' };
    await env.agents.events(a, { events: [event] } as never, NOW);
    await env.agents.events(a, { events: [event] } as never, NOW); // re-sent duplicate: no second signal
    await new Promise((resolve) => setImmediate(resolve));
    expect(reception.messages()).toEqual([expect.objectContaining({ topic: 'gym.access', data: { count: 1 } })]);
  });
};

describe('member lifecycle hooks', () => {
  it('recomputes device state after create, update, renew, freeze, cancel and delete', async () => {
    const { MembersService } = await import('../members/members.service');
    const member = { uid: 'm1', memberNumber: '1', membershipEndsAt: null, notes: null } as never;
    const repo = {
      create: jest.fn().mockResolvedValue(member),
      update: jest.fn().mockResolvedValue(member),
      save: jest.fn().mockImplementation(async (value: unknown) => value),
      getByIdOrThrow: jest.fn().mockResolvedValue(member),
      softDelete: jest.fn().mockResolvedValue(undefined),
    };
    const accessSync = { syncMemberSafely: jest.fn().mockResolvedValue(undefined) };
    const service = new MembersService(repo as never, accessSync as never, {} as never);
    await service.create({} as never);
    await service.update('m1', {} as never);
    await service.renew('m1', { packageName: 'P', durationDays: 30 } as never);
    await service.freeze('m1', { freezeDays: 7 } as never);
    await service.cancel('m1', {} as never);
    await service.remove('m1');
    expect(accessSync.syncMemberSafely).toHaveBeenCalledTimes(6);
    expect(accessSync.syncMemberSafely.mock.calls[4][0]).toMatchObject({ membershipStatus: 'cancelled' });
    expect(accessSync.syncMemberSafely.mock.calls[5][0]).toMatchObject({ deletedAt: expect.any(String) });
  });
});

for (const mode of ['firestore', 'd1'] as const) {
  describe(`agent queues (${mode})`, () => {
    beforeEach(() => {
      useD1 = mode === 'd1';
    });
    afterEach(() => {
      useD1 = false;
    });
    describe('work delivery and acknowledgement', workDeliverySuite);
    describe('desired-state recomputation', desiredStateSuite);
    describe('events and heartbeat', eventsSuite);
  });
}
