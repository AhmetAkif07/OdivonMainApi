import { Logger } from '@nestjs/common';
import { AccessLog, AccessLogStore } from '../../modules/gym/access/access-log.store';
import { AccessAgentsService } from '../../modules/gym/access/access-agents.service';
import { AccessRepository } from '../../modules/gym/access/access.repository';
import { ParkingAgentService } from '../../modules/parking/access/parking-agent.service';
import { ParkingService } from '../../modules/parking/parking.service';
import { TenantContext } from '../tenancy/tenant.context';
import { FakeFirestore } from '../testing/fake-firestore';
import { setOpsDatabase } from './ops-db';
import { SqliteOpsDatabase } from './sqlite-ops-db';

let ops: SqliteOpsDatabase;
beforeEach(() => {
  ops = new SqliteOpsDatabase();
  setOpsDatabase(ops);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  ops.close();
  jest.restoreAllMocks();
});

const log = (id: string, createdAt: string, extra: Record<string, unknown> = {}): AccessLog => ({
  id,
  createdAt,
  timestamp: createdAt,
  userId: 'm1',
  status: 'granted',
  direction: 'in',
  ...extra,
});

describe('turnstile events in D1', () => {
  it('merges older Firestore events into pages, member histories and ranges', async () => {
    const db = new FakeFirestore();
    const store = new AccessLogStore({ db: db as never });
    db.docs.set('tenants/t1/gymAccessLogs/old1', log('old1', '2026-11-01T08:00:00.000Z'));
    db.docs.set('tenants/t1/gymAccessLogs/old2', log('old2', '2026-11-02T08:00:00.000Z', { userId: 'm2' }));
    expect(await store.insert('t1', [log('new1', '2026-12-01T08:00:00.000Z'), log('new2', '2026-12-02T08:00:00.000Z')])).toEqual([
      'written',
      'written',
    ]);

    expect((await store.recent('t1', 2)).map((item) => item.id)).toEqual(['new2', 'new1']);
    expect((await store.recent('t1', 4)).map((item) => item.id)).toEqual(['new2', 'new1', 'old2', 'old1']);
    expect((await store.recent('t1', 10, '2026-12-01T08:00:00.000Z')).map((item) => item.id)).toEqual(['new1', 'old2', 'old1']);
    // After one-time adoption into D1, subsequent recent() calls need zero Firestore reads.
    const collectionSpy = jest.spyOn(db, 'collection');
    expect((await store.recent('t1', 4)).map((item) => item.id)).toEqual(['new2', 'new1', 'old2', 'old1']);
    expect(collectionSpy).not.toHaveBeenCalled();
    collectionSpy.mockRestore();
    expect((await store.forUser('t1', 'm1')).map((item) => item.id)).toEqual(['new2', 'new1', 'old1']);
    expect((await store.forUser('t1', 'm1', 2)).map((item) => item.id)).toEqual(['new2', 'new1']);
    expect((await store.range('t1', '2026-11-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z')).map((item) => item.id)).toEqual([
      'new1',
      'old2',
    ]);
  });

  it('reads no Firestore for a window that starts after the move, and treats re-sent old events as duplicates', async () => {
    const db = new FakeFirestore();
    const store = new AccessLogStore({ db: db as never });
    db.docs.set('tenants/t1/gymAccessLogs/g1_e1', log('g1_e1', '2026-11-30T08:00:00.000Z'));
    // An agent re-sends its backlog after the move: e1 is already in Firestore, e2 is new.
    const results = await store.insert('t1', [
      log('g1_e1', '2026-12-01T08:00:00.000Z', { timestamp: '2026-11-30T07:59:00.000Z' }),
      log('g1_e2', '2026-12-01T08:00:00.000Z'),
    ]);
    expect(results).toEqual(['duplicate', 'written']);
    expect(await store.insert('t1', [log('g1_e2', '2026-12-01T08:00:00.000Z')])).toEqual(['duplicate']);

    const collection = jest.spyOn(db, 'collection');
    // The move happened with the first D1 write (createdAt 08:00).
    expect((await store.range('t1', '2026-12-01T08:00:00.000Z')).map((item) => item.id)).toEqual(['g1_e2']);
    expect(collection).not.toHaveBeenCalled();
    expect((await store.range('t1', '2026-11-01T00:00:00.000Z')).map((item) => item.id)).toEqual(['g1_e2', 'g1_e1']);
  });

  it('links an unassigned card to the member in D1', async () => {
    const store = new AccessLogStore({ db: new FakeFirestore() as never });
    await store.insert('t1', [log('e1', '2026-12-01T08:00:00.000Z', { userId: null, card: 'C9' })]);
    await store.assignCard('t1', 'C9', { userId: 'm9', userName: 'Dokuz' });
    expect(await store.forUser('t1', 'm9')).toEqual([expect.objectContaining({ id: 'e1', userName: 'Dokuz', card: 'C9' })]);
  });
});

