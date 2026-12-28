import { HubSocket, HubState, TenantLiveHub } from '../../live/tenant-live-hub';
import { LiveHubNamespace, LiveHubStub } from '../live/live-hub';

/** A socket that records what the hub sends it. */
export class FakeHubSocket implements HubSocket {
  readonly sent: string[] = [];
  closedWith: number | null = null;
  /** When the runtime last answered this socket's ping. */
  pongAt: Date | null = null;
  private attachment: unknown = null;
  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment(): unknown {
    return this.attachment;
  }
  send(message: string): void {
    this.sent.push(message);
  }
  close(code?: number): void {
    this.closedWith = code ?? 1000;
  }
  messages(): Array<{ topic: string; data: Record<string, unknown> | null }> {
    return this.sent.map((text) => JSON.parse(text) as { topic: string; data: Record<string, unknown> | null });
  }
}

/** Durable Object state in memory: storage values are copied like the real structured clone. */
export class MemoryHubState implements HubState {
  readonly data = new Map<string, unknown>();
  puts = 0;
  private sockets: Array<{ socket: HubSocket; tags: string[] }> = [];
  readonly storage = {
    get: async <T>(key: string): Promise<T | undefined> => structuredClone(this.data.get(key)) as T | undefined,
    put: async (key: string, value: unknown): Promise<void> => {
      this.puts++;
      this.data.set(key, structuredClone(value));
    },
  };
  acceptWebSocket(socket: HubSocket, tags: string[] = []): void {
    this.sockets.push({ socket, tags });
  }
  /** The peer is gone: the runtime no longer lists the socket. */
  drop(socket: HubSocket): void {
    this.sockets = this.sockets.filter((entry) => entry.socket !== socket);
  }
  getWebSocketAutoResponseTimestamp(socket: HubSocket): Date | null {
    return (socket as FakeHubSocket).pongAt;
  }
  getWebSockets(tag?: string): HubSocket[] {
    return this.sockets.filter((entry) => tag === undefined || entry.tags.includes(tag)).map((entry) => entry.socket);
  }
}

/** The LIVE_HUB namespace for tests: one real TenantLiveHub per tenant, called in-process. */
export class FakeLiveHubNamespace implements LiveHubNamespace {
  readonly hubs = new Map<string, { hub: TenantLiveHub; state: MemoryHubState }>();
  calls = 0;

  idFromName(name: string): unknown {
    return name;
  }

  get(id: unknown): LiveHubStub {
    const entry = this.entry(String(id));
    return {
      fetch: async (input: string, init?: RequestInit) => {
        this.calls++;
        return entry.hub.fetch(new Request(input, init));
      },
    };
  }

  /** Opens a socket on the tenant's hub that follows the given topics. */
  follow(tenantId: string, topics: string[]): FakeHubSocket {
    const socket = new FakeHubSocket();
    this.entry(tenantId).state.acceptWebSocket(socket, topics);
    return socket;
  }

  entry(tenantId: string): { hub: TenantLiveHub; state: MemoryHubState } {
    let entry = this.hubs.get(tenantId);
    if (!entry) {
      const state = new MemoryHubState();
      entry = { hub: new TenantLiveHub(state), state };
      this.hubs.set(tenantId, entry);
    }
    return entry;
  }
}
