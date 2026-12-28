import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { runInBackground } from '../../../shared/http/background';
import { TtlCache } from '../../../shared/cache/ttl-cache';
import { onDocumentsWritten } from '../../../shared/firestore/firestore-usage';
import {
  issueLiveTicket,
  liveHubAvailable,
  PresenceEntry,
  publishLive,
  readPresence,
  reportPresence,
  withPresence,
} from '../../../shared/live/live-hub';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { AccessSignal } from '../signals/presence.rules';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { trackStats } from '../stats/gym-stats.writer';
import { GymPresenceService } from '../signals/presence.service';
import { GymMember } from '../members/member.entity';
import {
  gateCapabilities,
  generateAgentToken,
  HEARTBEAT_REFRESH_MS,
  generatePairingCode,
  isAgentOnline,
  isGateOnline,
  LEASE_MS,
  normalizePairingCode,
  PAIRING_CODE_TTL_MS,
  PROTOCOL_TABLE,
  resolveProtocol,
  sha256Hex,
  SYNC_KIND,
} from './access-rules';
import {
  AgentAckDto,
  AgentEventDto,
  AgentEventsBatchDto,
  AgentHeartbeatDto,
  CreatePairingCodeDto,
  EnrollAgentDto,
} from './access.dto';
import { AccessDoc, AccessRepository, withId } from './access.repository';
import { AccessLog, AccessLogStore } from './access-log.store';
import { SyncQueueStore } from './sync-queue.store';
import { forgetAgent } from './agent-auth.guard';
import { AgentPrincipal } from './agent-principal';

export const DEFAULT_WORK_LIMIT = 50;
/** Idle agents ask for work this often; they ask again at once while a full page keeps coming. */
export const POLL_AFTER_MS = 30_000;
const EVENT_WRITE_CHUNK = 50;
const MAX_RAW_BYTES = 4096;

type Rejection = { eventId: string; reason: string };

/**
 * An agent's gates, per isolate, for the polled work and event endpoints: every 30 s poll used to
 * read each gate document again although gate settings rarely change. A gate edited through this
 * API drops the tenant's entries in this isolate at once; other isolates see it within the TTL.
 * The heartbeat fallback reads fresh gates, since it compares stored times before writing.
 */
export const AGENT_GATES_CACHE_MS = 60_000;
const agentGatesCache = new TtlCache<AccessDoc[]>(AGENT_GATES_CACHE_MS, 1000);

const gatesCacheKey = (agent: AgentPrincipal) => `${agent.tenantId}|${agent.agentId}|${agent.gateIds.join(',')}`;

const agentTopic = (agentId: string) => `gym.agent:${agentId}`;

/**
 * Tells connected agents to ask for work now: `work` when members or gate settings changed,
 * `revoked` when they lost gates or access. A lost signal is caught by the agent's slow poll.
 */
export function signalAgents(tenantId: string, agentIds: Iterable<unknown>, kind: 'work' | 'revoked'): void {
  const ids = [...new Set([...agentIds].filter((id): id is string => typeof id === 'string' && id !== ''))];
  // The hub client takes at most 8 topics per call.
  for (let start = 0; start < ids.length; start += 8) publishLive(tenantId, ids.slice(start, start + 8).map(agentTopic), { kind });
}

export function clearAgentGatesCache(): void {
  agentGatesCache.clear();
}

onDocumentsWritten((paths) => {
  for (const path of paths) {
    const [root, tenantId, sub] = path.split('/');
    if (root === 'tenants' && (sub === TENANT_COLLECTION.gymTurnstileGates || sub === TENANT_COLLECTION.gymAccessAgents)) {
      agentGatesCache.deleteWhere((key) => key.startsWith(`${tenantId}|`));
    }
  }
});

@Injectable()
export class AccessAgentsService {
  private readonly logStore: AccessLogStore;
  private readonly queue: SyncQueueStore;

  constructor(
    private readonly repo: AccessRepository,
    private readonly tenantContext: TenantContext,
    private readonly presence: GymPresenceService,
  ) {
    this.logStore = new AccessLogStore(repo);
    this.queue = new SyncQueueStore(repo);
  }

