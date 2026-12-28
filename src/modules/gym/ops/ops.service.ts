import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { runInBackground } from '../../../shared/http/background';
import { PaginatedResult } from '../../../shared/http/paginated.result';
import { BaseDocument, isDeleted } from '../../../shared/firestore/base-document';
import { AccessAgentsService } from '../access/access-agents.service';
import { PROTOCOL_TABLE, resolveProtocol } from '../access/access-rules';
import { GymMember } from '../members/member.entity';
import { MembersRepository } from '../members/members.repository';
import { isWithinCheckInWindow } from '../mobile/check-in-window';
import { PackagesRepository } from '../packages/packages.repository';
import { GymStore } from '../shared/gym-store';
import { AccessSettingsDto, GymListQueryDto, GymRecordDto } from '../shared/ops.dto';
import { AccessSignal } from '../signals/presence.rules';
import { GymPresenceService } from '../signals/presence.service';

type Doc = BaseDocument & Record<string, unknown>;


/** Subscription fields only the billing flow may write. */
const SAAS_MANAGED_FIELDS = ['planId', 'billingCycle', 'status', 'trialStartedAt', 'trialEndsAt', 'currentPeriodStartsAt', 'currentPeriodEndsAt'] as const;

@Injectable()
export class GymOpsService {
  constructor(
    private readonly store: GymStore,
    private readonly members: MembersRepository,
    private readonly packages: PackagesRepository,
    private readonly accessAgents: AccessAgentsService,
    private readonly presence: GymPresenceService,
  ) {}

  /** Moves the member's presence after a log is written; never slows down or fails the scan. */
  private trackPresence(log: Record<string, unknown>) {
    const signal: AccessSignal = {
      userId: (log['userId'] as string | null) ?? null,
      status: String(log['status'] ?? ''),
      direction: String(log['direction'] ?? 'in'),
      gateName: String(log['gateName'] ?? ''),
      timestamp: String(log['timestamp'] ?? log['createdAt'] ?? ''),
    };
    if (signal.userId && signal.status === 'granted') {
      void runInBackground(this.presence.record(this.store.tenantId(), [signal]));
    }
  }

  async listGates(query: GymListQueryDto) {
    const page = await this.store.page<Doc>(TENANT_COLLECTION.gymTurnstileGates, query);
    return new PaginatedResult(await this.accessAgents.decorateGates(page.items), page.limit, page.nextCursor);
  }

  async createGate(dto: GymRecordDto) {
    const protocol = resolveProtocol(dto.protocol);
    const gate = await this.store.create<Doc>(TENANT_COLLECTION.gymTurnstileGates, {
      ...dto,
      protocol,
      host: dto.host ?? null,
      port: dto.port ?? PROTOCOL_TABLE[protocol].defaultPort,
      agentId: null,
      lastSeenAt: null,
      lastError: null,
      status: dto.status ?? 'offline',
      direction: dto.direction ?? 'both',
    });
    return (await this.accessAgents.decorateGates([gate]))[0];
  }

  async updateGate(id: string, dto: GymRecordDto) {
    const gate = await this.store.update<Doc>(
      TENANT_COLLECTION.gymTurnstileGates,
      id,
      ErrorCode.GYM_GATE_NOT_FOUND,
      'Gate not found',
      dto.protocol ? { ...dto, protocol: resolveProtocol(dto.protocol) } : dto,
    );
    this.accessAgents.signalGateChanged(gate);
    return (await this.accessAgents.decorateGates([gate]))[0];
  }

  async removeGate(id: string) {
    const gate = await this.store.getOrThrow<Doc>(TENANT_COLLECTION.gymTurnstileGates, id, ErrorCode.GYM_GATE_NOT_FOUND, 'Gate not found');
    const removed = await this.store.softDelete(TENANT_COLLECTION.gymTurnstileGates, id, ErrorCode.GYM_GATE_NOT_FOUND, 'Gate not found');
    this.accessAgents.signalGateChanged(gate);
    return removed;
  }

