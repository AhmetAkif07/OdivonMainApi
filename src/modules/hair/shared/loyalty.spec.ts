import { newGiftCardCode, normalizeGiftCardCode, posBalanceUse } from './loyalty';

describe('loyalty points and gift cards at POS', () => {
  const base = { loyaltyEnabled: true, earnPercent: 5, customerPoints: 40, giftCards: new Map(), today: '2026-11-01' };

  it('earns points only on money paid, not on points or gift cards', () => {
    const use = posBalanceUse(
      [{ method: 'cash', amount: 200 }, { method: 'loyalty', amount: 40 }, { method: 'onlineDeposit', amount: 100 }],
      base,
    );
    expect(use).toMatchObject({ pointsUsed: 40, pointsEarned: 10 });
  });

  it('refuses more points than the balance, or points when loyalty is off', () => {
    expect(() => posBalanceUse([{ method: 'loyalty', amount: 50 }], base)).toThrow('puanı yetersiz');
    expect(() => posBalanceUse([{ method: 'loyalty', amount: 10 }], { ...base, loyaltyEnabled: false })).toThrow('kapalı');
    expect(posBalanceUse([{ method: 'cash', amount: 100 }], { ...base, loyaltyEnabled: false }).pointsEarned).toBe(0);
  });

  it('checks each gift card: active, not expired, enough balance', () => {
    const giftCards = new Map([
      ['ABCD234567', { balance: 100, status: 'active', expiresAt: '2026-12-31' }],
      ['OLDCARD234', { balance: 100, status: 'active', expiresAt: '2026-10-01' }],
    ]);
    const ok = posBalanceUse([{ method: 'giftCard', amount: 60, reference: 'abcd-234567' }], { ...base, giftCards });
    expect([...ok.giftCards]).toEqual([['ABCD234567', 60]]);
    expect(() => posBalanceUse([{ method: 'giftCard', amount: 120, reference: 'ABCD234567' }], { ...base, giftCards })).toThrow('bakiyesi yetersiz');
    expect(() => posBalanceUse([{ method: 'giftCard', amount: 10, reference: 'OLDCARD234' }], { ...base, giftCards })).toThrow('süresi dolmuş');
    expect(() => posBalanceUse([{ method: 'giftCard', amount: 10, reference: 'NOPE' }], { ...base, giftCards })).toThrow('geçersiz');
    expect(() => posBalanceUse([{ method: 'giftCard', amount: 10 }], { ...base, giftCards })).toThrow('kodu girin');
  });

  it('makes readable codes', () => {
    const code = newGiftCardCode(() => 0);
    expect(code).toBe('AAAAAAAAAA');
    expect(normalizeGiftCardCode(' ab-12 ')).toBe('AB12');
  });
});