  // ─── Admin (Firebase user, tenant from TenantGuard) ─────────────────────────

  async createPairingCode(dto: CreatePairingCodeDto, now = new Date()) {
    const tenantId = this.tenantContext.getTenantId();
    const gateIds = [...new Set(dto.gateIds)];
    const gates = new Set((await this.repo.listGates(tenantId)).map((gate) => gate.id));
    if (gateIds.some((gateId) => !gates.has(gateId))) {
      throw new AppException(ErrorCode.GYM_GATE_NOT_FOUND, 'Gate not found');
    }
    const expiresAt = new Date(now.getTime() + PAIRING_CODE_TTL_MS).toISOString();
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generatePairingCode();
      try {
        await this.repo.pairingCodeRef(sha256Hex(code)).create({
          tenantId,
          gateIds,
          createdBy: this.tenantContext.getUserId(),
          createdAt: now.toISOString(),
          expiresAt,
          usedAt: null,
          agentId: null,
        });
        return { code, expiresAt };
      } catch (error) {
        if (!isAlreadyExists(error)) throw error;
      }
    }
    throw new Error('Could not allocate a pairing code');
  }

  async listAgents(now = Date.now()) {
    const tenantId = this.tenantContext.getTenantId();
    const [stored, presence] = await Promise.all([this.repo.listAgents(tenantId), readPresence(tenantId)]);
    return stored
      .map((agent) => withPresence(agent, presence?.[`gym-agent:${agent.id}`], AGENT_TIME_FIELDS))
      .map((agent) => ({
        id: agent.id,
        name: agent['name'] ?? '',
        hostname: agent['hostname'] ?? null,
        agentVersion: agent['agentVersion'] ?? null,
        gateIds: agent['gateIds'] ?? [],
        lastHeartbeatAt: agent['lastHeartbeatAt'] ?? null,
        online: isAgentOnline(agent, now),
        revokedAt: agent['revokedAt'] ?? null,
        createdAt: agent['createdAt'] ?? null,
      }))
      .sort((left, right) => String(right.createdAt ?? '').localeCompare(String(left.createdAt ?? '')));
  }

  /** The gate's agent reads its device list again at once. */
  signalGateChanged(gate: Record<string, unknown>): void {
    signalAgents(this.tenantContext.getTenantId(), [gate['agentId']], 'work');
  }

  async revokeAgent(agentId: string, now = new Date()) {
    const tenantId = this.tenantContext.getTenantId();
    const agentRef = this.repo.agents(tenantId).doc(agentId);
    const nowIso = now.toISOString();
    await this.repo.runTransaction(async (tx) => {
      const snapshot = await tx.get(agentRef);
      if (!snapshot.exists) {
        throw new AppException(ErrorCode.GYM_AGENT_NOT_FOUND, 'Agent not found');
      }
      const gates = await tx.get(this.repo.gates(tenantId).where('agentId', '==', agentId));
      const indexRef = this.repo.agentIndexRef(agentId);
      const index = await tx.get(indexRef);
      tx.update(agentRef, { revokedAt: snapshot.data()?.['revokedAt'] ?? nowIso, updatedAt: nowIso });
      if (index.exists && index.data()?.['tenantId'] === tenantId) {
        tx.update(indexRef, { revokedAt: index.data()?.['revokedAt'] ?? nowIso });
      }
      gates.docs.forEach((gate) => tx.update(gate.ref, { agentId: null, updatedAt: nowIso }));
    });
    forgetAgent(agentId);
    signalAgents(tenantId, [agentId], 'revoked');
    return { id: agentId, revokedAt: nowIso };
  }

  /**
   * Gate list with server-derived protocol fields and the read-time `online` flag. Reads only the
   * agents the gates point at: the agent collection keeps every revoked and re-paired agent, and
   * the panel loads this list often, so reading all of it each time was the bulk of its reads.
   */
  async decorateGates<T extends AccessDoc>(gates: T[], now = Date.now()) {
    const tenantId = this.tenantContext.getTenantId();
    const agentIds = gates.map((gate) => String(gate['agentId'] ?? '')).filter(Boolean);
    const [stored, presence] = await Promise.all([this.repo.getAgents(tenantId, agentIds), readPresence(tenantId)]);
    const agents = new Map(
      stored.map((agent) => [agent.id, withPresence(agent, presence?.[`gym-agent:${agent.id}`], AGENT_TIME_FIELDS)]),
    );
    return gates.map((gate) =>
      decorateGate(
        withPresence(gate, presence?.[`gym-gate:${gate.id}`], GATE_TIME_FIELDS),
        agents.get(String(gate['agentId'] ?? '')),
        now,
      ),
    );
  }

  // ─── Enrollment (no identity; the pairing code decides the tenant) ──────────

  async enroll(dto: EnrollAgentDto, now = new Date()) {
    const codeRef = this.repo.pairingCodeRef(sha256Hex(normalizePairingCode(dto.code)));
    const token = generateAgentToken();
    const tokenHash = sha256Hex(token);
    const nowIso = now.toISOString();

    let evictedAgentIds: string[] = [];
    const enrolled = await this.repo.runTransaction(async (tx) => {
      const codeSnapshot = await tx.get(codeRef);
      const code = codeSnapshot.exists ? (codeSnapshot.data() as Record<string, unknown>) : null;
      if (
        !code ||
        code['usedAt'] ||
        typeof code['tenantId'] !== 'string' ||
        !(new Date(String(code['expiresAt'])).getTime() > now.getTime())
      ) {
        throw new AppException(ErrorCode.GYM_AGENT_PAIRING_INVALID, 'Pairing code is invalid or expired');
      }
      const tenantId = code['tenantId'] as string;
      const requested = Array.isArray(code['gateIds']) ? (code['gateIds'] as unknown[]).map(String) : [];
      const gateRefs = requested.map((gateId) => this.repo.gates(tenantId).doc(gateId));
      const gateSnapshots = gateRefs.length ? await tx.getAll(...gateRefs) : [];
      const live = gateSnapshots.filter((snapshot) => snapshot.exists && !snapshot.data()?.['deletedAt']);
      const gateIds = live.map((snapshot) => snapshot.id);

      const agentRef = this.repo.agents(tenantId).doc();
      const agentId = agentRef.id;
      // A gate belongs to one agent: pairing moves it away from its previous agent.
      const previousIds = [
        ...new Set(live.map((snapshot) => snapshot.data()?.['agentId']).filter((id): id is string => typeof id === 'string' && !!id)),
      ];
      evictedAgentIds = previousIds;
      const previousRefs = previousIds.map((id) => this.repo.agents(tenantId).doc(id));
      const previous = previousRefs.length ? await tx.getAll(...previousRefs) : [];

      tx.update(codeRef, { usedAt: nowIso, agentId });
      tx.set(agentRef, {
        id: agentId,
        tenantId,
        name: dto.name.trim(),
        hostname: dto.hostname?.trim() || null,
        agentVersion: dto.agentVersion?.trim() || null,
        tokenHash,
        gateIds,
        createdAt: nowIso,
        updatedAt: nowIso,
        lastHeartbeatAt: null,
        queueDepth: 0,
        revokedAt: null,
      });
      tx.set(this.repo.agentIndexRef(agentId), { tenantId, tokenHash, revokedAt: null, createdAt: nowIso });
      live.forEach((snapshot) => tx.update(snapshot.ref, { agentId, updatedAt: nowIso }));
      previous.forEach((snapshot) => {
        if (!snapshot.exists) return;
        const kept = ((snapshot.data()?.['gateIds'] as string[] | undefined) ?? []).filter((id) => !gateIds.includes(id));
        tx.update(snapshot.ref, { gateIds: kept, updatedAt: nowIso });
      });
      return { agentId, token, tenantId, gateIds };
    });
    evictedAgentIds.forEach(forgetAgent);
    signalAgents(enrolled.tenantId, evictedAgentIds, 'revoked');
    return enrolled;
  }

  // ─── Agent endpoints (AgentAuthGuard) ───────────────────────────────────────

  async work(agent: AgentPrincipal, limit = DEFAULT_WORK_LIMIT, now = new Date(), fresh = false) {
    if (fresh) agentGatesCache.delete(gatesCacheKey(agent));
    const devices = await this.cachedAgentGates(agent);
    const syncGateIds = devices.filter((gate) => gateCapabilities(gate['protocol'], gate).userSync).map((gate) => gate.id);
    const items = syncGateIds.length ? await this.leaseWork(agent.tenantId, syncGateIds, limit, now) : [];
    return {
      devices: devices.map((gate) => {
        const protocol = resolveProtocol(gate['protocol']);
        return {
          gateId: gate.id,
          name: gate['name'] ?? '',
          protocol,
          host: gate['host'] ?? null,
          port: gate['port'] ?? PROTOCOL_TABLE[protocol].defaultPort,
          direction: gate['direction'] ?? 'in',
          capabilities: gateCapabilities(protocol, gate),
        };
      }),
      items,
      pollAfterMs: items.length >= limit ? 0 : POLL_AFTER_MS,
    };
  }

  /**
   * Atomic delivery: inside one transaction pick pending items and items whose lease expired,
   * then lease them for 60 s. Firestore serialises conflicting transactions, so the same
   * document is never handed out twice at once.
   */
  private async leaseWork(tenantId: string, gateIds: string[], limit: number, now: Date) {
    const ops = await this.queue.ready(tenantId);
    if (ops) return (await this.queue.lease(ops, tenantId, gateIds, limit, now)).map(workItem);
    const nowIso = now.toISOString();
    const leaseUntil = new Date(now.getTime() + LEASE_MS).toISOString();
    const docs = this.repo.syncDocs(tenantId);
    return this.repo.runTransaction(async (tx) => {
      const pending = await tx.get(docs.where('gateId', 'in', gateIds).where('status', '==', 'pending').limit(limit));
      const expired = await tx.get(
        docs
          .where('gateId', 'in', gateIds)
          .where('status', '==', 'delivered')
          .where('leaseUntil', '<', nowIso)
          .limit(limit),
      );
      const seen = new Set<string>();
      const picked = [...pending.docs, ...expired.docs].filter((snapshot) => {
        const data = snapshot.data();
        if (seen.has(snapshot.id) || data['kind'] !== SYNC_KIND || !gateIds.includes(String(data['gateId']))) {
          return false;
        }
        seen.add(snapshot.id);
        return true;
      });
      return picked.slice(0, limit).map((snapshot) => {
        const data = snapshot.data();
        tx.update(snapshot.ref, {
          status: 'delivered',
          deliveredVersion: data['version'],
          leaseUntil,
          attempts: (Number(data['attempts']) || 0) + 1,
          updatedAt: nowIso,
        });
        return workItem({ ...data, id: snapshot.id });
      });
    });
  }

  async ack(agent: AgentPrincipal, id: string, dto: AgentAckDto, now = new Date()) {
    if (dto.result === 'applied' && dto.verified !== true) {
      throw new AppException(ErrorCode.GYM_SYNC_ACK_INVALID, 'Applied results must be verified on the device');
    }
    const nowIso = now.toISOString();
    const ops = await this.queue.ready(agent.tenantId);
    if (ops) {
      const doc = await this.queue.get(ops, agent.tenantId, id);
      const decision = ackDecision(doc, agent, dto, nowIso);
      if (decision.patch && !(await this.queue.patch(ops, agent.tenantId, doc!, decision.patch))) {
        // Changed between read and write: the member was edited again, so this version is old.
        return { status: 'superseded' as const, version: decision.result.version };
      }
      return decision.result;
    }
    const ref = this.repo.syncDocs(agent.tenantId).doc(id);
    return this.repo.runTransaction(async (tx) => {
      const snapshot = await tx.get(ref);
      const doc = snapshot.exists ? (snapshot.data() as Record<string, unknown>) : null;
      const decision = ackDecision(doc, agent, dto, nowIso);
      if (decision.patch) tx.update(ref, decision.patch);
      return decision.result;
    });
  }

  async events(agent: AgentPrincipal, dto: AgentEventsBatchDto, now = new Date()) {
    const gates = new Map((await this.cachedAgentGates(agent)).map((gate) => [gate.id, gate]));
    const rejected: Rejection[] = [];
    const accepted: { docId: string; event: AgentEventDto; timestamp: string }[] = [];
    const inBatch = new Set<string>();
    let duplicates = 0;

    for (const event of dto.events) {
      if (!gates.has(event.gateId)) {
        rejected.push({ eventId: event.eventId, reason: 'gate_forbidden' });
        continue;
      }
      if (!/^[^/]{1,200}$/.test(event.eventId) || event.eventId === '.' || event.eventId === '..') {
        rejected.push({ eventId: event.eventId, reason: 'invalid_event_id' });
        continue;
      }
      const time = new Date(event.time);
      if (Number.isNaN(time.getTime())) {
        rejected.push({ eventId: event.eventId, reason: 'invalid_time' });
        continue;
      }
      const docId = `${event.gateId}_${event.eventId}`;
      if (inBatch.has(docId)) {
        duplicates++;
        continue;
      }
      inBatch.add(docId);
      accepted.push({ docId, event, timestamp: time.toISOString() });
    }

    const members = await this.memberLookup(
      agent.tenantId,
      accepted.map(({ event }) => event.userId?.trim() ?? ''),
      accepted.map(({ event }) => event.card?.trim() ?? ''),
    );
    const nowIso = now.toISOString();
    let written = 0;
    const signals: AccessSignal[] = [];
    for (let start = 0; start < accepted.length; start += EVENT_WRITE_CHUNK) {
      const logs = accepted
        .slice(start, start + EVENT_WRITE_CHUNK)
        .map(({ docId, event, timestamp }) => buildAccessLog(agent, docId, event, timestamp, gates.get(event.gateId)!, members, nowIso));
      // D1: one INSERT OR IGNORE batch; a re-sent event is a duplicate without a failed Firestore create.
      const results = await this.logStore.insert(agent.tenantId, logs as unknown as AccessLog[]);
      results.forEach((result, index) => {
        if (result === 'written') {
          written++;
          signals.push(logs[index]);
        } else if (result === 'duplicate') {
          duplicates++;
        } else {
          rejected.push({ eventId: accepted[start + index].event.eventId, reason: 'write_failed' });
        }
      });
    }
    // Only newly written events move presence: a re-sent duplicate must not greet the member twice.
    if (signals.length) void runInBackground(this.presence.record(agent.tenantId, signals, now.getTime()));
    // Reception and access screens refetch their log list (Faz 3.1 live signal; ids only).
    if (signals.length) publishLive(agent.tenantId, ['gym.access'], { count: signals.length });
    if (signals.length) {
      void trackStats(
        this.repo.db,
        agent.tenantId,
        signals.map((log) => ({ collection: TENANT_COLLECTION.gymAccessLogs, after: log as unknown as Record<string, unknown> })),
      );
    }
    return { accepted: written, duplicates, rejected };
  }

  async heartbeat(agent: AgentPrincipal, dto: AgentHeartbeatDto, now = new Date()) {
    const forbidden = dto.devices.find((device) => !agent.gateIds.includes(device.gateId));
    if (forbidden) {
      throw new AppException(ErrorCode.GYM_AGENT_FORBIDDEN, 'Gate is not assigned to this agent');
    }
    const nowIso = now.toISOString();
    // With the live hub, presence lives there: no Firestore read or write per heartbeat. If the hub
    // cannot be reached the heartbeat falls back to the throttled Firestore path below.
    const live = await reportPresence(agent.tenantId, heartbeatPresence(agent, dto, nowIso)).catch(() => null);
    if (live) return { serverTime: nowIso };
    const batch = this.repo.db.batch();
    let writes = 0;
    const agentRef = this.repo.agents(agent.tenantId).doc(agent.agentId);
    const [stored, gateList] = await Promise.all([agentRef.get(), this.agentGates(agent)]);
    const current = stored.data() ?? {};
    const queueDepth = dto.queueDepth ?? 0;
    // A heartbeat that changes nothing but the time is written only every HEARTBEAT_REFRESH_MS.
    if (
      isStale(current['lastHeartbeatAt'], now) ||
      (dto.agentVersion && dto.agentVersion !== current['agentVersion']) ||
      queueDepth !== (current['queueDepth'] ?? 0)
    ) {
      batch.update(agentRef, {
        lastHeartbeatAt: nowIso,
        ...(dto.agentVersion ? { agentVersion: dto.agentVersion } : {}),
        queueDepth,
        updatedAt: nowIso,
      });
      writes++;
    }
    const gates = new Map(gateList.map((gate) => [gate.id, gate]));
    for (const device of dto.devices) {
      const gate = gates.get(device.gateId);
      if (!gate) continue;
      const patch = gatePatch(gate, device, nowIso);
      if (patch) {
        batch.update(this.repo.gates(agent.tenantId).doc(device.gateId), patch);
        writes++;
      }
    }
    if (writes) await batch.commit();
    return { serverTime: nowIso };
  }

  /** Ticket for the agent's own topic in the tenant hub; 503 without a hub (the agent keeps polling). */
  async liveTicket(agent: AgentPrincipal) {
    if (!liveHubAvailable()) throw new ServiceUnavailableException('Live channel is not available');
    const issued = await issueLiveTicket(agent.tenantId, `agent:${agent.agentId}`, [agentTopic(agent.agentId)]);
    return { expiresAt: issued.expiresAt, path: `/api/v1/live/socket?ticket=${encodeURIComponent(issued.ticket)}` };
  }

  private cachedAgentGates(agent: AgentPrincipal): Promise<AccessDoc[]> {
    return agentGatesCache.get(gatesCacheKey(agent), () => this.agentGates(agent));
  }

  /** Live gates that are both listed on the agent and still point back at it. */
  private async agentGates(agent: AgentPrincipal): Promise<AccessDoc[]> {
    if (agent.gateIds.length === 0) return [];
    const refs = agent.gateIds.map((gateId) => this.repo.gates(agent.tenantId).doc(gateId));
    const snapshots = await this.repo.db.getAll(...refs);
    return snapshots
      .filter((snapshot) => snapshot.exists)
      .map((snapshot) => withId(snapshot.id, snapshot.data()))
      .filter((gate) => !gate['deletedAt'] && gate['agentId'] === agent.agentId);
  }

  /**
   * Loads only the members named in a batch (by member number or RFID card), instead of the
   * whole member list: a batch then costs a few reads, however large the gym is.
   */
  private async memberLookup(tenantId: string, numbers: string[], cards: string[]) {
    const byNumber = new Map<string, GymMember>();
    const byCard = new Map<string, GymMember>();
    const wantedNumbers = [...new Set(numbers.filter(Boolean))];
    const wantedCards = [...new Set(cards.filter(Boolean))];
    const [numberMatches, cardMatches] = await Promise.all([
      this.repo.findMembersByField(tenantId, 'memberNumber', withNumericVariants(wantedNumbers)),
      this.repo.findMembersByField(tenantId, 'rfidCardNumber', wantedCards),
    ]);
    for (const member of numberMatches) {
      if (!member.deletedAt && member.memberNumber != null) byNumber.set(String(member.memberNumber).trim(), member);
    }
    for (const member of cardMatches) {
      if (!member.deletedAt && member.rfidCardNumber) byCard.set(member.rfidCardNumber.trim(), member);
    }
    return { byNumber, byCard };
  }

}

