import { hairInvalid, hairPrecondition } from './hair-errors';
import { PaymentLine, POS_ONLY_METHODS, round2 } from './hair-money';

/** Gift card codes: 10 characters without look-alikes (0/O, 1/I). */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newGiftCardCode(random: (max: number) => number): string {
  return Array.from({ length: 10 }, () => CODE_ALPHABET[random(CODE_ALPHABET.length)]).join('');
}

/** `ab-cd 12` → `ABCD12`; the code is also the document id. */
export function normalizeGiftCardCode(code: string | undefined): string {
  return String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export interface GiftCardState {
  balance: number;
  status: string;
  expiresAt?: string | null;
}

export interface PosBalanceUse {
  pointsUsed: number;
  pointsEarned: number;
  /** code → amount taken from that card */
  giftCards: Map<string, number>;
}

/**
 * Checks the loyalty / gift card lines of a POS payment against the balances read in the
 * transaction and works out the points earned on the money paid.
 */
export function posBalanceUse(
  payments: PaymentLine[],
  input: {
    loyaltyEnabled: boolean;
    earnPercent: number;
    customerPoints: number;
    giftCards: Map<string, GiftCardState | null>;
    today: string;
  },
): PosBalanceUse {
  const pointsUsed = round2(payments.filter((l) => l.method === 'loyalty').reduce((sum, l) => sum + l.amount, 0));
  if (pointsUsed > 0) {
    if (!input.loyaltyEnabled) throw hairPrecondition('Sadakat puanı kullanımı kapalı.');
    if (pointsUsed > round2(input.customerPoints) + 1e-9) {
      throw hairPrecondition(`Müşterinin puanı yetersiz (bakiye ${round2(input.customerPoints)}).`);
    }
  }
  const giftCards = new Map<string, number>();
  for (const line of payments.filter((l) => l.method === 'giftCard')) {
    const code = normalizeGiftCardCode(line.reference);
    if (!code) throw hairInvalid('Hediye çeki kodu girin.');
    giftCards.set(code, round2((giftCards.get(code) ?? 0) + line.amount));
  }
  for (const [code, amount] of giftCards) {
    const card = input.giftCards.get(code);
    if (!card || card.status !== 'active') throw hairPrecondition(`Hediye çeki geçersiz: ${code}`);
    if (card.expiresAt && card.expiresAt < input.today) throw hairPrecondition(`Hediye çekinin süresi dolmuş: ${code}`);
    if (amount > round2(card.balance) + 1e-9) {
      throw hairPrecondition(`Hediye çeki bakiyesi yetersiz: ${code} (${round2(card.balance)} TL)`);
    }
  }
  const money = payments.filter((l) => !POS_ONLY_METHODS.includes(l.method)).reduce((sum, l) => sum + l.amount, 0);
  const pointsEarned = input.loyaltyEnabled ? round2((money * Math.max(0, input.earnPercent)) / 100) : 0;
  return { pointsUsed, pointsEarned, giftCards };
}
