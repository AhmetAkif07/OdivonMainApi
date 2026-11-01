import { randomInt } from 'crypto';
import { Injectable } from '@nestjs/common';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { createBaseFields } from '../../../shared/firestore/base-document';
import { assertCashAllowed } from '../shared/cash-register';
import { MONEY_EPSILON } from '../shared/checkout-pricing';
import { hairInvalid, hairNotFound, hairPrecondition } from '../shared/hair-errors';
import { idempotency } from '../shared/hair-idempotency';
import { HairListQueryDto } from '../shared/hair-list.dto';
import { assertPayments, round2 } from '../shared/hair-money';
import { HairDoc, HairStore } from '../shared/hair-store';
import { dateIdInTz } from '../shared/hair-time';
import { fullName, live, num, str } from '../shared/hair-tx';
import { newGiftCardCode, normalizeGiftCardCode } from '../shared/loyalty';
import { AdjustPointsDto, SellGiftCardDto } from './loyalty.dto';

const CARD_NOT_FOUND = 'Hediye çeki bulunamadı.';

/** Gift cards (sold for money, spent at POS) and the customers' loyalty point ledger. */
@Injectable()
export class HairLoyaltyService {
  constructor(private readonly store: HairStore) {}

  async listGiftCards(query: HairListQueryDto) {
    await this.store.actorOrThrow();
    return this.store.list(TENANT_COLLECTION.hairGiftCards, {
      equals: { status: query.status, customerId: query.customerId },
      orderBy: { field: 'createdAt', dir: 'desc' },
      limit: query.limit,
      cursor: query.cursor,
    });
  }

  /** Lookup by code (POS): balance and validity. */
  async giftCard(code: string) {
    await this.store.actorOrThrow();
    const card = await this.store.find(TENANT_COLLECTION.hairGiftCards, normalizeGiftCardCode(code));
    if (!card) throw hairNotFound(CARD_NOT_FOUND);
    return card;
  }

  async sellGiftCard(dto: SellGiftCardDto) {
    const actor = await this.store.actorOrThrow();
    this.store.assertBranchAccess(actor, dto.branchId);
    const payments = assertPayments(dto.payments);
    const paid = round2(payments.reduce((sum, p) => sum + p.amount, 0));
    if (Math.abs(paid - dto.amount) > MONEY_EPSILON) {
      throw hairInvalid(`Ödeme toplamı (${paid}) çek tutarına (${dto.amount}) eşit olmalı.`);
    }
    const today = dateIdInTz(await this.store.timeZone());
    if (dto.expiresAt && dto.expiresAt < today) throw hairInvalid('Son kullanma tarihi geçmiş olamaz.');
    const userId = this.store.userId();

    const outcome = await this.store.runTransaction(async (tx) => {
      const idem = await idempotency<HairDoc>(tx, this.store, 'giftCardSale', dto.idempotencyKey, dto);
      if (idem.replay) return idem.replay;
      let code = '';
      for (let attempt = 0; attempt < 5 && !code; attempt++) {
        const candidate = newGiftCardCode(randomInt);
        if (!(await tx.get(this.store.ref(TENANT_COLLECTION.hairGiftCards, candidate))).exists) code = candidate;
      }
      if (!code) throw hairPrecondition('Kod üretilemedi, tekrar deneyin.');
      const customerRef = dto.customerId ? this.store.ref(TENANT_COLLECTION.hairCustomers, dto.customerId) : null;
      const customer = customerRef ? live(await tx.get(customerRef)) : null;
      if (customerRef && !customer) throw hairNotFound('Müşteri bulunamadı.');
      await assertCashAllowed(tx, this.store, dto.branchId, today, payments);

      const now = new Date().toISOString();
      const card = {
        ...createBaseFields(code, userId, now),
        code,
        initialAmount: dto.amount,
        balance: dto.amount,
        status: 'active',
        customerId: dto.customerId ?? null,
        customerName: customer ? fullName(customer) : null,
        recipientName: dto.recipientName?.trim() || null,
        expiresAt: dto.expiresAt ?? null,
        branchId: dto.branchId,
        soldAt: today,
      };
      tx.set(this.store.ref(TENANT_COLLECTION.hairGiftCards, code), card);
      const paymentRef = this.store.newRef(TENANT_COLLECTION.hairPayments);
      tx.set(paymentRef, {
        ...createBaseFields(paymentRef.id, userId, now),
        sessionId: null,
        giftCardCode: code,
        customerId: dto.customerId ?? null,
        customerName: customer ? fullName(customer) : (dto.recipientName?.trim() || 'Hediye çeki'),
        branchId: dto.branchId,
        staffId: null,
        lines: payments,
        totalAmount: dto.amount,
        date: today,
        notes: `Hediye çeki satışı: ${code}`,
        isRefund: false,
      });
      const ledgerRef = this.store.newRef(TENANT_COLLECTION.hairLoyaltyLedger);
      tx.set(ledgerRef, {
        ...createBaseFields(ledgerRef.id, userId, now),
        kind: 'giftCard', giftCardCode: code, customerId: dto.customerId ?? null, amount: dto.amount,
        balanceAfter: dto.amount, sessionId: null, branchId: dto.branchId, date: today, reason: 'Satıldı',
      });
      idem.save(card);
      return card as HairDoc;
    });
    await this.store.audit('hairGiftCards', 'create', outcome.id, null, { amount: dto.amount });
    return outcome;
  }

