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
  return { state, call, follow };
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
