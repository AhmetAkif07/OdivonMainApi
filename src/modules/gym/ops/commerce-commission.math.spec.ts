import {
  allocateReceiptDiscount,
  calculateSaleLineFinancials,
  isCategorySupplement,
  istanbulPeriodKey,
  resolveProductIsSupplement,
} from './commerce-commission.math';

describe('commerce-commission.math', () => {
  it('identifies supplement categories from explicit flag or fallback key/name', () => {
    expect(isCategorySupplement({ key: 'protein', name: 'Protein & Tozlar' })).toBe(true);
    expect(isCategorySupplement({ key: 'bcaa', name: 'BCAA & Pre-Workout' })).toBe(true);
    expect(isCategorySupplement({ key: 'drink', name: 'İçecek & Su' })).toBe(false);
    expect(isCategorySupplement({ key: 'drink', name: 'İçecek', isSupplement: true })).toBe(true);
    expect(isCategorySupplement({ key: 'protein', name: 'Protein', isSupplement: false })).toBe(false);
  });

  it('gives product-level isSupplement precedence over category', () => {
    const categories = [
      { id: 'c1', key: 'protein', name: 'Protein & Tozlar', isSupplement: true },
      { id: 'c2', key: 'drink', name: 'İçecek & Su', isSupplement: false },
    ];
    expect(resolveProductIsSupplement({ category: 'protein' }, categories)).toBe(true);
    expect(resolveProductIsSupplement({ category: 'protein', isSupplement: false }, categories)).toBe(false);
    expect(resolveProductIsSupplement({ category: 'drink', isSupplement: true }, categories)).toBe(true);
    expect(resolveProductIsSupplement({ category: 'drink' }, categories)).toBe(false);
  });

  it('allocates receipt discount proportionally without rounding drift', () => {
    const discounts = allocateReceiptDiscount([100, 100, 100], 10);
    expect(discounts.reduce((a, b) => a + b, 0)).toBeCloseTo(10, 2);
    expect(allocateReceiptDiscount([200, 300], 50)).toEqual([20, 30]);
    expect(allocateReceiptDiscount([100, 0], 150)).toEqual([100, 0]);
  });

  it('computes 50% of profit for supplement sales with a seller', () => {
    const res = calculateSaleLineFinancials({
      quantity: 2,
      unitPrice: 1200,
      unitCost: 800,
      isSupplement: true,
      hasSeller: true,
    });
    expect(res).toEqual({
      grossTotal: 2400,
      lineDiscount: 0,
      netTotal: 2400,
      unitCost: 800,
      totalCost: 1600,
      profit: 800,
      commissionRate: 50,
      commissionAmount: 400,
    });
  });

  it('clamps negative profit to 0 and pays 0 commission for package-included, non-supplement, or no-seller lines', () => {
    expect(
      calculateSaleLineFinancials({
        quantity: 1,
        unitPrice: 500,
        unitCost: 700,
        isSupplement: true,
        hasSeller: true,
      }),
    ).toMatchObject({ profit: 0, commissionAmount: 0, commissionRate: 0 });

    expect(
      calculateSaleLineFinancials({
        quantity: 1,
        unitPrice: 1000,
        unitCost: 600,
        isPackageIncluded: true,
        isSupplement: true,
        hasSeller: true,
      }),
    ).toMatchObject({ netTotal: 0, profit: 0, commissionAmount: 0 });

    expect(
      calculateSaleLineFinancials({
        quantity: 1,
        unitPrice: 1000,
        unitCost: 600,
        isSupplement: false,
        hasSeller: true,
      }),
    ).toMatchObject({ profit: 400, commissionAmount: 0, commissionRate: 0 });

    expect(
      calculateSaleLineFinancials({
        quantity: 1,
        unitPrice: 1000,
        unitCost: 600,
        isSupplement: true,
        hasSeller: false,
      }),
    ).toMatchObject({ profit: 400, commissionAmount: 0, commissionRate: 0 });
  });

  it('formats Istanbul YYYY-MM period key properly across UTC midnight', () => {
    // 2026-11-30T22:30:00Z is 2026-12-01 01:30 in Europe/Istanbul
    expect(istanbulPeriodKey('2026-11-30T22:30:00.000Z')).toBe('2026-12');
  });
});
