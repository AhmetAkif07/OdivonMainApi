import { Injectable } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { DIET_REFERRALS } from '../diet/diet-referral.service';
import { DS_REFERRALS } from '../driving-school/driving-school-referral.service';
import { TenantDocument } from '../tenant/entities/tenant.entity';
import { PartnerProgramService } from './partner-program.service';
import { normalizePartnerCode, Partner, PARTNER_COLLECTION, PartnerReferral, withinDays } from './partner.types';

/** Ties a new tenant (any product) to the partner whose code it signed up with. */
@Injectable()
export class PartnerAttributionService {
  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenant: TenantContext,
    private readonly program: PartnerProgramService,
  ) {}

  private get db() {
    return this.firebase.db;
  }

  /** The partner behind a code, only while it can bring customers (active, contract accepted). */
  async activePartnerFor(rawCode: string): Promise<Partner | null> {
    const code = normalizePartnerCode(rawCode);
    if (!code) return null;
    const codeDoc = (await this.db.collection(PARTNER_COLLECTION.codes).doc(code).get()).data() as { partnerId: string } | undefined;
    if (!codeDoc) return null;
    const partner = (await this.db.collection(PARTNER_COLLECTION.partners).doc(codeDoc.partnerId).get()).data() as Partner | undefined;
    if (!partner || partner.status !== 'active' || !partner.contractAcceptedAt) return null;
    return partner;
  }

  /** Public check for the sign-up forms: is this code worth keeping? Nothing about the partner leaks. */
  async check(rawCode: string) {
    return { valid: Boolean(await this.activePartnerFor(rawCode)) };
  }

  /** The current tenant's partner, for its settings screen. */
  async current() {
    const referral = (await this.db.collection(PARTNER_COLLECTION.referrals).doc(this.tenant.getTenantId()).get()).data() as
      | PartnerReferral
      | undefined;
    if (!referral) return { partner: null };
    const partner = (await this.db.collection(PARTNER_COLLECTION.partners).doc(referral.partnerId).get()).data() as Partner | undefined;
    return {
      partner: partner ? { name: partner.companyName ?? partner.name, code: referral.code } : null,
      claimedAt: referral.claimedAt,
    };
  }

  /**
   * Records the partner of the current tenant: once, within the claim window after sign-up, never
   * the partner's own business and never together with a product's own referral reward.
   */
  async claim(rawCode: string, source: 'link' | 'code' = 'code') {
    const tenantId = this.tenant.getTenantId();
    const code = normalizePartnerCode(rawCode);
    if (!code) throw new AppException(ErrorCode.PARTNER_INVALID, 'Satış ortağı kodu geçersiz.');
    const partner = await this.activePartnerFor(code);
    if (!partner) throw new AppException(ErrorCode.PARTNER_NOT_FOUND, 'Satış ortağı kodu bulunamadı veya kullanımda değil.');
    const { claimWindowDays, rate } = await this.program.settings();

    const tenantRef = this.db.doc(`tenants/${tenantId}`);
    const referralRef = this.db.collection(PARTNER_COLLECTION.referrals).doc(tenantId);
    const dietRef = this.db.collection(DIET_REFERRALS).doc(tenantId);
    const drivingRef = this.db.collection(DS_REFERRALS).doc(tenantId);
    return this.db.runTransaction(async (tx) => {
      const [tenantSnap, existing, diet, driving] = await Promise.all([
        tx.get(tenantRef), tx.get(referralRef), tx.get(dietRef), tx.get(drivingRef),
      ]);
      const tenant = tenantSnap.data() as TenantDocument | undefined;
      if (!tenant) throw new AppException(ErrorCode.PARTNER_NOT_FOUND, 'İşletme bulunamadı.');
      if (existing.exists) return { claimed: false, reason: 'already_claimed' as const };
      if (diet.exists || driving.exists) {
        throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Bu işletme bir tavsiye koduyla kaydolmuş; satış ortağı kodu ayrıca kullanılamaz.');
      }
      if (tenant.ownerUid === partner.uid || this.tenant.getStore().email?.toLowerCase() === partner.email) {
        throw new AppException(ErrorCode.PARTNER_INVALID, 'Satış ortağı kendi işletmesini kendine bağlayamaz.');
      }
      if (tenant.isDemo || !withinDays(tenant.createdAt, claimWindowDays)) {
        throw new AppException(ErrorCode.PARTNER_INVALID, `Satış ortağı kodu yalnızca kayıttan sonraki ${claimWindowDays} gün içinde girilebilir.`);
      }
      const now = new Date().toISOString();
      const referral: PartnerReferral = {
        tenantId,
        tenantName: tenant.name,
        partnerId: partner.id,
        code,
        modules: [...(tenant.modules ?? [])],
        source,
        rate,
        claimedAt: now,
        firstPaidAt: null,
        lastPaidAt: null,
      };
      tx.set(referralRef, referral);
      return { claimed: true, partner: { name: partner.companyName ?? partner.name } };
    });
  }

  /**
   * A partner's customers with their current subscription state. Only what the partner needs:
   * business name, product, plan and status; nothing from inside the product.
   */
  async customersOf(partnerId: string) {
    const snapshot = await this.db.collection(PARTNER_COLLECTION.referrals).where('partnerId', '==', partnerId).get();
    const referrals = snapshot.docs.map((d) => d.data() as PartnerReferral);
    const tenants = referrals.length
      ? await this.db.getAll(...referrals.map((r) => this.db.doc(`tenants/${r.tenantId}`)))
      : [];
    return referrals
      .map((referral, index) => {
        const tenant = tenants[index]?.data() as TenantDocument | undefined;
        return {
          tenantId: referral.tenantId,
          name: tenant?.name ?? referral.tenantName,
          modules: tenant?.modules ?? referral.modules,
          planId: tenant?.planId ?? null,
          membershipStatus: tenant?.membershipStatus ?? null,
          claimedAt: referral.claimedAt,
          firstPaidAt: referral.firstPaidAt,
          lastPaidAt: referral.lastPaidAt,
        };
      })
      .sort((a, b) => b.claimedAt.localeCompare(a.claimedAt));
  }
}
