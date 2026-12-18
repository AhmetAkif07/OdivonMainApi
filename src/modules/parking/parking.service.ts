import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { publishLive, readPresence, withPresence } from '../../shared/live/live-hub';
import { Injectable } from '@nestjs/common';
import { DocumentReference, Transaction } from 'firebase-admin/firestore';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../shared/firebase/firestore-path';
import { createBaseFields, omitUndefined, touchBaseFields } from '../../shared/firestore/base-document';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import {
  AgentEventDto, CancelSessionDto, CancelSubscriptionDto, CloseCashShiftDto, CreateEntryDto,
  CreateFacilityDto, CreateLaneDto, CreatePaymentDto, CreatePlateRuleDto, CreateSlotDto,
  CreateSubscriptionDto, CreateSubscriptionPlanDto, CreateTariffDto, CreateZoneDto,
  DailyReportQueryDto, ExitSessionDto, LiveQueryDto, LostTicketDto, ManualOverrideDto,
  OpenCashShiftDto, ParkingListQueryDto, PlateLookupQueryDto, QuoteSessionDto,
  RefundPaymentDto, RenewSubscriptionDto, SubscriptionPaymentDto, UpdateFacilityDto,
  UpdateLaneDto, UpdateSlotDto, UpdateSubscriptionDto, UpdateSubscriptionPlanDto,
  UpdateTariffDto, UpdateZoneDto,
} from './parking.dto';
import { calculateParkingQuote } from './parking-pricing';
import {
  ParkingCashShift, ParkingDailyReport, ParkingFacility, ParkingLane, ParkingPayment,
  ParkingPlateRule, ParkingSession, ParkingSlot, ParkingSubscription, ParkingSubscriptionPlan,
  ParkingSubscriptionView, ParkingTariff, ParkingZone, SubscriptionState,
} from './parking.types';
import { liveSnapshot } from '../../shared/firestore/live-docs';
import { writeAuditLog } from '../../shared/audit/audit-log-store';
import { opsDatabase } from '../../shared/ops-db/ops-db';
import { ParkingDeviceStore } from './access/parking-device.store';

type ParkingDoc = { id: string; createdAt: string; updatedAt: string; deletedAt?: string | null };

@Injectable()
export class ParkingService {
  constructor(private readonly firebase: FirebaseService, private readonly tenant: TenantContext) {}

  private collection(name: string) {
    return this.firebase.db.collection(tenantCollectionPath(this.tenant.getTenantId(), name));
  }
  private ref(name: string, id: string): DocumentReference { return this.collection(name).doc(id); }
  private now(): string { return new Date().toISOString(); }
  private actor(): string { return this.tenant.getUserId(); }

  async dashboard(facilityId?: string) {
    const [facilities, sessions, payments, storedAgents, lanes, subscriptions, presence] = await Promise.all([
      this.rows<ParkingFacility>(TENANT_COLLECTION.parkingFacilities),
      this.rows<ParkingSession>(TENANT_COLLECTION.parkingSessions),
      this.rows<ParkingPayment>(TENANT_COLLECTION.parkingPayments),
      this.rows<ParkingDoc>(TENANT_COLLECTION.parkingDeviceAgents),
      this.rows<ParkingLane>(TENANT_COLLECTION.parkingLanes),
      this.rows<ParkingSubscription>(TENANT_COLLECTION.parkingSubscriptions),
      readPresence(this.tenant.getTenantId()),
    ]);
    // Heartbeats live in the tenant's live hub when it is configured (Faz 3.1).
    const agents = storedAgents.map((agent) =>
      withPresence(agent as unknown as Record<string, unknown>, presence?.[`parking-agent:${agent.id}`], ['lastSeenAt']),
    );
    const allowed = facilities.filter((item) => this.canAccessFacility(item.id));
    const ids = new Set(allowed.map((item) => item.id));
    if (facilityId) this.assertFacilityAccess(facilityId);
    const wanted = facilityId ? new Set([facilityId]) : ids;
    const wantedLaneIds = new Set(lanes.filter((lane) => wanted.has(lane.facilityId)).map((lane) => lane.id));
    const scopedSessions = sessions.filter((item) => wanted.has(item.facilityId));
    const scopedSubs = subscriptions.filter((item) => wanted.has(item.facilityId)).map((item) => this.toSubscriptionView(item));
    const today = istanbulDateString();
    const scopedAgents = agents.filter((item) => {
      if (item['revokedAt']) return false;
      const laneIds = Array.isArray(item['laneIds']) ? (item['laneIds'] as string[]) : [];
      return laneIds.length === 0 ? !facilityId : laneIds.some((laneId) => wantedLaneIds.has(laneId));
    });
    return {
      capacity: allowed.filter((item) => wanted.has(item.id)).reduce((sum, item) => sum + item.capacity, 0),
      occupied: allowed.filter((item) => wanted.has(item.id)).reduce((sum, item) => sum + item.occupied, 0),
      activeSessions: scopedSessions.filter((item) => ['active', 'payment_due', 'paid', 'lost_ticket'].includes(item.status)).length,
      todayEntries: scopedSessions.filter((item) => istanbulDateString(item.enteredAt) === today).length,
      todayExits: scopedSessions.filter((item) => item.exitedAt && istanbulDateString(item.exitedAt) === today).length,
      todayRevenueKurus: payments.filter((item) => wanted.has(item.facilityId) && istanbulDateString(item.createdAt) === today && item.status === 'completed').reduce((sum, item) => sum + item.amountKurus, 0),
      offlineAgents: scopedAgents.filter((item) => Date.now() - Date.parse(String(item['lastSeenAt'] ?? 0)) > 30_000).length,
      activeSubscriptions: scopedSubs.filter((item) => item.state === 'active' || item.state === 'expiring').length,
      expiringSubscriptions: scopedSubs.filter((item) => item.state === 'expiring').length,
      facilities: allowed.filter((item) => wanted.has(item.id)),
    };
  }

  async seedPilot() {
    const existing = (await this.rows<ParkingFacility>(TENANT_COLLECTION.parkingFacilities)).find((item) => item.code === 'PILOT-IST');
    if (existing) {
      this.assertFacilityAccess(existing.id);
      const [zones, lanes, tariffs] = await Promise.all([this.rows<ParkingZone>(TENANT_COLLECTION.parkingZones), this.rows<ParkingLane>(TENANT_COLLECTION.parkingLanes), this.rows<ParkingTariff>(TENANT_COLLECTION.parkingTariffs)]);
      return { facility: existing, zone: zones.find((item) => item.facilityId === existing.id && item.code === 'ANA') ?? null, lanes: lanes.filter((item) => item.facilityId === existing.id), tariff: tariffs.find((item) => item.facilityId === existing.id) ?? null, created: false };
    }
    const facility = await this.createFacility({ name: 'OdivonPark Pilot', code: 'PILOT-IST', address: 'İstanbul', capacity: 120, active: true });
    const zone = await this.createZone({ facilityId: facility.id, name: 'Ana Bölge', code: 'ANA', capacity: 120, slotTracking: false, vehicleCategories: ['car', 'motorcycle', 'electric'], active: true });
    const entryLane = await this.createLane({ facilityId: facility.id, zoneId: zone.id, name: 'Ana Giriş', direction: 'entry', active: true });
    const exitLane = await this.createLane({ facilityId: facility.id, zoneId: zone.id, name: 'Ana Çıkış', direction: 'exit', active: true });
    const tariff = await this.createTariff({ facilityId: facility.id, name: 'Pilot Standart', graceMinutes: 15, dailyCapKurus: 30000, lostTicketFeeKurus: 45000, vehicleCategories: ['car', 'motorcycle', 'electric'], bands: [{ fromMinute: 1, toMinute: 60, priceKurus: 5000 }, { fromMinute: 61, toMinute: 180, priceKurus: 10000 }, { fromMinute: 181, toMinute: null, priceKurus: 20000 }], active: true });
    return { facility, zone, lanes: [entryLane, exitLane], tariff, created: true };
  }

  facilities(query: ParkingListQueryDto) { return this.list<ParkingFacility>(TENANT_COLLECTION.parkingFacilities, query, (item) => this.canAccessFacility(item.id)); }
  async createFacility(dto: CreateFacilityDto) {
    return this.create<ParkingFacility>(TENANT_COLLECTION.parkingFacilities, 'facility', {
      ...dto, code: dto.code.trim().toUpperCase(), address: dto.address ?? null,
      timezone: 'Europe/Istanbul', occupied: 0, active: dto.active ?? true,
    });
  }
  async updateFacility(id: string, dto: UpdateFacilityDto) {
    this.assertFacilityAccess(id);
    const current = await this.get<ParkingFacility>(TENANT_COLLECTION.parkingFacilities, id);
    if (dto.capacity !== undefined && dto.capacity < current.occupied) this.invalid('Kapasite mevcut doluluktan küçük olamaz.');
    return this.update<ParkingFacility>(TENANT_COLLECTION.parkingFacilities, 'facility', id, { ...dto, ...(dto.code ? { code: dto.code.trim().toUpperCase() } : {}) });
  }