  async cancelGiftCard(code: string) {
    await this.store.actorOrThrow();
    const id = normalizeGiftCardCode(code);
    const card = await this.store.find(TENANT_COLLECTION.hairGiftCards, id);
    if (!card) throw hairNotFound(CARD_NOT_FOUND);
    if (card['status'] !== 'active') throw hairPrecondition('Bu çek zaten kullanılmış veya iptal.');
    const now = new Date().toISOString();
    await this.store.doc(TENANT_COLLECTION.hairGiftCards, id).update({ status: 'cancelled', updatedAt: now, updatedBy: this.store.userId() });
    await this.store.audit('hairGiftCards', 'update', id, { status: card['status'] }, { status: 'cancelled' });
    return { ...card, status: 'cancelled' };
  }

  /** Point / gift card movements of a customer, newest first. */
  async ledger(query: HairListQueryDto) {
    await this.store.actorOrThrow();
    if (!query.customerId) throw hairInvalid('customerId zorunlu.');
    return this.store.list(TENANT_COLLECTION.hairLoyaltyLedger, {
      equals: { customerId: query.customerId },
      orderBy: { field: 'createdAt', dir: 'desc' },
      limit: query.limit,
      cursor: query.cursor,
    });
  }

  /** Manual correction (e.g. a welcome bonus or a mistake). */
  async adjustPoints(customerId: string, dto: AdjustPointsDto) {
    await this.store.actorOrThrow();
    const userId = this.store.userId();
    const result = await this.store.runTransaction(async (tx) => {
      const customerRef = this.store.ref(TENANT_COLLECTION.hairCustomers, customerId);
      const customer = live(await tx.get(customerRef));
      if (!customer) throw hairNotFound('Müşteri bulunamadı.');
      const after = round2(num(customer['loyaltyPoints']) + dto.amount);
      if (after < 0) throw hairPrecondition('Puan bakiyesi eksiye düşemez.');
      const now = new Date().toISOString();
      tx.update(customerRef, { loyaltyPoints: after, updatedAt: now, updatedBy: userId });
      const ledgerRef = this.store.newRef(TENANT_COLLECTION.hairLoyaltyLedger);
      tx.set(ledgerRef, {
        ...createBaseFields(ledgerRef.id, userId, now),
        kind: 'points', customerId, amount: dto.amount, balanceAfter: after, sessionId: null,
        branchId: null, date: now.slice(0, 10), reason: dto.reason.trim(),
      });
      return { customerId, loyaltyPoints: after, customerName: str(customer['firstName']) };
    });
    await this.store.audit('hairCustomers', 'update', customerId, null, { loyaltyAdjust: dto.amount, reason: dto.reason });
    return result;
  }
}