export function decorateGate<T extends AccessDoc>(
  gate: T,
  agent: Record<string, unknown> | undefined,
  now: number,
) {
  const protocol = resolveProtocol(gate['protocol']);
  const table = PROTOCOL_TABLE[protocol];
  return {
    ...gate,
    protocol,
    host: gate['host'] ?? null,
    port: gate['port'] ?? table.defaultPort,
    agentId: gate['agentId'] ?? null,
    capabilities: gateCapabilities(protocol, gate),
    userSync: gate['userSync'] === true,
    userSyncOptIn: table.userSyncOptIn,
    adapterStatus: table.adapterStatus,
    lastSeenAt: gate['lastSeenAt'] ?? null,
    lastError: gate['lastError'] ?? null,
    online: isGateOnline(gate, agent, now),
  };
}

function buildAccessLog(
  agent: AgentPrincipal,
  docId: string,
  event: AgentEventDto,
  timestamp: string,
  gate: AccessDoc,
  members: { byNumber: Map<string, GymMember>; byCard: Map<string, GymMember> } | null,
  nowIso: string,
) {
  const deviceUserId = event.userId?.trim() || null;
  const card = event.card?.trim() || null;
  const member =
    (deviceUserId ? members?.byNumber.get(deviceUserId) : undefined) ??
    (card ? members?.byCard.get(card) : undefined) ??
    null;
  const status = event.result === 'granted' || event.result === 'denied' ? event.result : 'unknown';
  const direction = event.direction === 'in' || event.direction === 'out' ? event.direction : String(gate['direction'] ?? 'in');
  const rawVerifyMode = event.verifyMode ?? null;
  const raw = event.raw && JSON.stringify(event.raw).length <= MAX_RAW_BYTES ? event.raw : null;
  const createdBy = `agent:${agent.agentId}`;
  return {
    id: docId,
    tenantId: agent.tenantId,
    createdAt: nowIso,
    updatedAt: nowIso,
    createdBy,
    updatedBy: createdBy,
    deletedAt: null,
    source: 'agent',
    gateId: event.gateId,
    gateName: String(gate['name'] ?? 'Turnike'),
    eventId: event.eventId,
    deviceUserId,
    card: card ?? member?.rfidCardNumber?.trim() ?? null,
    rfidCardNumber: card ?? member?.rfidCardNumber?.trim() ?? null,
    userId: member?.uid ?? null,
    userName: member?.displayName ?? (deviceUserId ? `#${deviceUserId}` : card ? `Kart ${card}` : 'Bilinmeyen'),
    userPhoto: member?.photoURL ?? null,
    direction,
    method: verifyMethod(rawVerifyMode),
    rawVerifyMode,
    status,
    notes: status === 'unknown' ? 'Cihaz sonucu bildirmedi.' : null,
    timestamp,
    raw,
  };
}