  zones(query: ParkingListQueryDto) { return this.list<ParkingZone>(TENANT_COLLECTION.parkingZones, query, (item) => this.canAccessFacility(item.facilityId)); }
  async createZone(dto: CreateZoneDto) {
    this.assertFacilityAccess(dto.facilityId); await this.get(TENANT_COLLECTION.parkingFacilities, dto.facilityId);
    return this.create<ParkingZone>(TENANT_COLLECTION.parkingZones, 'zone', { ...dto, code: dto.code.trim().toUpperCase(), occupied: 0, slotTracking: dto.slotTracking ?? false, active: dto.active ?? true });
  }
  async updateZone(id: string, dto: UpdateZoneDto) {
    const current = await this.get<ParkingZone>(TENANT_COLLECTION.parkingZones, id); this.assertFacilityAccess(current.facilityId);
    if (dto.facilityId && dto.facilityId !== current.facilityId) this.invalid('Bölge başka tesise taşınamaz.');
    if (dto.capacity !== undefined && dto.capacity < current.occupied) this.invalid('Kapasite mevcut doluluktan küçük olamaz.');
    return this.update<ParkingZone>(TENANT_COLLECTION.parkingZones, 'zone', id, { ...dto, ...(dto.code ? { code: dto.code.trim().toUpperCase() } : {}) });
  }

  slots(query: ParkingListQueryDto) { return this.list<ParkingSlot>(TENANT_COLLECTION.parkingSlots, query, (item) => this.canAccessFacility(item.facilityId)); }
  async createSlot(dto: CreateSlotDto) {
    this.assertFacilityAccess(dto.facilityId); const zone = await this.get<ParkingZone>(TENANT_COLLECTION.parkingZones, dto.zoneId);
    if (zone.facilityId !== dto.facilityId) this.invalid('Bölge tesise ait değil.');
    return this.create<ParkingSlot>(TENANT_COLLECTION.parkingSlots, 'slot', { ...dto, code: dto.code.trim().toUpperCase(), kind: dto.kind ?? 'standard', status: 'available', activeSessionId: null, active: dto.active ?? true });
  }
  async updateSlot(id: string, dto: UpdateSlotDto) {
    const current = await this.get<ParkingSlot>(TENANT_COLLECTION.parkingSlots, id); this.assertFacilityAccess(current.facilityId);
    if ((dto.facilityId && dto.facilityId !== current.facilityId) || (dto.zoneId && dto.zoneId !== current.zoneId)) this.invalid('Dolu slot başka alana taşınamaz.');
    return this.update<ParkingSlot>(TENANT_COLLECTION.parkingSlots, 'slot', id, { ...dto, ...(dto.code ? { code: dto.code.trim().toUpperCase() } : {}) });
  }

  lanes(query: ParkingListQueryDto) { return this.list<ParkingLane>(TENANT_COLLECTION.parkingLanes, query, (item) => this.canAccessFacility(item.facilityId)); }
  async createLane(dto: CreateLaneDto) {
    this.assertFacilityAccess(dto.facilityId); const zone = await this.get<ParkingZone>(TENANT_COLLECTION.parkingZones, dto.zoneId);
    if (zone.facilityId !== dto.facilityId) this.invalid('Bölge tesise ait değil.');
    return this.create<ParkingLane>(TENANT_COLLECTION.parkingLanes, 'lane', { ...dto, active: dto.active ?? true, offlineEntryPolicy: 'cached_rules', offlineExitPolicy: 'allow_with_audit' });
  }
  async updateLane(id: string, dto: UpdateLaneDto) {
    const current = await this.get<ParkingLane>(TENANT_COLLECTION.parkingLanes, id); this.assertFacilityAccess(current.facilityId);
    if (dto.facilityId && dto.facilityId !== current.facilityId) this.invalid('Şerit başka tesise taşınamaz.');
    return this.update<ParkingLane>(TENANT_COLLECTION.parkingLanes, 'lane', id, dto);
  }

  tariffs(query: ParkingListQueryDto) { return this.list<ParkingTariff>(TENANT_COLLECTION.parkingTariffs, query, (item) => this.canAccessFacility(item.facilityId)); }
  async createTariff(dto: CreateTariffDto) {
    this.assertFacilityAccess(dto.facilityId); this.validateBands(dto.bands);
    return this.create<ParkingTariff>(TENANT_COLLECTION.parkingTariffs, 'tariff', { ...dto, zoneId: dto.zoneId ?? null, version: 1, currency: 'TRY', graceMinutes: dto.graceMinutes ?? 0, dailyCapKurus: dto.dailyCapKurus ?? null, active: dto.active ?? true });
  }
  async updateTariff(id: string, dto: UpdateTariffDto) {
    const current = await this.get<ParkingTariff>(TENANT_COLLECTION.parkingTariffs, id); this.assertFacilityAccess(current.facilityId);
    if (dto.version !== current.version) this.conflict('Tarife başka bir kullanıcı tarafından güncellendi.');
    if (dto.bands) this.validateBands(dto.bands);
    return this.update<ParkingTariff>(TENANT_COLLECTION.parkingTariffs, 'tariff', id, { ...dto, version: current.version + 1 });
  }

  sessions(query: ParkingListQueryDto) { return this.list<ParkingSession>(TENANT_COLLECTION.parkingSessions, query, (item) => this.canAccessFacility(item.facilityId)); }
  cashShifts(query: ParkingListQueryDto) { return this.list<ParkingCashShift>(TENANT_COLLECTION.parkingCashShifts, query, (item) => this.canAccessFacility(item.facilityId)); }
  payments(query: ParkingListQueryDto) { return this.list<ParkingPayment>(TENANT_COLLECTION.parkingPayments, query, (item) => this.canAccessFacility(item.facilityId)); }
  manualOverrides(query: ParkingListQueryDto) { return this.list<ParkingDoc>(TENANT_COLLECTION.parkingDeviceCommands, query, (item) => this.canAccessFacility(String((item as Record<string, unknown>)['facilityId'] ?? ''))); }