describe('turnstile sync queue in D1', () => {
  it('copies the Firestore queue once, then serves agents from D1 only', async () => {
    const db = new FakeFirestore();
    db.docs.set('tenants/t1/gymTurnstileGates/g1', { id: 'g1', name: 'G1', protocol: 'yt-http-digest', agentId: 'a1', deletedAt: null });
    const queued = { kind: 'userSync', gateId: 'g1', memberId: 'm1', userId: 'N1', name: 'M1', enabled: true, version: 3, status: 'pending' };
    db.docs.set('tenants/t1/gymDeviceCommands/g1_m1', { ...queued, id: 'g1_m1', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' });
    db.docs.set('tenants/t1/gymDeviceCommands/old-open', { id: 'old-open', gateName: 'G1', command: 'open', status: 'queued' });
    const repo = new AccessRepository({ db } as never);
    const agents = new AccessAgentsService(repo, new TenantContext(), { record: jest.fn() } as never);
    const agent = { agentId: 'a1', tenantId: 't1', gateIds: ['g1'] };
    const now = new Date('2026-12-04T10:00:00.000Z');

    const first = await agents.work(agent, 50, now);
    expect(first.items).toEqual([expect.objectContaining({ id: 'g1_m1', userId: 'N1', version: 3 })]);
    const listSyncDocs = jest.spyOn(repo, 'listSyncDocs');
    expect((await agents.work(agent, 50, now)).items).toEqual([]);
    expect(listSyncDocs).not.toHaveBeenCalled();
    await expect(agents.ack(agent, 'g1_m1', { version: 3, result: 'applied', verified: true }, now)).resolves.toEqual({ status: 'applied', version: 3 });
    const row = await ops.prepare("SELECT status, doc_json FROM gym_device_sync WHERE id = 'g1_m1'").first<{ status: string; doc_json: string }>();
    expect(row?.status).toBe('applied');
    expect(JSON.parse(row!.doc_json)).toMatchObject({ appliedVersion: 3, attempts: 1, deliveredVersion: 3 });
    // Old open/deny commands were never sync items: not copied.
    expect(await ops.prepare("SELECT id FROM gym_device_sync WHERE id = 'old-open'").first()).toBeNull();
  });
});

describe('parking agent queues in D1', () => {
  function environment() {
    const db = new FakeFirestore();
    const tenant = new TenantContext();
    const parking = { processAgentEvent: jest.fn().mockResolvedValue(undefined) };
    const service = new ParkingAgentService({ db } as never, tenant, parking as unknown as ParkingService);
    db.docs.set('tenants/t1/parkingLanes/l1', { id: 'l1', facilityId: 'f1', direction: 'entry', active: true });
    return { db, parking, service, agent: { agentId: 'a1', tenantId: 't1', laneIds: ['l1'] } };
  }

  it('moves waiting Firestore commands, delivers each once and takes the acknowledgement', async () => {
    const env = environment();
    env.db.docs.set('tenants/t1/parkingDeviceCommands/c1', { id: 'c1', laneId: 'l1', status: 'pending', version: 1, createdAt: '2026-12-01T00:00:00.000Z' });
    env.db.docs.set('tenants/t1/parkingDeviceCommands/c2', { id: 'c2', laneId: 'other', status: 'pending', version: 1, createdAt: '2026-12-01T00:00:00.000Z' });
    env.db.docs.set('tenants/t1/parkingDeviceCommands/c3', { id: 'c3', laneId: 'l1', status: 'applied', version: 1, createdAt: '2026-11-01T00:00:00.000Z' });

    const work = await env.service.work(env.agent);
    expect(work).toEqual({ items: [expect.objectContaining({ id: 'c1', status: 'pending' })], pollAfterMs: 0 });
    const collection = jest.spyOn(env.db, 'collection');
    expect(await env.service.work(env.agent)).toEqual({ items: [], pollAfterMs: 2_000 });
    expect(collection).not.toHaveBeenCalled();

    await expect(env.service.ack(env.agent, 'c1', { version: 2, result: 'applied' })).rejects.toThrow('stale or forbidden');
    expect(await env.service.ack(env.agent, 'c1', { version: 1, result: 'applied' })).toEqual({ id: 'c1', status: 'applied' });
    const row = await ops.prepare("SELECT status, doc_json FROM parking_device_commands WHERE id = 'c1'").first<{ status: string; doc_json: string }>();
    expect(row?.status).toBe('applied');
    expect(JSON.parse(row!.doc_json)).toMatchObject({ deliveredTo: 'a1', acknowledgedAt: expect.any(String) });
  });

  it('processes each event once, including ones processed in Firestore before the move', async () => {
    const env = environment();
    const event = { eventId: 'e1', laneId: 'l1', kind: 'entry' as const, plate: '34 ABC 1', deviceTime: new Date().toISOString() };
    expect(await env.service.events(env.agent, { events: [event] })).toEqual({ accepted: ['e1'], duplicates: [], rejected: [] });
    expect(await env.service.events(env.agent, { events: [event] })).toEqual({ accepted: [], duplicates: ['e1'], rejected: [] });
    expect(env.parking.processAgentEvent).toHaveBeenCalledTimes(1);
    expect([...env.db.docs.keys()].some((key) => key.includes('parkingDeviceEvents'))).toBe(false);

    // Received and processed into Firestore before the move, re-sent now.
    const { createHash } = await import('crypto');
    const oldId = createHash('sha256').update('a1:e0').digest('hex');
    env.db.docs.set(`tenants/t1/parkingDeviceEvents/${oldId}`, { id: oldId, processed: true });
    const old = { ...event, eventId: 'e0', deviceTime: '2026-01-01T00:00:00.000Z' };
    expect(await env.service.events(env.agent, { events: [old] })).toEqual({ accepted: [], duplicates: ['e0'], rejected: [] });
    expect(env.parking.processAgentEvent).toHaveBeenCalledTimes(1);
  });
});
