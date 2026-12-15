import './quiet-debuglog.mjs';
import { httpServerHandler } from 'cloudflare:node';
import { env, waitUntil } from 'cloudflare:workers';
import './firestore-startup.mjs';
// The tenant live hub (Faz 3.1) is a small class with no Nest or Firestore code, so it is part of the
// Worker entry itself; Cloudflare needs Durable Object classes as named exports of the main module.
import liveHubModule from '../dist/live/tenant-live-hub.js';

import aiGatewayModule from '../dist/live/ai-data-gateway.js';

export const TenantLiveHub = liveHubModule.TenantLiveHub;
// Faz 3.2: the only MongoDB Atlas connection, kept open between requests (src/live/ai-data-gateway.ts).
export const AiDataGateway = aiGatewayModule.AiDataGateway;

const configured = Boolean(env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY);
// Defer loading the Nest bundle until the first request/cron so isolate startup stays well below
// Cloudflare's startup CPU limit (error 10021) even as modules grow.
let bootstrapPromise = null;
function loadBootstrap() {
  if (!configured) return Promise.resolve(null);
  bootstrapPromise ??= import('../dist/bootstrap.js')
    .then((m) => m.default)
    .catch((error) => {
      bootstrapPromise = null;
      throw error;
    });
  return bootstrapPromise;
}
/** Must match the hourly entry in wrangler.jsonc `triggers.crons`. */
const HAIR_HOURLY_CRON = '15 * * * *';
/** Panels open their live socket here with a ticket from POST /api/v1/live/ticket. */
const LIVE_SOCKET_PATH = '/api/v1/live/socket';
const TENANT_ID = /^[A-Za-z0-9_-]{1,128}$/;

// Socket upgrades go straight to the tenant's hub: no Nest start, no Firestore. The ticket is
// `{tenantId}.{secret}`; the hub checks and spends the secret, the prefix only picks the hub.
function connectLive(request, env, url) {
  if (!env.LIVE_HUB) return Response.json({ error: 'live_unavailable' }, { status: 503 });
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return Response.json({ error: 'upgrade_required' }, { status: 426 });
  }
  const ticket = url.searchParams.get('ticket') ?? '';
  const tenantId = ticket.slice(0, Math.max(ticket.lastIndexOf('.'), 0));
  if (!TENANT_ID.test(tenantId)) return Response.json({ error: 'invalid_ticket' }, { status: 401 });
  return env.LIVE_HUB.get(env.LIVE_HUB.idFromName(tenantId)).fetch(request);
}

// Nest starts on the first request or cron of an isolate, not during isolate startup. Startup is
// capped at 1 s of CPU on every plan (deploy error 10021) and grows with each route; a request
// has 30 s on the Paid plan. Concurrent first requests share one start; a failed start is retried.
let ready = null;
function start() {
  ready ??= loadBootstrap()
    .then((bootstrapModule) =>
      bootstrapModule
        .bootstrap({
          swaggerUi: false,
          startupLogs: false,
          waitUntil,
          opsDb: env.OPS_DB ?? null,
          media: env.MEDIA ?? null,
          liveHub: env.LIVE_HUB ?? null,
          // Without the MONGODB_URI secret the AI / sales collections stay in Firestore.
          aiData: env.AI_DATA && env.MONGODB_URI ? new aiGatewayModule.GatewayBackend(env.AI_DATA) : null,
        })
        .then(() => ({ bootstrapModule, handler: httpServerHandler({ port: 3000 }) })),
    )
    .catch((error) => {
      ready = null;
      throw error;
    });
  return ready;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === LIVE_SOCKET_PATH) return connectLive(request, env, url);
    if (!configured) {
      return Response.json(
        { success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'Service configuration is incomplete' } },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    const { bootstrapModule, handler } = await start();
    // Trafik Analizi: one Analytics Engine data point per request (binding TRAFFIC, fire-and-forget),
    // with the Firestore reads/writes the request made (counted inside withFirestoreUsage).
    const startedAt = Date.now();
    const usage = bootstrapModule.newFirestoreUsage();
    let response;
    try {
      response = await bootstrapModule.withFirestoreUsage(usage, () => handler.fetch(request, env, ctx));
    } catch (error) {
      bootstrapModule.recordTrafficFailure(env.TRAFFIC, request, startedAt, { usage });
      throw error;
    }
    return bootstrapModule.recordTraffic(env.TRAFFIC, request, response, startedAt, {
      usage,
      exposeUsage: env.FIRESTORE_USAGE_HEADER === 'true',
    });
  },

  // Crons (wrangler.jsonc triggers): the hourly one runs hair reminders / package expiry; the daily
  // one runs membership, overdue-installment and absence reminders.
  async scheduled(controller, env, ctx) {
    if (!configured) return;
    const hourly = controller.cron === HAIR_HOURLY_CRON;
    const startedAt = Date.now();
    ctx.waitUntil(
      start().then(({ bootstrapModule }) => {
        const usage = bootstrapModule.newFirestoreUsage();
        const record = (ok) =>
          bootstrapModule.recordCronRun(env.TRAFFIC, hourly ? 'hourly' : 'daily', ok, startedAt, { usage });
        return bootstrapModule
          .withFirestoreUsage(usage, () => (hourly ? bootstrapModule.runHairJobs() : bootstrapModule.runScheduledJobs()))
          .then(
            () => record(true),
            (error) => {
              record(false);
              throw error;
            },
          );
      }),
    );
  },
};