  async createEntry(dto: CreateEntryDto, key: string) {
    this.requireKey(key); this.assertFacilityAccess(dto.facilityId);
    const normalizedPlate = dto.plate ? normalizePlate(dto.plate) : null;
    if (!normalizedPlate && !dto.ticketCode) this.invalid('Plaka veya QR bilet gereklidir.');
    let matchedSubscriptionId: string | null = null;
    if (normalizedPlate) {
      const lookup = await this.lookupPlateInternal(dto.facilityId, normalizedPlate);
      if (lookup.blocked) throw new AppException(ErrorCode.PARKING_FORBIDDEN, `Bu plaka kara listede: ${lookup.blocked.reason}`);
      if (lookup.subscription && (!lookup.subscription.zoneId || lookup.subscription.zoneId === dto.zoneId)) {
        matchedSubscriptionId = lookup.subscription.id;
      }
    }
    const idempotencyRef = this.idempotencyRef(key);
    const facilityRef = this.ref(TENANT_COLLECTION.parkingFacilities, dto.facilityId);
    const zoneRef = this.ref(TENANT_COLLECTION.parkingZones, dto.zoneId);
    const slotRef = dto.slotId ? this.ref(TENANT_COLLECTION.parkingSlots, dto.slotId) : null;
    const laneRef = dto.laneId ? this.ref(TENANT_COLLECTION.parkingLanes, dto.laneId) : null;
    const sessionRef = this.collection(TENANT_COLLECTION.parkingSessions).doc();
    const result = await this.inTx(async (tx) => {
      const [idemSnap, facilitySnap, zoneSnap, slotSnap, laneSnap, activeSnap] = await Promise.all([
        tx.get(idempotencyRef), tx.get(facilityRef), tx.get(zoneRef),
        slotRef ? tx.get(slotRef) : Promise.resolve(null),
        laneRef ? tx.get(laneRef) : Promise.resolve(null),
        normalizedPlate ? tx.get(this.collection(TENANT_COLLECTION.parkingSessions).where('facilityId', '==', dto.facilityId).where('plate', '==', normalizedPlate)) : Promise.resolve(null),
      ]);
      if (idemSnap.exists) return idemSnap.data()?.['result'] as ParkingSession;
      const facility = facilitySnap.data() as ParkingFacility | undefined;
      const zone = zoneSnap.data() as ParkingZone | undefined;
      if (!facility || facility.deletedAt || !zone || zone.deletedAt || zone.facilityId !== dto.facilityId) this.notFound('Tesis veya bölge bulunamadı.');
      if (!facility.active || !zone.active) this.invalid('Tesis veya bölge aktif değil.');
      if (!zone.vehicleCategories.includes(dto.vehicleCategory)) this.invalid('Bu araç tipi seçili bölgede desteklenmiyor.');
      if (laneRef) {
        const lane = laneSnap?.data() as ParkingLane | undefined;
        if (!lane || lane.deletedAt || !lane.active || lane.facilityId !== dto.facilityId) this.invalid('Geçerli ve aktif bir şerit gereklidir.');
      }
      if (facility.occupied >= facility.capacity || zone.occupied >= zone.capacity) this.conflict('Otopark kapasitesi dolu.');
      if (activeSnap && activeSnap.docs.some((doc) => ['active', 'payment_due', 'paid', 'lost_ticket'].includes(String(doc.data()['status'])))) this.conflict('Bu plaka için aktif bir park oturumu zaten var.');
      const slot = slotSnap?.data() as ParkingSlot | undefined;
      if (zone.slotTracking && (!slot || slot.deletedAt || slot.zoneId !== zone.id || slot.status !== 'available')) this.conflict('Geçerli ve müsait bir slot gereklidir.');
      if (slotRef && (!slot || slot.deletedAt || slot.zoneId !== zone.id || slot.status !== 'available')) this.conflict('Seçilen slot geçerli veya müsait değil.');
      const now = dto.occurredAt ?? this.now();
      const session: ParkingSession = {
        ...createBaseFields(sessionRef.id, this.actor(), now), id: sessionRef.id, tenantId: this.tenant.getTenantId(),
        facilityId: dto.facilityId, zoneId: dto.zoneId, slotId: dto.slotId ?? null,
        entryLaneId: dto.laneId ?? null, exitLaneId: null, plate: normalizedPlate,
        ticketCode: dto.ticketCode ?? this.createTicket(sessionRef.id), vehicleCategory: dto.vehicleCategory,
        source: dto.source ?? 'operator', status: 'active', enteredAt: now, paidAt: null, exitedAt: null,
        quote: null, paidKurus: 0, subscriptionId: matchedSubscriptionId, cancelledAt: null, cancelReason: null, version: 1,
      };
      tx.create(sessionRef, session);
      tx.update(facilityRef, { occupied: facility.occupied + 1, ...touchBaseFields(this.actor(), now) });
      tx.update(zoneRef, { occupied: zone.occupied + 1, ...touchBaseFields(this.actor(), now) });
      if (slotRef) tx.update(slotRef, { status: 'occupied', activeSessionId: session.id, ...touchBaseFields(this.actor(), now) });
      tx.create(idempotencyRef, { keyHash: idempotencyRef.id, operation: 'entry', result: session, createdAt: now });
      this.auditTx(tx, 'entry.created', session.id, { facilityId: dto.facilityId, zoneId: dto.zoneId, plate: normalizedPlate, subscriptionId: matchedSubscriptionId }, now);
      return session;
    });
    return result;
  }

  async quoteSession(id: string, dto: QuoteSessionDto) {
    const existing = await this.get<ParkingSession>(TENANT_COLLECTION.parkingSessions, id); this.assertFacilityAccess(existing.facilityId);
    if (['exited', 'cancelled', 'manual_review'].includes(existing.status)) this.invalid('Kapalı oturum ücretlendirilemez.');
    const tariffs = await this.rows<ParkingTariff>(TENANT_COLLECTION.parkingTariffs);
    const tariff = tariffs.filter((item) => item.active && item.facilityId === existing.facilityId && (item.zoneId === null || item.zoneId === existing.zoneId) && item.vehicleCategories.includes(existing.vehicleCategory)).sort((a, b) => Number(b.zoneId !== null) - Number(a.zoneId !== null) || b.version - a.version)[0];
    const lookup = existing.plate ? await this.lookupPlateInternal(existing.facilityId, existing.plate) : null;
    const isExempt = !(dto.lostTicket ?? existing.status === 'lost_ticket') && Boolean(existing.subscriptionId || lookup?.subscription || lookup?.vip);
    if (!tariff && !isExempt) this.notFound('Uygun aktif tarife bulunamadı.');
    const exitAt = dto.exitAt ?? this.now();
    const quote = isExempt
      ? {
          currency: 'TRY' as const,
          durationMinutes: Math.max(0, Math.ceil((Date.parse(exitAt) - Date.parse(existing.enteredAt)) / 60_000)),
          graceMinutes: tariff?.graceMinutes ?? 0,
          subtotalKurus: 0,
          dailyCapApplied: false,
          totalKurus: 0,
          tariffId: tariff?.id ?? 'exempt',
          tariffVersion: tariff?.version ?? 1,
          calculatedAt: this.now(),
          lines: [{ label: lookup?.vip ? 'VIP muafiyeti' : 'Abonelik muafiyeti', amountKurus: 0 }],
        }
      : calculateParkingQuote(tariff!, { enteredAt: existing.enteredAt, exitedAt: exitAt, lostTicket: dto.lostTicket ?? existing.status === 'lost_ticket' });
    const sessionRef = this.ref(TENANT_COLLECTION.parkingSessions, id);
    return this.inTx(async (tx) => {
      const snap = await tx.get(sessionRef);
      const session = snap.data() as ParkingSession | undefined;
      if (!session || session.deletedAt) this.notFound('Kayıt bulunamadı.');
      if (['exited', 'cancelled', 'manual_review'].includes(session.status)) this.invalid('Kapalı oturum ücretlendirilemez.');
      const now = this.now();
      const paidEnough = quote.totalKurus <= session.paidKurus;
      const nextStatus = paidEnough ? 'paid' as const : session.status === 'lost_ticket' ? 'lost_ticket' as const : 'payment_due' as const;
      const patch = { quote, status: nextStatus, ...(paidEnough ? { paidAt: session.paidAt ?? now } : {}), version: session.version + 1, ...touchBaseFields(this.actor(), now) };
      tx.update(sessionRef, patch);
      this.auditTx(tx, 'session.quoted', id, { totalKurus: quote.totalKurus, tariffId: quote.tariffId }, now);
      return { ...session, ...patch };
    });
  }

  async markLostTicket(id: string, dto: LostTicketDto) {
    const session = await this.get<ParkingSession>(TENANT_COLLECTION.parkingSessions, id); this.assertFacilityAccess(session.facilityId);
    if (session.version !== dto.version) this.conflict('Oturum sürümü güncel değil.');
    const next = { status: 'lost_ticket', version: session.version + 1, ...touchBaseFields(this.actor()) };
    await this.ref(TENANT_COLLECTION.parkingSessions, id).update(next); await this.audit('session.lost_ticket', id, { reason: dto.reason });
    return this.quoteSession(id, { lostTicket: true });
  }

  async cancelSession(id: string, dto: CancelSessionDto) {
    const existing = await this.get<ParkingSession>(TENANT_COLLECTION.parkingSessions, id); this.assertFacilityAccess(existing.facilityId);
    if (existing.version !== dto.version) this.conflict('Oturum sürümü güncel değil.');
    if (existing.status === 'exited' || existing.status === 'cancelled') this.conflict('Kapalı veya iptal edilmiş oturum iptal edilemez.');
    const sessionRef = this.ref(TENANT_COLLECTION.parkingSessions, id);
    const facilityRef = this.ref(TENANT_COLLECTION.parkingFacilities, existing.facilityId);
    const zoneRef = this.ref(TENANT_COLLECTION.parkingZones, existing.zoneId);
    const slotRef = existing.slotId ? this.ref(TENANT_COLLECTION.parkingSlots, existing.slotId) : null;
    return this.inTx(async (tx) => {
      const [sessionSnap, facilitySnap, zoneSnap] = await Promise.all([tx.get(sessionRef), tx.get(facilityRef), tx.get(zoneRef)]);
      const latest = sessionSnap.data() as ParkingSession | undefined;
      const facility = facilitySnap.data() as ParkingFacility | undefined;
      const zone = zoneSnap.data() as ParkingZone | undefined;
      if (!latest || !facility || !zone || latest.version !== dto.version || latest.status === 'exited' || latest.status === 'cancelled') {
        this.conflict('Oturum iptal edilmeye uygun değil.');
      }
      const now = this.now();
      const result: ParkingSession = {
        ...latest, status: 'cancelled', cancelledAt: now, cancelReason: dto.reason.trim(),
        version: latest.version + 1, ...touchBaseFields(this.actor(), now),
      };
      tx.set(sessionRef, result);
      tx.update(facilityRef, { occupied: Math.max(0, facility.occupied - 1), ...touchBaseFields(this.actor(), now) });
      tx.update(zoneRef, { occupied: Math.max(0, zone.occupied - 1), ...touchBaseFields(this.actor(), now) });
      if (slotRef) tx.update(slotRef, { status: 'available', activeSessionId: null, ...touchBaseFields(this.actor(), now) });
      this.auditTx(tx, 'session.cancelled', id, { reason: dto.reason.trim(), previousStatus: latest.status }, now);
      return result;
    });
  }

