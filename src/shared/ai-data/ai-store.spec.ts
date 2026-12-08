import { PlatformAiResearchService } from '../../modules/platform/ai-research/ai-research.service';
import { AiDataGateway, GatewayBackend } from '../../live/ai-data-gateway';
import { FakeFirestore } from '../testing/fake-firestore';
import { FakeMongoBackend } from '../testing/fake-mongo-backend';
import { aiStore, setAiBackend } from './ai-store';
import { toWriteModel } from './mongo-backend';

const admin = { uid: 'admin1', email: 'admin@odivon.com' } as never;

function setup() {
  const db = new FakeFirestore();
  const backend = new FakeMongoBackend(() => db.docs);
  setAiBackend(backend);
  return { db, backend, store: aiStore(db as never) };
}

describe('AI store (Mongo mode)', () => {
  it('translates Firestore updates to Mongo updates', () => {
    expect(toWriteModel('aiLeads', { kind: 'update', id: 'l1', set: { 'pipeline.status': 'won' }, inc: { 'pipeline.offerCount': 1 }, expect: { status: null } })).toEqual({
      updateOne: { filter: { status: null, _id: 'l1' }, update: { $set: { 'pipeline.status': 'won' }, $inc: { 'pipeline.offerCount': 1 } }, upsert: false },
    });
    const run = toWriteModel('aiResearchRuns', { kind: 'replace', id: 'r1', doc: { createdAt: '2026-12-04T00:00:00.000Z' } });
    expect('replaceOne' in run && run.replaceOne.replacement.expiresAt).toEqual(new Date('2027-02-02T00:00:00.000Z'));
  });

  it('reads, queries, batches across stores and increments', async () => {
    const { db, store } = setup();
    db.docs.set('aiLeads/a', { id: 'a', name: 'A', runIds: ['r1'], lastSeenAt: '2026-12-01', pipeline: { status: 'new' } });
    db.docs.set('aiLeads/b', { id: 'b', name: 'B', runIds: ['r2'], lastSeenAt: '2026-12-03', pipeline: { status: 'new' } });
    const leads = store.collection('aiLeads');

    expect((await leads.where('runIds', 'array-contains', 'r1').get()).docs.map((d) => d.id)).toEqual(['a']);
    const latest = await leads.orderBy('lastSeenAt', 'desc').limit(1).select('name').get();
    expect(latest.docs.map((d) => d.data())).toEqual([{ name: 'B' }]);
    expect((await store.getAll(leads.doc('b'), leads.doc('missing'), leads.doc('a'))).map((s) => [s.id, s.exists])).toEqual([
      ['b', true],
      ['missing', false],
      ['a', true],
    ]);

    const batch = store.batch();
    batch.set(db.collection('salesOffers').doc('o1') as never, { id: 'o1', leadId: 'a' });
    batch.update(leads.doc('a'), { 'pipeline.status': 'contacted', 'pipeline.offerCount': store.increment(1) });
    await batch.commit();
    expect(db.docs.get('salesOffers/o1')).toEqual({ id: 'o1', leadId: 'a' });
    expect(db.docs.get('aiLeads/a')).toMatchObject({ pipeline: { status: 'contacted', offerCount: 1 } });

    await expect(leads.doc('missing').update({ x: 1 })).rejects.toMatchObject({ code: 5 });
    const created = leads.doc();
    expect(created.id).toMatch(/^[A-Za-z0-9]{20}$/);
  });

  it('refuses a transaction whose document changed meanwhile, then retries', async () => {
    const { db, store } = setup();
    db.docs.set('aiResearchRuns/r1', { id: 'r1', status: 'queued', updatedAt: 'T0' });
    const ref = store.collection('aiResearchRuns').doc('r1');
    let calls = 0;
    const result = await store.transact(ref, (data) => {
      calls++;
      // Another writer moves the run between the first read and the write.
      if (calls === 1) db.docs.set('aiResearchRuns/r1', { ...db.docs.get('aiResearchRuns/r1')!, updatedAt: 'T1' });
      return { patch: { status: 'cancelled', updatedAt: 'T2' }, result: data?.updatedAt };
    });
    expect(calls).toBe(2);
    expect(result).toBe('T1');
    expect(db.docs.get('aiResearchRuns/r1')).toMatchObject({ status: 'cancelled', updatedAt: 'T2' });
  });

  it('runs the research flow on Mongo: TTL on new runs, cancel / retry, runner status', async () => {
    const { db } = setup();
    const audit = { record: jest.fn(async () => undefined) };
    const service = new PlatformAiResearchService({ db } as never, audit as never);
    const run = await service.createRun({ city: Object.keys((await import('../../modules/platform/ai-research/ai-research.config')).AI_RESEARCH_CITIES)[0] } as never, admin);
    const stored = db.docs.get(`aiResearchRuns/${run.id}`)!;
    // structuredClone in the fake builds the Date in another realm, so check its tag, not instanceof.
    expect(Object.prototype.toString.call(stored['expiresAt'])).toBe('[object Date]');
    expect((stored['expiresAt'] as Date).getTime()).toBeGreaterThan(Date.now());
    expect(stored['status']).toBe('queued');

    expect((await service.cancelRun(run.id, admin)).status).toBe('cancelled');
    expect((await service.retryRun(run.id, admin)).status).toBe('queued');
    expect((await service.listRuns()).map((r) => r['id'])).toEqual([run.id]);

    db.docs.set('platformSettings/aiResearchRunner', { lastSeenAt: new Date().toISOString(), state: 'idle', host: 'pc' });
    expect(await service.getRunnerStatus()).toMatchObject({ online: true, host: 'pc' });
  });
});

