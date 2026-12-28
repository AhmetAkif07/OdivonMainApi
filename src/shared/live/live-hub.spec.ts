import { ParkingAgentService } from '../../modules/parking/access/parking-agent.service';
import { FakeFirestore } from '../testing/fake-firestore';
import { FakeLiveHubNamespace } from '../testing/fake-live-hub';
import { TenantContext, TenantStore } from '../tenancy/tenant.context';
import { LiveController, allowedLiveTopics } from './live.controller';
import { issueLiveTicket, publishLive, readPresence, setLiveHub, withPresence } from './live-hub';

const staff = (modules: string[]): TenantStore =>
  ({ tenantId: 't1', userId: 'u1', role: 'user', modules, email: 'u@x', accountType: 'staff' }) as TenantStore;

async function settle() {
  await new Promise((resolve) => setImmediate(resolve));
}

describe('live hub client', () => {
  it('does nothing without the binding', async () => {
    expect(() => publishLive('t1', ['gym.access'])).not.toThrow();
    expect(await readPresence('t1')).toBeNull();
  });

  it('publishes only valid topics to the tenant hub and prefixes tickets with the tenant', async () => {
    const hub = new FakeLiveHubNamespace();
    setLiveHub(hub);
    const mine = hub.follow('t1', ['vet.pages']);
    const other = hub.follow('t2', ['vet.pages']);
    publishLive('t1', ['vet.pages', 'not.a.topic'], { pageId: 'p1' });
    publishLive(null, ['vet.pages']);
    await settle();
    expect(mine.messages()).toEqual([expect.objectContaining({ topic: 'vet.pages', data: { pageId: 'p1' } })]);
    expect(other.sent).toHaveLength(0);

    const ticket = await issueLiveTicket('t1', 'u1', ['vet.pages', 'gym.nope']);
    expect(ticket.ticket).toMatch(/^t1\.[0-9a-f]{48}$/);
    expect(ticket.topics).toEqual(['vet.pages']);
  });

  it('lays live presence over stored records, keeping the later time', () => {
    const stored = { id: 'a1', lastSeenAt: '2026-12-04T10:00:00.000Z', agentVersion: '1.0' };
    expect(withPresence(stored, undefined, ['lastSeenAt'])).toBe(stored);
    expect(withPresence(stored, { lastSeenAt: '2026-12-04T10:05:00.000Z', agentVersion: '1.1' }, ['lastSeenAt'])).toEqual({
      id: 'a1',
      lastSeenAt: '2026-12-04T10:05:00.000Z',
      agentVersion: '1.1',
    });
    expect(withPresence(stored, { lastSeenAt: '2026-12-04T09:00:00.000Z' }, ['lastSeenAt']).lastSeenAt).toBe(stored.lastSeenAt);
  });
});

describe('live ticket rules', () => {
  it('lets staff follow the topics of their modules only', () => {
    expect(allowedLiveTopics(staff(['gym']), ['gym.access', 'gym.devices', 'vet.pages', 'parking.ops'])).toEqual(['gym.access', 'gym.devices']);
    // An agent's own topic marks it online: never for staff.
    expect(allowedLiveTopics(staff(['gym']), ['gym.agent:a1'])).toEqual([]);
    expect(allowedLiveTopics(staff(['vet', 'diet']), ['vet.pages', 'diet.messages', 'diet.messages:c9'])).toEqual([
      'vet.pages',
      'diet.messages',
      'diet.messages:c9',
    ]);
  });

  it('lets a diet member follow only their own conversation and gym members nothing', () => {
    const member = { ...staff(['diet']), accountType: 'diet_member', dietClientId: 'c1' } as TenantStore;
    expect(allowedLiveTopics(member, ['diet.messages', 'diet.messages:c2', 'diet.messages:c1'])).toEqual(['diet.messages:c1']);
    expect(allowedLiveTopics({ ...staff(['gym']), accountType: 'gym_member' } as TenantStore, ['gym.access'])).toEqual([]);
  });

  it('answers 503 without the hub (clients keep polling) and 403 for topics outside the modules', async () => {
    const context = new TenantContext();
    const controller = new LiveController(context);
    await context.run(staff(['gym']), async () => {
      await expect(controller.ticket({ topics: ['gym.access'] })).rejects.toMatchObject({ status: 503 });
      setLiveHub(new FakeLiveHubNamespace());
      await expect(controller.ticket({ topics: ['vet.pages'] })).rejects.toMatchObject({ status: 403 });
      const issued = await controller.ticket({ topics: ['gym.access'] });
      expect(issued.path).toMatch(/^\/api\/v1\/live\/socket\?ticket=t1\.[0-9a-f]{48}$/);
    });
  });
});

describe('parking agent presence', () => {
  it('keeps the ~15 s heartbeat in the hub and shows it in the agent list', async () => {
    const db = new FakeFirestore();
    const stored = { id: 'pa1', name: 'Kapı PC', lastSeenAt: '2026-12-01T09:00:00.000Z', tokenHash: 'secret', agentVersion: '1.0.0' };
    db.docs.set('tenants/t1/parkingDeviceAgents/pa1', { ...stored });
    const hub = new FakeLiveHubNamespace();
    setLiveHub(hub);
    const operators = hub.follow('t1', ['parking.ops']);
    const context = new TenantContext();
    const service = new ParkingAgentService({ db } as never, context, {} as never);
    const agent = { tenantId: 't1', agentId: 'pa1', laneIds: [] } as never;

    await service.heartbeat(agent, { agentVersion: '1.0.0', queueDepth: 0 } as never);
    await service.heartbeat(agent, { agentVersion: '1.0.0', queueDepth: 1 } as never);
    expect(db.docs.get('tenants/t1/parkingDeviceAgents/pa1')).toEqual(stored);
    expect(operators.sent).toHaveLength(1); // first sighting only

    const listed = await context.run(staff(['parking']), () => service.list());
    expect(listed[0]).toMatchObject({ id: 'pa1', queueDepth: 1, tokenHash: undefined });
    expect(Date.parse(String((listed[0] as Record<string, unknown>)['lastSeenAt']))).toBeGreaterThan(Date.parse(stored.lastSeenAt));
  });
});