  async createPayment(dto: CreatePaymentDto, key: string) {
    this.requireKey(key);
    const initial = await this.get<ParkingSession>(TENANT_COLLECTION.parkingSessions, dto.sessionId); this.assertFacilityAccess(initial.facilityId);
    if (dto.method === 'cash' && !dto.cashShiftId) this.invalid('Nakit ödeme için açık kasa vardiyası gereklidir.');
    const idem = this.idempotencyRef(key);
    const sessionRef = this.ref(TENANT_COLLECTION.parkingSessions, initial.id);
    const shiftRef = dto.cashShiftId ? this.ref(TENANT_COLLECTION.parkingCashShifts, dto.cashShiftId) : null;
    const payRef = this.collection(TENANT_COLLECTION.parkingPayments).doc();
    return this.inTx(async (tx) => {
      const [idemSnap, sessionSnap, shiftSnap] = await Promise.all([
        tx.get(idem), tx.get(sessionRef), shiftRef ? tx.get(shiftRef) : Promise.resolve(null),
      ]);
      if (idemSnap.exists) return idemSnap.data()?.['result'] as ParkingPayment;
      const data = sessionSnap.data() as ParkingSession | undefined;
      if (!data || data.deletedAt) this.notFound('Oturum bulunamadı.');
      if (!data.quote) this.invalid('Ödeme öncesi güncel fiyat teklifi oluşturulmalıdır.');
      if (data.version !== dto.version) this.conflict('Oturum sürümü güncel değil.');
      const remaining = Math.max(0, data.quote.totalKurus - data.paidKurus);
      if (dto.amountKurus !== remaining) this.invalid('Kısmi veya fazla ödeme desteklenmiyor.');
      if (shiftRef) {
        const shift = shiftSnap?.data() as ParkingCashShift | undefined;
        if (!shift || shift.deletedAt || shift.status !== 'open' || shift.facilityId !== data.facilityId) {
          this.invalid('Açık ve aynı tesise ait kasa vardiyası gereklidir.');
        }
      }
      const now = this.now();
      const payment: ParkingPayment = {
        ...createBaseFields(payRef.id, this.actor(), now), id: payRef.id, tenantId: this.tenant.getTenantId(),
        facilityId: data.facilityId, sessionId: data.id, subscriptionId: null, kind: 'parking',
        cashShiftId: dto.cashShiftId ?? null, method: dto.method, amountKurus: dto.amountKurus,
        currency: 'TRY', status: 'completed', refundedAt: null, refundReason: null,
      };
      tx.create(payRef, payment);
      tx.update(sessionRef, { status: 'paid', paidKurus: data.paidKurus + dto.amountKurus, paidAt: now, version: data.version + 1, ...touchBaseFields(this.actor(), now) });
      tx.create(idem, { keyHash: idem.id, operation: 'payment', result: payment, createdAt: now });
      this.auditTx(tx, 'payment.completed', payment.id, { sessionId: data.id, amountKurus: dto.amountKurus, method: dto.method }, now);
      return payment;
    });
  }

  async exitSession(id: string, dto: ExitSessionDto, key: string) {
    this.requireKey(key); const session = await this.get<ParkingSession>(TENANT_COLLECTION.parkingSessions, id); this.assertFacilityAccess(session.facilityId);
    if (session.version !== dto.version) this.conflict('Oturum sürümü güncel değil.');
    if (session.status !== 'paid') this.conflict('Ödeme tamamlanmadan çıkış yapılamaz.');
    const idem = this.idempotencyRef(key); const facilityRef = this.ref(TENANT_COLLECTION.parkingFacilities, session.facilityId); const zoneRef = this.ref(TENANT_COLLECTION.parkingZones, session.zoneId); const slotRef = session.slotId ? this.ref(TENANT_COLLECTION.parkingSlots, session.slotId) : null;
    return this.inTx(async (tx) => {
      const [idemSnap, sessionSnap, facilitySnap, zoneSnap] = await Promise.all([tx.get(idem), tx.get(this.ref(TENANT_COLLECTION.parkingSessions, id)), tx.get(facilityRef), tx.get(zoneRef)]);
      if (idemSnap.exists) return idemSnap.data()?.['result'];
      const latest = sessionSnap.data() as ParkingSession | undefined; const facility = facilitySnap.data() as ParkingFacility | undefined; const zone = zoneSnap.data() as ParkingZone | undefined;
      if (!latest || !facility || !zone || latest.version !== dto.version || latest.status !== 'paid') this.conflict('Oturum çıkışa uygun değil.');
      const now = dto.occurredAt ?? this.now(); const result = { ...latest, status: 'exited' as const, exitLaneId: dto.laneId ?? null, exitedAt: now, version: latest.version + 1, ...touchBaseFields(this.actor(), now) };
      tx.set(sessionSnap.ref, result); tx.update(facilityRef, { occupied: Math.max(0, facility.occupied - 1), ...touchBaseFields(this.actor(), now) }); tx.update(zoneRef, { occupied: Math.max(0, zone.occupied - 1), ...touchBaseFields(this.actor(), now) });
      if (slotRef) tx.update(slotRef, { status: 'available', activeSessionId: null, ...touchBaseFields(this.actor(), now) });
      tx.create(idem, { keyHash: idem.id, operation: 'exit', result, createdAt: now }); this.auditTx(tx, 'session.exited', id, { laneId: dto.laneId ?? null }, now); return result;
    });
  }

  async processAgentEvent(event: AgentEventDto, lane: ParkingLane, idempotencyKey: string) {
    this.assertFacilityAccess(lane.facilityId);
    if (event.kind === 'entry') {
      return this.createEntry({ facilityId: lane.facilityId, zoneId: lane.zoneId, laneId: lane.id, plate: event.plate, ticketCode: event.ticketCode, vehicleCategory: 'car', occurredAt: event.deviceTime, source: 'agent' }, idempotencyKey);
    }
    if (event.kind === 'manual_override') {
      await this.audit('agent.manual_override', event.eventId, { laneId: lane.id, facilityId: lane.facilityId, deviceTime: event.deviceTime, raw: event.raw ?? null });
      return { audited: true };
    }
    const plate = event.plate ? normalizePlate(event.plate) : null;
    const session = (await this.rows<ParkingSession>(TENANT_COLLECTION.parkingSessions)).find((item) => item.facilityId === lane.facilityId && ['active', 'payment_due', 'paid', 'lost_ticket'].includes(item.status) && (plate ? item.plate === plate : item.ticketCode === event.ticketCode));
    if (!session) {
      await this.audit('agent.exit.unmatched', event.eventId, { laneId: lane.id, facilityId: lane.facilityId, plate, ticketCode: event.ticketCode ?? null, deviceTime: event.deviceTime });
      return { manualReview: true, reason: 'session_not_found' };
    }
    if (session.status === 'paid') return this.exitSession(session.id, { version: session.version, laneId: lane.id, occurredAt: event.deviceTime }, idempotencyKey);
    const idem = this.idempotencyRef(idempotencyKey); const sessionRef = this.ref(TENANT_COLLECTION.parkingSessions, session.id); const facilityRef = this.ref(TENANT_COLLECTION.parkingFacilities, session.facilityId); const zoneRef = this.ref(TENANT_COLLECTION.parkingZones, session.zoneId); const slotRef = session.slotId ? this.ref(TENANT_COLLECTION.parkingSlots, session.slotId) : null;
    return this.inTx(async (tx) => {
      const [idemSnap, sessionSnap, facilitySnap, zoneSnap] = await Promise.all([tx.get(idem), tx.get(sessionRef), tx.get(facilityRef), tx.get(zoneRef)]);
      if (idemSnap.exists) return idemSnap.data()?.['result'];
      const latest = sessionSnap.data() as ParkingSession | undefined; const facility = facilitySnap.data() as ParkingFacility | undefined; const zone = zoneSnap.data() as ParkingZone | undefined;
      if (!latest || !facility || !zone) this.notFound('Agent çıkış kaydı için park oturumu bulunamadı.');
      const now = event.deviceTime || this.now(); const result = { ...latest, status: 'manual_review' as const, exitLaneId: lane.id, exitedAt: now, version: latest.version + 1, ...touchBaseFields(this.actor(), now) };
      tx.update(sessionRef, result); tx.update(facilityRef, { occupied: Math.max(0, facility.occupied - 1), ...touchBaseFields(this.actor(), now) }); tx.update(zoneRef, { occupied: Math.max(0, zone.occupied - 1), ...touchBaseFields(this.actor(), now) }); if (slotRef) tx.update(slotRef, { status: 'available', activeSessionId: null, ...touchBaseFields(this.actor(), now) });
      tx.create(idem, { keyHash: idem.id, operation: 'agent_fail_open_exit', result, createdAt: now }); this.auditTx(tx, 'agent.exit.fail_open', session.id, { laneId: lane.id, deviceTime: event.deviceTime, previousStatus: latest.status }, now); return result;
    });
  }