type AckResult = { status: 'applied' | 'error' | 'superseded'; version: number };

/** What an acknowledgement does to a sync item: the answer, and the change to store (if any). */
function ackDecision(
  doc: Record<string, unknown> | null,
  agent: AgentPrincipal,
  dto: AgentAckDto,
  nowIso: string,
): { result: AckResult; patch: Record<string, unknown> | null } {
  if (!doc || doc['kind'] !== SYNC_KIND) {
    throw new AppException(ErrorCode.GYM_SYNC_ITEM_NOT_FOUND, 'Sync item not found');
  }
  if (!agent.gateIds.includes(String(doc['gateId']))) {
    throw new AppException(ErrorCode.GYM_AGENT_FORBIDDEN, 'Gate is not assigned to this agent');
  }
  const version = Number(doc['version']) || 0;
  if (dto.version < version) return { result: { status: 'superseded', version }, patch: null };
  if (dto.version > version) {
    throw new AppException(ErrorCode.GYM_SYNC_ACK_INVALID, 'Unknown sync item version');
  }
  if (dto.result === 'applied') {
    return {
      result: { status: 'applied', version },
      patch: { status: 'applied', appliedVersion: version, leaseUntil: null, lastError: null, replacesUserId: null, updatedAt: nowIso },
    };
  }
  return {
    result: { status: 'error', version },
    patch: { status: 'error', lastError: (dto.error ?? 'Unknown device error').slice(0, 500), leaseUntil: null, updatedAt: nowIso },
  };
}

