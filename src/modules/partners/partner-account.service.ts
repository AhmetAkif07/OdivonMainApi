import { Injectable } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { PartnerAttributionService } from './partner-attribution.service';
import { PartnerCommissionService } from './partner-commission.service';
import { PartnerProgramService } from './partner-program.service';
import {
  addMonths,
  Partner,
  PARTNER_COLLECTION,
  PARTNER_CONTRACT_VERSION,
  PartnerCommission,
  PartnerPayout,
  partnerLink,
  PartnerReferral,
  POST_TERMINATION_MONTHS,
} from './partner.types';

/** A partner's own account (satış ortağı panel) and its management by platform admins. */
@Injectable()
export class PartnerAccountService {
  constructor(
    private readonly firebase: FirebaseService,
    private readonly program: PartnerProgramService,
    private readonly attribution: PartnerAttributionService,
    private readonly commissions: PartnerCommissionService,
  ) {}

  private partners() {
    return this.firebase.db.collection(PARTNER_COLLECTION.partners);
  }

  async byUid(uid: string): Promise<Partner | null> {
    const snapshot = await this.partners().where('uid', '==', uid).limit(1).get();
    return snapshot.empty ? null : (snapshot.docs[0].data() as Partner);
  }

  async get(id: string): Promise<Partner> {
    const partner = (await this.partners().doc(id).get()).data() as Partner | undefined;
    if (!partner) throw new AppException(ErrorCode.PARTNER_NOT_FOUND, 'Satış ortağı bulunamadı.');
    return partner;
  }

  /** Satış ortağı panel overview: profile, link, program rules and balances. */
  async overview(partner: Partner) {
    const [settings, summary, customers] = await Promise.all([
      this.program.settings(),
      this.commissions.summary(partner.id),
      this.attribution.customersOf(partner.id),
    ]);
    return {
      partner: {
        id: partner.id,
        type: partner.type,
        name: partner.name,
        companyName: partner.companyName,
        email: partner.email,
        status: partner.status,
        code: partner.code,
        contractAcceptedAt: partner.contractAcceptedAt,
        contractVersion: partner.contractVersion,
      },
      // The code works only once the contract is accepted.
      link: partner.contractAcceptedAt ? partnerLink(partner.code) : null,
      contract: { currentVersion: PARTNER_CONTRACT_VERSION, accepted: partner.contractVersion === PARTNER_CONTRACT_VERSION },
      program: {
        rate: settings.rate,
        holdDays: settings.holdDays,
        minPayoutKurus: settings.minPayoutKurus,
        claimWindowDays: settings.claimWindowDays,
      },
      customers: {
        total: customers.length,
        active: customers.filter((c) => c.membershipStatus === 'active').length,
        trial: customers.filter((c) => c.membershipStatus === 'trial').length,
      },
      balances: summary,
    };
  }

  async acceptContract(partner: Partner) {
    if (partner.status !== 'active') throw new AppException(ErrorCode.PARTNER_FORBIDDEN, 'Satış ortağı hesabı aktif değil.');
    const now = new Date().toISOString();
    if (partner.contractVersion === PARTNER_CONTRACT_VERSION) {
      return { contractAcceptedAt: partner.contractAcceptedAt, contractVersion: partner.contractVersion, link: partnerLink(partner.code) };
    }
    const patch = {
      contractAcceptedAt: partner.contractAcceptedAt ?? now,
      contractVersion: PARTNER_CONTRACT_VERSION,
      contractAcceptances: [...(partner.contractAcceptances ?? []), { version: PARTNER_CONTRACT_VERSION, acceptedAt: now }],
      updatedAt: now,
    };
    await this.partners().doc(partner.id).update(patch);
    return { ...patch, link: partnerLink(partner.code) };
  }

  /** Management panel list with each partner's customers and commission totals (kuruş). */
  async list() {
    const db = this.firebase.db;
    const [partners, referrals, commissions] = await Promise.all([
      this.partners().get(),
      db.collection(PARTNER_COLLECTION.referrals).get(),
      this.commissions.list(),
    ]);
    const customersBy = new Map<string, number>();
    for (const doc of referrals.docs) {
      const referral = doc.data() as PartnerReferral;
      customersBy.set(referral.partnerId, (customersBy.get(referral.partnerId) ?? 0) + 1);
    }
    const totals = new Map<string, { earnedKurus: number; paidKurus: number; openKurus: number }>();
    for (const commission of commissions) {
      const entry = totals.get(commission.partnerId) ?? { earnedKurus: 0, paidKurus: 0, openKurus: 0 };
      if (commission.status !== 'cancelled') entry.earnedKurus += commission.commissionKurus;
      if (commission.status === 'paid') entry.paidKurus += commission.commissionKurus;
      if (commission.status === 'pending' || commission.status === 'available') entry.openKurus += commission.commissionKurus;
      totals.set(commission.partnerId, entry);
    }
    return partners.docs
      .map((d) => d.data() as Partner)
      .map((partner) => ({
        ...partner,
        customerCount: customersBy.get(partner.id) ?? 0,
        ...(totals.get(partner.id) ?? { earnedKurus: 0, paidKurus: 0, openKurus: 0 }),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /** One partner with its customers, commissions and payouts, for the management panel's detail view. */
  async detail(id: string) {
    const partner = await this.get(id);
    const [customers, commissions, payouts] = await Promise.all([
      this.attribution.customersOf(id),
      this.commissions.list({ partnerId: id }),
      this.commissions.listPayouts({ partnerId: id }),
    ]);
    return { partner, customers, commissions, payouts };
  }

  /**
   * Suspend (commissions are still recorded but not paid out), reactivate, or terminate. An ordinary
   * termination keeps paying existing customers' commissions for 6 months; a breach stops them and
   * cancels every unpaid one, including those in a payout that is not paid yet.
   */
  async setStatus(id: string, status: Partner['status'], reason: string, breach = false) {
    const before = await this.get(id);
    if (before.status === 'terminated') throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Feshedilmiş satış ortağı yeniden açılamaz.');
    const now = new Date().toISOString();
    const patch: Partial<Partner> = {
      status,
      statusReason: reason.trim(),
      commissionUntil: status === 'terminated' ? (breach ? now : addMonths(now, POST_TERMINATION_MONTHS)) : null,
      updatedAt: now,
    };
    await this.partners().doc(id).update(patch);
    let cancelled = 0;
    if (status === 'terminated' && breach) {
      const payouts = await this.firebase.db.collection(PARTNER_COLLECTION.payouts).where('partnerId', '==', id).get();
      for (const doc of payouts.docs) {
        const payout = doc.data() as PartnerPayout;
        if (payout.status !== 'open') continue;
        for (const commissionId of payout.commissionIds) {
          await this.firebase.db.collection(PARTNER_COLLECTION.commissions).doc(commissionId).update({ payoutId: null });
        }
        await doc.ref.delete();
      }
      const open = await this.firebase.db.collection(PARTNER_COLLECTION.commissions).where('partnerId', '==', id).get();
      for (const doc of open.docs) {
        const commission = doc.data() as PartnerCommission;
        if (commission.status !== 'pending' || commission.payoutId || commission.reversalOf) continue;
        await doc.ref.update({ status: 'cancelled', cancelledAt: now, cancelReason: 'Sözleşme ihlali nedeniyle fesih' });
        cancelled += 1;
      }
    }
    return { before, after: { ...before, ...patch }, cancelled };
  }
}