  listAccessLogs(query: GymListQueryDto) {
    // Polled every few seconds by the panel: D1 serves the newest page; Firestore only for older rows.
    return this.store.pageAccessLogs(query) as Promise<PaginatedResult<Doc>>;
  }

  async createAccessLog(dto: GymRecordDto) {
    const userId = dto.userId?.trim() || null;
    let userName = dto.userName?.trim() || '';
    let userPhoto = dto.userPhoto ?? null;
    let deviceUserId = dto.deviceUserId?.trim() || null;
    let cardNo = dto.card?.trim() || dto.rfidCardNumber?.trim() || null;

    if (userId && (!userName || !deviceUserId)) {
      try {
        const member = await this.members.getByIdOrThrow(userId);
        if (!userName) userName = member.displayName || 'Üye';
        if (!userPhoto) userPhoto = member.photoURL ?? null;
        if (!deviceUserId && member.memberNumber) deviceUserId = String(member.memberNumber);
        if (!cardNo && member.rfidCardNumber) cardNo = member.rfidCardNumber.trim() || null;
      } catch {
        // Member may not exist if logging with an external ID; fall back to dto fields.
      }
    }

    if (!userId && !userName) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Kartsız manuel geçiş için üye veya ziyaretçi adı zorunludur.');
    }