/** The part of a sync item an agent needs. */
function workItem(data: Record<string, unknown> & { id: string }) {
  return {
    id: data.id,
    gateId: data['gateId'],
    memberId: data['memberId'],
    userId: data['userId'],
    name: data['name'],
    card: data['card'] ?? null,
    validEnd: data['validEnd'] ?? null,
    enabled: data['enabled'] === true,
    version: data['version'],
    replacesUserId: data['replacesUserId'] ?? null,
  };
}

function verifyMethod(mode: string | null): string {
  const value = (mode ?? '').toLowerCase();
  // ZK Standalone SDK: 0 parola/PIN, 1 parmak izi, 2 RF kart.
  if (value === '0') return 'pin';
  if (value === '1') return 'fingerprint';
  if (value === '2') return 'rfid';
  if (value.includes('face')) return 'face';
  if (value.includes('card') || value.includes('rfid')) return 'rfid';
  if (value.includes('finger') || value === 'fp') return 'fingerprint';
  if (value.includes('qr')) return 'qr';
  if (value.includes('pass') || value.includes('pin')) return 'pin';
  return value || 'unknown';
}

/** Member numbers may be stored as numbers on older documents: query both forms. */
function withNumericVariants(values: string[]): (string | number)[] {
  const out: (string | number)[] = [];
  for (const value of values) {
    out.push(value);
    if (/^[1-9]\d{0,14}$/.test(value)) out.push(Number(value));
  }
  return out;
}

