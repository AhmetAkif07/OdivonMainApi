/**
 * TenantLiveHub (Faz 3.1): one Durable Object per tenant (idFromName(tenantId)).
 *
 * 1. Live signals. Panels open one WebSocket (WebSocket Hibernation API: an idle socket costs no
 *    DO duration) and get `{ topic, data, at }` messages when something they show changed; they
 *    then refetch over REST, which keeps every permission check where it is. Signals carry ids and
 *    counts, never records. Fixed-interval polling becomes a slow fallback for when the socket is down.
 * 2. Agent presence. Turnstile and parking agents report a heartbeat every 15–60 s. It used to be
 *    a Firestore write each time; here it is kept in memory and written to the object's own storage
 *    only when something other than the time changed (version, error, reachability) or every
 *    PERSIST_EVERY_MS, so a restarted object still knows the last state.
 *
 * Internal endpoints (called by the Worker with the binding, never exposed directly):
 *   POST /presence  { entries: [{ key, fields, material? }] } -> { changed: string[] }
 *   GET  /presence  -> { entries: { [key]: fields } }
 *   POST /publish   { topics: string[], data? } -> { delivered }
 *   POST /ticket    { userId, topics } -> { ticket, expiresAt }
 *   GET  /socket?ticket=…  (WebSocket upgrade, routed here by the Worker)
 *
 * No Nest, no Firestore: this file is bundled into the Worker entry on its own (worker/index.mjs).
 */

export interface HubSocket {
  send(message: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment?(value: unknown): void;
  deserializeAttachment?(): unknown;
}

export interface HubStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
}

export interface HubState {
  storage: HubStorage;
  acceptWebSocket(socket: HubSocket, tags?: string[]): void;
  getWebSockets(tag?: string): HubSocket[];
  setWebSocketAutoResponse?(pair: unknown): void;
}

export type PresenceFields = Record<string, string | number | boolean | null>;

export interface PresenceEntry {
  /** e.g. `gym-agent:{id}`, `gym-gate:{id}`, `parking-agent:{id}`. */
  key: string;
  fields: PresenceFields;
  /** Fields whose change is worth persisting and signalling (not timestamps). */
  material?: string[];
}

export const TICKET_TTL_MS = 60_000;
export const PERSIST_EVERY_MS = 10 * 60_000;
/** Topics a socket may follow: known prefixes only, at most MAX_TOPICS (DO tag limit is 10). */
export const TOPIC_PATTERN =
  /^(gym\.(access|devices)|vet\.pages|diet\.messages(:[\w-]{1,128})?|parking\.ops|support\.chat(:[\w-]{1,128})?|support\.inbox|support\.visitor:[\w-]{1,128})$/;
const MAX_TOPICS = 8;
const PRESENCE_KEY = 'presence';

interface Ticket {
  userId: string;
  topics: string[];
  expiresAt: number;
}

export class TenantLiveHub {
  private presence: Record<string, PresenceFields> | null = null;
  private persistedAt = 0;
  private readonly tickets = new Map<string, Ticket>();

