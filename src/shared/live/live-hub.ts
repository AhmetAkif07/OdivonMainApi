import { runInBackground } from '../http/background';
import type { PresenceEntry, PresenceFields } from '../../live/tenant-live-hub';
import { cleanTopics } from '../../live/tenant-live-hub';

export type { PresenceEntry, PresenceFields } from '../../live/tenant-live-hub';

/**
 * Client for the TenantLiveHub Durable Object (Worker binding LIVE_HUB, see src/live). Without the
 * binding (Node server, tests, a Worker without Durable Objects) every call is a no-op and callers
 * keep their Firestore paths: publishing does nothing, presence reads return null.
 */
export interface LiveHubStub {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

export interface LiveHubNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): LiveHubStub;
}

let hub: LiveHubNamespace | null = null;

export function setLiveHub(namespace: LiveHubNamespace | null | undefined): void {
  hub = namespace ?? null;
}

export function liveHubAvailable(): boolean {
  return hub !== null;
}

async function call<T>(tenantId: string, path: string, body?: unknown): Promise<T> {
  if (!hub) throw new Error('live hub is not configured');
  const stub = hub.get(hub.idFromName(tenantId));
  const response = await stub.fetch(`https://live-hub${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`live hub ${path} failed with ${response.status}`);
  return (await response.json()) as T;
}

/**
 * Tells the panels following these topics that something changed (they refetch over REST). Never
 * awaited by callers and never fails them: a lost signal only means the slow fallback poll catches it.
 * `data` carries ids and counts only.
 */
export function publishLive(tenantId: string | null | undefined, topics: string[], data?: Record<string, unknown>): void {
  if (!hub || !tenantId) return;
  const valid = cleanTopics(topics);
  if (!valid.length) return;
  runInBackground(call(tenantId, '/publish', { topics: valid, data: data ?? null })).catch(() => undefined);
}

/** Records agent heartbeats in the hub. Returns the keys whose material fields changed, or null without a hub. */
export async function reportPresence(tenantId: string, entries: PresenceEntry[]): Promise<string[] | null> {
  if (!hub || !entries.length) return null;
  const result = await call<{ changed: string[] }>(tenantId, '/presence', { entries });
  return result.changed;
}

/** Live agent and gate state (keys like `gym-agent:{id}`); null without a hub or when it cannot be reached. */
export async function readPresence(tenantId: string): Promise<Record<string, PresenceFields> | null> {
  if (!hub) return null;
  try {
    return (await call<{ entries: Record<string, PresenceFields> }>(tenantId, '/presence')).entries;
  } catch {
    return null;
  }
}

/**
 * A stored record (Firestore agent or gate) with its live presence laid over it. Time fields keep the
 * later of the two (a record written before the hub existed may be newer than an old hub entry);
 * other fields come from the hub, which always has the latest heartbeat.
 */
export function withPresence<T extends Record<string, unknown>>(
  stored: T,
  live: PresenceFields | undefined,
  timeFields: readonly string[],
): T {
  if (!live) return stored;
  const merged: Record<string, unknown> = { ...stored };
  for (const [field, value] of Object.entries(live)) {
    if (!timeFields.includes(field)) {
      merged[field] = value;
      continue;
    }
    const before = typeof stored[field] === 'string' ? Date.parse(stored[field] as string) : NaN;
    const after = typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isNaN(after) && (Number.isNaN(before) || after > before)) merged[field] = value;
  }
  return merged as T;
}

/**
 * A single-use, 60-second ticket for opening `GET /api/v1/live/socket?ticket=…`. The tenant id is
 * the routing prefix (the Worker picks the tenant's hub with it); the random part is the secret.
 */
export async function issueLiveTicket(
  tenantId: string,
  userId: string,
  topics: string[],
): Promise<{ ticket: string; expiresAt: string; topics: string[] }> {
  const valid = cleanTopics(topics);
  const result = await call<{ ticket: string; expiresAt: string }>(tenantId, '/ticket', { userId, topics: valid });
  return { ticket: `${tenantId}.${result.ticket}`, expiresAt: result.expiresAt, topics: valid };
}