function isAlreadyExists(error: unknown): boolean {
  const record = error as { code?: unknown; message?: unknown } | null;
  return record?.code === 6 || record?.code === 'already-exists' || /ALREADY_EXISTS/i.test(String(record?.message ?? ''));
}

const AGENT_TIME_FIELDS = ['lastHeartbeatAt'] as const;
const GATE_TIME_FIELDS = ['lastSeenAt', 'lastEventAt'] as const;

/**
 * One heartbeat as live-hub presence. Only the agent version, a gate's reachability and its error
 * are material (persisted in the hub and signalled to the panel); times and queue depth are not.
 */
export function heartbeatPresence(agent: AgentPrincipal, dto: AgentHeartbeatDto, nowIso: string): PresenceEntry[] {
  return [
    {
      key: `gym-agent:${agent.agentId}`,
      fields: { lastHeartbeatAt: nowIso, queueDepth: dto.queueDepth ?? 0, ...(dto.agentVersion ? { agentVersion: dto.agentVersion } : {}) },
      material: ['agentVersion'],
    },
    ...dto.devices.map((device) => ({
      key: `gym-gate:${device.gateId}`,
      fields: {
        ...(device.reachable ? { lastSeenAt: nowIso } : {}),
        reachable: device.reachable,
        reportedBy: agent.agentId,
        lastError: device.lastError ?? null,
        ...(device.lastEventAt ? { lastEventAt: device.lastEventAt } : {}),
        deviceTime: device.deviceTime ?? null,
      },
      material: ['reachable', 'lastError', 'reportedBy'],
    })),
  ];
}

