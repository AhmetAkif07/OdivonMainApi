import { Injectable } from '@nestjs/common';
import { auditForEntity, latestAuditLogs, writeAuditLog } from '../../shared/audit/audit-log-store';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { tenantCollectionPath } from '../../shared/firebase/firestore-path';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import {
  KIDS_AUDIT_EVENTS,
  KIDS_COLLECTIONS,
  KIDS_PLAN_LIMITS,
} from './kids.constants';
import {
  CompleteKidsOnboardingDto,
  CreateKidsRecordDto,
  KidsListQueryDto,
  UpdateKidsRecordDto,
  UpdateKidsSettingsDto,
} from './kids.dto';
import { KidsRecord, KidsWorkspaceSettings } from './kids.types';

const DEFAULT_SETTINGS: KidsWorkspaceSettings = {
  companyName: '',
  region: 'Türkiye',
  notifications: {
    criticalAlerts: true,
    weeklyDigest: true,
    productUpdates: false,
  },
  updatedAt: null,
  updatedBy: null,
};

@Injectable()
export class KidsRepository {
  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenant: TenantContext,
  ) {}

  async list(query: KidsListQueryDto) {
    const snapshot = await this.collection(KIDS_COLLECTIONS.records).get();
    const search = query.search?.trim().toLocaleLowerCase('tr-TR');
    const rows = snapshot.docs
      .map((doc) => ({ ...(doc.data() as KidsRecord), id: doc.id }))
      .filter((item) => Boolean(item.archivedAt) === query.archived)
      .filter((item) => !query.kind || item.kind === query.kind)
      .filter((item) => !query.status || item.status === query.status)
      .filter(
        (item) =>
          !search ||
          `${item.name} ${item.code} ${item.location} ${item.category ?? ''} ${item.manufacturer ?? ''} ${item.owner ?? ''}`
            .toLocaleLowerCase('tr-TR')
            .includes(search),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const start = query.cursor
      ? Number(Buffer.from(query.cursor, 'base64url').toString('utf8')) || 0
      : 0;
    const items = rows.slice(start, start + query.limit);
    return {
      items,
      total: rows.length,
      nextCursor:
        start + query.limit < rows.length
          ? Buffer.from(String(start + query.limit)).toString('base64url')
          : null,
    };
  }

  async get(id: string): Promise<KidsRecord> {
    const snapshot = await this.collection(KIDS_COLLECTIONS.records).doc(id).get();
    if (!snapshot.exists) {
      throw new AppException(
        ErrorCode.COMPLIANCE_RECORD_NOT_FOUND,
        'Çocuk ürünü uyumluluk kaydı bulunamadı.',
      );
    }
    return { ...(snapshot.data() as KidsRecord), id: snapshot.id };
  }

  async create(dto: CreateKidsRecordDto): Promise<KidsRecord> {
    await this.assertCapacity();
    const now = new Date().toISOString();
    const ref = this.collection(KIDS_COLLECTIONS.records).doc();
    const record: KidsRecord = {
      id: ref.id,
      tenantId: this.tenant.getTenantId(),
      kind: dto.kind,
      name: dto.name.trim(),
      code: dto.code.trim(),
      category: dto.category?.trim() || null,
      location: dto.location.trim(),
      department: dto.department?.trim() || null,
      primaryValue: dto.primaryValue?.trim() || null,
      secondaryValue: dto.secondaryValue?.trim() || null,
      manufacturer: dto.manufacturer?.trim() || null,
      serialNumber: dto.serialNumber?.trim() || null,
      owner: dto.owner?.trim() || null,
      dueDate: dto.dueDate?.trim() || null,
      priority: dto.priority ?? 'normal',
      reference: dto.reference?.trim() || null,
      notes: dto.notes?.trim() || null,
      documentRefs: dto.documentRefs?.map((item) => item.trim()).filter(Boolean) ?? [],
      status: dto.status ?? 'draft',
      version: 1,
      createdAt: now,
      createdBy: this.tenant.getUserId(),
      updatedAt: now,
      updatedBy: this.tenant.getUserId(),
      archivedAt: null,
      archivedBy: null,
    };
    this.validateApproved(record);
    await ref.set(record);
    await this.writeEvidence(record, KIDS_AUDIT_EVENTS.created);
    return record;
  }

  async update(id: string, dto: UpdateKidsRecordDto): Promise<KidsRecord> {
    const current = await this.get(id);
    if (current.archivedAt) {
      throw new AppException(
        ErrorCode.COMPLIANCE_RECORD_CONFLICT,
        'Arşivlenmiş çocuk ürünü kaydı güncellenemez.',
      );
    }
    if (current.version !== dto.expectedVersion) {
      throw new AppException(
        ErrorCode.COMPLIANCE_RECORD_CONFLICT,
        'Kayıt başka bir kullanıcı tarafından güncellendi.',
      );
    }
    const now = new Date().toISOString();
    const { expectedVersion: _expectedVersion, ...changes } = dto;
    const record: KidsRecord = {
      ...current,
      ...changes,
      name: dto.name?.trim() ?? current.name,
      code: dto.code?.trim() ?? current.code,
      category: dto.category !== undefined ? dto.category.trim() || null : current.category,
      location: dto.location?.trim() ?? current.location,
      department: dto.department !== undefined ? dto.department.trim() || null : current.department,
      primaryValue:
        dto.primaryValue !== undefined ? dto.primaryValue.trim() || null : current.primaryValue,
      secondaryValue:
        dto.secondaryValue !== undefined
          ? dto.secondaryValue.trim() || null
          : current.secondaryValue,
      manufacturer:
        dto.manufacturer !== undefined ? dto.manufacturer.trim() || null : current.manufacturer,
      serialNumber:
        dto.serialNumber !== undefined ? dto.serialNumber.trim() || null : current.serialNumber,
      owner: dto.owner !== undefined ? dto.owner.trim() || null : current.owner,
      dueDate: dto.dueDate !== undefined ? dto.dueDate.trim() || null : current.dueDate,
      reference: dto.reference !== undefined ? dto.reference.trim() || null : current.reference,
      notes: dto.notes !== undefined ? dto.notes.trim() || null : current.notes,
      documentRefs:
        dto.documentRefs?.map((item) => item.trim()).filter(Boolean) ?? current.documentRefs,
      version: current.version + 1,
      updatedAt: now,
      updatedBy: this.tenant.getUserId(),
    };
    this.validateApproved(record);
    await this.collection(KIDS_COLLECTIONS.records).doc(id).set(record);
    await this.writeEvidence(record, KIDS_AUDIT_EVENTS.updated);
    return record;
  }

  archive(id: string): Promise<KidsRecord> {
    return this.setArchive(id, true);
  }

  restore(id: string): Promise<KidsRecord> {
    return this.setArchive(id, false);
  }

  async dashboard() {
    const records = (await this.collection(KIDS_COLLECTIONS.records).get()).docs
      .map((doc) => doc.data() as KidsRecord)
      .filter((row) => !row.archivedAt);
    const today = new Date().toISOString().slice(0, 10);
    const upcoming = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

    const expiredReports = records.filter((row) => {
      const date = row.dueDate?.slice(0, 10);
      return row.kind === 'test-reports' && Boolean(date && date < today);
    }).length;

    const dueSoon = records.filter((row) => {
      const date = row.dueDate?.slice(0, 10);
      return Boolean(date && date >= today && date <= upcoming);
    }).length;

    const blocked = records.filter(
      (row) =>
        row.status === 'blocked' ||
        (row.kind === 'test-reports' && Boolean(row.dueDate && row.dueDate.slice(0, 10) < today)),
    ).length;

    const actionRequired = records.filter((row) =>
      ['pending', 'draft', 'blocked'].includes(row.status),
    ).length;

    const ready = records.filter((row) => ['active', 'approved'].includes(row.status)).length;

    return {
      total: records.length,
      products: records.filter((row) => row.kind === 'products').length,
      ageGrades: records.filter((row) => row.kind === 'age-grades').length,
      testReports: records.filter((row) => row.kind === 'test-reports').length,
      warnings: records.filter((row) => row.kind === 'warnings').length,
      traceability: records.filter((row) => row.kind === 'traceability').length,
      ready,
      blocked,
      expiredReports,
      dueSoon,
      actionRequired,
      complianceScore: records.length
        ? Math.round(((records.length - actionRequired) / records.length) * 100)
        : 100,
    };
  }

  async audit(recordId: string) {
    await this.get(recordId);
    return auditForEntity(
      this.collection(KIDS_COLLECTIONS.audit),
      KIDS_COLLECTIONS.audit,
      this.tenant.getTenantId(),
      recordId,
    );
  }

  async allAudit(limit = 100) {
    return latestAuditLogs(
      this.collection(KIDS_COLLECTIONS.audit),
      KIDS_COLLECTIONS.audit,
      this.tenant.getTenantId(),
      Math.min(Math.max(limit, 1), 200),
    );
  }

  async entitlements() {
    const tenant = (
      await this.firebase.db.doc(`tenants/${this.tenant.getTenantId()}`).get()
    ).data() as { planId?: string; membershipStatus?: string } | undefined;
    const planId = tenant?.membershipStatus === 'trial' ? 'pro' : tenant?.planId;
    const normalized =
      planId === 'starter' || planId === 'pro' || planId === 'enterprise' ? planId : 'enterprise';
    const records = (await this.collection(KIDS_COLLECTIONS.records).get()).docs.filter(
      (doc) => !doc.data()['archivedAt'],
    ).length;
    return { planId: normalized, ...KIDS_PLAN_LIMITS[normalized], usage: { records } };
  }

  async getSettings(): Promise<KidsWorkspaceSettings> {
    const snapshot = await this.firebase.db.doc(`tenants/${this.tenant.getTenantId()}`).get();
    const data = snapshot.data() as
      | { name?: string; kidsSettings?: Partial<KidsWorkspaceSettings> }
      | undefined;
    const saved = data?.kidsSettings;
    return {
      companyName: saved?.companyName || data?.name || DEFAULT_SETTINGS.companyName,
      region: saved?.region || DEFAULT_SETTINGS.region,
      notifications: {
        criticalAlerts:
          saved?.notifications?.criticalAlerts ?? DEFAULT_SETTINGS.notifications.criticalAlerts,
        weeklyDigest:
          saved?.notifications?.weeklyDigest ?? DEFAULT_SETTINGS.notifications.weeklyDigest,
        productUpdates:
          saved?.notifications?.productUpdates ?? DEFAULT_SETTINGS.notifications.productUpdates,
      },
      updatedAt: saved?.updatedAt ?? null,
      updatedBy: saved?.updatedBy ?? null,
    };
  }

  async updateSettings(dto: UpdateKidsSettingsDto): Promise<KidsWorkspaceSettings> {
    const now = new Date().toISOString();
    const actor = this.tenant.getUserId();
    const settings: KidsWorkspaceSettings = {
      companyName: dto.companyName.trim(),
      region: dto.region.trim(),
      notifications: {
        criticalAlerts: dto.notifications.criticalAlerts,
        weeklyDigest: dto.notifications.weeklyDigest,
        productUpdates: dto.notifications.productUpdates,
      },
      updatedAt: now,
      updatedBy: actor,
    };
    await this.firebase.db
      .doc(`tenants/${this.tenant.getTenantId()}`)
      .set({ kidsSettings: settings, updatedAt: now }, { merge: true });
    await writeAuditLog(
      this.collection(KIDS_COLLECTIONS.audit),
      KIDS_COLLECTIONS.audit,
      this.tenant.getTenantId(),
      {
        event: KIDS_AUDIT_EVENTS.settingsUpdated,
        entity: 'kidsSettings',
        entityId: this.tenant.getTenantId(),
        version: 1,
        actorId: actor,
        createdAt: now,
      },
    );
    return settings;
  }

  async completeOnboarding(dto: CompleteKidsOnboardingDto) {
    const tenantId = this.tenant.getTenantId();
    const now = new Date().toISOString();
    const profile = {
      ...dto,
      legalName: dto.legalName.trim(),
      country: dto.country.trim(),
      complianceContactName: dto.complianceContactName.trim(),
      complianceContactEmail: dto.complianceContactEmail.trim().toLowerCase(),
      targetMarkets: dto.targetMarkets.map((item) => item.trim()).filter(Boolean),
      completedAt: now,
      completedBy: this.tenant.getUserId(),
    };
    await this.firebase.db
      .doc(`tenants/${tenantId}`)
      .set({ onboardingCompleted: true, kidsProfile: profile, updatedAt: now }, { merge: true });
    return { onboardingCompleted: true, profile };
  }

  async complianceReport() {
    const records = (await this.collection(KIDS_COLLECTIONS.records).get()).docs
      .map((doc) => ({ ...(doc.data() as KidsRecord), id: doc.id }))
      .filter((row) => !row.archivedAt);
    return {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      tenantId: this.tenant.getTenantId(),
      summary: await this.dashboard(),
      records,
      audit: await this.allAudit(200),
    };
  }

  private validateApproved(record: KidsRecord): void {
    if (record.status !== 'approved') return;
    const missing: string[] = [];
    if (!record.primaryValue) missing.push('birincil teknik bilgi');
    if (record.kind === 'test-reports' && !record.dueDate) missing.push('geçerlilik tarihi');
    if (missing.length) {
      throw new AppException(
        ErrorCode.COMPLIANCE_RECORD_INVALID,
        `Onaylanan çocuk ürünü kaydı için zorunlu alanlar eksik: ${missing.join(', ')}.`,
      );
    }
  }

  private async assertCapacity(): Promise<void> {
    const access = await this.entitlements();
    if (access.records !== null && access.usage.records >= access.records) {
      throw new AppException(
        ErrorCode.SUBSCRIPTION_LIMIT,
        `${access.planId} planının çocuk ürünü kayıt limiti doldu. Planınızı yükseltin.`,
      );
    }
  }

  private async setArchive(id: string, archived: boolean): Promise<KidsRecord> {
    const current = await this.get(id);
    const now = new Date().toISOString();
    const record: KidsRecord = {
      ...current,
      version: current.version + 1,
      updatedAt: now,
      updatedBy: this.tenant.getUserId(),
      archivedAt: archived ? now : null,
      archivedBy: archived ? this.tenant.getUserId() : null,
    };
    await this.collection(KIDS_COLLECTIONS.records).doc(id).set(record);
    await this.writeEvidence(
      record,
      archived ? KIDS_AUDIT_EVENTS.archived : KIDS_AUDIT_EVENTS.restored,
    );
    return record;
  }

  private async writeEvidence(record: KidsRecord, event: string): Promise<void> {
    const now = new Date().toISOString();
    const snapshotRef = this.collection(KIDS_COLLECTIONS.snapshots).doc();
    await snapshotRef.set({
      id: snapshotRef.id,
      recordId: record.id,
      recordVersion: record.version,
      payload: record,
      createdAt: now,
      createdBy: this.tenant.getUserId(),
      immutable: true,
    });
    await writeAuditLog(
      this.collection(KIDS_COLLECTIONS.audit),
      KIDS_COLLECTIONS.audit,
      this.tenant.getTenantId(),
      {
        event,
        entity: 'kidsRecord',
        entityId: record.id,
        version: record.version,
        actorId: this.tenant.getUserId(),
        createdAt: now,
      },
    );
  }

  private collection(name: string) {
    return this.firebase.db.collection(tenantCollectionPath(this.tenant.getTenantId(), name));
  }
}