  async openCashShift(dto: OpenCashShiftDto) {
    this.assertFacilityAccess(dto.facilityId);
    const actor = this.actor();
    const ref = this.collection(TENANT_COLLECTION.parkingCashShifts).doc();
    return this.inTx(async (tx) => {
      const openSnap = await tx.get(
        this.collection(TENANT_COLLECTION.parkingCashShifts)
          .where('facilityId', '==', dto.facilityId)
          .where('openedBy', '==', actor)
          .where('status', '==', 'open'),
      );
      if (openSnap.docs.some((doc) => !doc.data()?.['deletedAt'])) {
        this.conflict('Kullanıcının bu tesiste açık kasa vardiyası var.');
      }
      const now = this.now();
      const shift: ParkingCashShift = {
        ...createBaseFields(ref.id, actor, now), id: ref.id, tenantId: this.tenant.getTenantId(),
        facilityId: dto.facilityId, openedBy: actor, openedAt: now, openingFloatKurus: dto.openingFloatKurus ?? 0,
        status: 'open', closedAt: null, expectedCashKurus: null, countedCashKurus: null, differenceKurus: null,
      };
      tx.create(ref, shift);
      this.auditTx(tx, 'cashShift.created', ref.id, { facilityId: dto.facilityId }, now);
      return shift;
    });
  }

  async closeCashShift(id: string, dto: CloseCashShiftDto) {
    const initial = await this.get<ParkingCashShift>(TENANT_COLLECTION.parkingCashShifts, id); this.assertFacilityAccess(initial.facilityId);
    const payments = await this.rows<ParkingPayment>(TENANT_COLLECTION.parkingPayments);
    const cash = payments.filter((item) => item.cashShiftId === id && item.method === 'cash' && item.status === 'completed').reduce((sum, item) => sum + item.amountKurus, 0);
    const shiftRef = this.ref(TENANT_COLLECTION.parkingCashShifts, id);
    return this.inTx(async (tx) => {
      const snap = await tx.get(shiftRef);
      const shift = snap.data() as ParkingCashShift | undefined;
      if (!shift || shift.deletedAt) this.notFound('Kayıt bulunamadı.');
      if (shift.status !== 'open') this.invalid('Kasa vardiyası zaten kapalı.');
      const now = this.now();
      const expected = shift.openingFloatKurus + cash;
      const updated: ParkingCashShift = {
        ...shift, status: 'closed', closedAt: now, expectedCashKurus: expected,
        countedCashKurus: dto.countedCashKurus, differenceKurus: dto.countedCashKurus - expected,
        ...touchBaseFields(this.actor(), now),
      };
      tx.set(shiftRef, updated);
      this.auditTx(tx, 'cashShift.closed', id, { expectedCashKurus: expected, countedCashKurus: dto.countedCashKurus, differenceKurus: updated.differenceKurus }, now);
      return updated;
    });
  }

  async refundPayment(id: string, dto: RefundPaymentDto, key: string) {
    this.requireKey(key);
    const initial = await this.get<ParkingPayment>(TENANT_COLLECTION.parkingPayments, id); this.assertFacilityAccess(initial.facilityId);
    const idem = this.idempotencyRef(key);
    const payRef = this.ref(TENANT_COLLECTION.parkingPayments, id);
    const sessionRef = initial.sessionId ? this.ref(TENANT_COLLECTION.parkingSessions, initial.sessionId) : null;
    return this.inTx(async (tx) => {
      const [idemSnap, paySnap, sessionSnap] = await Promise.all([
        tx.get(idem), tx.get(payRef), sessionRef ? tx.get(sessionRef) : Promise.resolve(null),
      ]);
      if (idemSnap.exists) return idemSnap.data()?.['result'] as ParkingPayment;
      const payment = paySnap.data() as ParkingPayment | undefined;
      if (!payment || payment.deletedAt) this.notFound('Ödeme bulunamadı.');
      if (payment.status === 'refunded') this.conflict('Ödeme zaten iade edilmiş.');
      const now = this.now();
      const result: ParkingPayment = { ...payment, status: 'refunded', refundedAt: now, refundReason: dto.reason.trim(), ...touchBaseFields(this.actor(), now) };
      tx.set(payRef, result);
      if (sessionRef && sessionSnap?.exists) {
        const session = sessionSnap.data() as ParkingSession;
        const nextPaid = Math.max(0, session.paidKurus - payment.amountKurus);
        const revertToDue = session.status === 'paid' && (!session.quote || nextPaid < session.quote.totalKurus);
        tx.update(sessionRef, {
          paidKurus: nextPaid,
          ...(revertToDue ? { status: 'payment_due', paidAt: null } : {}),
          version: session.version + 1,
          ...touchBaseFields(this.actor(), now),
        });
      }
      tx.create(idem, { keyHash: idem.id, operation: 'refund', result, createdAt: now });
      this.auditTx(tx, 'payment.refunded', id, { reason: dto.reason.trim(), amountKurus: payment.amountKurus, sessionId: payment.sessionId }, now);
      return result;
    });
  }

  async manualOverride(dto: ManualOverrideDto) {
    this.assertFacilityAccess(dto.facilityId);
    if (dto.action === 'price_adjustment') {
      if (!dto.sessionId) this.invalid('Fiyat düzeltmesi için oturum gereklidir.');
      const sessionRef = this.ref(TENANT_COLLECTION.parkingSessions, dto.sessionId);
      const updated = await this.inTx(async (tx) => {
        const snap = await tx.get(sessionRef);
        const session = snap.data() as ParkingSession | undefined;
        if (!session || session.deletedAt || session.facilityId !== dto.facilityId || !session.quote) this.invalid('Oturum veya fiyat teklifi geçersiz.');
        const now = this.now();
        const totalKurus = Math.max(0, session.quote.totalKurus + (dto.adjustmentKurus ?? 0));
        const nextQuote = { ...session.quote, totalKurus, lines: [...session.quote.lines, { label: `Manuel düzeltme: ${dto.reason}`, amountKurus: dto.adjustmentKurus ?? 0 }] };
        const paidEnough = totalKurus <= session.paidKurus;
        const nextStatus = paidEnough ? 'paid' as const : session.status === 'paid' ? 'payment_due' as const : session.status;
        const nextSession: ParkingSession = {
          ...session, quote: nextQuote, status: nextStatus,
          ...(paidEnough ? { paidAt: session.paidAt ?? now } : {}),
          version: session.version + 1, ...touchBaseFields(this.actor(), now),
        };
        tx.set(sessionRef, nextSession);
        this.auditTx(tx, 'manualOverride.price_adjustment', session.id, { reason: dto.reason, adjustmentKurus: dto.adjustmentKurus ?? 0, totalKurus }, now);
        return nextSession;
      });
      publishLive(this.tenant.getTenantId(), ['parking.ops'], { sessionId: updated.id });
      return updated;
    }
    const fields = { tenantId: this.tenant.getTenantId(), facilityId: dto.facilityId, laneId: dto.laneId ?? null, sessionId: dto.sessionId ?? null, action: dto.action, reason: dto.reason, adjustmentKurus: null, status: 'pending', version: 1 };
    // The agent's queue lives in D1 (polled every 2 s); Firestore only without D1.
    const id = this.collection(TENANT_COLLECTION.parkingDeviceCommands).doc().id;
    const queued = { ...createBaseFields(id, this.actor()), ...omitUndefined(fields), id, tenantId: this.tenant.getTenantId() } as unknown as ParkingDoc;
    if (await new ParkingDeviceStore(this.firebase).createCommand(this.tenant.getTenantId(), queued as unknown as ParkingDoc & { id: string })) { await this.audit('manualOverride.created', id, { laneId: dto.laneId ?? null, reason: dto.reason }); publishLive(this.tenant.getTenantId(), ['parking.ops'], { commandId: id }); return queued; }
    const command = await this.create<ParkingDoc>(TENANT_COLLECTION.parkingDeviceCommands, 'manualOverride', fields); return command;
  }

  // ------------------------------------------------------------------------------- Subscriptions

  subscriptionPlans(query: ParkingListQueryDto) {
    return this.list<ParkingSubscriptionPlan>(TENANT_COLLECTION.parkingSubscriptionPlans, query, (item) => this.canAccessFacility(item.facilityId));
  }

  async createSubscriptionPlan(dto: CreateSubscriptionPlanDto) {
    this.assertFacilityAccess(dto.facilityId);
    await this.get(TENANT_COLLECTION.parkingFacilities, dto.facilityId);
    if (dto.zoneId) {
      const zone = await this.get<ParkingZone>(TENANT_COLLECTION.parkingZones, dto.zoneId);
      if (zone.facilityId !== dto.facilityId) this.invalid('Bölge tesise ait değil.');
    }
    return this.create<ParkingSubscriptionPlan>(TENANT_COLLECTION.parkingSubscriptionPlans, 'subscriptionPlan', {
      facilityId: dto.facilityId, zoneId: dto.zoneId ?? null, name: dto.name.trim(),
      description: dto.description?.trim() || null, durationDays: dto.durationDays,
      priceKurus: dto.priceKurus, vehicleCategories: dto.vehicleCategories,
      maxPlates: dto.maxPlates ?? 1, active: dto.active ?? true,
    });
  }

