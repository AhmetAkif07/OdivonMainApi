import { createHash, timingSafeEqual } from 'crypto';
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { ROOT_COLLECTION, TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { parkingAgentCache } from '../../../shared/auth/auth-cache';
import { PARKING_AGENT_KEY, ParkingAgentPrincipal } from './parking-agent-principal';

interface VerifiedParkingAgent {
  principal: ParkingAgentPrincipal;
  branchIds: string[];
}

@Injectable()
export class ParkingAgentGuard implements CanActivate {
  constructor(private readonly firebase: FirebaseService, private readonly tenant: TenantContext) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Record<string, unknown> & { headers?: Record<string, string> }>();
    const raw = String(request.headers?.['authorization'] ?? '');
    const match = /^Agent ([^.]+)\.(.+)$/.exec(raw);
    if (!match) this.unauthorized();
    const agentId = match![1];
    const hash = createHash('sha256').update(match![2]).digest();
    // Index + agent + lanes cost 2+N reads; cached per isolate (AUTH_CACHE_MS), keyed by the token's
    // hash too, so only the exact credential that passed reuses the result. Failures are not cached.
    const verified = (await parkingAgentCache.get(`${agentId}|${hash.toString('hex')}`, () =>
      this.verify(agentId, hash),
    )) as VerifiedParkingAgent | null;
    if (!verified) this.unauthorized();
    const { principal, branchIds } = verified!;
    request[PARKING_AGENT_KEY] = principal;
    this.tenant.enter({ tenantId: principal.tenantId, userId: `agent:${principal.agentId}`, role: 'user', modules: ['parking'], email: '', branchIds: [...branchIds], allBranches: false, permissions: {} });
    return true;
  }

  /** The agent's principal and branches, or null when the credential is not valid. */
  private async verify(agentId: string, hash: Buffer): Promise<VerifiedParkingAgent | null> {
    const index = await this.firebase.db.collection(ROOT_COLLECTION.parkingAgentIndex).doc(agentId).get();
    const tenantId = String(index.data()?.['tenantId'] ?? '');
    if (!index.exists || !tenantId) return null;
    const snapshot = await this.firebase.db.collection(tenantCollectionPath(tenantId, TENANT_COLLECTION.parkingDeviceAgents)).doc(agentId).get();
    const data = snapshot.data(); const stored = Buffer.from(String(data?.['tokenHash'] ?? ''), 'hex');
    if (!snapshot.exists || data?.['revokedAt'] || stored.length !== hash.length || !timingSafeEqual(stored, hash)) return null;
    const principal: ParkingAgentPrincipal = { agentId, tenantId, laneIds: Array.isArray(data?.['laneIds']) ? data!['laneIds'] as string[] : [] };
    const laneSnapshots = await Promise.all(principal.laneIds.map((laneId) => this.firebase.db.collection(tenantCollectionPath(tenantId, TENANT_COLLECTION.parkingLanes)).doc(laneId).get()));
    const branchIds = [...new Set(laneSnapshots.map((lane) => String(lane.data()?.['facilityId'] ?? '')).filter(Boolean))];
    return { principal, branchIds };
  }
  private unauthorized(): never { throw new AppException(ErrorCode.PARKING_AGENT_UNAUTHORIZED, 'Invalid or revoked parking agent credentials'); }
}