/** Whether a stored "last seen" time is due for a refresh (missing, unreadable or old enough). */
function isStale(value: unknown, now: Date | string): boolean {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(time) || new Date(now).getTime() - time >= HEARTBEAT_REFRESH_MS;
}

/**
 * The heartbeat's changes to one gate, or null when nothing worth a write changed. A reachable
 * device refreshes lastSeenAt once it is HEARTBEAT_REFRESH_MS old (the panel's online check needs
 * it within ONLINE_WINDOW_MS); a new or cleared error is written at once. The last event time and
 * the device clock ride along with those writes but do not cause one on their own.
 */
export function gatePatch(
  gate: Record<string, unknown>,
  device: { reachable: boolean; lastError?: string | null; lastEventAt?: string | null; deviceTime?: string | null },
  nowIso: string,
): Record<string, string | null> | null {
  const next: Record<string, string | null> = {
    ...(device.reachable && isStale(gate['lastSeenAt'], nowIso) ? { lastSeenAt: nowIso } : {}),
    lastError: device.lastError ?? null,
    lastEventAt: device.lastEventAt ?? null,
    deviceTime: device.deviceTime ?? null,
  };
  const due =
    (device.reachable && isStale(gate['lastSeenAt'], nowIso)) ||
    (gate['lastError'] ?? null) !== next['lastError'] ||
    ((gate['lastEventAt'] ?? null) === null && next['lastEventAt'] !== null);
  return due ? next : null;
}
