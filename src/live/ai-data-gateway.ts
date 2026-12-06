import type { AiBackend, AiFindQuery, AiWriteOp, Doc } from '../shared/ai-data/ai-backend';
import { DirectMongoBackend } from '../shared/ai-data/mongo-backend';

/**
 * AiDataGateway (Faz 3.2): the one place on Cloudflare that talks to MongoDB Atlas. A plain Worker
 * cannot keep a socket between requests, so each request would pay a new TCP + TLS + SCRAM
 * handshake (~300 ms). A single Durable Object instance (idFromName('odivon-ai')) keeps the driver
 * connected while it is in use; the API reaches it through the AI_DATA binding (GatewayBackend).
 *
 * Internal endpoints (binding only, never routed from the Internet):
 *   POST /find  { collection, query }  -> { docs }
 *   POST /write { collection, ops }    -> { matched }
 *
 * Secrets: MONGODB_URI (and optional MONGODB_DB) as Worker secrets / vars.
 */
export class AiDataGateway {
  private readonly backend: DirectMongoBackend | null;

  constructor(_state: unknown, env: { MONGODB_URI?: string; MONGODB_DB?: string } = {}) {
    this.backend = env.MONGODB_URI ? new DirectMongoBackend(env.MONGODB_URI, env.MONGODB_DB || undefined) : null;
  }

  async fetch(request: Request): Promise<Response> {
    if (!this.backend) return json({ error: 'MONGODB_URI is not configured' }, 503);
    if (request.method !== 'POST') return json({ error: 'not_found' }, 404);
    const path = new URL(request.url).pathname;
    try {
      const body = (await request.json()) as { collection: string; query?: AiFindQuery; ops?: AiWriteOp[] };
      if (path === '/find') return json({ docs: await this.backend.find(body.collection, body.query ?? { filter: {} }) });
      if (path === '/write') return json(await this.backend.write(body.collection, body.ops ?? []));
      return json({ error: 'not_found' }, 404);
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : 'error' }, 500);
    }
  }
}

interface GatewayNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(input: string, init?: RequestInit): Promise<Response> };
}

/** The API's side of the gateway: AiBackend calls as requests to the Durable Object. */
export class GatewayBackend implements AiBackend {
  constructor(private readonly namespace: GatewayNamespace) {}

  private async call<T>(path: string, body: unknown): Promise<T> {
    const stub = this.namespace.get(this.namespace.idFromName('odivon-ai'));
    const response = await stub.fetch(`https://ai-data${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = (await response.json()) as T & { error?: string };
    if (!response.ok) throw new Error(`AI data ${path} failed (${response.status}): ${result.error ?? 'unknown'}`);
    return result;
  }

  async find(collection: string, query: AiFindQuery): Promise<Doc[]> {
    return (await this.call<{ docs: Doc[] }>('/find', { collection, query })).docs;
  }

  write(collection: string, ops: AiWriteOp[]): Promise<{ matched: number }> {
    return this.call<{ matched: number }>('/write', { collection, ops });
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
