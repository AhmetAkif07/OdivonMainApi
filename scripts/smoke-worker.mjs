import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Miniflare, Log, LogLevel, convertV4MiniflareOptions } from 'miniflare';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
let firestoreCalls = 0;
let batchGetCalls = 0;
let failFirestore = false;
const workerLogs = [];
const miniflareOptions = convertV4MiniflareOptions({
  modules: true,
  scriptPath: '.wrangler/smoke/index.js',
  compatibilityDate: '2026-09-21',
  compatibilityFlags: ['nodejs_compat'],
  durableObjects: {
    LIVE_HUB: { className: 'TenantLiveHub', useSQLite: true },
    AI_DATA: { className: 'AiDataGateway', useSQLite: true },
  },
  r2Buckets: { MEDIA: 'odivon-media' },
  log: new Log(LogLevel.ERROR),
  bindings: {
    NODE_ENV: 'production', PORT: '3000', FIRESTORE_PREFER_REST: 'true',
    FIREBASE_PROJECT_ID: 'odivon-main-api-a2095',
    FIREBASE_CLIENT_EMAIL: 'worker-test@odivon-main-api-a2095.iam.gserviceaccount.com',
    FIREBASE_PRIVATE_KEY: privateKey,
  },
  outboundService: async (request) => {
    const url = new URL(request.url);
    if (url.hostname === 'oauth2.googleapis.com' || url.pathname.endsWith('/token')) {
      return Response.json({ access_token: 'mock-access-token', expires_in: 3600, token_type: 'Bearer' });
    }
    assert.equal(url.hostname, 'firestore.googleapis.com');
    assert.equal(request.method, 'POST');
    assert.match(request.headers.get('authorization'), /^Bearer /);
    if (url.pathname.endsWith(':batchGet')) {
      batchGetCalls++;
      return Response.json([
        {
          missing: 'projects/odivon-main-api-a2095/databases/(default)/documents/gymAgentIndex/ag1',
          readTime: '2026-12-03T00:00:00Z',
        },
      ]);
    }
    assert.ok(url.pathname.endsWith('/documents:listCollectionIds'));
    firestoreCalls++;
    return Response.json(failFirestore
      ? { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Mock permission denied' } }
      : { collectionIds: ['users', 'tenants'] }, { status: failFirestore ? 403 : 200 });
  },
});
miniflareOptions.handleStructuredLogs = ({ message }) => {
  workerLogs.push(String(message));
};
const worker = new Miniflare(miniflareOptions);
try {
  // Liveness never touches Firestore (uptime monitors poll it).
  let response = await worker.dispatchFetch('https://example.com/health');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, 'ok');
  assert.equal(firestoreCalls, 0);
  // Fast 2xx responses must not emit pino-http request logs.
  assert.equal(workerLogs.some((line) => line.includes('"url":"/health"')), false);
  // Readiness reaches Firestore through the Worker: a failure is a 500 and is not cached…
  failFirestore = true;
  response = await worker.dispatchFetch('https://example.com/health/ready');
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error.code, 'INTERNAL_ERROR');
  assert.equal(workerLogs.some((line) => line.includes('"statusCode":500')), true);
  failFirestore = false;
  response = await worker.dispatchFetch('https://example.com/health/ready');
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, 'ok');
  // …and a success is reused for 60 s.
  response = await worker.dispatchFetch('https://example.com/health/ready');
  assert.equal(response.status, 200);
  assert.equal(firestoreCalls, 2);
  assert.equal(workerLogs.some((line) => line.includes('content-security-policy')), false);
  response = await worker.dispatchFetch('https://example.com/api/v1/identity/me');
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error.code, 'AUTH_REQUIRED');
  response = await worker.dispatchFetch('https://example.com/api/v1/identity/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(response.status, 400);
  for (const authorization of [undefined, 'Bearer firebase-id-token', 'Agent malformed', 'Agent ag1.secret_token_12345678']) {
    response = await worker.dispatchFetch('https://example.com/api/v1/gym/access/agents/work', {
      headers: authorization ? { authorization } : {},
    });
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error.code, 'GYM_AGENT_UNAUTHORIZED');
  }
  assert.equal(batchGetCalls, 1);
  // Streaming Firestore RPCs (`:batchGet` via readable-stream) must not emit `STREAM:` debug logs.
  assert.equal(workerLogs.some((line) => line.includes('STREAM:')), false);
  response = await worker.dispatchFetch('https://example.com/api/v1/gym/access/agents/enroll', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(response.status, 400);
  const openApi = JSON.parse(await readFile('.wrangler/assets/docs-json', 'utf8'));
  assert.ok(openApi.paths['/api/v1/identity/me']);
  assert.ok(openApi.paths['/api/v1/payments/checkout']);
  assert.ok(openApi.paths['/api/v1/payments/callback/iyzico/{id}']);
  assert.ok(openApi.paths['/api/v1/gym/access/agents/work']);
  assert.ok(openApi.paths['/api/v1/live/ticket']);

  // Faz 3.1 live channel: the Worker routes the socket to the tenant's Durable Object without Nest
  // or Firestore; a ticket is single use; a publish reaches the open socket.
  const callsBeforeLive = firestoreCalls + batchGetCalls;
  response = await worker.dispatchFetch('https://example.com/api/v1/live/socket?ticket=t1.x');
  assert.equal(response.status, 426);
  response = await worker.dispatchFetch('https://example.com/api/v1/live/socket?ticket=bad', { headers: { Upgrade: 'websocket' } });
  assert.equal(response.status, 401);
  const hubs = await worker.getDurableObjectNamespace('LIVE_HUB');
  const hub = hubs.get(hubs.idFromName('t1'));
  const issued = await (await hub.fetch('https://live-hub/ticket', {
    method: 'POST', body: JSON.stringify({ userId: 'u1', topics: ['gym.access'] }),
  })).json();
  const socketUrl = `https://example.com/api/v1/live/socket?ticket=t1.${issued.ticket}`;
  response = await worker.dispatchFetch(socketUrl, { headers: { Upgrade: 'websocket' } });
  assert.equal(response.status, 101);
  const socket = response.webSocket;
  const received = [];
  let wake;
  socket.addEventListener('message', (event) => {
    received.push(JSON.parse(event.data));
    wake?.();
  });
  socket.accept();
  const nextMessage = async (count) => {
    const deadline = Date.now() + 5_000;
    while (received.length < count && Date.now() < deadline) {
      await new Promise((resolve) => {
        wake = resolve;
        setTimeout(resolve, 100);
      });
    }
    assert.ok(received.length >= count, `expected ${count} live messages, got ${received.length}`);
  };
  await nextMessage(1);
  assert.equal(received[0].topic, 'hello');
  await hub.fetch('https://live-hub/publish', { method: 'POST', body: JSON.stringify({ topics: ['gym.access'], data: { count: 1 } }) });
  await nextMessage(2);
  assert.deepEqual([received[1].topic, received[1].data], ['gym.access', { count: 1 }]);
  response = await worker.dispatchFetch(socketUrl, { headers: { Upgrade: 'websocket' } });
  assert.equal(response.status, 401);
  // Presence survives in the hub's own storage.
  await hub.fetch('https://live-hub/presence', {
    method: 'POST', body: JSON.stringify({ entries: [{ key: 'gym-agent:a1', fields: { lastHeartbeatAt: 'T' }, material: [] }] }),
  });
  assert.deepEqual((await (await hub.fetch('https://live-hub/presence')).json()).entries, { 'gym-agent:a1': { lastHeartbeatAt: 'T' } });
  socket.close(1000, 'done');
  assert.equal(firestoreCalls + batchGetCalls, callsBeforeLive);
  console.log('Workers smoke checks passed: mocked Firestore success/error, quiet stream debuglog, auth, agent auth, validation, OpenAPI, live hub socket.');
} finally {
  await worker.dispose();
}