  async updateSubscriptionPlan(id: string, dto: UpdateSubscriptionPlanDto) {
    const current = await this.get<ParkingSubscriptionPlan>(TENANT_COLLECTION.parkingSubscriptionPlans, id);
    this.assertFacilityAccess(current.facilityId);
    if (dto.facilityId && dto.facilityId !== current.facilityId) this.invalid('Paket başka tesise taşınamaz.');
    return this.update<ParkingSubscriptionPlan>(TENANT_COLLECTION.parkingSubscriptionPlans, 'subscriptionPlan', id, {
      ...dto,
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.description !== undefined ? { description: dto.description?.trim() || null } : {}),
    });
  }

  async subscriptions(query: ParkingListQueryDto) {
    const page = await this.list<ParkingSubscription>(TENANT_COLLECTION.parkingSubscriptions, query, (item) => this.canAccessFacility(item.facilityId));
    return { items: page.items.map((item) => this.toSubscriptionView(item)), nextCursor: page.nextCursor };
  }

  async lookupPlate(query: PlateLookupQueryDto) {
    this.assertFacilityAccess(query.facilityId);
    return this.lookupPlateInternal(query.facilityId, normalizePlate(query.plate));
  }

  async createSubscription(dto: CreateSubscriptionDto) {
    const plan = await this.get<ParkingSubscriptionPlan>(TENANT_COLLECTION.parkingSubscriptionPlans, dto.planId);
    this.assertFacilityAccess(plan.facilityId);
    if (!plan.active) this.invalid('Seçilen abonelik paketi aktif değil.');
    const plates = normalizePlates(dto.plates);
    if (!plates.length) this.invalid('En az bir geçerli plaka gereklidir.');
    if (plates.length > plan.maxPlates) this.invalid(`Bu paket en fazla ${plan.maxPlates} plaka destekler.`);
    const startsAt = dto.startsAt ?? this.now();
    const endsAt = addDays(startsAt, plan.durationDays);
    if (dto.payment) await this.validateSubscriptionPayment(plan.facilityId, dto.payment);
    const subRef = this.collection(TENANT_COLLECTION.parkingSubscriptions).doc();
    const now = this.now();
    const sub: ParkingSubscription = {
      ...createBaseFields(subRef.id, this.actor(), now), id: subRef.id, tenantId: this.tenant.getTenantId(),
      facilityId: plan.facilityId, planId: plan.id, planName: plan.name, zoneId: plan.zoneId,
      customerName: dto.customerName.trim(), phone: dto.phone?.trim() || null, email: dto.email?.trim() || null,
      plates, startsAt, endsAt, priceKurus: plan.priceKurus,
      totalPaidKurus: dto.payment ? plan.priceKurus : 0, renewals: 0,
      notes: dto.notes?.trim() || null, cancelledAt: null, cancelReason: null, version: 1,
    };
    await this.inTx(async (tx) => {
      tx.create(subRef, sub);
      if (dto.payment && plan.priceKurus > 0) this.recordSubscriptionPaymentTx(tx, sub, plan.priceKurus, dto.payment, now);
      this.auditTx(tx, 'subscription.created', sub.id, { facilityId: plan.facilityId, planId: plan.id, plates }, now);
    });
    return this.toSubscriptionView(sub);
  }

  async updateSubscription(id: string, dto: UpdateSubscriptionDto) {
    const current = await this.get<ParkingSubscription>(TENANT_COLLECTION.parkingSubscriptions, id);
    this.assertFacilityAccess(current.facilityId);
    if (dto.version !== current.version) this.conflict('Abonelik başka bir kullanıcı tarafından güncellendi.');
    const plan = await this.get<ParkingSubscriptionPlan>(TENANT_COLLECTION.parkingSubscriptionPlans, current.planId).catch(() => null);
    let plates = current.plates;
    if (dto.plates) {
      plates = normalizePlates(dto.plates);
      if (!plates.length) this.invalid('En az bir geçerli plaka gereklidir.');
      if (plan && plates.length > plan.maxPlates) this.invalid(`Bu paket en fazla ${plan.maxPlates} plaka destekler.`);
    }
    const updated = await this.update<ParkingSubscription>(TENANT_COLLECTION.parkingSubscriptions, 'subscription', id, {
      ...(dto.customerName !== undefined ? { customerName: dto.customerName.trim() } : {}),
      ...(dto.phone !== undefined ? { phone: dto.phone?.trim() || null } : {}),
      ...(dto.email !== undefined ? { email: dto.email?.trim() || null } : {}),
      ...(dto.notes !== undefined ? { notes: dto.notes?.trim() || null } : {}),
      plates, version: current.version + 1,
    });
    return this.toSubscriptionView(updated);
  }

  async renewSubscription(id: string, dto: RenewSubscriptionDto) {
    const current = await this.get<ParkingSubscription>(TENANT_COLLECTION.parkingSubscriptions, id);
    this.assertFacilityAccess(current.facilityId);
    if (current.cancelledAt) this.invalid('İptal edilmiş abonelik yenilenemez.');
    if (dto.version !== current.version) this.conflict('Abonelik sürümü güncel değil.');
    const plan = await this.get<ParkingSubscriptionPlan>(TENANT_COLLECTION.parkingSubscriptionPlans, current.planId).catch(() => null);
    const periodDays = plan?.durationDays ?? 30;
    const periodPrice = plan?.priceKurus ?? current.priceKurus;
    const totalCharge = periodPrice * dto.periods;
    if (dto.payment) await this.validateSubscriptionPayment(current.facilityId, dto.payment);
    const now = this.now();
    const baseStart = Date.parse(current.endsAt) > Date.now() ? current.endsAt : now;
    const endsAt = addDays(baseStart, periodDays * dto.periods);
    const subRef = this.ref(TENANT_COLLECTION.parkingSubscriptions, id);
    const updated = await this.inTx(async (tx) => {
      const snap = await tx.get(subRef);
      const latest = snap.data() as ParkingSubscription | undefined;
      if (!latest || latest.deletedAt || latest.version !== dto.version) this.conflict('Abonelik sürümü güncel değil.');
      const next: ParkingSubscription = {
        ...latest, endsAt, priceKurus: periodPrice,
        totalPaidKurus: latest.totalPaidKurus + (dto.payment ? totalCharge : 0),
        renewals: latest.renewals + dto.periods, version: latest.version + 1,
        ...touchBaseFields(this.actor(), now),
      };
      tx.set(subRef, next);
      if (dto.payment && totalCharge > 0) this.recordSubscriptionPaymentTx(tx, next, totalCharge, dto.payment, now);
      this.auditTx(tx, 'subscription.renewed', id, { periods: dto.periods, endsAt, totalCharge }, now);
      return next;
    });
    return this.toSubscriptionView(updated);
  }

  async cancelSubscription(id: string, dto: CancelSubscriptionDto) {
    const current = await this.get<ParkingSubscription>(TENANT_COLLECTION.parkingSubscriptions, id);
    this.assertFacilityAccess(current.facilityId);
    if (current.cancelledAt) this.conflict('Abonelik zaten iptal edilmiş.');
    if (dto.version !== current.version) this.conflict('Abonelik sürümü güncel değil.');
    const now = this.now();
    const updated = await this.update<ParkingSubscription>(TENANT_COLLECTION.parkingSubscriptions, 'subscription', id, {
      cancelledAt: now, cancelReason: dto.reason.trim(), version: current.version + 1,
    });
    return this.toSubscriptionView(updated);
  }

  // --------------------------------------------------------------------------------- Plate Rules

  plateRules(query: ParkingListQueryDto) {
    return this.list<ParkingPlateRule>(TENANT_COLLECTION.parkingPlateRules, query, (item) => !item.facilityId || this.canAccessFacility(item.facilityId));
  }

  async createPlateRule(dto: CreatePlateRuleDto) {
    if (dto.facilityId) {
      this.assertFacilityAccess(dto.facilityId);
      await this.get(TENANT_COLLECTION.parkingFacilities, dto.facilityId);
    }
    const plate = normalizePlate(dto.plate);
    if (plate.length < 2) this.invalid('Geçerli bir plaka girin.');
    return this.create<ParkingPlateRule>(TENANT_COLLECTION.parkingPlateRules, 'plateRule', {
      facilityId: dto.facilityId ?? null, plate, kind: dto.kind,
      reason: dto.reason.trim(), expiresAt: dto.expiresAt ?? null, active: true,
    });
  }

  async deletePlateRule(id: string) {
    const current = await this.get<ParkingPlateRule>(TENANT_COLLECTION.parkingPlateRules, id);
    if (current.facilityId) this.assertFacilityAccess(current.facilityId);
    await this.ref(TENANT_COLLECTION.parkingPlateRules, id).update({ deletedAt: this.now(), deletedBy: this.actor(), active: false, ...touchBaseFields(this.actor()) });
    await this.audit('plateRule.deleted', id, { plate: current.plate, kind: current.kind });
    return { id };
  }

  // -------------------------------------------------------------------------------- Daily Report

  async dailyReport(query: DailyReportQueryDto): Promise<ParkingDailyReport> {
    const date = query.date ?? istanbulDateString();
    if (query.facilityId) this.assertFacilityAccess(query.facilityId);
    const [facilities, sessions, payments] = await Promise.all([
      this.rows<ParkingFacility>(TENANT_COLLECTION.parkingFacilities),
      this.rows<ParkingSession>(TENANT_COLLECTION.parkingSessions),
      this.rows<ParkingPayment>(TENANT_COLLECTION.parkingPayments),
    ]);
    const allowedIds = new Set(facilities.filter((item) => this.canAccessFacility(item.id)).map((item) => item.id));
    const wanted = query.facilityId ? new Set([query.facilityId]) : allowedIds;
    const scopedSessions = sessions.filter((item) => wanted.has(item.facilityId));
    const dayEntries = scopedSessions.filter((item) => istanbulDateString(item.enteredAt) === date);
    const dayExits = scopedSessions.filter((item) => item.exitedAt && istanbulDateString(item.exitedAt) === date);
    const dayPayments = payments.filter((item) => wanted.has(item.facilityId) && istanbulDateString(item.createdAt) === date);
    const completed = dayPayments.filter((item) => item.status === 'completed');
    const refunded = dayPayments.filter((item) => item.status === 'refunded');

    const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, entries: 0, exits: 0 }));
    for (const s of dayEntries) hourly[istanbulHour(s.enteredAt)].entries += 1;
    for (const s of dayExits) if (s.exitedAt) hourly[istanbulHour(s.exitedAt)].exits += 1;

    const stayMinutes = dayExits
      .map((s) => Math.max(0, Math.round((Date.parse(s.exitedAt!) - Date.parse(s.enteredAt)) / 60_000)))
      .filter((m) => Number.isFinite(m));
    const averageStayMinutes = stayMinutes.length ? Math.round(stayMinutes.reduce((a, b) => a + b, 0) / stayMinutes.length) : 0;

    const parkingKurus = completed.filter((p) => p.kind !== 'subscription').reduce((s, p) => s + p.amountKurus, 0);
    const subscriptionKurus = completed.filter((p) => p.kind === 'subscription').reduce((s, p) => s + p.amountKurus, 0);
    const cashKurus = completed.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amountKurus, 0);
    const posKurus = completed.filter((p) => p.method === 'external_pos').reduce((s, p) => s + p.amountKurus, 0);
    const transferKurus = completed.filter((p) => p.method === 'bank_transfer').reduce((s, p) => s + p.amountKurus, 0);
    const refundedKurus = refunded.reduce((s, p) => s + p.amountKurus, 0);

    return {
      date,
      facilityId: query.facilityId ?? null,
      entries: dayEntries.length,
      exits: dayExits.length,
      subscriberEntries: dayEntries.filter((s) => Boolean(s.subscriptionId)).length,
      lostTickets: dayEntries.filter((s) => s.status === 'lost_ticket').length,
      cancelled: dayEntries.filter((s) => s.status === 'cancelled').length,
      manualReview: dayExits.filter((s) => s.status === 'manual_review').length,
      openSessions: scopedSessions.filter((s) => ['active', 'payment_due', 'paid', 'lost_ticket'].includes(s.status)).length,
      averageStayMinutes,
      revenue: {
        totalKurus: parkingKurus + subscriptionKurus,
        parkingKurus,
        subscriptionKurus,
        cashKurus,
        posKurus,
        transferKurus,
        refundedKurus,
        paymentCount: completed.length,
      },
      hourly,
    };
  }

  async live(query: LiveQueryDto) {
    this.assertFacilityAccess(query.facilityId);
    const since = query.cursor ? new Date(Buffer.from(query.cursor, 'base64url').toString('utf8')).toISOString() : new Date(Date.now() - 60_000).toISOString();
    const cursorAt = this.now();
    const tenantId = this.tenant.getTenantId();
    const [sessions, agents, payments, lanes, facility, presence] = await Promise.all([
      this.rows<ParkingSession>(TENANT_COLLECTION.parkingSessions),
      this.rows<ParkingDoc>(TENANT_COLLECTION.parkingDeviceAgents),
      this.rows<ParkingPayment>(TENANT_COLLECTION.parkingPayments),
      this.rows<ParkingLane>(TENANT_COLLECTION.parkingLanes),
      this.get<ParkingFacility>(TENANT_COLLECTION.parkingFacilities, query.facilityId),
      readPresence(tenantId),
    ]);
    const facilityLaneIds = new Set(lanes.filter((lane) => lane.facilityId === query.facilityId).map((lane) => lane.id));
    const mergedAgents = agents
      .map(
        (item): Record<string, unknown> => ({
          ...withPresence(item as unknown as Record<string, unknown>, presence?.[`parking-agent:${item.id}`], ['lastSeenAt']),
          tokenHash: undefined,
        }),
      )
      .filter((record) => {
        const assigned = (record['laneIds'] as string[] | undefined)?.some((laneId) => facilityLaneIds.has(laneId));
        const lastSeenAt = String(record['lastSeenAt'] ?? '');
        const updatedAt = String(record['updatedAt'] ?? '');
        const touchedAt = lastSeenAt > updatedAt ? lastSeenAt : updatedAt;
        return Boolean(assigned) && touchedAt >= since;
      });
    return {
      cursor: Buffer.from(cursorAt).toString('base64url'),
      facility,
      sessions: sessions.filter((item) => item.facilityId === query.facilityId && item.updatedAt >= since),
      payments: payments.filter((item) => item.facilityId === query.facilityId && item.updatedAt >= since),
      agents: mergedAgents,
    };
  }

  async softDelete(name: string, id: string) {
    const current = await this.get<ParkingDoc>(name, id); const record = current as unknown as Record<string, unknown>; const facilityId = name === TENANT_COLLECTION.parkingFacilities ? id : String(record['facilityId']); this.assertFacilityAccess(facilityId);
    if (['occupied', 'active', 'payment_due', 'paid'].includes(String(record['status'] ?? ''))) this.conflict('Aktif veya dolu kayıt silinemez.');
    if ((name === TENANT_COLLECTION.parkingFacilities || name === TENANT_COLLECTION.parkingZones) && Number(record['occupied'] ?? 0) > 0) this.conflict('İçinde araç bulunan tesis veya bölge silinemez.');
    await this.ref(name, id).update({ deletedAt: this.now(), deletedBy: this.actor(), ...touchBaseFields(this.actor()) }); await this.audit('record.deleted', id, { collection: name }); return { id };
  }

  verifyTicket(value: string): boolean {
    const parts = value.split('.'); if (parts.length !== 3 || parts[0] !== 'ODP') return false;
    const expected = this.ticketSignature(parts[1]); const actual = Buffer.from(parts[2]); const wanted = Buffer.from(expected); return actual.length === wanted.length && timingSafeEqual(actual, wanted);
  }

  private async list<T extends ParkingDoc>(name: string, query: ParkingListQueryDto, scope: (item: T) => boolean) {
    const rows = (await this.rows<T>(name)).filter(scope).filter((item) => { const record = item as unknown as Record<string, unknown>; return (!query.facilityId || record['facilityId'] === query.facilityId || item.id === query.facilityId) && (!query.zoneId || record['zoneId'] === query.zoneId) && (!query.status || record['status'] === query.status) && (!query.search || JSON.stringify(item).toLocaleLowerCase('tr').includes(query.search.toLocaleLowerCase('tr'))); }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const limit = query.limit ?? 20; const start = query.cursor ? Number(Buffer.from(query.cursor, 'base64url').toString('utf8')) || 0 : 0; const items = rows.slice(start, start + limit); return { items, nextCursor: start + limit < rows.length ? Buffer.from(String(start + limit)).toString('base64url') : null };
  }
  private async rows<T extends ParkingDoc>(name: string): Promise<T[]> { const snapshot = await liveSnapshot(this.collection(name)); return snapshot.docs.map((doc) => ({ ...(doc.data() as T), id: doc.id })).filter((item) => !item.deletedAt); }
  private async get<T extends ParkingDoc>(name: string, id: string): Promise<T> { const snapshot = await this.ref(name, id).get(); const value = snapshot.exists ? ({ ...(snapshot.data() as T), id: snapshot.id } as T) : null; if (!value || value.deletedAt) this.notFound('Kayıt bulunamadı.'); return value; }
  private async create<T extends ParkingDoc>(name: string, entity: string, fields: object): Promise<T> { const ref = this.collection(name).doc(); const item = { ...createBaseFields(ref.id, this.actor()), ...omitUndefined(fields as Record<string, unknown>), id: ref.id, tenantId: this.tenant.getTenantId() } as unknown as T; await ref.set(item); await this.audit(`${entity}.created`, ref.id, {}); return item; }
  private async update<T extends ParkingDoc>(name: string, entity: string, id: string, fields: object): Promise<T> { const current = await this.get<T>(name, id); const item = { ...current, ...omitUndefined(fields as Record<string, unknown>), ...touchBaseFields(this.actor()) } as T; await this.ref(name, id).set(item); await this.audit(`${entity}.updated`, id, {}); return item; }
  private idempotencyRef(key: string) { return this.ref(TENANT_COLLECTION.parkingIdempotencyKeys, createHash('sha256').update(key).digest('hex')); }
  private requireKey(key: string) { if (!key || key.length < 8 || key.length > 200) this.invalid('Geçerli Idempotency-Key başlığı gereklidir.'); }
  private createTicket(sessionId: string) { const payload = `${sessionId}-${randomBytes(5).toString('base64url')}`; return `ODP.${payload}.${this.ticketSignature(payload)}`; }
  private ticketSignature(payload: string) {
    const secret = process.env.PARKING_TICKET_SECRET || process.env.FIREBASE_PRIVATE_KEY;
    if (!secret && process.env.NODE_ENV === 'production') {
      throw new AppException(ErrorCode.PARKING_INVALID, 'PARKING_TICKET_SECRET is required in production.');
    }
    return createHmac('sha256', secret || 'odivonpark-local-development').update(payload).digest('base64url').slice(0, 22);
  }
  private canAccessFacility(id: string): boolean { const user = this.tenant.getStore(); return user.role === 'owner' || user.allBranches === true || (user.branchIds ?? []).includes(id); }
  private assertFacilityAccess(id: string) { if (!this.canAccessFacility(id)) throw new AppException(ErrorCode.PARKING_FORBIDDEN, 'Bu otoparka erişim yetkiniz yok.'); }
  private validateBands(bands: Array<{ fromMinute: number; toMinute?: number | null; priceKurus: number }>) {
    const sorted = [...bands].sort((a, b) => a.fromMinute - b.fromMinute);
    if (
      !sorted.length ||
      sorted[0].fromMinute !== 1 ||
      sorted.some((band, index) => (band.toMinute !== null && band.toMinute !== undefined && band.toMinute < band.fromMinute) || (index > 0 && sorted[index - 1].toMinute !== null && sorted[index - 1].toMinute !== undefined && sorted[index - 1].toMinute !== band.fromMinute - 1)) ||
      (sorted.at(-1)?.toMinute ?? null) !== null
    ) {
      this.invalid('Tarife bantları 1. dakikadan başlamalı, kesintisiz olmalı ve son bant açık uçlu olmalıdır.');
    }
  }

  private toSubscriptionView(item: ParkingSubscription, nowMs = Date.now()): ParkingSubscriptionView {
    const starts = Date.parse(item.startsAt);
    const ends = Date.parse(item.endsAt);
    const daysLeft = Math.ceil((ends - nowMs) / 86_400_000);
    let state: SubscriptionState;
    if (item.cancelledAt) state = 'cancelled';
    else if (nowMs < starts) state = 'scheduled';
    else if (nowMs > ends) state = 'expired';
    else if (daysLeft <= 7) state = 'expiring';
    else state = 'active';
    return { ...item, state, daysLeft: Math.max(0, daysLeft) };
  }

  private async lookupPlateInternal(facilityId: string, plate: string) {
    const [subs, rules] = await Promise.all([
      this.rows<ParkingSubscription>(TENANT_COLLECTION.parkingSubscriptions),
      this.rows<ParkingPlateRule>(TENANT_COLLECTION.parkingPlateRules),
    ]);
    const nowMs = Date.now();
    const activeSubs = subs
      .filter((s) => s.facilityId === facilityId && s.plates.includes(plate))
      .map((s) => this.toSubscriptionView(s, nowMs))
      .filter((s) => s.state === 'active' || s.state === 'expiring');
    const activeRules = rules.filter((r) => r.active && r.plate === plate && (!r.facilityId || r.facilityId === facilityId) && (!r.expiresAt || Date.parse(r.expiresAt) > nowMs));
    return {
      plate,
      subscription: activeSubs[0] ?? null,
      blocked: activeRules.find((r) => r.kind === 'blocked') ?? null,
      vip: activeRules.find((r) => r.kind === 'vip') ?? null,
    };
  }

  private async validateSubscriptionPayment(facilityId: string, payment: SubscriptionPaymentDto) {
    if (payment.method === 'cash' && !payment.cashShiftId) {
      this.invalid('Nakit tahsilat için açık kasa vardiyası gereklidir.');
    }
    if (payment.cashShiftId) {
      const shift = await this.get<ParkingCashShift>(TENANT_COLLECTION.parkingCashShifts, payment.cashShiftId);
      if (shift.status !== 'open' || shift.facilityId !== facilityId) {
        this.invalid('Açık ve aynı tesise ait kasa vardiyası gereklidir.');
      }
    }
  }

  private recordSubscriptionPaymentTx(tx: Transaction, sub: ParkingSubscription, amountKurus: number, payment: SubscriptionPaymentDto, now: string) {
    const payRef = this.collection(TENANT_COLLECTION.parkingPayments).doc();
    const record: ParkingPayment = {
      ...createBaseFields(payRef.id, this.actor(), now), id: payRef.id, tenantId: this.tenant.getTenantId(),
      facilityId: sub.facilityId, sessionId: null, subscriptionId: sub.id, kind: 'subscription',
      cashShiftId: payment.cashShiftId ?? null, method: payment.method, amountKurus,
      currency: 'TRY', status: 'completed', refundedAt: null, refundReason: null,
    };
    tx.create(payRef, record);
    this.auditTx(tx, 'payment.completed', record.id, { subscriptionId: sub.id, amountKurus, method: payment.method }, now);
  }
  private async audit(action: string, entityId: string, details: Record<string, unknown>) {
    await this.storeAudit({ tenantId: this.tenant.getTenantId(), action, entityId, details, actorId: this.actor(), createdAt: this.now() });
  }

  private storeAudit(entry: Record<string, unknown>) {
    return writeAuditLog(this.collection(TENANT_COLLECTION.parkingAuditLogs), TENANT_COLLECTION.parkingAuditLogs, this.tenant.getTenantId(), entry);
  }

  /**
   * Audit entries made inside a transaction. With D1 they cannot be part of it: they are collected
   * per attempt (a retried attempt starts over) and stored once the transaction committed.
   */
  private readonly txAudits = new WeakMap<Transaction, Record<string, unknown>[]>();

  private async inTx<T>(run: (tx: Transaction) => Promise<T>): Promise<T> {
    let audits: Record<string, unknown>[] = [];
    const result = await this.firebase.db.runTransaction(async (tx) => {
      audits = [];
      if (opsDatabase()) this.txAudits.set(tx, audits);
      return run(tx);
    });
    for (const entry of audits) {
      await this.storeAudit(entry).catch((error: unknown) => console.error('Parking audit entry not stored', error));
    }
    return result;
  }

  private auditTx(tx: Transaction, action: string, entityId: string, details: Record<string, unknown>, now: string) {
    const entry = { tenantId: this.tenant.getTenantId(), action, entityId, details, actorId: this.actor(), createdAt: now };
    const pending = this.txAudits.get(tx);
    if (pending) {
      pending.push(entry);
      return;
    }
    const ref = this.collection(TENANT_COLLECTION.parkingAuditLogs).doc();
    tx.create(ref, { id: ref.id, ...entry });
  }
  private invalid(message: string): never { throw new AppException(ErrorCode.PARKING_INVALID, message); }
  private conflict(message: string): never { throw new AppException(ErrorCode.PARKING_CONFLICT, message); }
  private notFound(message: string): never { throw new AppException(ErrorCode.PARKING_NOT_FOUND, message); }
}

export function normalizePlate(value: string): string { return value.toLocaleUpperCase('tr-TR').replace(/[^A-Z0-9]/g, '').slice(0, 16); }

function normalizePlates(values: string[]): string[] {
  return [...new Set(values.map((v) => normalizePlate(v)).filter((v) => v.length >= 2))];
}

function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 86_400_000).toISOString();
}

function istanbulDateString(iso?: string): string {
  const ms = iso ? Date.parse(iso) : Date.now();
  return new Date(ms + 3 * 3_600_000).toISOString().slice(0, 10);
}

function istanbulHour(iso: string): number {
  return new Date(Date.parse(iso) + 3 * 3_600_000).getUTCHours();
}
