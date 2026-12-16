import { Injectable, Logger, Optional } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { PaymentsService } from '../payments/payments.service';
import { PartnerProgramService } from './partner-program.service';
import {
  addDays,
  computeCommission,
  earnsCommission,
  effectiveStatus,
  endOfMonth,
  monthOf,
  Partner,
  PARTNER_COLLECTION,
  PartnerCommission,
  PartnerPayout,
  PartnerReferral,
  SaasActivatedPayment,
} from './partner.types';

export type CommissionView = Omit<PartnerCommission, 'status'> & { status: ReturnType<typeof effectiveStatus> };

/**
 * Commissions: one per live SaaS payment of an attributed tenant, written by the payment hook.
 * Money moves outside the system; finance marks payouts as paid.
 */
@Injectable()
export class PartnerCommissionService {
  private readonly logger = new Logger(PartnerCommissionService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly program: PartnerProgramService,
    @Optional() payments?: PaymentsService,
  ) {
    payments?.onSaasActivated(async (tenantId, product, payment) => {
      await this.recordPayment(tenantId, product, payment);
    });
  }

  private get db() {
    return this.firebase.db;
  }

  private commissions() {
    return this.db.collection(PARTNER_COLLECTION.commissions);
  }

  private payouts() {
    return this.db.collection(PARTNER_COLLECTION.payouts);
  }

  /** Payment hook. Idempotent: the commission id is the payment session id. */
  async recordPayment(tenantId: string, product: string | null, payment?: SaasActivatedPayment): Promise<PartnerCommission | null> {
    if (!payment || payment.mode !== 'live' || payment.amountKurus <= 0) return null;
    const referralRef = this.db.collection(PARTNER_COLLECTION.referrals).doc(tenantId);
    const referral = (await referralRef.get()).data() as PartnerReferral | undefined;
    if (!referral) return null;
    const settings = await this.program.settings();
    const commissionRef = this.commissions().doc(payment.sessionId);
    const partnerRef = this.db.collection(PARTNER_COLLECTION.partners).doc(referral.partnerId);
    const created = await this.db.runTransaction(async (tx) => {
      const [existing, partnerSnap] = await Promise.all([tx.get(commissionRef), tx.get(partnerRef)]);
      if (existing.exists) return null;
      const partner = partnerSnap.data() as Partner | undefined;
      if (!partner || !earnsCommission(partner, payment.paidAt)) return null;
      const rate = referral.rate ?? settings.rate;
      const { netKurus, commissionKurus } = computeCommission(payment.amountKurus, { rate, vatRate: settings.vatRate });
      const now = new Date().toISOString();
      const commission: PartnerCommission = {
        id: payment.sessionId,
        partnerId: partner.id,
        tenantId,
        tenantName: referral.tenantName,
        product,
        planId: payment.planId,
        billingCycle: payment.billingCycle,
        amountKurus: payment.amountKurus,
        netKurus,
        rate,
        commissionKurus,
        paidAt: payment.paidAt,
        availableAt: addDays(payment.paidAt, settings.holdDays),
        status: 'pending',
        payoutId: null,
        cancelledAt: null,
        cancelReason: null,
        reversalOf: null,
        createdAt: now,
      };
      tx.set(commissionRef, commission);
      tx.update(referralRef, { rate, firstPaidAt: referral.firstPaidAt ?? payment.paidAt, lastPaidAt: payment.paidAt });
      return commission;
    });
    if (created) this.logger.log(`Partner commission ${created.id}: ${created.partnerId} +${created.commissionKurus} kuruş (${tenantId})`);
    return created;
  }

  async list(filter: { partnerId?: string; status?: string } = {}, now = new Date()): Promise<CommissionView[]> {
    const query = filter.partnerId ? this.commissions().where('partnerId', '==', filter.partnerId) : this.commissions();
    const snapshot = await query.get();
    return snapshot.docs
      .map((d) => d.data() as PartnerCommission)
      .map((c) => ({ ...c, status: effectiveStatus(c, now) }))
      .filter((c) => !filter.status || c.status === filter.status)
      .sort((a, b) => b.paidAt.localeCompare(a.paidAt));
  }

  /** Balances for a partner's dashboard, in kuruş. */
  async summary(partnerId: string, now = new Date()) {
    const items = await this.list({ partnerId }, now);
    const sum = (status: string) => items.filter((c) => c.status === status).reduce((total, c) => total + c.commissionKurus, 0);
    const thisMonth = monthOf(now.toISOString());
    return {
      pendingKurus: sum('pending'),
      availableKurus: sum('available'),
      paidKurus: sum('paid'),
      thisMonthKurus: items
        .filter((c) => c.status !== 'cancelled' && monthOf(c.paidAt) === thisMonth)
        .reduce((total, c) => total + c.commissionKurus, 0),
    };
  }

