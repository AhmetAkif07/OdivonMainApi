import * as crypto from 'node:crypto';
import { Body, Controller, Get, Injectable, Logger, Optional, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsString, MinLength } from 'class-validator';
import { EmailVerifiedGuard } from '../../shared/auth/email-verified.guard';
import { FirebaseAuthGuard } from '../../shared/auth/firebase-auth.guard';
import { RequireModule } from '../../shared/authorization/module.decorator';
import { ModuleGuard } from '../../shared/authorization/module.guard';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../shared/firebase/firestore-path';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { TenantGuard } from '../../shared/tenancy/tenant.guard';
import { PaymentsService } from '../payments/payments.service';
import { TenantDocument } from '../tenant/entities/tenant.entity';

export const DS_REFERRAL_CODES = 'drivingSchoolReferralCodes';
export const DS_REFERRALS = 'drivingSchoolReferrals';

const DAY_MS = 86_400_000;
export const DS_REFERRAL_REWARD_DAYS = 30;
export const DS_REFERRAL_TRIAL_DAYS = 30;
const CLAIM_WINDOW_DAYS = 14;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface DrivingSchoolReferral {
  refereeTenantId: string;
  refereeName: string;
  referrerTenantId: string;
  code: string;
  claimedAt: string;
  paidAt: string | null;
  rewardedAt: string | null;
}

class ClaimDrivingReferralDto {
  @IsString()
  @MinLength(4)
  code!: string;
}

