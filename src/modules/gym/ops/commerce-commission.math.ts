export const SUPPLEMENT_COMMISSION_RATE = 50;

const FALLBACK_SUPPLEMENT_KEYS = new Set([
  'protein',
  'bcaa',
  'supplement',
  'supplements',
  'takviye',
  'takviyeler',
  'preworkout',
  'pre-workout',
  'creatine',
  'kreatin',
  'vitamin',
]);

const FALLBACK_SUPPLEMENT_PATTERN = /(supplement|takviye|protein|bcaa|pre[\s-]?workout|kreatin|creatine|amino|glutamin|gainer)/i;

export interface CategorySupplementMeta {
  id?: string;
  key?: string;
  name?: string;
  isSupplement?: boolean | null;
}

export interface ProductSupplementMeta {
  category?: string | null;
  isSupplement?: boolean | null;
}

export interface SaleLineCalculationInput {
  quantity: number;
  unitPrice: number;
  unitCost: number;
  isPackageIncluded?: boolean;
  isSupplement: boolean;
  hasSeller: boolean;
  lineDiscount?: number;
}

export interface SaleLineCalculationResult {
  grossTotal: number;
  lineDiscount: number;
  netTotal: number;
  unitCost: number;
  totalCost: number;
  profit: number;
  commissionRate: number;
  commissionAmount: number;
}

export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function isCategorySupplement(category: CategorySupplementMeta): boolean {
  if (typeof category.isSupplement === 'boolean') {
    return category.isSupplement;
  }
  const key = String(category.key ?? '').trim().toLowerCase();
  if (key && FALLBACK_SUPPLEMENT_KEYS.has(key)) return true;
  const name = String(category.name ?? '').trim();
  return name.length > 0 && FALLBACK_SUPPLEMENT_PATTERN.test(name);
}

/**
 * Resolves whether a product counts as a supplement:
 * 1. Explicit boolean on product (`product.isSupplement`) wins.
 * 2. Otherwise match its category record in `gymShopCategories` (by key, id, or name).
 * 3. Otherwise fall back to keyword matching on the category string itself.
 */
export function resolveProductIsSupplement(
  product: ProductSupplementMeta,
  categories: CategorySupplementMeta[],
): boolean {
  if (typeof product.isSupplement === 'boolean') {
    return product.isSupplement;
  }
  const rawCategory = String(product.category ?? '').trim();
  if (!rawCategory) return false;
  const lowered = rawCategory.toLowerCase();

  const matched = categories.find((cat) => {
    const k = String(cat.key ?? '').trim().toLowerCase();
    const id = String(cat.id ?? '').trim().toLowerCase();
    const name = String(cat.name ?? '').trim().toLowerCase();
    return lowered === k || lowered === id || lowered === name;
  });

  if (matched) {
    return isCategorySupplement(matched);
  }
  return FALLBACK_SUPPLEMENT_KEYS.has(lowered) || FALLBACK_SUPPLEMENT_PATTERN.test(rawCategory);
}

/**
 * Proportionally allocates a receipt-level discount across non-zero lines so
 * individual line profits and trainer commissions reflect net realized revenue.
 */
export function allocateReceiptDiscount(lineGrossTotals: number[], receiptDiscount: number): number[] {
  const safeDiscount = Math.max(0, roundMoney(receiptDiscount));
  if (safeDiscount <= 0 || lineGrossTotals.length === 0) {
    return lineGrossTotals.map(() => 0);
  }
  const grandTotal = roundMoney(lineGrossTotals.reduce((sum, v) => sum + Math.max(0, v), 0));
  if (grandTotal <= 0) {
    return lineGrossTotals.map(() => 0);
  }
  const cappedDiscount = Math.min(safeDiscount, grandTotal);
  const discounts = lineGrossTotals.map((gross) => {
    const safeGross = Math.max(0, gross);
    return safeGross > 0 ? roundMoney((safeGross / grandTotal) * cappedDiscount) : 0;
  });
  // Keep rounding drift on the largest eligible line so sum(discounts) === cappedDiscount.
  const allocated = roundMoney(discounts.reduce((sum, v) => sum + v, 0));
  const diff = roundMoney(cappedDiscount - allocated);
  if (diff !== 0) {
    let targetIdx = -1;
    let maxGross = -1;
    for (let i = 0; i < lineGrossTotals.length; i++) {
      if (lineGrossTotals[i] > maxGross) {
        maxGross = lineGrossTotals[i];
        targetIdx = i;
      }
    }
    if (targetIdx >= 0) {
      discounts[targetIdx] = Math.max(0, roundMoney(discounts[targetIdx] + diff));
    }
  }
  return discounts;
}

export function calculateSaleLineFinancials(input: SaleLineCalculationInput): SaleLineCalculationResult {
  const qty = Math.max(0, Number(input.quantity) || 0);
  const unitPrice = input.isPackageIncluded ? 0 : Math.max(0, Number(input.unitPrice) || 0);
  const unitCost = Math.max(0, Number(input.unitCost) || 0);
  const grossTotal = roundMoney(unitPrice * qty);
  const lineDiscount = input.isPackageIncluded
    ? 0
    : Math.min(grossTotal, Math.max(0, roundMoney(Number(input.lineDiscount) || 0)));
  const netTotal = Math.max(0, roundMoney(grossTotal - lineDiscount));
  const totalCost = roundMoney(unitCost * qty);
  const profit = input.isPackageIncluded ? 0 : Math.max(0, roundMoney(netTotal - totalCost));
  const eligible = input.isSupplement && input.hasSeller && profit > 0;
  const commissionRate = eligible ? SUPPLEMENT_COMMISSION_RATE : 0;
  const commissionAmount = eligible ? roundMoney((profit * SUPPLEMENT_COMMISSION_RATE) / 100) : 0;

  return {
    grossTotal,
    lineDiscount,
    netTotal,
    unitCost,
    totalCost,
    profit,
    commissionRate,
    commissionAmount,
  };
}

/** Formats an instant as `YYYY-MM` in Turkey time (`Europe/Istanbul`). */
export function istanbulPeriodKey(date: Date | string = new Date()): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const safe = Number.isNaN(d.getTime()) ? new Date() : d;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(safe);
  const year = parts.find((p) => p.type === 'year')?.value ?? String(safe.getUTCFullYear());
  const month = parts.find((p) => p.type === 'month')?.value ?? String(safe.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}