    const nowIso = new Date().toISOString();
    const log = await this.store.createAccessLog<Doc>({
      ...dto,
      userId,
      userName: userName || 'Misafir',
      userPhoto,
      deviceUserId,
      gateId: dto.gateId?.trim() || null,
      gateName: dto.gateName?.trim() || 'Resepsiyon (Manuel)',
      direction: dto.direction || 'in',
      method: dto.method || 'manual',
      status: dto.status || 'granted',
      source: dto.source || 'panel',
      card: cardNo,
      rfidCardNumber: cardNo,
      timestamp: dto.timestamp || nowIso,
      createdAt: nowIso,
    });
    this.trackPresence(log);
    return log;
  }

  queueDeviceCommand(dto: GymRecordDto) {
    return this.store.create(TENANT_COLLECTION.gymDeviceCommands, {
      ...dto,
      command: dto.command ?? 'PULL_LOGS_NOW',
      status: 'queued',
    });
  }

  async scan(dto: GymRecordDto) {
    const now = Date.now();
    let member = null as GymMember | null;
    let tokenId: string | null = null;

    if (dto.token) {
      const snapshot = await this.store.collection(TENANT_COLLECTION.gymQrTokens).doc(dto.token).get();
      const data = snapshot.exists ? (snapshot.data() as Doc) : null;
      if (!data || isDeleted(data)) {
        return this.denyScan(dto, 'Geçersiz QR kod.');
      }
      if (data['usedAt']) {
        return this.denyScan(dto, 'QR kod zaten kullanılmış.');
      }
      if (new Date(String(data['expiresAt'])).getTime() <= now) {
        return this.denyScan(dto, 'QR kodun süresi dolmuş.');
      }
      try {
        member = await this.members.getByIdOrThrow(String(data['userId'] ?? ''));
      } catch {
        member = null;
      }
      tokenId = dto.token;
    } else if (dto.uid || dto.userId) {
      try {
        member = await this.members.getByIdOrThrow(dto.uid || dto.userId || '');
      } catch {
        member = null;
      }
    }
    const scannedCard = (dto.rfidCardNumber || dto.card)?.trim() || null;
    if (!member && scannedCard) {
      if (typeof this.members.findByRfidCard === 'function') {
        member = await this.members.findByRfidCard(scannedCard);
      } else {
        const all = await this.members.list({});
        member = all.find((item) => item.rfidCardNumber?.trim() === scannedCard) ?? null;
      }
    }
    let allowed = true;
    let status = 'granted';
    let message = 'Geçiş onaylandı.';
    if (!member) {
      allowed = false;
      status = 'denied';
      message = 'Üye bulunamadı.';
    } else if (member.membershipStatus === 'expired' || member.membershipStatus === 'cancelled') {
      allowed = false;
      status = 'denied';
      message = 'Üyelik süresi dolmuş veya iptal edilmiş.';
    } else if (member.membershipStatus === 'trial' && member.archivedAt) {
      allowed = false;
      status = 'denied';
      message = 'Üyelik arşivlenmiş.';
    } else if (member.membershipStatus === 'active' && member.membershipEndsAt) {
      if (new Date(member.membershipEndsAt).getTime() <= now) {
        allowed = false;
        status = 'denied';
        message = 'Paket süresi bitmiş.';
      }
    }
    if (allowed && member) {
      const pkg = member.packageLabel
        ? (await this.packages.list({})).find((item) => item.name === member?.packageLabel)
        : null;
      if (pkg && !isWithinCheckInWindow(pkg.checkInStartTime, pkg.checkInEndTime)) {
        allowed = false;
        status = 'denied';
        message = 'Giriş saati penceresi dışında.';
      }
    }
    const resolvedCard = scannedCard ?? member?.rfidCardNumber ?? null;
    const log = await this.store.createAccessLog<Doc>({
      userId: member?.uid ?? null,
      userName: member?.displayName ?? dto.userName ?? 'Bilinmeyen',
      userPhoto: member?.photoURL ?? null,
      card: resolvedCard,
      rfidCardNumber: resolvedCard,
      deviceUserId: member?.memberNumber ?? dto.deviceUserId ?? null,
      direction: dto.direction ?? 'in',
      method: dto.method ?? 'qr',
      status,
      gateName: dto.gateName ?? 'Turnike',
      notes: message,
      timestamp: new Date().toISOString(),
    });
    this.trackPresence(log as unknown as Record<string, unknown>);
    if (allowed && tokenId) {
      await this.store.collection(TENANT_COLLECTION.gymQrTokens).doc(tokenId).update({
        usedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
    return {
      allowed,
      status,
      message,
      userName: member?.displayName ?? 'Bilinmeyen',
      userPhoto: member?.photoURL ?? null,
      gateName: dto.gateName ?? 'Turnike',
      timestamp: new Date().toISOString(),
      log,
    };
  }

  private async denyScan(dto: GymRecordDto, message: string) {
    const cardNo = (dto.card || dto.rfidCardNumber)?.trim() || null;
    const log = await this.store.createAccessLog<Doc>({
      userId: null,
      userName: dto.userName ?? 'Bilinmeyen',
      userPhoto: null,
      card: cardNo,
      rfidCardNumber: cardNo,
      deviceUserId: dto.deviceUserId ?? null,
      direction: dto.direction ?? 'in',
      method: dto.method ?? 'qr',
      status: 'denied',
      gateName: dto.gateName ?? 'Turnike',
      notes: message,
      timestamp: new Date().toISOString(),
    });
    return {
      allowed: false,
      status: 'denied',
      message,
      userName: dto.userName ?? 'Bilinmeyen',
      userPhoto: null,
      gateName: dto.gateName ?? 'Turnike',
      timestamp: new Date().toISOString(),
      log,
    };
  }

  listCampaigns(query: GymListQueryDto) {
    return this.store.page<Doc>(TENANT_COLLECTION.gymCampaigns, query);
  }

  createCampaign(dto: GymRecordDto) {
    return this.store.create(TENANT_COLLECTION.gymCampaigns, {
      ...dto,
      status: dto.status ?? 'draft',
      channels: dto.channels ?? ['in_app'],
      stats: { targetCount: 0, sentCount: 0, openedCount: 0, convertedCount: 0, revenueGenerated: 0 },
    });
  }

  updateCampaign(id: string, dto: GymRecordDto) {
    return this.store.update(
      TENANT_COLLECTION.gymCampaigns,
      id,
      ErrorCode.GYM_CAMPAIGN_NOT_FOUND,
      'Campaign not found',
      dto,
    );
  }

  removeCampaign(id: string) {
    return this.store.softDelete(
      TENANT_COLLECTION.gymCampaigns,
      id,
      ErrorCode.GYM_CAMPAIGN_NOT_FOUND,
      'Campaign not found',
    );
  }

  async broadcast(dto: GymRecordDto) {
    const members = await this.members.list({});
    const segment = dto.segment || dto.targetAudience || 'all_members';
    const now = Date.now();
    const filtered = members.filter((member) => {
      if (segment === 'trial_members') return member.membershipStatus === 'trial';
      if (segment === 'active_members') return member.membershipStatus === 'active';
      if (segment === 'inactive_members') {
        return member.membershipStatus === 'expired' || member.membershipStatus === 'cancelled';
      }
      if (segment === 'expiring_soon') {
        if (!member.membershipEndsAt) return false;
        const end = new Date(member.membershipEndsAt).getTime();
        return end >= now && end <= now + 7 * 86400000;
      }
      return true;
    });
    return this.store.create(TENANT_COLLECTION.gymCampaigns, {
      title: dto.title || 'Hızlı duyuru',
      description: dto.message || dto.description || '',
      type: 'event',
      discountType: 'gift_service',
      discountValue: 0,
      promoCode: dto.promoCode ?? '',
      validFrom: new Date().toISOString().slice(0, 10),
      validUntil: new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10),
      status: 'active',
      targetAudience: segment,
      channels: dto.channels ?? ['in_app'],
      messageTemplate: { inAppTitle: dto.title, inAppBody: dto.message },
      stats: {
        targetCount: filtered.length,
        sentCount: filtered.length,
        openedCount: 0,
        convertedCount: 0,
        revenueGenerated: 0,
      },
    });
  }

  getSmsConfig() {
    return this.store.getSingleton(TENANT_COLLECTION.gymSmsConfig);
  }

  saveSmsConfig(dto: GymRecordDto) {
    return this.store.upsertSingleton(TENANT_COLLECTION.gymSmsConfig, {
      ...dto,
      provider: dto.provider ?? 'simulator',
      isActive: dto.isActive ?? true,
    });
  }

  async sendSms(dto: GymRecordDto) {
    const recipients = (dto.recipients ?? []).map((phone) => phone.replace(/\D/g, '')).filter((phone) => phone.length >= 10);
    const config = (await this.getSmsConfig()) as Doc | null;
    const provider = String(config?.['provider'] ?? 'simulator');
    const batchId = `SMS-${Date.now().toString().slice(-6)}`;
    return {
      success: true,
      totalRequested: dto.recipients?.length ?? 0,
      sentCount: recipients.length,
      failedCount: (dto.recipients?.length ?? 0) - recipients.length,
      provider,
      batchId,
      message: 'SMS simüle edildi (gerçek operatör yok).',
    };
  }

  /**
   * Live refresh of the access logs in the panel: off by default, so panels load the logs once
   * (plus a manual refresh) instead of polling Firestore all day.
   */
  async getAccessSettings(): Promise<{ liveRefresh: boolean }> {
    const stored = await this.store.getSingleton<BaseDocument & { liveRefresh?: boolean }>(TENANT_COLLECTION.gymAccessSettings);
    return { liveRefresh: stored?.liveRefresh === true };
  }

  async saveAccessSettings(dto: AccessSettingsDto): Promise<{ liveRefresh: boolean }> {
    await this.store.upsertSingleton(TENANT_COLLECTION.gymAccessSettings, { liveRefresh: dto.liveRefresh });
    return { liveRefresh: dto.liveRefresh };
  }

  getSaas() {
    return this.store.getSingleton(TENANT_COLLECTION.gymSaasSubscription);
  }

  /**
   * Plan, status and period dates are written only by the billing flow after a verified payment
   * (see PaymentsService); a client cannot activate or extend its own subscription. This endpoint
   * only refreshes the usage figures shown on the subscription screen.
   */
  async saveSaas(dto: GymRecordDto) {
    const managed = SAAS_MANAGED_FIELDS.filter((field) => (dto as Record<string, unknown>)[field] !== undefined);
    if (managed.length) {
      throw new AppException(ErrorCode.FORBIDDEN_ROLE, `Subscription fields are managed by billing: ${managed.join(', ')}`);
    }
    const members = await this.members.list({ archived: false });
    return this.store.upsertSingleton(TENANT_COLLECTION.gymSaasSubscription, { memberCount: members.length });
  }
}