function newCode(): string {
  const bytes = crypto.randomBytes(6);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

export function normalizeDrivingReferralCode(code: string | undefined | null): string {
  return (code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
}

function extendFrom(endIso: string | null | undefined, days: number, now = new Date()): string {
  const end = Date.parse(endIso ?? '');
  const from = Number.isFinite(end) && end > now.getTime() ? end : now.getTime();
  return new Date(from + days * DAY_MS).toISOString();
}

function appUrl(): string {
  return (process.env.APP_URL_DRIVINGSCHOOL?.trim() || 'https://driving.odivon.com').replace(/\/+$/, '');
}

/**
 * "Sürücü Kursu Tavsiye Et, 1 Ay Kazan":
 * Invited school gets a 30-day free trial (instead of 14); on its first PayTR SaaS payment
 * the referring school automatically receives +30 free days on its subscription or trial.
 */
@Injectable()
export class DrivingSchoolReferralService {
  private readonly logger = new Logger(DrivingSchoolReferralService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenant: TenantContext,
    @Optional() payments?: PaymentsService,
  ) {
    payments?.onSaasActivated((tenantId) => this.rewardFirstPayment(tenantId));
  }

  private get db() {
    return this.firebase.db;
  }

  async codeFor(tenantId: string): Promise<string> {
    const existing = await this.db.collection(DS_REFERRAL_CODES).where('tenantId', '==', tenantId).limit(1).get();
    if (!existing.empty) return existing.docs[0].id;
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newCode();
      const ref = this.db.collection(DS_REFERRAL_CODES).doc(code);
      const created = await this.db.runTransaction(async (tx) => {
        if ((await tx.get(ref)).exists) return false;
        tx.set(ref, { code, tenantId, createdAt: new Date().toISOString() });
        return true;
      });
      if (created) return code;
    }
    throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'Tavsiye kodu oluşturulamadı, tekrar deneyin.');
  }

  async overview() {
    const tenantId = this.tenant.getTenantId();
    const code = await this.codeFor(tenantId);
    const snapshot = await this.db.collection(DS_REFERRALS).where('referrerTenantId', '==', tenantId).get();
    const referrals = snapshot.docs
      .map((d) => d.data() as DrivingSchoolReferral)
      .sort((a, b) => b.claimedAt.localeCompare(a.claimedAt))
      .map((r) => ({
        name: r.refereeName,
        joinedAt: r.claimedAt,
        status: r.paidAt ? ('paid' as const) : ('trial' as const),
        rewardedAt: r.rewardedAt,
      }));
    const own = (await this.db.collection(DS_REFERRALS).doc(tenantId).get()).data() as DrivingSchoolReferral | undefined;
    return {
      code,
      link: `${appUrl()}/auth/login?mode=register&ref=${code}`,
      rewardDays: DS_REFERRAL_REWARD_DAYS,
      trialDays: DS_REFERRAL_TRIAL_DAYS,
      earnedDays: referrals.filter((r) => r.rewardedAt).length * DS_REFERRAL_REWARD_DAYS,
      referrals,
      referredBy: own ? { code: own.code, claimedAt: own.claimedAt } : null,
    };
  }

  async claim(rawCode: string) {
    const tenantId = this.tenant.getTenantId();
    const code = normalizeDrivingReferralCode(rawCode);
    if (!code) throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'Tavsiye kodu geçersiz.');
    const codeDoc = (await this.db.collection(DS_REFERRAL_CODES).doc(code).get()).data() as { tenantId: string } | undefined;
    if (!codeDoc) throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Tavsiye kodu bulunamadı.');
    if (codeDoc.tenantId === tenantId) {
      throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'Kendi tavsiye kodunuzu kullanamazsınız.');
    }
    const tenantRef = this.db.doc(`tenants/${tenantId}`);
    const referralRef = this.db.collection(DS_REFERRALS).doc(tenantId);
    return this.db.runTransaction(async (tx) => {
      const [tenantSnap, existing] = await Promise.all([tx.get(tenantRef), tx.get(referralRef)]);
      const tenant = tenantSnap.data() as TenantDocument | undefined;
      if (!tenant) throw new AppException(ErrorCode.DRIVING_SCHOOL_NOT_FOUND, 'Kurum kaydı bulunamadı.');
      if (existing.exists) {
        return { claimed: false, reason: 'already_claimed' as const, trialEndsAt: tenant.trialEndsAt ?? null };
      }
      const created = Date.parse(tenant.createdAt ?? '');
      if (!Number.isFinite(created) || Date.now() - created > CLAIM_WINDOW_DAYS * DAY_MS) {
        throw new AppException(ErrorCode.DRIVING_SCHOOL_INVALID, 'Tavsiye kodu yalnızca yeni hesaplarda kullanılabilir.');
      }
      const now = new Date().toISOString();
      const referral: DrivingSchoolReferral = {
        refereeTenantId: tenantId,
        refereeName: tenant.name,
        referrerTenantId: codeDoc.tenantId,
        code,
        claimedAt: now,
        paidAt: null,
        rewardedAt: null,
      };
      tx.set(referralRef, referral);
      let trialEndsAt = tenant.trialEndsAt ?? null;
      if (tenant.membershipStatus === 'trial') {
        const longer = new Date(created + DS_REFERRAL_TRIAL_DAYS * DAY_MS).toISOString();
        if (!trialEndsAt || longer > trialEndsAt) {
          trialEndsAt = longer;
          tx.update(tenantRef, { trialEndsAt, updatedAt: now });
        }
      }
      return { claimed: true, trialEndsAt };
    });
  }

  async rewardFirstPayment(refereeTenantId: string): Promise<void> {
    const referralRef = this.db.collection(DS_REFERRALS).doc(refereeTenantId);
    const rewarded = await this.db.runTransaction(async (tx) => {
      const referral = (await tx.get(referralRef)).data() as DrivingSchoolReferral | undefined;
      if (!referral || referral.rewardedAt) return null;
      const referrerRef = this.db.doc(`tenants/${referral.referrerTenantId}`);
      const subscriptionRef = this.db.doc(
        `${tenantCollectionPath(referral.referrerTenantId, TENANT_COLLECTION.gymSaasSubscription)}/${referral.referrerTenantId}`,
      );
      const [referrerSnap, subscriptionSnap] = await Promise.all([tx.get(referrerRef), tx.get(subscriptionRef)]);
      const referrer = referrerSnap.data() as TenantDocument | undefined;
      const now = new Date().toISOString();
      if (!referrer) {
        tx.update(referralRef, { paidAt: now, rewardedAt: null });
        return null;
      }
      if (referrer.membershipStatus === 'active') {
        const end = extendFrom(referrer.subscriptionEndsAt, DS_REFERRAL_REWARD_DAYS);
        tx.update(referrerRef, { subscriptionEndsAt: end, updatedAt: now });
        if (subscriptionSnap.exists) {
          tx.update(subscriptionRef, { currentPeriodEndsAt: end, updatedAt: now, updatedBy: 'system:referral' });
        }
      } else {
        tx.update(referrerRef, {
          membershipStatus: 'trial',
          trialEndsAt: extendFrom(referrer.trialEndsAt, DS_REFERRAL_REWARD_DAYS),
          updatedAt: now,
        });
      }
      tx.update(referralRef, { paidAt: now, rewardedAt: now });
      return { referral };
    });
    if (rewarded) {
      this.logger.log(`DrivingSchool referral reward: ${rewarded.referral.referrerTenantId} +${DS_REFERRAL_REWARD_DAYS}d (${refereeTenantId})`);
    }
  }
}

@ApiTags('driving-school-referrals')
@ApiBearerAuth()
@RequireModule('drivingschool')
@UseGuards(FirebaseAuthGuard, TenantGuard, EmailVerifiedGuard, ModuleGuard)
@Controller('driving-school/referrals')
export class DrivingSchoolReferralController {
  constructor(private readonly service: DrivingSchoolReferralService) {}

  @Get()
  overview() {
    return this.service.overview();
  }

  @Post('claim')
  claim(@Body() dto: ClaimDrivingReferralDto) {
    return this.service.claim(dto.code);
  }
}