describe('AI data gateway', () => {
  it('answers 503 without MONGODB_URI', async () => {
    const response = await new AiDataGateway({}, {}).fetch(new Request('https://ai-data/find', { method: 'POST', body: '{}' }));
    expect(response.status).toBe(503);
  });

  it('passes queries and writes through the Durable Object and surfaces its errors', async () => {
    const db = new FakeFirestore();
    db.docs.set('aiLeads/a', { id: 'a', name: 'A' });
    const fake = new FakeMongoBackend(() => db.docs);
    const namespace = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (input: string, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body));
          if (body.collection === 'nope') return Response.json({ error: 'Unknown AI collection: nope' }, { status: 500 });
          const result = input.endsWith('/find') ? { docs: await fake.find(body.collection, body.query) } : await fake.write(body.collection, body.ops);
          return Response.json(JSON.parse(JSON.stringify(result)));
        },
      }),
    };
    const gateway = new GatewayBackend(namespace);
    expect(await gateway.find('aiLeads', { filter: { _id: 'a' } })).toEqual([{ _id: 'a', id: 'a', name: 'A' }]);
    expect(await gateway.write('aiLeads', [{ kind: 'update', id: 'a', set: { name: 'B' } }])).toEqual({ matched: 1 });
    await expect(gateway.find('nope', { filter: {} })).rejects.toThrow('Unknown AI collection');
  });

  it('falls back to Firestore with a 60s circuit breaker when Atlas blocks egress IPs', async () => {
    const db = new FakeFirestore();
    db.docs.set('aiResearchRuns/r1', { id: 'r1', status: 'completed', createdAt: '2026-12-04T00:00:00.000Z' });
    let findCalls = 0;
    setAiBackend({
      find: async () => {
        findCalls++;
        throw new Error('AI data /find failed (500): proxy request failed, cannot connect to the specified address');
      },
      write: async () => {
        throw new Error('AI data /write failed (500): proxy request failed, cannot connect to the specified address');
      },
    });
    const service = new PlatformAiResearchService({ db } as never, { record: jest.fn() } as never);
    expect((await service.listRuns()).map((r) => r['id'])).toEqual(['r1']);
    expect((await service.listRuns()).map((r) => r['id'])).toEqual(['r1']);
    // Second call used the circuit-breaker directly without hitting the broken Mongo gateway again.
    expect(findCalls).toBe(1);
  });
});
