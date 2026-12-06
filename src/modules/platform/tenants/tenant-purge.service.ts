import { Injectable, Logger } from '@nestjs/common';
import { Query } from 'firebase-admin/firestore';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { ROOT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { TenantDocument } from '../../tenant/entities/tenant.entity';
import { PlatformAuditService } from '../audit/platform-audit.service';
import { PlatformAdminUser } from '../platform-admin.guard';
import { PurgeTenantStepDto } from './dto';

/**
 * Cloudflare Workers caps subrequests per invocation and every Firestore/Auth call is one, so a
 * permanent delete runs in steps: each request spends at most this many calls, then the panel
 * calls again until `done` is true.
 */
export const TENANT_PURGE_STEP_BUDGET = 30;
const PURGE_PAGE_SIZE = 450;

/**
 * Root-level collections whose documents point back to a tenant through a `tenantId` field.
 * Platform audit logs and payment provider records (paymentSessions/paymentReviews/paymentEvents)
 * are kept on purpose: they are the platform's own history, not the tenant's data.
 */
export const TENANT_PURGE_ROOT_COLLECTIONS = [
  ROOT_COLLECTION.gymAgentIndex,
  ROOT_COLLECTION.gymAgentPairingCodes,
  ROOT_COLLECTION.rentPublicTenants,
  ROOT_COLLECTION.apmPublicBranches,
  ROOT_COLLECTION.parkingAgentIndex,
  ROOT_COLLECTION.parkingAgentPairingCodes,
  ROOT_COLLECTION.vetSurveyTokens,
  'publicSlugs',
  'beautyWhatsappNumbers',
  'supportTickets',
] as const;

export interface TenantPurgeStepResult {
  tenantId: string;
  done: boolean;
  /** Firestore documents deleted in this step. */
  deletedDocs: number;
  /** Firebase Auth accounts deleted in this step (only on the last step). */
  deletedAuthUsers: number;
}

class Budget {
  used = 0;
  constructor(private readonly max: number) {}
  spend(n = 1) {
    this.used += n;
  }
  has(n: number) {
    return this.used + n <= this.max;
  }
}

function normalizeName(value: string | undefined | null) {
  return (value ?? '').trim().toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ');
}

@Injectable()
export class PlatformTenantPurgeService {
  private readonly logger = new Logger(PlatformTenantPurgeService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly audit: PlatformAuditService,
  ) {}

  /**
   * One bounded slice of a permanent tenant delete. Only passive (inactive) tenants can be purged,
   * and the admin must type the tenant's name. Order: tenant sub-collections, root index
   * collections, then on the last step the users' Firebase Auth accounts, their profiles and the
   * tenant document itself, so a step that fails half-way can simply be called again.
   */
  async purgeStep(
    tenantId: string,
    dto: PurgeTenantStepDto,
    admin: PlatformAdminUser,
  ): Promise<TenantPurgeStepResult> {
    const id = tenantId.trim();
    const budget = new Budget(TENANT_PURGE_STEP_BUDGET);
    const db = this.firebase.db;

    const ref = db.collection(ROOT_COLLECTION.tenants).doc(id);
    const snap = await ref.get();
    budget.spend();
    if (!snap.exists) {
      throw new AppException(ErrorCode.TENANT_NOT_FOUND, 'İşletme bulunamadı');
    }
    const tenant = snap.data() as TenantDocument;

    if (tenant.status !== 'inactive') {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'Yalnızca pasif işletmeler kalıcı silinebilir. Önce işletmeyi pasife alın.',
      );
    }
    if (!normalizeName(dto.confirmName) || normalizeName(dto.confirmName) !== normalizeName(tenant.name)) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Onay için yazılan isim işletme adıyla eşleşmiyor');
    }

    const profiles = await db.collection(ROOT_COLLECTION.users).where('tenantId', '==', id).get();
    budget.spend();
    const uids = [...new Set([tenant.ownerUid, ...profiles.docs.map((d) => d.id)].filter(Boolean))] as string[];

    if (uids.length > 0) {
      const adminSnaps = await db.getAll(...uids.map((uid) => db.collection(ROOT_COLLECTION.platformAdmins).doc(uid)));
      budget.spend();
      if (adminSnaps.some((s) => s.exists)) {
        throw new AppException(
          ErrorCode.PLATFORM_FORBIDDEN,
          'İşletmeye bağlı bir platform yöneticisi var, kalıcı silme yapılmadı',
        );
      }
    }

    // Hide the tenant everywhere while its data is being removed
    if (!tenant.deletedAt) {
      const now = new Date().toISOString();
      await ref.update({ deletedAt: now, purgeStartedAt: now, updatedAt: now, updatedBy: admin.uid });
      budget.spend();
    }

    let deletedDocs = 0;

    // 1. Tenant sub-collections
    const collections = await ref.listCollections();
    budget.spend();
    for (const col of collections) {
      const res = await this.drain(col.select(), budget);
      deletedDocs += res.deleted;
      if (!res.finished) return { tenantId: id, done: false, deletedDocs, deletedAuthUsers: 0 };
    }

    // 2. Root collections that index the tenant
    for (const name of TENANT_PURGE_ROOT_COLLECTIONS) {
      const res = await this.drain(db.collection(name).where('tenantId', '==', id).select(), budget);
      deletedDocs += res.deleted;
      if (!res.finished) return { tenantId: id, done: false, deletedDocs, deletedAuthUsers: 0 };
    }

    // 3. Last step: Auth accounts, profiles, tenant doc and the audit record need a fresh budget
    const authCalls = Math.ceil(uids.length / 1000);
    const finalCost = authCalls + 3;
    if (deletedDocs > 0 && !budget.has(finalCost)) {
      return { tenantId: id, done: false, deletedDocs, deletedAuthUsers: 0 };
    }

    let deletedAuthUsers = 0;
    for (let i = 0; i < uids.length; i += 1000) {
      const chunk = uids.slice(i, i + 1000);
      const res = await this.firebase.auth.deleteUsers(chunk);
      const failures = res.errors.filter((e) => e.error?.code !== 'auth/user-not-found');
      if (failures.length > 0) {
        this.logger.error(`Auth delete failed for tenant ${id}: ${failures.map((f) => f.error?.message).join('; ')}`);
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          `${failures.length} kullanıcının Firebase Auth hesabı silinemedi, tekrar deneyin`,
        );
      }
      deletedAuthUsers += res.successCount;
    }

    const finalBatch = db.batch();
    profiles.docs.forEach((d) => finalBatch.delete(d.ref));
    finalBatch.delete(ref);
    await finalBatch.commit();
    deletedDocs += profiles.size + 1;

    await this.audit.record({
      adminUid: admin.uid,
      adminEmail: admin.email,
      action: 'TENANT_PURGED',
      targetType: 'tenant',
      tenantId: id,
      targetId: id,
      before: {
        name: tenant.name,
        ownerUid: tenant.ownerUid,
        modules: tenant.modules,
        isDemo: Boolean(tenant.isDemo),
        createdAt: tenant.createdAt,
        usersDeleted: uids.length,
      },
      after: null,
      reason: dto.reason?.trim() || null,
    });

    return { tenantId: id, done: true, deletedDocs, deletedAuthUsers };
  }

  /** Deletes documents matching the query page by page while the budget allows. */
  private async drain(
    query: Query,
    budget: Budget,
  ): Promise<{ deleted: number; finished: boolean }> {
    let deleted = 0;
    while (budget.has(2)) {
      const page = await query.limit(PURGE_PAGE_SIZE).get();
      budget.spend();
      if (page.empty) return { deleted, finished: true };
      const batch = this.firebase.db.batch();
      page.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      budget.spend();
      deleted += page.size;
      if (page.size < PURGE_PAGE_SIZE) return { deleted, finished: true };
    }
    return { deleted, finished: false };
  }
}