  /**
   * Refund: an unpaid commission is cancelled; one already paid out is taken back with a negative
   * entry that the next payout deducts.
   */
  async cancel(id: string, reason: string, by: string) {
    const ref = this.commissions().doc(id);
    return this.db.runTransaction(async (tx) => {
      const commission = (await tx.get(ref)).data() as PartnerCommission | undefined;
      if (!commission) throw new AppException(ErrorCode.PARTNER_NOT_FOUND, 'Komisyon bulunamadı.');
      if (commission.status === 'cancelled') throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Komisyon zaten iptal edilmiş.');
      if (commission.reversalOf) throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Geri alma kaydı iptal edilemez.');
      const now = new Date().toISOString();
      if (commission.status === 'paid') {
        const reversalRef = this.commissions().doc(`${id}_reversal`);
        if ((await tx.get(reversalRef)).exists) throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Bu komisyon zaten geri alınmış.');
        const reversal: PartnerCommission = {
          ...commission,
          id: reversalRef.id,
          amountKurus: -commission.amountKurus,
          netKurus: -commission.netKurus,
          commissionKurus: -commission.commissionKurus,
          paidAt: now,
          availableAt: now,
          status: 'pending',
          payoutId: null,
          cancelledAt: null,
          cancelReason: reason,
          reversalOf: id,
          createdAt: now,
        };
        tx.set(reversalRef, reversal);
        return { cancelled: false, reversal };
      }
      if (commission.payoutId) {
        throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Komisyon açık bir hakedişte; önce hakedişi ödendi olarak kapatın.');
      }
      tx.update(ref, { status: 'cancelled', cancelledAt: now, cancelReason: `${reason} (${by})` });
      return { cancelled: true, reversal: null };
    });
  }

  /**
   * Monthly payouts for `period` (YYYY-MM): every partner's commissions payable by the end of that
   * month and not yet in a payout. Balances under the minimum carry over. Re-running is harmless.
   */
  async createPayouts(period: string, by: string, now = new Date()) {
    const { minPayoutKurus } = await this.program.settings();
    const cutoff = endOfMonth(period);
    if (cutoff > now.toISOString() && monthOf(now.toISOString()) !== period) {
      throw new AppException(ErrorCode.PARTNER_INVALID, 'Gelecek bir dönem için hakediş oluşturulamaz.');
    }
    const snapshot = await this.commissions().where('status', '==', 'pending').get();
    const due = snapshot.docs
      .map((d) => d.data() as PartnerCommission)
      .filter((c) => !c.payoutId && c.availableAt <= cutoff && c.availableAt <= now.toISOString());
    const byPartner = new Map<string, PartnerCommission[]>();
    for (const commission of due) byPartner.set(commission.partnerId, [...(byPartner.get(commission.partnerId) ?? []), commission]);

    // Suspended partners are not paid; their commissions wait for the next period.
    const partnerDocs = byPartner.size
      ? await this.db.getAll(...[...byPartner.keys()].map((id) => this.db.collection(PARTNER_COLLECTION.partners).doc(id)))
      : [];
    const suspended = new Set(
      partnerDocs.map((d) => d.data() as Partner | undefined).filter((p) => p?.status === 'suspended').map((p) => p!.id),
    );

    const created: PartnerPayout[] = [];
    for (const [partnerId, items] of byPartner) {
      if (suspended.has(partnerId)) continue;
      const totalKurus = items.reduce((total, c) => total + c.commissionKurus, 0);
      if (totalKurus < minPayoutKurus) continue;
      const payoutRef = this.payouts().doc(`${partnerId}_${period}`);
      const payout = await this.db.runTransaction(async (tx) => {
        if ((await tx.get(payoutRef)).exists) return null;
        const at = new Date().toISOString();
        const record: PartnerPayout = {
          id: payoutRef.id,
          partnerId,
          period,
          commissionIds: items.map((c) => c.id),
          totalKurus,
          status: 'open',
          createdAt: at,
          createdBy: by,
          paidAt: null,
          paidBy: null,
          reference: null,
        };
        tx.set(payoutRef, record);
        for (const item of items) tx.update(this.commissions().doc(item.id), { payoutId: payoutRef.id });
        return record;
      });
      if (payout) created.push(payout);
    }
    return { period, created };
  }

  async listPayouts(filter: { partnerId?: string; status?: string } = {}) {
    const query = filter.partnerId ? this.payouts().where('partnerId', '==', filter.partnerId) : this.payouts();
    const snapshot = await query.get();
    return snapshot.docs
      .map((d) => d.data() as PartnerPayout)
      .filter((p) => !filter.status || p.status === filter.status)
      .sort((a, b) => b.period.localeCompare(a.period) || a.partnerId.localeCompare(b.partnerId));
  }

  /** Finance paid the partner outside the system: the payout and its commissions are closed. */
  async markPayoutPaid(id: string, reference: string, by: string) {
    const ref = this.payouts().doc(id);
    return this.db.runTransaction(async (tx) => {
      const payout = (await tx.get(ref)).data() as PartnerPayout | undefined;
      if (!payout) throw new AppException(ErrorCode.PARTNER_NOT_FOUND, 'Hakediş bulunamadı.');
      if (payout.status === 'paid') throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Hakediş zaten ödendi olarak işaretli.');
      const now = new Date().toISOString();
      const patch = { status: 'paid' as const, paidAt: now, paidBy: by, reference: reference.trim() };
      tx.update(ref, patch);
      for (const commissionId of payout.commissionIds) tx.update(this.commissions().doc(commissionId), { status: 'paid' });
      return { ...payout, ...patch };
    });
  }
}