  constructor(
    private readonly state: HubState,
    _env?: unknown,
  ) {
    // Keep-alive pings are answered without waking a hibernating object.
    const Pair = (globalThis as { WebSocketRequestResponsePair?: new (request: string, response: string) => unknown })
      .WebSocketRequestResponsePair;
    if (Pair && state.setWebSocketAutoResponse) state.setWebSocketAutoResponse(new Pair('ping', 'pong'));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname.endsWith('/socket')) return this.connect(request, url);
      if (url.pathname === '/presence' && request.method === 'GET') return json({ entries: await this.loadPresence() });
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      if (url.pathname === '/presence' && request.method === 'POST') return json(await this.report(body['entries']));
      if (url.pathname === '/publish' && request.method === 'POST') return json(this.publish(body['topics'], body['data']));
      if (url.pathname === '/ticket' && request.method === 'POST') return json(this.issue(body['userId'], body['topics']));
      return json({ error: 'not_found' }, 404);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'error' }, 400);
    }
  }

  // ─── Presence ──────────────────────────────────────────────────────────────

  private async loadPresence(): Promise<Record<string, PresenceFields>> {
    if (!this.presence) {
      this.presence = (await this.state.storage.get<Record<string, PresenceFields>>(PRESENCE_KEY)) ?? {};
      this.persistedAt = Date.now();
    }
    return this.presence;
  }

  private async report(input: unknown): Promise<{ changed: string[] }> {
    if (!Array.isArray(input)) throw new Error('entries must be an array');
    const presence = await this.loadPresence();
    const changed: string[] = [];
    for (const entry of input as PresenceEntry[]) {
      if (!entry || typeof entry.key !== 'string' || typeof entry.fields !== 'object') continue;
      const before = presence[entry.key];
      const next = { ...(before ?? {}), ...entry.fields };
      const material = entry.material ?? [];
      if (!before || material.some((field) => (before[field] ?? null) !== (next[field] ?? null))) changed.push(entry.key);
      presence[entry.key] = next;
    }
    if (changed.length || Date.now() - this.persistedAt >= PERSIST_EVERY_MS) {
      await this.state.storage.put(PRESENCE_KEY, presence);
      this.persistedAt = Date.now();
    }
    // Device panels refetch when a device appears, fails or recovers; not for every heartbeat.
    const gym = changed.filter((key) => key.startsWith('gym-'));
    const parking = changed.filter((key) => key.startsWith('parking-'));
    if (gym.length) this.publish(['gym.devices'], { keys: gym });
    if (parking.length) this.publish(['parking.ops'], { keys: parking });
    return { changed };
  }

  // ─── Signals ───────────────────────────────────────────────────────────────

  private publish(topics: unknown, data: unknown): { delivered: number } {
    if (!Array.isArray(topics)) throw new Error('topics must be an array');
    const message = JSON.stringify({ topic: null as string | null, data: data ?? null, at: new Date().toISOString() });
    let delivered = 0;
    // Multiplexed panel sockets filter incoming messages by exact `message.topic === topic`, so a
    // socket following several published topics receives one signal per distinct matched topic.
    for (const topic of new Set(topics)) {
      if (typeof topic !== 'string' || !TOPIC_PATTERN.test(topic)) continue;
      const text = message.replace('"topic":null', `"topic":${JSON.stringify(topic)}`);
      const seen = new Set<HubSocket>();
      for (const socket of this.state.getWebSockets(topic)) {
        if (seen.has(socket)) continue;
        seen.add(socket);
        try {
          socket.send(text);
          delivered++;
        } catch {
          // Closed meanwhile; the runtime drops it.
        }
      }
    }
    return { delivered };
  }

  // ─── Tickets and sockets ───────────────────────────────────────────────────

  /** A single-use ticket for one socket; the API issues it after its usual auth and permission checks. */
  private issue(userId: unknown, topics: unknown): { ticket: string; expiresAt: string } {
    if (typeof userId !== 'string' || !userId) throw new Error('userId is required');
    const wanted = cleanTopics(topics);
    if (!wanted.length) throw new Error('no valid topics');
    const now = Date.now();
    for (const [id, ticket] of this.tickets) if (ticket.expiresAt <= now) this.tickets.delete(id);
    const id = randomId();
    const expiresAt = now + TICKET_TTL_MS;
    this.tickets.set(id, { userId, topics: wanted, expiresAt });
    return { ticket: id, expiresAt: new Date(expiresAt).toISOString() };
  }

  private connect(request: Request, url: URL): Response {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'upgrade_required' }, 426);
    // The Worker routes on the tenant part; the secret part is checked here.
    const raw = url.searchParams.get('ticket') ?? '';
    const id = raw.slice(raw.lastIndexOf('.') + 1);
    const ticket = this.tickets.get(id);
    this.tickets.delete(id);
    if (!ticket || ticket.expiresAt < Date.now()) return json({ error: 'invalid_ticket' }, 401);
    const Pair = (globalThis as unknown as { WebSocketPair: new () => Record<0 | 1, HubSocket> }).WebSocketPair;
    const pair = new Pair();
    const [client, server] = [pair[0], pair[1]];
    this.state.acceptWebSocket(server, ticket.topics);
    server.serializeAttachment?.({ userId: ticket.userId, topics: ticket.topics });
    server.send(JSON.stringify({ topic: 'hello', data: { topics: ticket.topics }, at: new Date().toISOString() }));
    return new Response(null, { status: 101, webSocket: client } as ResponseInit & { webSocket: unknown });
  }

  /** Hibernation API: clients only send keep-alives (answered by the auto-response). */
  webSocketMessage(socket: HubSocket, message: string | ArrayBuffer): void {
    if (message === 'ping') socket.send('pong');
  }

  webSocketClose(socket: HubSocket, code: number): void {
    try {
      socket.close(code === 1005 ? 1000 : code, 'closed');
    } catch {
      // Already closed.
    }
  }

  webSocketError(socket: HubSocket): void {
    try {
      socket.close(1011, 'error');
    } catch {
      // Already closed.
    }
  }
}

export function cleanTopics(topics: unknown): string[] {
  if (!Array.isArray(topics)) return [];
  return [...new Set(topics.filter((topic): topic is string => typeof topic === 'string' && TOPIC_PATTERN.test(topic)))].slice(
    0,
    MAX_TOPICS,
  );
}

function randomId(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
