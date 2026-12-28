import { FakeHubSocket, MemoryHubState } from '../shared/testing/fake-live-hub';
import { PERSIST_EVERY_MS, TenantLiveHub, cleanTopics } from './tenant-live-hub';

function hub() {
  const state = new MemoryHubState();
  const instance = new TenantLiveHub(state);
  const call = async (path: string, body?: unknown, init: RequestInit = {}) => {
    const response = await instance.fetch(
      new Request(`https://live-hub${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        body: body === undefined ? undefined : JSON.stringify(body),
        ...init,
      }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const follow = (topics: string[]) => {
    const socket = new FakeHubSocket();
    state.acceptWebSocket(socket, topics);
    return socket;
  };
  return { state, instance, call, follow };
}

const agent = (fields: Record<string, unknown>) => ({
  entries: [{ key: 'gym-agent:a1', fields, material: ['agentVersion'] }],
});

afterEach(() => jest.useRealTimers());

describe('TenantLiveHub', () => {
  it('keeps heartbeats in memory and stores / signals only material changes', async () => {
    const { state, call, follow } = hub();
    const gymPanel = follow(['gym.devices']);
    const parkingPanel = follow(['parking.ops']);

    expect((await call('/presence', agent({ lastHeartbeatAt: 'T1', agentVersion: '2.4.0' }))).body).toEqual({ changed: ['gym-agent:a1'] });
    expect(state.puts).toBe(1);
    expect(gymPanel.messages()).toEqual([expect.objectContaining({ topic: 'gym.devices', data: { keys: ['gym-agent:a1'] } })]);

    // A heartbeat that only moves the time: no storage write, no signal.
    expect((await call('/presence', agent({ lastHeartbeatAt: 'T2', agentVersion: '2.4.0' }))).body).toEqual({ changed: [] });
    expect(state.puts).toBe(1);
    expect(gymPanel.sent).toHaveLength(1);
    expect((await call('/presence')).body).toEqual({ entries: { 'gym-agent:a1': { lastHeartbeatAt: 'T2', agentVersion: '2.4.0' } } });

    // A new version is material.
    expect((await call('/presence', agent({ lastHeartbeatAt: 'T3', agentVersion: '2.5.0' }))).body).toEqual({ changed: ['gym-agent:a1'] });
    expect(state.puts).toBe(2);
    expect(gymPanel.sent).toHaveLength(2);
    expect(parkingPanel.sent).toHaveLength(0);
  });

  it('snapshots presence every PERSIST_EVERY_MS and restores it after a restart', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-04T10:00:00Z') });
    const first = hub();
    await first.call('/presence', agent({ lastHeartbeatAt: 'T1' }));
    await first.call('/presence', agent({ lastHeartbeatAt: 'T2' }));
    expect(first.state.puts).toBe(1);
    jest.setSystemTime(Date.now() + PERSIST_EVERY_MS);
    await first.call('/presence', agent({ lastHeartbeatAt: 'T3' }));
    expect(first.state.puts).toBe(2);

    const restarted = new TenantLiveHub(first.state);
    const response = await restarted.fetch(new Request('https://live-hub/presence'));
    expect(await response.json()).toEqual({ entries: { 'gym-agent:a1': { lastHeartbeatAt: 'T3' } } });
  });

  it('publishes each distinct known topic once to every subscribed socket', async () => {
    const { call, follow } = hub();
    const both = follow(['diet.messages', 'diet.messages:c1']);
    const member = follow(['diet.messages:c1']);
    const other = follow(['diet.messages:c2']);
    const result = await call('/publish', {
      topics: ['diet.messages', 'diet.messages:c1', 'diet.messages:c1', 'unknown.topic'],
      data: { clientId: 'c1' },
    });
    expect(result.body).toEqual({ delivered: 3 });
    expect(both.messages()).toEqual([
      expect.objectContaining({ topic: 'diet.messages', data: { clientId: 'c1' } }),
      expect.objectContaining({ topic: 'diet.messages:c1', data: { clientId: 'c1' } }),
    ]);
    expect(member.messages()).toEqual([expect.objectContaining({ topic: 'diet.messages:c1' })]);
    expect(other.sent).toHaveLength(0);
  });

  it('issues single-use tickets for valid topics and refuses bad sockets', async () => {
    const { call } = hub();
    expect((await call('/ticket', { userId: 'u1', topics: ['nope'] })).status).toBe(400);
    const issued = await call('/ticket', { userId: 'u1', topics: ['gym.access', 'gym.access', 'bad'] });
    expect(issued.status).toBe(200);
    expect(issued.body['ticket']).toMatch(/^[0-9a-f]{48}$/);

    expect((await call(`/socket?ticket=t1.${String(issued.body['ticket'])}`)).status).toBe(426);
    const upgrade = { headers: { Upgrade: 'websocket' } };
    expect((await call('/socket?ticket=t1.wrong', undefined, upgrade)).status).toBe(401);
  });

  it('only accepts known topic names', () => {
    expect(cleanTopics(['gym.access', 'vet.pages', 'diet.messages:abc_1', 'parking.ops', 'gym.secret', 'diet.messages:a/b', 7])).toEqual([
      'gym.access',
      'vet.pages',
      'diet.messages:abc_1',
      'parking.ops',
    ]);
  });
});

describe('turnstile agent sockets', () => {
  const at = (iso: string) => jest.setSystemTime(new Date(iso));
  const globals = globalThis as unknown as Record<string, unknown>;
  const RealResponse = Response;

  /** Opens a real hub socket the way the Worker does (Node has no WebSocketPair and no 101 Response). */
  async function open(instance: TenantLiveHub, call: ReturnType<typeof hub>['call'], agentId = 'a1') {
    const issued = await call('/ticket', { userId: `agent:${agentId}`, topics: [`gym.agent:${agentId}`] });
    const server = new FakeHubSocket();
    globals['WebSocketPair'] = class {
      0 = new FakeHubSocket();
      1 = server;
    };
    globals['Response'] = class {
      static json = RealResponse.json;
      constructor(body: unknown, init?: { status?: number }) {
        return init?.status === 101 ? ({ status: 101 } as never) : (new RealResponse(body as string, init) as never);
      }
    };
    try {
      const response = await instance.fetch(
        new Request(`https://live-hub/socket?ticket=t1.${String(issued.body['ticket'])}`, { headers: { Upgrade: 'websocket' } }),
      );
      expect(response.status).toBe(101);
    } finally {
      globals['Response'] = RealResponse;
      delete globals['WebSocketPair'];
    }
    return server;
  }

  const heartbeat = (time: string, reachable = true) => ({
    entries: [
      { key: 'gym-agent:a1', fields: { lastHeartbeatAt: time } },
      { key: 'gym-gate:g1', fields: { lastSeenAt: time, reachable, reportedBy: 'a1' }, material: ['reachable'] },
    ],
  });
  const entries = async (call: ReturnType<typeof hub>['call']) =>
    (await call('/presence')).body['entries'] as Record<string, Record<string, unknown>>;

  beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] }));

  it('counts pings as signs of life for the agent and the gates it reaches', async () => {
    at('2026-12-27T10:00:00.000Z');
    const { state, instance, call } = hub();
    const socket = await open(instance, call);
    await call('/presence', heartbeat('2026-12-27T10:00:01.000Z'));
    socket.pongAt = new Date('2026-12-27T10:08:00.000Z');
    expect(await entries(call)).toMatchObject({
      'gym-agent:a1': { lastHeartbeatAt: '2026-12-27T10:08:00.000Z' },
      'gym-gate:g1': { lastSeenAt: '2026-12-27T10:08:00.000Z' },
    });
    // An unreachable device keeps its real last-seen time.
    await call('/presence', { entries: [{ key: 'gym-gate:g1', fields: { reachable: false }, material: ['reachable'] }] });
    expect((await entries(call))['gym-gate:g1']['lastSeenAt']).toBe('2026-12-27T10:00:01.000Z');
    expect(state.getWebSockets('gym.agent:a1')).toHaveLength(1);
  });

  it('signals the panel when the agent connects and when its last socket closes', async () => {
    at('2026-12-27T10:00:00.000Z');
    const { state, instance, call, follow } = hub();
    const panel = follow(['gym.devices']);
    const first = await open(instance, call);
    expect(panel.sent).toHaveLength(1);

    at('2026-12-27T10:01:00.000Z');
    const second = await open(instance, call);
    state.drop(first);
    await instance.webSocketClose(first, 1006);
    expect((await entries(call))['gym-agent:a1']['offlineSince']).toBeUndefined(); // already back on a new socket

    at('2026-12-27T10:02:00.000Z');
    const before = panel.sent.length;
    state.drop(second);
    await instance.webSocketClose(second, 1006);
    expect((await entries(call))['gym-agent:a1']['offlineSince']).toBe('2026-12-27T10:02:00.000Z');
    expect(panel.sent).toHaveLength(before + 1);
  });

  it('still knows the latest heartbeat after hibernating between heartbeats', async () => {
    at('2026-12-27T10:00:00.000Z');
    const { state, call } = hub();
    await call('/presence', heartbeat('2026-12-27T10:00:00.000Z'));
    for (const time of ['2026-12-27T10:01:00.000Z', '2026-12-27T10:02:00.000Z', '2026-12-27T10:03:00.000Z']) {
      at(time);
      const awake = new TenantLiveHub(state); // memory is gone, storage is not
      await awake.fetch(new Request('https://live-hub/presence', { method: 'POST', body: JSON.stringify(heartbeat(time)) }));
    }
    const response = await new TenantLiveHub(state).fetch(new Request('https://live-hub/presence'));
    expect(await response.json()).toMatchObject({ entries: { 'gym-agent:a1': { lastHeartbeatAt: '2026-12-27T10:03:00.000Z' } } });
  });
});
