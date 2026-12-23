import { Injectable, Logger, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { dietAppUrl, MailService } from '../../shared/mail/mail.service';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../shared/firebase/firestore-path';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { PaymentsService } from '../payments/payments.service';
import { TenantDocument } from '../tenant/entities/tenant.entity';

/** Root index: referral code → the clinic (tenant) that shares it. */
export const DIET_REFERRAL_CODES = 'dietReferralCodes';
/** Root: one document per referred clinic, keyed by its tenant id. */
export const DIET_REFERRALS = 'dietReferrals';
/** Root: demo requests from the OdivonDiet sales page. */
export const DIET_DEMO_REQUESTS = 'dietDemoRequests';

const DAY_MS = 86_400_000;
/** What the referring clinic earns when the referred clinic pays for the first time. */
export const REFERRAL_REWARD_DAYS = 30;
/** Trial length of a clinic that signed up with a referral code (instead of the usual 14). */
export const REFERRAL_TRIAL_DAYS = 30;
/** A code can only be claimed this soon after sign-up. */
const CLAIM_WINDOW_DAYS = 14;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export interface DietReferral {
  refereeTenantId: string;
  refereeName: string;
  referrerTenantId: string;
  code: string;
  claimedAt: string;
  paidAt: string | null;
  rewardedAt: string | null;
}

export interface DietDemoRequestInput {
  name: string;
  clinic?: string;
  phone: string;
  email?: string;
  note?: string;
}

function newCode(): string {
  const bytes = crypto.randomBytes(6);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/** `ayse-123` / ` aYse123 ` → `AYSE123`. */
export function normalizeReferralCode(code: string | undefined | null): string {
  return (code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
}

/** Pushes an end date forward by `days`, counting from now when it has already passed. */
export function extendFrom(endIso: string | null | undefined, days: number, now = new Date()): string {
  const end = Date.parse(endIso ?? '');
  const from = Number.isFinite(end) && end > now.getTime() ? end : now.getTime();
  return new Date(from + days * DAY_MS).toISOString();
}

/**
 * "Tavsiye et, 1 ay kazan": a clinic shares its link; the new clinic gets a 30-day trial, and when
 * it pays for the first time the referring clinic's subscription (or trial) is extended by 30 days.
 */
@Injectable()
export class DietReferralService {
  private readonly logger = new Logger(DietReferralService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenant: TenantContext,
    @Optional() payments?: PaymentsService,
    @Optional() private readonly mail?: MailService,
  ) {
    payments?.onSaasActivated((tenantId) => this.rewardFirstPayment(tenantId));
  }

  private get db() {
    return this.firebase.db;
  }

  /** The current clinic's code, created on first use. */
  async codeFor(tenantId: string): Promise<string> {
    const existing = await this.db.collection(DIET_REFERRAL_CODES).where('tenantId', '==', tenantId).limit(1).get();
    if (!existing.empty) return existing.docs[0].id;
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newCode();
      const ref = this.db.collection(DIET_REFERRAL_CODES).doc(code);
      const created = await this.db.runTransaction(async (tx) => {
        if ((await tx.get(ref)).exists) return false;
        tx.set(ref, { code, tenantId, createdAt: new Date().toISOString() });
        return true;
      });
      if (created) return code;
    }
    throw new AppException(ErrorCode.DIET_RECORD_INVALID, 'Tavsiye kodu oluşturulamadı, tekrar deneyin.');
  }

  /** Panel card: own link and the clinics that joined with it. */
  async overview() {
    const tenantId = this.tenant.getTenantId();
    const code = await this.codeFor(tenantId);
    const snapshot = await this.db.collection(DIET_REFERRALS).where('referrerTenantId', '==', tenantId).get();
    const referrals = snapshot.docs
      .map((d) => d.data() as DietReferral)
      .sort((a, b) => b.claimedAt.localeCompare(a.claimedAt))
      .map((r) => ({
        name: r.refereeName,
        joinedAt: r.claimedAt,
        status: r.paidAt ? ('paid' as const) : ('trial' as const),
        rewardedAt: r.rewardedAt,
      }));
    const own = (await this.db.collection(DIET_REFERRALS).doc(tenantId).get()).data() as DietReferral | undefined;
    return {
      code,
      link: `${dietAppUrl()}/register?ref=${code}`,
      rewardDays: REFERRAL_REWARD_DAYS,
      trialDays: REFERRAL_TRIAL_DAYS,
      earnedDays: referrals.filter((r) => r.rewardedAt).length * REFERRAL_REWARD_DAYS,
      referrals,
      referredBy: own ? { claimedAt: own.claimedAt } : null,
    };
  }

  /** The new clinic records who referred it (once, right after sign-up) and gets a longer trial. */
  async claim(rawCode: string) {
    const tenantId = this.tenant.getTenantId();
    const code = normalizeReferralCode(rawCode);
    if (!code) throw new AppException(ErrorCode.DIET_RECORD_INVALID, 'Tavsiye kodu geçersiz.');
    const codeDoc = (await this.db.collection(DIET_REFERRAL_CODES).doc(code).get()).data() as
      | { tenantId: string }
      | undefined;
    if (!codeDoc) throw new AppException(ErrorCode.DIET_RECORD_NOT_FOUND, 'Tavsiye kodu bulunamadı.');
    if (codeDoc.tenantId === tenantId) {
      throw new AppException(ErrorCode.DIET_RECORD_INVALID, 'Kendi tavsiye kodunuzu kullanamazsınız.');
    }
    const tenantRef = this.db.doc(`tenants/${tenantId}`);
    const referralRef = this.db.collection(DIET_REFERRALS).doc(tenantId);
    return this.db.runTransaction(async (tx) => {
      const [tenantSnap, existing] = await Promise.all([tx.get(tenantRef), tx.get(referralRef)]);
      const tenant = tenantSnap.data() as TenantDocument | undefined;
      if (!tenant) throw new AppException(ErrorCode.DIET_RECORD_NOT_FOUND, 'İşletme bulunamadı.');
      if (existing.exists) {
        return { claimed: false, reason: 'already_claimed' as const, trialEndsAt: tenant.trialEndsAt ?? null };
      }
      const created = Date.parse(tenant.createdAt ?? '');
      if (!Number.isFinite(created) || Date.now() - created > CLAIM_WINDOW_DAYS * DAY_MS) {
        throw new AppException(ErrorCode.DIET_RECORD_INVALID, 'Tavsiye kodu yalnızca yeni hesaplarda kullanılabilir.');
      }
      const now = new Date().toISOString();
      const referral: DietReferral = {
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
        const longer = new Date(created + REFERRAL_TRIAL_DAYS * DAY_MS).toISOString();
        if (!trialEndsAt || longer > trialEndsAt) {
          trialEndsAt = longer;
          tx.update(tenantRef, { trialEndsAt, updatedAt: now });
        }
      }
      return { claimed: true, trialEndsAt };
    });
  }

  /** Payment hook: the first paid subscription of a referred clinic extends the referrer by 30 days. */
  async rewardFirstPayment(refereeTenantId: string): Promise<void> {
    const referralRef = this.db.collection(DIET_REFERRALS).doc(refereeTenantId);
    const rewarded = await this.db.runTransaction(async (tx) => {
      const referral = (await tx.get(referralRef)).data() as DietReferral | undefined;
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
        const end = extendFrom(referrer.subscriptionEndsAt, REFERRAL_REWARD_DAYS);
        tx.update(referrerRef, { subscriptionEndsAt: end, updatedAt: now });
        if (subscriptionSnap.exists) tx.update(subscriptionRef, { currentPeriodEndsAt: end, updatedAt: now, updatedBy: 'system:referral' });
      } else {
        // Trial or lapsed: a free month on top of the trial.
        tx.update(referrerRef, {
          membershipStatus: 'trial',
          trialEndsAt: extendFrom(referrer.trialEndsAt, REFERRAL_REWARD_DAYS),
          updatedAt: now,
        });
      }
      tx.update(referralRef, { paidAt: now, rewardedAt: now });
      return { referrer, referral };
    });
    if (rewarded) {
      this.logger.log(`Referral reward: ${rewarded.referral.referrerTenantId} +${REFERRAL_REWARD_DAYS}d (${refereeTenantId})`);
    }
  }

  /** "Demo isteyin" form of the sales page: stored and mailed to the sales inbox. */
  async demoRequest(input: DietDemoRequestInput, ip: string | null) {
    const ref = this.db.collection(DIET_DEMO_REQUESTS).doc();
    const record = {
      id: ref.id,
      name: input.name.trim(),
      clinic: input.clinic?.trim() ?? '',
      phone: input.phone.trim(),
      email: input.email?.trim().toLowerCase() ?? '',
      note: input.note?.trim() ?? '',
      ip,
      createdAt: new Date().toISOString(),
      status: 'new',
    };
    await ref.set(record);
    // Falls back to OdivonDiet's own inbox so a demo request never sits unnoticed in Firestore.
    const to =
      process.env.SALES_NOTIFICATION_EMAIL?.trim() || process.env.DIET_SALES_EMAIL?.trim() || 'infodiet@odivon.com';
    if (to && this.mail) {
      await this.mail.sendDietNotice(to, {
        clinicName: 'OdivonDiet',
        subject: `Yeni demo talebi: ${record.name}`,
        heading: 'Yeni demo talebi',
        intro: 'Satış sayfasından bir diyetisyen demo istedi. En kısa sürede arayın.',
        rows: [
          ['Ad soyad', record.name],
          ['Klinik', record.clinic],
          ['Telefon', record.phone],
          ['E-posta', record.email],
          ['Not', record.note],
        ],
        ctaUrl: `https://wa.me/${record.phone.replace(/\D/g, '').replace(/^0/, '90')}`,
        ctaLabel: "WhatsApp'tan yaz",
      });
    }
    return { received: true };
  }
}
