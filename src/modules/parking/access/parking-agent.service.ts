import { createHash, randomBytes, randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { ROOT_COLLECTION, TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { publishLive, readPresence, reportPresence, withPresence } from '../../../shared/live/live-hub';
import { parkingAgentCache } from '../../../shared/auth/auth-cache';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { AgentAckDto, AgentEventsBatchDto, AgentHeartbeatDto, CreatePairingCodeDto, EnrollAgentDto } from '../parking.dto';
import { ParkingService } from '../parking.service';
import { ParkingLane } from '../parking.types';
import { ParkingAgentPrincipal } from './parking-agent-principal';
import { ParkingDeviceStore, ParkingRecord } from './parking-device.store';

@Injectable()
export class ParkingAgentService {
  private readonly devices: ParkingDeviceStore;
  constructor(private readonly firebase: FirebaseService, private readonly tenant: TenantContext, private readonly parking: ParkingService) {
    this.devices = new ParkingDeviceStore(firebase);
  }
  private tenantCollection(tenantId: string, name: string) { return this.firebase.db.collection(tenantCollectionPath(tenantId, name)); }
  private canAccessFacility(id: string): boolean {
    const user = this.tenant.getStore();
    return user.role === 'owner' || user.allBranches === true || (user.branchIds ?? []).includes(id);
  }
  async pairingCode(dto: CreatePairingCodeDto) {
    const tenantId = this.tenant.getTenantId();
    const laneIds = [...new Set(dto.laneIds)];
    const laneSnaps = await Promise.all(laneIds.map((laneId) => this.tenantCollection(tenantId, TENANT_COLLECTION.parkingLanes).doc(laneId).get()));
    for (const snap of laneSnaps) {
      const lane = snap.data() as ParkingLane | undefined;
      if (!snap.exists || !lane || lane.deletedAt) throw new AppException(ErrorCode.PARKING_NOT_FOUND, 'Seçilen şerit bulunamadı.');
      if (!this.canAccessFacility(lane.facilityId)) throw new AppException(ErrorCode.PARKING_FORBIDDEN, 'Bu şeridin otoparkına erişim yetkiniz yok.');
    }
    const code = randomBytes(6).toString('base64url').slice(0, 10).toUpperCase(); const hash = createHash('sha256').update(code).digest('hex');
    await this.firebase.db.collection(ROOT_COLLECTION.parkingAgentPairingCodes).doc(hash).set({ tenantId, laneIds, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(), usedAt: null, createdBy: this.tenant.getUserId(), createdAt: new Date().toISOString() });
    return { code, expiresInSeconds: 600 };
  }
  async list() {
    const tenantId = this.tenant.getTenantId();
    const [snapshot, lanesSnap, presence] = await Promise.all([
      this.tenantCollection(tenantId, TENANT_COLLECTION.parkingDeviceAgents).get(),
      this.tenantCollection(tenantId, TENANT_COLLECTION.parkingLanes).get(),
      readPresence(tenantId),
    ]);
    const allowedLaneIds = new Set(
      lanesSnap.docs
        .filter((doc) => !doc.data()?.['deletedAt'] && this.canAccessFacility(String(doc.data()?.['facilityId'] ?? '')))
        .map((doc) => doc.id),
    );
    return snapshot.docs
      .map((doc) => ({ ...withPresence({ id: doc.id, ...doc.data() }, presence?.[`parking-agent:${doc.id}`], ['lastSeenAt']), tokenHash: undefined }))
      .filter((agent) => {
        const laneIds = Array.isArray((agent as Record<string, unknown>)['laneIds']) ? ((agent as Record<string, unknown>)['laneIds'] as string[]) : [];
        return laneIds.length === 0 || laneIds.some((laneId) => allowedLaneIds.has(laneId));
      });
  }
  async revoke(id: string) {
    const tenantId = this.tenant.getTenantId();
    const ref = this.tenantCollection(tenantId, TENANT_COLLECTION.parkingDeviceAgents).doc(id);
    const snap = await ref.get();
    if (!snap.exists) throw new AppException(ErrorCode.PARKING_NOT_FOUND, 'Cihaz ajanı bulunamadı.');
    const laneIds = Array.isArray(snap.data()?.['laneIds']) ? (snap.data()!['laneIds'] as string[]) : [];
    if (laneIds.length) {
      const laneSnaps = await Promise.all(laneIds.map((laneId) => this.tenantCollection(tenantId, TENANT_COLLECTION.parkingLanes).doc(laneId).get()));
      const hasAccess = laneSnaps.some((s) => s.exists && this.canAccessFacility(String(s.data()?.['facilityId'] ?? '')));
      if (!hasAccess) throw new AppException(ErrorCode.PARKING_FORBIDDEN, 'Bu cihazı iptal etme yetkiniz yok.');
    }
    const now = new Date().toISOString();
    await ref.update({ revokedAt: now, updatedAt: now });
    await this.firebase.db.collection(ROOT_COLLECTION.parkingAgentIndex).doc(id).delete();
    parkingAgentCache.deleteWhere((key) => key.startsWith(`${id}|`));
    return { id };
  }
  async enroll(dto: EnrollAgentDto) {
    const codeHash = createHash('sha256').update(dto.code.trim().toUpperCase()).digest('hex'); const codeRef = this.firebase.db.collection(ROOT_COLLECTION.parkingAgentPairingCodes).doc(codeHash); const codeSnap = await codeRef.get(); const code = codeSnap.data();
    if (!codeSnap.exists || code?.['usedAt'] || Date.parse(String(code?.['expiresAt'])) <= Date.now()) throw new AppException(ErrorCode.PARKING_AGENT_PAIRING_INVALID, 'Pairing code is invalid or expired');
    const tenantId = String(code!['tenantId']); const agentId = randomUUID(); const token = randomBytes(32).toString('base64url'); const now = new Date().toISOString(); const agent = { id: agentId, tenantId, name: dto.name, hostname: dto.hostname ?? null, agentVersion: dto.agentVersion ?? null, laneIds: code!['laneIds'], tokenHash: createHash('sha256').update(token).digest('hex'), queueDepth: 0, lastSeenAt: now, lastDeviceTime: null, revokedAt: null, createdAt: now, updatedAt: now };
    await this.firebase.db.runTransaction(async (tx) => { const latest = await tx.get(codeRef); if (latest.data()?.['usedAt']) throw new AppException(ErrorCode.PARKING_AGENT_PAIRING_INVALID, 'Pairing code was already used'); tx.set(this.tenantCollection(tenantId, TENANT_COLLECTION.parkingDeviceAgents).doc(agentId), agent); tx.set(this.firebase.db.collection(ROOT_COLLECTION.parkingAgentIndex).doc(agentId), { tenantId, createdAt: now }); tx.update(codeRef, { usedAt: now, agentId }); });
    return { agentId, token, tenantId, laneIds: agent.laneIds };
  }
  async work(agent: ParkingAgentPrincipal) {
    const delivered = await this.devices.deliver(agent.tenantId, agent.agentId, agent.laneIds, new Date().toISOString());
    if (delivered) return { items: delivered, pollAfterMs: delivered.length ? 0 : 2_000 };
    const snapshot = await this.tenantCollection(agent.tenantId, TENANT_COLLECTION.parkingDeviceCommands).where('status', '==', 'pending').get(); const items = snapshot.docs.map((doc): Record<string, unknown> & { id: string } => ({ id: doc.id, ...doc.data() })).filter((item) => !item['laneId'] || agent.laneIds.includes(String(item['laneId']))).slice(0, 100); const now = new Date().toISOString(); const batch = this.firebase.db.batch(); items.forEach((item) => batch.update(this.tenantCollection(agent.tenantId, TENANT_COLLECTION.parkingDeviceCommands).doc(item.id), { status: 'delivered', deliveredTo: agent.agentId, deliveredAt: now })); await batch.commit(); return { items, pollAfterMs: items.length ? 0 : 2_000 };
  }
  async ack(agent: ParkingAgentPrincipal, id: string, dto: AgentAckDto) {
    const stored = await this.devices.getCommand(agent.tenantId, id);
    if (stored !== undefined) {
      if (!stored || stored['deliveredTo'] !== agent.agentId || stored['version'] !== dto.version) throw new AppException(ErrorCode.PARKING_CONFLICT, 'Command acknowledgement is stale or forbidden');
      const now = new Date().toISOString();
      await this.devices.patchCommand(agent.tenantId, stored, { status: dto.result, error: dto.error ?? null, acknowledgedAt: now, updatedAt: now });
      publishLive(agent.tenantId, ['parking.ops'], { commandId: id, status: dto.result });
      return { id, status: dto.result };
    }
    const ref = this.tenantCollection(agent.tenantId, TENANT_COLLECTION.parkingDeviceCommands).doc(id); const snapshot = await ref.get(); const data = snapshot.data(); if (!snapshot.exists || data?.['deliveredTo'] !== agent.agentId || data?.['version'] !== dto.version) throw new AppException(ErrorCode.PARKING_CONFLICT, 'Command acknowledgement is stale or forbidden'); const now = new Date().toISOString(); await ref.update({ status: dto.result, error: dto.error ?? null, acknowledgedAt: now, updatedAt: now }); return { id, status: dto.result };
  }
  async events(agent: ParkingAgentPrincipal, dto: AgentEventsBatchDto) {
    const collection = this.tenantCollection(agent.tenantId, TENANT_COLLECTION.parkingDeviceEvents); const accepted: string[] = []; const duplicates: string[] = []; const rejected: Array<{ eventId: string; reason: string }> = [];
    for (const event of dto.events) { if (!agent.laneIds.includes(event.laneId)) { rejected.push({ eventId: event.eventId, reason: 'lane_not_assigned' }); continue; } const id = createHash('sha256').update(`${agent.agentId}:${event.eventId}`).digest('hex'); const ref = collection.doc(id); const now = new Date().toISOString(); const record: ParkingRecord = { id, tenantId: agent.tenantId, agentId: agent.agentId, ...event, receivedAt: now, serverTime: now, processed: false }; const inD1 = await this.devices.receiveEvent(agent.tenantId, record, now); if (inD1?.processed) { duplicates.push(event.eventId); continue; } if (!inD1) { const snapshot = await ref.get(); if (snapshot.exists && snapshot.data()?.['processed']) { duplicates.push(event.eventId); continue; } if (!snapshot.exists) await ref.create(record); } const finish = (patch: { processed: boolean } & Record<string, unknown>) => (inD1 ? this.devices.finishEvent(agent.tenantId, id, patch) : ref.update(patch).then(() => undefined)); try { const laneSnapshot = await this.tenantCollection(agent.tenantId, TENANT_COLLECTION.parkingLanes).doc(event.laneId).get(); const lane = laneSnapshot.data() as ParkingLane | undefined; if (!laneSnapshot.exists || !lane || !lane.active) throw new Error('lane_not_active'); if ((event.kind === 'entry' && lane.direction === 'exit') || (event.kind === 'exit' && lane.direction === 'entry')) throw new Error('lane_direction_mismatch'); await this.parking.processAgentEvent(event, { ...lane, id: laneSnapshot.id }, `parking-agent:${agent.agentId}:${event.eventId}`); await finish({ processed: true, processedAt: new Date().toISOString(), processingError: null }); accepted.push(event.eventId); } catch (error) { const reason = error instanceof Error ? error.message : 'processing_failed'; await finish({ processed: false, processingError: reason, lastProcessingAttemptAt: new Date().toISOString() }); rejected.push({ eventId: event.eventId, reason }); } }
    if (accepted.length) publishLive(agent.tenantId, ['parking.ops'], { events: accepted.length });
    return { accepted, duplicates, rejected };
  }
  async heartbeat(agent: ParkingAgentPrincipal, dto: AgentHeartbeatDto) {
    const now = new Date().toISOString(); const skewMs = dto.deviceTime ? Date.now() - Date.parse(dto.deviceTime) : null;
    // Faz 3.1: presence lives in the tenant's live hub (no Firestore write every ~15 s); without the
    // hub, or if it cannot be reached, the agent document is updated as before.
    const live = await reportPresence(agent.tenantId, [{ key: `parking-agent:${agent.agentId}`, fields: { agentVersion: dto.agentVersion ?? null, queueDepth: dto.queueDepth, lastDeviceTime: dto.deviceTime ?? null, clockSkewMs: Number.isFinite(skewMs) ? skewMs : null, lastSeenAt: now }, material: ['agentVersion'] }]).catch(() => null);
    if (live) return { serverTime: now, clockSkewMs: Number.isFinite(skewMs) ? skewMs : null };
    await this.tenantCollection(agent.tenantId, TENANT_COLLECTION.parkingDeviceAgents).doc(agent.agentId).update({ agentVersion: dto.agentVersion ?? null, queueDepth: dto.queueDepth, lastDeviceTime: dto.deviceTime ?? null, clockSkewMs: Number.isFinite(skewMs) ? skewMs : null, lastSeenAt: now, updatedAt: now }); return { serverTime: now, clockSkewMs: Number.isFinite(skewMs) ? skewMs : null };
  }
}
