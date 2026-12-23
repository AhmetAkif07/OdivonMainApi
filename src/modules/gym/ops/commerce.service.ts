import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { TtlCache } from '../../../shared/cache/ttl-cache';
import { FieldPath } from 'firebase-admin/firestore';
import { AppException } from '../../../shared/errors/app.exception';
import { STATS_META_ID, readCounters } from '../stats/gym-stats.math';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { BaseDocument } from '../../../shared/firestore/base-document';
import { onDocumentsWritten } from '../../../shared/firestore/firestore-usage';
import { AccessSyncService } from '../access/access-sync.service';
import { MembersRepository } from '../members/members.repository';
import { PackagesRepository } from '../packages/packages.repository';
import { GymStore } from '../shared/gym-store';
import { applyPackage } from '../shared/membership';
import { GymListQueryDto, GymRecordDto } from '../shared/ops.dto';
import {
  allocateReceiptDiscount,
  calculateSaleLineFinancials,
  CategorySupplementMeta,
  istanbulPeriodKey,
  resolveProductIsSupplement,
  roundMoney,
} from './commerce-commission.math';

type Doc = BaseDocument & Record<string, unknown>;

/** Longest period one accounting range request may ask for (a year plus slack). */
export const MAX_ACCOUNTING_RANGE_MS = 400 * 86_400_000;

/** An entry's date as millis: ISO string or an older Firestore Timestamp. */
export function entryMillis(item: Record<string, unknown>): number {
  const raw = item['entryDate'] ?? item['createdAt'];
  if (typeof raw === 'string') return Date.parse(raw) || 0;
  if (raw && typeof (raw as { toMillis?: () => number }).toMillis === 'function') return (raw as { toMillis: () => number }).toMillis();
  return 0;
}

const WALLET_TX_TYPES = ['deposit', 'debit', 'refund'] as const;
type WalletTxType = (typeof WALLET_TX_TYPES)[number];

/** Staff wallet/package routes act on a member, never implicitly on the calling staff account. */
function requireTargetMember(dto: GymRecordDto): string {
  const userId = dto.userId || dto.memberId;
  if (!userId) {
    throw new AppException(ErrorCode.VALIDATION_ERROR, 'userId is required');
  }
  return userId;
}

function requirePositiveAmount(value: unknown): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppException(ErrorCode.VALIDATION_ERROR, 'amount must be a positive number');
  }
  return amount;
}

const EXPENSE_ANALYTICS_CACHE_MS = 5 * 60_000;

@Injectable()
export class GymCommerceService implements OnModuleDestroy {
  private readonly expenseAnalyticsCache = new TtlCache<unknown>(EXPENSE_ANALYTICS_CACHE_MS, 200);
  private readonly unsubscribeWrites: () => void;

  constructor(
    private readonly store: GymStore,
    private readonly members: MembersRepository,
    private readonly accessSync: AccessSyncService,
    private readonly packages: PackagesRepository,
  ) {
    this.unsubscribeWrites = onDocumentsWritten((paths) => {
      for (const path of paths) {
        const parts = path.split('/');
        if (
          parts[0] === 'tenants' &&
          parts[1] &&
          (parts[2] === TENANT_COLLECTION.gymAccountingEntries || parts[2] === TENANT_COLLECTION.gymAccountingCategories)
        ) {
          this.invalidateExpenseAnalytics(parts[1]);
        }
      }
    });
  }

  onModuleDestroy(): void {
    this.unsubscribeWrites();
  }

  private invalidateExpenseAnalytics(tenantId?: string): void {
    const tid = tenantId ?? (typeof this.store.tenantId === 'function' ? this.store.tenantId() : '');
    if (tid) this.expenseAnalyticsCache.deleteWhere((key) => key.startsWith(`${tid}|`));
    else this.expenseAnalyticsCache.clear();
  }

  listDocuments(query: GymListQueryDto) {
    const userId = query.userId || query.memberId;
    return this.store.page<Doc>(TENANT_COLLECTION.gymMemberDocuments, query, (item) => {
      if (userId && item['userId'] !== userId) return false;
      return true;
    });
  }

  createDocument(dto: GymRecordDto) {
    return this.store.create(TENANT_COLLECTION.gymMemberDocuments, {
      ...dto,
      userId: dto.userId || dto.memberId || this.store.userId(),
      status: dto.status ?? 'pending_review',
      issueDate: dto.issueDate || new Date().toISOString(),
    });
  }

  updateDocument(id: string, dto: GymRecordDto) {
    const patch = { ...dto };
    if (dto.status === 'approved') {
      patch.verifiedAt = new Date().toISOString();
    }
    return this.store.update(
      TENANT_COLLECTION.gymMemberDocuments,
      id,
      ErrorCode.GYM_DOCUMENT_NOT_FOUND,
      'Document not found',
      patch,
    );
  }

  removeDocument(id: string) {
    return this.store.softDelete(
      TENANT_COLLECTION.gymMemberDocuments,
      id,
      ErrorCode.GYM_DOCUMENT_NOT_FOUND,
      'Document not found',
    );
  }

  listWallet(query: GymListQueryDto) {
    const userId = query.userId || query.memberId || this.store.userId();
    return this.store.page<Doc>(TENANT_COLLECTION.gymWalletTx, query, (item) => item['userId'] === userId);
  }

  async adjustWallet(dto: GymRecordDto) {
    const userId = requireTargetMember(dto);
    const type = (dto.walletType || dto.type || 'deposit') as WalletTxType;
    if (!WALLET_TX_TYPES.includes(type)) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Unknown wallet transaction type');
    }
    const amount = requirePositiveAmount(dto.amount);
    const member = await this.members.getByIdOrThrow(userId);
    const current = Number(member.walletBalance ?? 0);
    const next = type === 'debit' ? current - amount : current + amount;
    if (next < 0) {
      throw new AppException(ErrorCode.GYM_WALLET_INSUFFICIENT, 'Insufficient wallet balance');
    }
    await this.members.save({ ...member, walletBalance: next });
    return this.store.create(TENANT_COLLECTION.gymWalletTx, {
      userId,
      type,
      amount,
      description: dto.description ?? dto.notes ?? 'Cüzdan hareketi',
      referenceId: dto.referenceId ?? null,
      referenceType: dto.referenceType ?? 'other',
      status: 'completed',
      paymentMethod: dto.paymentMethod ?? 'cash',
      notes: dto.notes ?? '',
    });
  }

  /**
   * Staff-side package sale. Price, duration and name always come from the package record, so a
   * caller cannot extend a membership for an arbitrary price or length.
   */
  async purchasePackage(dto: GymRecordDto) {
    const userId = requireTargetMember(dto);
    if (!dto.packageId) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'packageId is required');
    }
    const pkg = await this.packages.getByIdOrThrow(dto.packageId);
    if (pkg.status && pkg.status !== 'active') {
      throw new AppException(ErrorCode.GYM_PACKAGE_NOT_FOUND, 'Package is not available for sale');
    }
    const member = await this.members.getByIdOrThrow(userId);
    const amount = Number(pkg.price ?? 0);
    const method = dto.paymentMethod ?? 'cash';
    if (method === 'wallet' && amount > 0) {
      await this.adjustWallet({
        userId,
        walletType: 'debit',
        amount,
        description: dto.description ?? 'Paket ödemesi',
        referenceId: pkg.id,
        referenceType: 'package',
        paymentMethod: 'wallet',
      });
    }
    const now = new Date();
    const current = method === 'wallet' && amount > 0 ? await this.members.getByIdOrThrow(userId) : member;
    const updated = await this.members.save(applyPackage(current, pkg, amount, now));
    await this.accessSync.syncMemberSafely(updated);
    await this.store.create(TENANT_COLLECTION.gymAccountingEntries, {
      type: 'income',
      amount,
      category: 'membership',
      userId,
      description: dto.description ?? `${pkg.name} paket satışı`,
      referenceId: pkg.id,
      referenceType: 'membership',
      paymentMethod: method,
      entryDate: now.toISOString(),
    });
    return updated;
  }

  /** Books a membership renewal's payment in the ledger (kasa) as `membership` income. */
  recordMembershipIncome(input: { userId: string; amount: number; paymentMethod: string; description: string; referenceId?: string | null }) {
    return this.store.create(TENANT_COLLECTION.gymAccountingEntries, {
      type: 'income',
      amount: input.amount,
      category: 'membership',
      userId: input.userId,
      description: input.description,
      referenceId: input.referenceId ?? null,
      referenceType: 'membership',
      paymentMethod: input.paymentMethod,
      entryDate: new Date().toISOString(),
    });
  }

  listCategories(query: GymListQueryDto) {
    return this.store.page<Doc>(TENANT_COLLECTION.gymShopCategories, query);
  }

  createCategory(dto: GymRecordDto) {
    return this.store.create(TENANT_COLLECTION.gymShopCategories, {
      ...dto,
      key: dto.key || categoryKey(String(dto.name || 'cat')),
    });
  }

  updateCategory(id: string, dto: GymRecordDto) {
    const payload = { ...dto };
    if (!payload.key && payload.name) payload.key = categoryKey(String(payload.name));
    return this.store.update(
      TENANT_COLLECTION.gymShopCategories,
      id,
      ErrorCode.GYM_CATEGORY_NOT_FOUND,
      'Category not found',
      payload,
    );
  }

  removeCategory(id: string) {
    return this.store.softDelete(
      TENANT_COLLECTION.gymShopCategories,
      id,
      ErrorCode.GYM_CATEGORY_NOT_FOUND,
      'Category not found',
    );
  }

  listProducts(query: GymListQueryDto) {
    return this.store.page<Doc>(TENANT_COLLECTION.gymShopProducts, query);
  }

  productChanges(since: string) {
    return this.store.changes<Doc>(TENANT_COLLECTION.gymShopProducts, since);
  }

  saleChanges(since: string) {
    return this.store.changes<Doc>(TENANT_COLLECTION.gymShopSales, since);
  }

  createProduct(dto: GymRecordDto) {
    return this.store.create(TENANT_COLLECTION.gymShopProducts, {
      ...dto,
      status: dto.status ?? 'active',
      stock: dto.stock ?? 0,
      price: dto.price ?? 0,
    });
  }

  updateProduct(id: string, dto: GymRecordDto) {
    return this.store.update(
      TENANT_COLLECTION.gymShopProducts,
      id,
      ErrorCode.GYM_PRODUCT_NOT_FOUND,
      'Product not found',
      dto,
    );
  }

  removeProduct(id: string) {
    return this.store.softDelete(
      TENANT_COLLECTION.gymShopProducts,
      id,
      ErrorCode.GYM_PRODUCT_NOT_FOUND,
      'Product not found',
    );
  }

  listSales(query: GymListQueryDto) {
    return this.store.page<Doc>(TENANT_COLLECTION.gymShopSales, query, (item) => {
      if (query.userId && item['userId'] !== query.userId) return false;
      if (query.productId && item['productId'] !== query.productId) return false;
      return true;
    });
  }

  private async resolvePaymentBank(
    method: string,
    requestedBankId?: string | null,
    requestedBankName?: string | null,
  ): Promise<{ bankId: string | null; bankName: string | null }> {
    const cleanId = requestedBankId?.trim() || null;
    const cleanName = requestedBankName?.trim() || null;
    const isCard = method === 'card' || method === 'credit_card' || method === 'pos';

    if (!isCard) {
      if (!cleanId) {
        return { bankId: null, bankName: cleanName };
      }
    }

    // Load banks only when store.list is available (unit test mocks may omit it).
    const canList = typeof (this.store as { list?: unknown }).list === 'function';
    const banks: Doc[] = canList ? await this.store.list<Doc>(TENANT_COLLECTION.gymBanks).catch(() => []) : [];
    const activePosBanks = banks.filter((b) => b['status'] !== 'inactive' && b['hasPos'] !== false);

    if (cleanId) {
      const matched = banks.find((b) => b.id === cleanId);
      if (matched) {
        if (matched['status'] === 'inactive') {
          throw new AppException(ErrorCode.VALIDATION_ERROR, 'Seçilen banka/POS hesabı pasif durumda.');
        }
        return {
          bankId: matched.id,
          bankName: String(matched['bankName'] || cleanName || 'Banka'),
        };
      }
      if (banks.length > 0) {
        throw new AppException(ErrorCode.VALIDATION_ERROR, 'Seçilen banka/POS hesabı bulunamadı.');
      }
      return { bankId: cleanId, bankName: cleanName };
    }

    if (isCard && activePosBanks.length > 0) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Kredi kartı satışında banka/POS seçimi zorunludur.');
    }

    return { bankId: null, bankName: cleanName };
  }

  private async resolveSellerStaff(
    sellerStaffId?: string | null,
    fallbackName?: string | null,
  ): Promise<{ staffId: string; staffName: string } | null> {
    const cleanId = sellerStaffId?.trim() || '';
    if (!cleanId) return null;

    if (typeof (this.store as { getOrThrow?: unknown }).getOrThrow === 'function') {
      const staff = (await this.store
        .getOrThrow<Doc>(TENANT_COLLECTION.gymStaff, cleanId, ErrorCode.GYM_STAFF_NOT_FOUND, 'Staff not found')
        .catch(() => null)) as Doc | null;
      if (staff) {
        return {
          staffId: staff.id,
          staffName: String(staff['displayName'] || fallbackName || 'Antrenör'),
        };
      }
    }

    if (typeof (this.store as { list?: unknown }).list === 'function') {
      const allStaff = await this.store.list<Doc>(TENANT_COLLECTION.gymStaff).catch(() => []);
      if (allStaff.length > 0) {
        const matched = allStaff.find((s) => s.id === cleanId || s['userId'] === cleanId);
        if (!matched) {
          throw new AppException(ErrorCode.VALIDATION_ERROR, 'Seçilen satan hoca/personel bulunamadı.');
        }
        return {
          staffId: matched.id,
          staffName: String(matched['displayName'] || fallbackName || 'Antrenör'),
        };
      }
    }

    return { staffId: cleanId, staffName: fallbackName?.trim() || 'Antrenör' };
  }

  private async loadShopCategories(): Promise<CategorySupplementMeta[]> {
    if (typeof (this.store as { list?: unknown }).list !== 'function') return [];
    const docs = await this.store.list<Doc>(TENANT_COLLECTION.gymShopCategories).catch(() => []);
    return docs.map((d) => ({
      id: d.id,
      key: typeof d['key'] === 'string' ? d['key'] : undefined,
      name: typeof d['name'] === 'string' ? d['name'] : undefined,
      isSupplement: typeof d['isSupplement'] === 'boolean' ? d['isSupplement'] : undefined,
    }));
  }

  private async createSupplementCommission(params: {
    seller: { staffId: string; staffName: string };
    saleId: string;
    productId: string;
    productName: string;
    quantity: number;
    saleAmount: number;
    costAmount: number;
    profitAmount: number;
    commissionRate: number;
    commissionAmount: number;
    saleDate: string;
    branchId?: string | null;
  }): Promise<Doc> {
    return (await this.store.create(TENANT_COLLECTION.gymStaffCommissions, {
      staffId: params.seller.staffId,
      staffName: params.seller.staffName,
      sourceType: 'supplement-sale',
      saleId: params.saleId,
      productId: params.productId,
      productName: params.productName,
      quantity: params.quantity,
      saleAmount: params.saleAmount,
      costAmount: params.costAmount,
      profitAmount: params.profitAmount,
      commissionRate: params.commissionRate,
      commissionAmount: params.commissionAmount,
      saleDate: params.saleDate,
      periodKey: istanbulPeriodKey(params.saleDate),
      status: 'pending',
      paidAt: null,
      payoutEntryId: null,
      branchId: params.branchId ?? null,
    })) as Doc;
  }

  private async reverseSaleCommissions(saleId: string, reason: string): Promise<void> {
    if (typeof (this.store as { list?: unknown }).list !== 'function') return;
    const all = await this.store.list<Doc>(TENANT_COLLECTION.gymStaffCommissions).catch(() => []);
    const related = all.filter(
      (c) => c['saleId'] === saleId && c['sourceType'] === 'supplement-sale' && c['status'] !== 'cancelled',
    );
    const nowIso = new Date().toISOString();
    for (const comm of related) {
      if (comm['status'] === 'pending') {
        await this.store.save(TENANT_COLLECTION.gymStaffCommissions, {
          ...comm,
          status: 'cancelled',
          cancelledAt: nowIso,
          cancelReason: reason,
        } as Doc);
      } else if (comm['status'] === 'paid') {
        const alreadyAdjusted = all.some(
          (other) => other['sourceType'] === 'supplement-refund-adjustment' && other['originalCommissionId'] === comm.id,
        );
        if (!alreadyAdjusted) {
          const originalAmount = Math.abs(Number(comm['commissionAmount'] ?? 0));
          if (originalAmount > 0) {
            await this.store.create(TENANT_COLLECTION.gymStaffCommissions, {
              staffId: comm['staffId'],
              staffName: comm['staffName'],
              sourceType: 'supplement-refund-adjustment',
              originalCommissionId: comm.id,
              saleId,
              productId: comm['productId'],
              productName: `İade Mahsubu: ${String(comm['productName'] ?? 'Supplement')}`,
              quantity: comm['quantity'] ?? 1,
              saleAmount: -Math.abs(Number(comm['saleAmount'] ?? 0)),
              costAmount: -Math.abs(Number(comm['costAmount'] ?? 0)),
              profitAmount: -Math.abs(Number(comm['profitAmount'] ?? 0)),
              commissionRate: Number(comm['commissionRate'] ?? 50),
              commissionAmount: -originalAmount,
              saleDate: nowIso,
              periodKey: istanbulPeriodKey(nowIso),
              status: 'pending',
              paidAt: null,
              payoutEntryId: null,
              cancelReason: reason,
              branchId: comm['branchId'] ?? null,
            });
          }
        }
      }
    }
  }

  async checkout(dto: GymRecordDto) {
    const lines = (Array.isArray(dto.items) && dto.items.length
      ? dto.items
      : [
          {
            productId: dto.productId,
            quantity: dto.quantity ?? 1,
            unitPrice: dto.unitPrice,
            productName: dto.productName,
            isPackageIncluded: false,
          },
        ]) as Array<{
      productId?: string;
      quantity?: number;
      unitPrice?: number;
      productName?: string;
      isPackageIncluded?: boolean;
    }>;
    const method = dto.paymentMethod ?? 'cash';
    const bank = await this.resolvePaymentBank(method, dto.bankId, dto.bankName);
    const seller = await this.resolveSellerStaff(dto.sellerStaffId ?? dto.trainerId, dto.sellerStaffName ?? dto.trainerName);
    const categories = await this.loadShopCategories();

    // Load & validate products up front so stock errors fail before mutating anything and discount can be allocated.
    const preparedLines: Array<{
      productId: string;
      product: Doc;
      productName: string;
      quantity: number;
      unitPrice: number;
      isPackageIncluded: boolean;
      grossTotal: number;
      isSupplement: boolean;
    }> = [];

    for (const line of lines) {
      const productId = String(line.productId || dto.productId || '');
      const product = (await this.store.getOrThrow(
        TENANT_COLLECTION.gymShopProducts,
        productId,
        ErrorCode.GYM_PRODUCT_NOT_FOUND,
        'Product not found',
      )) as Doc;
      const quantity = line.quantity ?? 1;
      const stock = Number(product['stock'] ?? 0);
      if (stock < quantity) {
        throw new AppException(ErrorCode.STOCK_INSUFFICIENT, 'Insufficient stock');
      }
      const isPackageIncluded = Boolean(line.isPackageIncluded);
      const unitPrice = isPackageIncluded ? 0 : (line.unitPrice ?? Number(product['price'] ?? 0));
      const grossTotal = roundMoney(unitPrice * quantity);
      const isSupplement = resolveProductIsSupplement(
        {
          category: typeof product['category'] === 'string' ? product['category'] : null,
          isSupplement: typeof product['isSupplement'] === 'boolean' ? product['isSupplement'] : null,
        },
        categories,
      );
      preparedLines.push({
        productId,
        product,
        productName: String(line.productName || product['name'] || 'Ürün'),
        quantity,
        unitPrice,
        isPackageIncluded,
        grossTotal,
        isSupplement,
      });
    }

    const lineDiscounts = allocateReceiptDiscount(
      preparedLines.map((l) => l.grossTotal),
      Number(dto.discount ?? 0),
    );
    const saleDate = new Date().toISOString();
    const sales: Doc[] = [];
    let grandTotal = 0;

    for (let i = 0; i < preparedLines.length; i++) {
      const item = preparedLines[i];
      const stock = Number(item.product['stock'] ?? 0);
      const calc = calculateSaleLineFinancials({
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        unitCost: Number(item.product['cost'] ?? 0),
        isPackageIncluded: item.isPackageIncluded,
        isSupplement: item.isSupplement,
        hasSeller: Boolean(seller),
        lineDiscount: lineDiscounts[i],
      });
      grandTotal += item.grossTotal;

      await this.store.save(TENANT_COLLECTION.gymShopProducts, {
        ...item.product,
        stock: stock - item.quantity,
      } as Doc);

      const sale = (await this.store.create(TENANT_COLLECTION.gymShopSales, {
        userId: dto.userId ?? null,
        productId: item.productId,
        productName: item.productName,
        category: item.product['category'] ?? null,
        isSupplement: item.isSupplement,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        unitCost: calc.unitCost,
        totalCost: calc.totalCost,
        totalAmount: calc.netTotal,
        profit: calc.profit,
        paymentMethod: method,
        bankId: bank.bankId,
        bankName: bank.bankName,
        sellerStaffId: seller?.staffId ?? null,
        sellerStaffName: seller?.staffName ?? null,
        commissionRate: calc.commissionRate,
        commissionAmount: calc.commissionAmount,
        discount: calc.lineDiscount,
        notes: dto.notes ?? '',
        saleDate,
        status: 'completed',
      })) as Doc;
      sales.push(sale);

      if (seller && item.isSupplement && calc.commissionAmount > 0) {
        await this.createSupplementCommission({
          seller,
          saleId: sale.id,
          productId: item.productId,
          productName: item.productName,
          quantity: item.quantity,
          saleAmount: calc.netTotal,
          costAmount: calc.totalCost,
          profitAmount: calc.profit,
          commissionRate: calc.commissionRate,
          commissionAmount: calc.commissionAmount,
          saleDate,
          branchId: dto.branchId ?? null,
        });
      }
    }

    const totalAmount = Math.max(0, roundMoney((dto.totalAmount ?? grandTotal) - (dto.discount ?? 0)));
    if (method === 'wallet' && dto.userId && totalAmount > 0) {
      await this.adjustWallet({
        userId: dto.userId,
        walletType: 'debit',
        amount: totalAmount,
        description: dto.description ?? 'Mağaza satışı',
        referenceType: 'product',
        paymentMethod: 'promotion',
      });
    }
    if (totalAmount > 0) {
      await this.store.create(TENANT_COLLECTION.gymAccountingEntries, {
        type: 'income',
        amount: totalAmount,
        category: 'product-sale',
        // Who bought and at which branch: the branch report attributes the revenue with these.
        userId: dto.userId ?? null,
        branchId: dto.branchId ?? null,
        description: dto.description ?? 'POS satışı',
        referenceId: sales[0]?.id,
        referenceType: 'product-sale',
        paymentMethod: method,
        bankId: bank.bankId,
        bankName: bank.bankName,
        sellerStaffId: seller?.staffId ?? null,
        sellerStaffName: seller?.staffName ?? null,
        entryDate: saleDate,
        // Product breakdown of the receipt (panel: AccountingEntry.items).
        items: sales.map((sale) => ({
          productId: sale['productId'],
          productName: sale['productName'],
          quantity: sale['quantity'],
          unitPrice: sale['unitPrice'],
          totalAmount: sale['totalAmount'],
        })),
      });
    }
    return sales.length === 1 ? sales[0] : { items: sales, totalAmount };
  }

  async refundSale(id: string) {
    const sale = (await this.store.getOrThrow(
      TENANT_COLLECTION.gymShopSales,
      id,
      ErrorCode.GYM_SALE_NOT_FOUND,
      'Sale not found',
    )) as Doc;
    if (sale['status'] === 'refunded') {
      return sale;
    }
    const product = (await this.store.getOrThrow(
      TENANT_COLLECTION.gymShopProducts,
      String(sale['productId']),
      ErrorCode.GYM_PRODUCT_NOT_FOUND,
      'Product not found',
    )) as Doc;
    await this.store.save(TENANT_COLLECTION.gymShopProducts, {
      ...product,
      stock: Number(product['stock'] ?? 0) + Number(sale['quantity'] ?? 0),
    } as Doc);
    if (sale['paymentMethod'] === 'wallet' && sale['userId'] && Number(sale['totalAmount'] ?? 0) > 0) {
      await this.adjustWallet({
        userId: String(sale['userId']),
        walletType: 'refund',
        amount: Number(sale['totalAmount'] ?? 0),
        description: `İade: ${sale['productName']}`,
        referenceType: 'product',
      });
    }
    await this.reverseSaleCommissions(id, 'sale-refunded');
    return this.store.update(TENANT_COLLECTION.gymShopSales, id, ErrorCode.GYM_SALE_NOT_FOUND, 'Sale not found', {
      status: 'refunded',
    });
  }

  
  listExitPayments(query: GymListQueryDto) {
    return this.store.page<Doc>(TENANT_COLLECTION.gymExitPayments, query, (item) => {
      if (query.status && item['status'] !== query.status) return false;
      return true;
    });
  }

  async createExitPayment(dto: GymRecordDto) {
    const lines = (Array.isArray(dto.items) && dto.items.length
      ? dto.items
      : [
          {
            productId: dto.productId,
            quantity: dto.quantity ?? 1,
            unitPrice: dto.unitPrice,
            productName: dto.productName,
          },
        ]) as Array<{
      productId?: string;
      quantity?: number;
      unitPrice?: number;
      productName?: string;
    }>;

    const items: Array<{
      productId?: string;
      productName: string;
      quantity: number;
      unitPrice: number;
      totalAmount: number;
    }> = [];

    let computedTotal = 0;

    for (const line of lines) {
      const productId = String(line.productId || '');
      let productName = line.productName || 'Ürün';
      let unitPrice = Number(line.unitPrice ?? 0);
      const quantity = Number(line.quantity ?? 1);

      if (productId) {
        const product = (await this.store.getOrThrow(
          TENANT_COLLECTION.gymShopProducts,
          productId,
          ErrorCode.GYM_PRODUCT_NOT_FOUND,
          'Product not found',
        )) as Doc;

        const currentStock = Number(product['stock'] ?? 0);
        if (currentStock < quantity) {
          throw new AppException(ErrorCode.STOCK_INSUFFICIENT, `Yetersiz stok: ${product['name']}`);
        }

        // Deduct stock immediately since items are given to customer
        await this.store.save(TENANT_COLLECTION.gymShopProducts, {
          ...product,
          stock: currentStock - quantity,
        } as Doc);

        productName = String(product['name'] || productName);
        if (!unitPrice) {
          unitPrice = Number(product['price'] ?? 0);
        }
      }

      const lineTotal = unitPrice * quantity;
      computedTotal += lineTotal;
      items.push({
        productId,
        productName,
        quantity,
        unitPrice,
        totalAmount: lineTotal,
      });
    }

    const totalAmount = dto.totalAmount != null ? Number(dto.totalAmount) : computedTotal;
    const seller = await this.resolveSellerStaff(dto.sellerStaffId ?? dto.trainerId, dto.sellerStaffName ?? dto.trainerName);

    const record = (await this.store.create(TENANT_COLLECTION.gymExitPayments, {
      note: String((dto as any).note || dto.notes || 'Çıkışta Ödeyecek Misafir'),
      customerName: String((dto as any).customerName || dto.displayName || 'Misafir / Anonim'),
      userId: dto.userId ? String(dto.userId) : null,
      sellerStaffId: seller?.staffId ?? null,
      sellerStaffName: seller?.staffName ?? null,
      items,
      totalAmount,
      status: 'open',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })) as Doc;

    return record;
  }

  async updateExitPayment(id: string, dto: GymRecordDto) {
    const existing = (await this.store.getOrThrow(
      TENANT_COLLECTION.gymExitPayments,
      id,
      ErrorCode.GYM_EXIT_PAYMENT_NOT_FOUND,
      'Exit payment not found',
    )) as Doc;

    if (existing['status'] !== 'open') {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Yalnızca açık fişler düzenlenebilir.');
    }

    const updates: Record<string, unknown> = {
      updatedAt: new Date().toISOString(),
    };
    if ((dto as any).note !== undefined) updates['note'] = (dto as any).note;
    if ((dto as any).customerName !== undefined) updates['customerName'] = (dto as any).customerName;
    if (dto.totalAmount !== undefined) updates['totalAmount'] = Number(dto.totalAmount);
    if (dto.userId !== undefined) updates['userId'] = dto.userId;
    if (dto.sellerStaffId !== undefined) {
      const seller = await this.resolveSellerStaff(dto.sellerStaffId, dto.sellerStaffName);
      updates['sellerStaffId'] = seller?.staffId ?? null;
      updates['sellerStaffName'] = seller?.staffName ?? null;
    }

    return this.store.update(
      TENANT_COLLECTION.gymExitPayments,
      id,
      ErrorCode.GYM_EXIT_PAYMENT_NOT_FOUND,
      'Exit payment not found',
      updates,
    );
  }

  async collectExitPayment(id: string, dto: GymRecordDto) {
    const tab = (await this.store.getOrThrow(
      TENANT_COLLECTION.gymExitPayments,
      id,
      ErrorCode.GYM_EXIT_PAYMENT_NOT_FOUND,
      'Exit payment not found',
    )) as Doc;

    if (tab['status'] !== 'open') {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Bu fiş zaten kapatılmış veya iptal edilmiş.');
    }

    const method = String(dto.paymentMethod || 'cash');
    const bank = await this.resolvePaymentBank(method, dto.bankId, dto.bankName);
    const requestedSellerId =
      dto.sellerStaffId !== undefined
        ? dto.sellerStaffId
        : (typeof tab['sellerStaffId'] === 'string' ? tab['sellerStaffId'] : null);
    const requestedSellerName =
      dto.sellerStaffName !== undefined
        ? dto.sellerStaffName
        : (typeof tab['sellerStaffName'] === 'string' ? tab['sellerStaffName'] : null);
    const seller = await this.resolveSellerStaff(requestedSellerId, requestedSellerName);
    const categories = await this.loadShopCategories();

    const totalAmount = Number(dto.totalAmount ?? tab['totalAmount'] ?? 0);
    const userId = dto.userId ? String(dto.userId) : (tab['userId'] ? String(tab['userId']) : null);
    const items = (Array.isArray(tab['items']) ? tab['items'] : []) as Array<{
      productId?: string;
      productName: string;
      quantity: number;
      unitPrice: number;
      totalAmount: number;
    }>;

    const grossTotal = roundMoney(items.reduce((sum, i) => sum + Number(i.totalAmount ?? i.unitPrice * i.quantity), 0));
    const implicitDiscount = Math.max(0, roundMoney(grossTotal - totalAmount));
    const lineDiscounts = allocateReceiptDiscount(
      items.map((i) => Number(i.totalAmount ?? i.unitPrice * i.quantity)),
      implicitDiscount,
    );
    const saleDate = new Date().toISOString();

    // Create completed shop sale
    const sales: Doc[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      let product: Doc | null = null;
      if (item.productId && typeof (this.store as { getOrThrow?: unknown }).getOrThrow === 'function') {
        product = (await this.store
          .getOrThrow<Doc>(
            TENANT_COLLECTION.gymShopProducts,
            item.productId,
            ErrorCode.GYM_PRODUCT_NOT_FOUND,
            'Product not found',
          )
          .catch(() => null)) as Doc | null;
      }
      const isSupplement = product
        ? resolveProductIsSupplement(
            {
              category: typeof product['category'] === 'string' ? product['category'] : null,
              isSupplement: typeof product['isSupplement'] === 'boolean' ? product['isSupplement'] : null,
            },
            categories,
          )
        : false;
      const calc = calculateSaleLineFinancials({
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        unitCost: Number(product?.['cost'] ?? 0),
        isSupplement,
        hasSeller: Boolean(seller),
        lineDiscount: lineDiscounts[i],
      });

      const sale = (await this.store.create(TENANT_COLLECTION.gymShopSales, {
        userId,
        productId: item.productId || '',
        productName: item.productName,
        category: product?.['category'] ?? null,
        isSupplement,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        unitCost: calc.unitCost,
        totalCost: calc.totalCost,
        totalAmount: calc.netTotal,
        profit: calc.profit,
        paymentMethod: method,
        bankId: bank.bankId,
        bankName: bank.bankName,
        sellerStaffId: seller?.staffId ?? null,
        sellerStaffName: seller?.staffName ?? null,
        commissionRate: calc.commissionRate,
        commissionAmount: calc.commissionAmount,
        discount: calc.lineDiscount,
        notes: `Çıkışta Tahsilat Fişi: ${tab['note'] || ''}`,
        saleDate,
        status: 'completed',
      })) as Doc;
      sales.push(sale);

      if (seller && isSupplement && calc.commissionAmount > 0) {
        await this.createSupplementCommission({
          seller,
          saleId: sale.id,
          productId: item.productId || '',
          productName: item.productName,
          quantity: item.quantity,
          saleAmount: calc.netTotal,
          costAmount: calc.totalCost,
          profitAmount: calc.profit,
          commissionRate: calc.commissionRate,
          commissionAmount: calc.commissionAmount,
          saleDate,
          branchId: dto.branchId ?? null,
        });
      }
    }

    // Debit wallet if payment method is wallet
    if (method === 'wallet' && userId && totalAmount > 0) {
      await this.adjustWallet({
        userId,
        walletType: 'debit',
        amount: totalAmount,
        description: `Çıkışta Tahsilat (Fiş: ${tab['note'] || ''})`,
        referenceType: 'product',
        paymentMethod: 'promotion',
      });
    }

    // Accounting income entry
    if (totalAmount > 0) {
      await this.store.create(TENANT_COLLECTION.gymAccountingEntries, {
        type: 'income',
        amount: totalAmount,
        category: 'product-sale',
        userId,
        branchId: dto.branchId ?? null,
        description: `Çıkışta Tahsilat: ${tab['note'] || tab['customerName'] || 'Açık Fiş'}`,
        referenceId: String(tab['id'] || ''),
        referenceType: 'exit-payment-sale',
        paymentMethod: method,
        bankId: bank.bankId,
        bankName: bank.bankName,
        sellerStaffId: seller?.staffId ?? null,
        sellerStaffName: seller?.staffName ?? null,
        entryDate: saleDate,
        items: items.map((i) => ({
          productId: i.productId,
          productName: i.productName,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          totalAmount: i.totalAmount,
        })),
      });
    }

    // Mark tab as collected
    const updatedTab = await this.store.update(
      TENANT_COLLECTION.gymExitPayments,
      id,
      ErrorCode.GYM_EXIT_PAYMENT_NOT_FOUND,
      'Exit payment not found',
      {
        status: 'collected',
        collectedAt: saleDate,
        paymentMethod: method,
        bankId: bank.bankId,
        bankName: bank.bankName,
        sellerStaffId: seller?.staffId ?? null,
        sellerStaffName: seller?.staffName ?? null,
        collectedAmount: totalAmount,
        userId,
        updatedAt: saleDate,
      },
    );

    return { tab: updatedTab, sales };
  }

  async cancelExitPayment(id: string) {
    const tab = (await this.store.getOrThrow(
      TENANT_COLLECTION.gymExitPayments,
      id,
      ErrorCode.GYM_EXIT_PAYMENT_NOT_FOUND,
      'Exit payment not found',
    )) as Doc;

    if (tab['status'] !== 'open') {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Yalnızca açık fişler iptal edilebilir.');
    }

    // Restore stock
    const items = (Array.isArray(tab['items']) ? tab['items'] : []) as Array<{
      productId?: string;
      quantity?: number;
    }>;
    for (const item of items) {
      if (item.productId) {
        try {
          const product = (await this.store.getOrThrow(
            TENANT_COLLECTION.gymShopProducts,
            item.productId,
            ErrorCode.GYM_PRODUCT_NOT_FOUND,
            'Product not found',
          )) as Doc;
          await this.store.save(TENANT_COLLECTION.gymShopProducts, {
            ...product,
            stock: Number(product['stock'] ?? 0) + Number(item.quantity ?? 1),
          } as Doc);
        } catch {
          // ignore if product deleted
        }
      }
    }

    return this.store.update(
      TENANT_COLLECTION.gymExitPayments,
      id,
      ErrorCode.GYM_EXIT_PAYMENT_NOT_FOUND,
      'Exit payment not found',
      {
        status: 'cancelled',
        cancelledAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    );
  }

  removeExitPayment(id: string) {
    return this.store.softDelete(
      TENANT_COLLECTION.gymExitPayments,
      id,
      ErrorCode.GYM_EXIT_PAYMENT_NOT_FOUND,
      'Exit payment not found',
    );
  }

  async removeSale(id: string) {
    await this.reverseSaleCommissions(id, 'sale-deleted');
    return this.store.softDelete(TENANT_COLLECTION.gymShopSales, id, ErrorCode.GYM_SALE_NOT_FOUND, 'Sale not found');
  }

  async listStaffCommissions(filters: { period?: string; staffId?: string; status?: string }) {
    const period = filters.period?.trim() || istanbulPeriodKey();
    const allCommissions = await this.store.list<Doc>(TENANT_COLLECTION.gymStaffCommissions);
    const items = allCommissions
      .filter((item) => {
        if (period !== 'all' && String(item['periodKey'] || '') !== period) return false;
        if (filters.staffId && String(item['staffId'] || '') !== filters.staffId) return false;
        if (filters.status && String(item['status'] || '') !== filters.status) return false;
        return true;
      })
      .sort((a, b) => String(b['saleDate'] || b['createdAt'] || '').localeCompare(String(a['saleDate'] || a['createdAt'] || '')));

    // Load staff-payroll accounting entries for this period so salary payout status persists across refreshes.
    const payrollEntries = (await this.store.list<Doc>(TENANT_COLLECTION.gymAccountingEntries)).filter(
      (e) =>
        e['referenceType'] === 'staff-payroll' &&
        (period === 'all' || String(e['periodKey'] || '') === period) &&
        (!filters.staffId || String(e['staffId'] || '') === filters.staffId),
    );

    const summaries: Record<
      string,
      {
        staffId: string;
        staffName: string;
        saleCount: number;
        totalSaleAmount: number;
        totalCostAmount: number;
        totalProfitAmount: number;
        pendingCommission: number;
        paidCommission: number;
        cancelledCommission: number;
        salaryPaidAmount: number;
        totalPaidAmount: number;
        lastPaidAt: string | null;
      }
    > = {};

    const ensureSummary = (staffId: string, staffName: string) => {
      if (!summaries[staffId]) {
        summaries[staffId] = {
          staffId,
          staffName,
          saleCount: 0,
          totalSaleAmount: 0,
          totalCostAmount: 0,
          totalProfitAmount: 0,
          pendingCommission: 0,
          paidCommission: 0,
          cancelledCommission: 0,
          salaryPaidAmount: 0,
          totalPaidAmount: 0,
          lastPaidAt: null,
        };
      }
      return summaries[staffId];
    };

    for (const item of items) {
      const sid = String(item['staffId'] || '');
      if (!sid) continue;
      const summary = ensureSummary(sid, String(item['staffName'] || 'Antrenör'));
      const amount = Number(item['commissionAmount'] ?? 0);
      const status = String(item['status'] || 'pending');
      if (status === 'cancelled') {
        summary.cancelledCommission = roundMoney(summary.cancelledCommission + amount);
        continue;
      }
      if (item['sourceType'] === 'supplement-sale') {
        summary.saleCount += 1;
      }
      summary.totalSaleAmount = roundMoney(summary.totalSaleAmount + Number(item['saleAmount'] ?? 0));
      summary.totalCostAmount = roundMoney(summary.totalCostAmount + Number(item['costAmount'] ?? 0));
      summary.totalProfitAmount = roundMoney(summary.totalProfitAmount + Number(item['profitAmount'] ?? 0));
      if (status === 'paid') {
        summary.paidCommission = roundMoney(summary.paidCommission + amount);
      } else {
        summary.pendingCommission = roundMoney(summary.pendingCommission + amount);
      }
    }

    for (const entry of payrollEntries) {
      const sid = String(entry['staffId'] || '');
      if (!sid) continue;
      const summary = ensureSummary(sid, String(entry['staffName'] || 'Personel'));
      summary.salaryPaidAmount = roundMoney(summary.salaryPaidAmount + Number(entry['salaryAmount'] ?? 0));
      summary.totalPaidAmount = roundMoney(summary.totalPaidAmount + Number(entry['amount'] ?? 0));
      const paidDate = String(entry['entryDate'] || entry['createdAt'] || '');
      if (paidDate && (!summary.lastPaidAt || paidDate > summary.lastPaidAt)) {
        summary.lastPaidAt = paidDate;
      }
    }

    return {
      period,
      items,
      summaries: Object.values(summaries),
    };
  }

  async payoutStaffCommissions(
    staffId: string,
    dto: {
      period?: string;
      salaryAmount?: number;
      paymentMethod?: 'transfer' | 'cash' | 'card';
      bankId?: string | null;
      bankName?: string | null;
      notes?: string;
    },
  ) {
    const staff = (await this.store.getOrThrow(
      TENANT_COLLECTION.gymStaff,
      staffId,
      ErrorCode.GYM_STAFF_NOT_FOUND,
      'Staff not found',
    )) as Doc;
    const period = dto.period?.trim() || istanbulPeriodKey();
    const method = dto.paymentMethod ?? 'transfer';
    const bank = await this.resolvePaymentBank(method, dto.bankId, dto.bankName);

    const allCommissions = await this.store.list<Doc>(TENANT_COLLECTION.gymStaffCommissions);
    const pending = allCommissions.filter(
      (c) => String(c['staffId']) === staffId && String(c['periodKey']) === period && c['status'] === 'pending',
    );
    const pendingCommissionTotal = roundMoney(pending.reduce((sum, c) => sum + Number(c['commissionAmount'] ?? 0), 0));
    const salaryAmount = Math.max(0, roundMoney(Number(dto.salaryAmount ?? 0)));
    const payoutTotal = roundMoney(salaryAmount + pendingCommissionTotal);

    if (payoutTotal <= 0 && pending.length === 0) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Ödenecek maaş veya bekleyen supplement hakedişi bulunmuyor.');
    }

    const nowIso = new Date().toISOString();
    const staffName = String(staff['displayName'] || 'Personel');
    const staffTitle = String(staff['title'] || '');
    let entry: Doc | null = null;

    if (payoutTotal > 0) {
      const parts: string[] = [];
      if (salaryAmount > 0) parts.push(`Maaş ₺${salaryAmount.toLocaleString('tr-TR')}`);
      if (pendingCommissionTotal !== 0) parts.push(`Supplement Primi ₺${pendingCommissionTotal.toLocaleString('tr-TR')}`);
      const detail = parts.join(' + ');
      entry = (await this.store.create(TENANT_COLLECTION.gymAccountingEntries, {
        type: 'expense',
        category: 'Personel Maaş & Prim',
        amount: payoutTotal,
        description:
          dto.notes?.trim() ||
          `${staffName}${staffTitle ? ` (${staffTitle})` : ''} - ${period} Hak Ediş Ödemesi${detail ? ` (${detail})` : ''}`,
        paymentMethod: method,
        bankId: bank.bankId,
        bankName: bank.bankName,
        staffId,
        staffName,
        periodKey: period,
        salaryAmount,
        commissionAmount: pendingCommissionTotal,
        commissionIds: pending.map((c) => c.id),
        referenceId: staffId,
        referenceType: 'staff-payroll',
        entryDate: nowIso,
      })) as Doc;
    }

    for (const comm of pending) {
      await this.store.save(TENANT_COLLECTION.gymStaffCommissions, {
        ...comm,
        status: 'paid',
        paidAt: nowIso,
        payoutEntryId: entry?.id ?? null,
      } as Doc);
    }

    return {
      staffId,
      staffName,
      period,
      salaryAmount,
      commissionAmount: pendingCommissionTotal,
      totalPaid: payoutTotal,
      paidCommissionCount: pending.length,
      payoutEntryId: entry?.id ?? null,
      paidAt: nowIso,
    };
  }

  listSupplierCategories(query: GymListQueryDto) {
    return this.store.page<Doc>(TENANT_COLLECTION.gymSupplierCategories, query);
  }

  createSupplierCategory(dto: GymRecordDto) {
    const rawKey =
      dto.key ||
      (dto.name || 'cat')
        .toLowerCase()
        .replace(/ğ/g, 'g')
        .replace(/ü/g, 'u')
        .replace(/ş/g, 's')
        .replace(/ı/g, 'i')
        .replace(/ö/g, 'o')
        .replace(/ç/g, 'c')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');
    return this.store.create(TENANT_COLLECTION.gymSupplierCategories, {
      ...dto,
      key: rawKey || `cat_${Date.now()}`,
    });
  }

  updateSupplierCategory(id: string, dto: GymRecordDto) {
    return this.store.update(
      TENANT_COLLECTION.gymSupplierCategories,
      id,
      ErrorCode.GYM_CATEGORY_NOT_FOUND,
      'Category not found',
      dto,
    );
  }

  removeSupplierCategory(id: string) {
    return this.store.softDelete(
      TENANT_COLLECTION.gymSupplierCategories,
      id,
      ErrorCode.GYM_CATEGORY_NOT_FOUND,
      'Category not found',
    );
  }

  listSuppliers(query: GymListQueryDto) {
    return this.store.page<Doc>(TENANT_COLLECTION.gymSuppliers, query);
  }

  createSupplier(dto: GymRecordDto) {
    return this.store.create(TENANT_COLLECTION.gymSuppliers, {
      ...dto,
      balance: dto.balance ?? 0,
      status: dto.status ?? 'active',
    });
  }

  updateSupplier(id: string, dto: GymRecordDto) {
    return this.store.update(
      TENANT_COLLECTION.gymSuppliers,
      id,
      ErrorCode.GYM_SUPPLIER_NOT_FOUND,
      'Supplier not found',
      dto,
    );
  }

  removeSupplier(id: string) {
    return this.store.softDelete(
      TENANT_COLLECTION.gymSuppliers,
      id,
      ErrorCode.GYM_SUPPLIER_NOT_FOUND,
      'Supplier not found',
    );
  }

  listAccounting(query: GymListQueryDto) {
    return this.store.page<Doc>(TENANT_COLLECTION.gymAccountingEntries, query);
  }

  /**
   * The entries dated in [from, to) (ISO instants), newest first: the ledger, overview and reports
   * ask only for the period they show instead of every entry the gym ever wrote. Reads ≈ the
   * entries in the range (single-field `entryDate` index; no composite index).
   */
  async listAccountingRange(from: string, to: string) {
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Invalid accounting range');
    }
    if (toMs - fromMs > MAX_ACCOUNTING_RANGE_MS) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, 'Accounting range is too long (max 400 days)');
    }
    const items = await this.store.listBetweenInstants<Doc>(
      TENANT_COLLECTION.gymAccountingEntries,
      'entryDate',
      new Date(fromMs).toISOString(),
      new Date(toMs).toISOString(),
    );
    const byId = new Map<string, Doc>();
    for (const item of items) byId.set(item.id, item);
    return [...byId.values()].sort((left, right) => entryMillis(right) - entryMillis(left) || String(right.id).localeCompare(String(left.id)));
  }

  /**
   * All-time income, expense and net without reading the entries: the sum of the monthly report
   * counters (`gymStats/m-YYYY-MM`, kept up to date on every write), ≈ one read per month. Until
   * the counters are first built (`ready: false`) the panel shows no total.
   */
  async accountingTotals() {
    const stats = this.store.collection(TENANT_COLLECTION.gymStats);
    const meta = (await stats.doc(STATS_META_ID).get()).data() as { status?: string; rebuiltAt?: string } | undefined;
    if (!meta || (meta.status !== 'ready' && !meta.rebuiltAt)) {
      return { ready: false, income: 0, expense: 0, net: 0, months: 0 };
    }
    const months = await stats
      .where(FieldPath.documentId(), '>=', 'm-')
      .where(FieldPath.documentId(), '<', 'm.')
      .get();
    let income = 0;
    let expense = 0;
    for (const doc of months.docs) {
      const counters = readCounters(doc.data());
      income += counters.income;
      expense += counters.expense;
    }
    const round2 = (value: number) => Math.round(value * 100) / 100;
    return { ready: true, income: round2(income), expense: round2(expense), net: round2(income - expense), months: months.size };
  }

  accountingChanges(since: string) {
    return this.store.changes<Doc>(TENANT_COLLECTION.gymAccountingEntries, since);
  }

  async createAccounting(dto: GymRecordDto) {
    const created = await this.store.create(TENANT_COLLECTION.gymAccountingEntries, {
      ...dto,
      entryDate: dto.entryDate || new Date().toISOString(),
    });
    this.invalidateExpenseAnalytics();
    return created;
  }

  async updateAccounting(id: string, dto: GymRecordDto) {
    const updated = await this.store.update(
      TENANT_COLLECTION.gymAccountingEntries,
      id,
      ErrorCode.GYM_ACCOUNTING_NOT_FOUND,
      'Entry not found',
      dto,
    );
    this.invalidateExpenseAnalytics();
    return updated;
  }

  async removeAccounting(id: string) {
    const removed = await this.store.softDelete(
      TENANT_COLLECTION.gymAccountingEntries,
      id,
      ErrorCode.GYM_ACCOUNTING_NOT_FOUND,
      'Entry not found',
    );
    this.invalidateExpenseAnalytics();
    return removed;
  }

  listAccountingCategories(query: GymListQueryDto) {
    return this.store.page<Doc>(TENANT_COLLECTION.gymAccountingCategories, query);
  }

  async createAccountingCategory(dto: GymRecordDto) {
    const created = await this.store.create(TENANT_COLLECTION.gymAccountingCategories, dto);
    this.invalidateExpenseAnalytics();
    return created;
  }

  async removeAccountingCategory(id: string) {
    const removed = await this.store.softDelete(
      TENANT_COLLECTION.gymAccountingCategories,
      id,
      ErrorCode.GYM_CATEGORY_NOT_FOUND,
      'Category not found',
    );
    this.invalidateExpenseAnalytics();
    return removed;
  }


  async getExpenseAnalytics(query: { startDate?: string; endDate?: string; branchId?: string }) {
    const now = new Date();
    const startStr = query.startDate || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const endStr = query.endDate || now.toISOString().slice(0, 10);
    const tenantId = typeof this.store.tenantId === 'function' ? this.store.tenantId() : '';
    const cacheKey = `${tenantId}|${startStr}|${endStr}|${query.branchId ?? ''}`;
    return this.expenseAnalyticsCache.get(cacheKey, () => this.computeExpenseAnalytics(now, startStr, endStr, query.branchId));
  }

  private async computeExpenseAnalytics(now: Date, startStr: string, endStr: string, branchId?: string) {
    // Only the entries the answer uses: the asked range and the 6-month trend (not every entry).
    const trendStart = new Date(now.getFullYear(), now.getMonth() - 5, 1);
    const trendFrom = `${trendStart.getFullYear()}-${String(trendStart.getMonth() + 1).padStart(2, '0')}-01`;
    const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const trendTo = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}-01`;
    const afterEnd = new Date(Date.parse(`${endStr}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
    const [entries, categories] = await Promise.all([
      this.store.listBetweenAny<Doc>(
        TENANT_COLLECTION.gymAccountingEntries,
        ['entryDate', 'createdAt'],
        startStr < trendFrom ? startStr : trendFrom,
        afterEnd > trendTo ? afterEnd : trendTo,
      ),
      this.store.list<Doc>(TENANT_COLLECTION.gymAccountingCategories),
    ]);

    const categoryMap = new Map<string, string>();
    for (const cat of categories) {
      if (cat.id && cat['name']) categoryMap.set(cat.id, String(cat['name']));
    }

    let totalIncome = 0;
    let totalExpense = 0;
    const categoryTotals = new Map<string, { name: string; amount: number; count: number }>();
    const methodTotals = new Map<string, number>();

    const monthlyMap = new Map<string, { month: string; income: number; expense: number; net: number }>();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const mKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      monthlyMap.set(mKey, { month: mKey, income: 0, expense: 0, net: 0 });
    }

    const toDateKey = (val: unknown): string => {
      if (!val) return '';
      if (typeof val === 'string') return val.slice(0, 10);
      if (val instanceof Date) return val.toISOString().slice(0, 10);
      if (typeof val === 'object') {
        const anyVal = val as Record<string, unknown>;
        if (typeof anyVal.toDate === 'function') {
          return (anyVal.toDate() as Date).toISOString().slice(0, 10);
        }
        if (typeof anyVal._seconds === 'number') {
          return new Date((anyVal._seconds as number) * 1000).toISOString().slice(0, 10);
        }
      }
      return '';
    };

    for (const entry of entries) {
      if (branchId && entry['branchId'] && entry['branchId'] !== branchId) continue;
      const amount = Number(entry['amount'] ?? 0);
      if (isNaN(amount) || amount <= 0) continue;

      const rawDate = toDateKey(entry['entryDate'] || entry['createdAt']);
      const monthKey = rawDate ? rawDate.slice(0, 7) : '';
      const type = String(entry['type'] ?? 'income').toLowerCase();
      const method = String(entry['paymentMethod'] ?? 'cash');

      if (monthKey && monthlyMap.has(monthKey)) {
        const trend = monthlyMap.get(monthKey)!;
        if (type === 'expense') {
          trend.expense += amount;
        } else {
          trend.income += amount;
        }
        trend.net = trend.income - trend.expense;
      }

      if (rawDate && (rawDate < startStr || rawDate > endStr)) continue;

      if (type === 'expense') {
        totalExpense += amount;
        const rawCat = String(entry['category'] || 'Diğer Gider');
        const catName = categoryMap.get(rawCat) || rawCat;
        const currentCat = categoryTotals.get(catName) || { name: catName, amount: 0, count: 0 };
        currentCat.amount += amount;
        currentCat.count++;
        categoryTotals.set(catName, currentCat);

        const currentMethod = methodTotals.get(method) || 0;
        methodTotals.set(method, currentMethod + amount);
      } else {
        totalIncome += amount;
      }
    }

    const netProfit = totalIncome - totalExpense;
    const expenseMargin = totalIncome > 0 ? (totalExpense / totalIncome) * 100 : 0;

    const categoryBreakdown = Array.from(categoryTotals.values())
      .map((c) => ({
        ...c,
        amount: Math.round(c.amount * 100) / 100,
        percentage: totalExpense > 0 ? Math.round((c.amount / totalExpense) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.amount - a.amount);

    const monthlyTrend = Array.from(monthlyMap.values()).map((m) => ({
      ...m,
      income: Math.round(m.income * 100) / 100,
      expense: Math.round(m.expense * 100) / 100,
      net: Math.round(m.net * 100) / 100,
    }));

    return {
      startDate: startStr,
      endDate: endStr,
      totalIncome: Math.round(totalIncome * 100) / 100,
      totalExpense: Math.round(totalExpense * 100) / 100,
      netProfit: Math.round(netProfit * 100) / 100,
      expenseMarginPercentage: Math.round(expenseMargin * 10) / 10,
      topCategory: categoryBreakdown[0] || null,
      categoryBreakdown,
      monthlyTrend,
    };
  }

  getEinvoiceConfig() {
    return this.store.getSingleton(TENANT_COLLECTION.gymEinvoiceConfig);
  }

  saveEinvoiceConfig(dto: GymRecordDto) {
    return this.store.upsertSingleton(TENANT_COLLECTION.gymEinvoiceConfig, dto);
  }

  listInvoices(query: GymListQueryDto) {
    return this.store.page<Doc>(TENANT_COLLECTION.gymEinvoiceItems, query);
  }

  createInvoice(dto: GymRecordDto) {
    const kdvRate = dto.kdvRate ?? 20;
    const amount = dto.amount ?? 0;
    const kdvAmount = dto.kdvAmount != null ? Number(dto.kdvAmount) : (amount * kdvRate) / 100;
    const now = new Date();
    const year = now.getFullYear();
    const defaultPrefix = dto.direction === 'inbound' ? 'GEL' : 'GIB';
    const prefix = (dto.prefix || (dto.invoiceNumber ? dto.invoiceNumber.slice(0, 3) : defaultPrefix)).toUpperCase();
    const generatedNo = `${prefix}${year}${String(Date.now()).slice(-9)}`;
    const gibUuid = dto.gibUuid || (typeof crypto !== 'undefined' && (crypto as any).randomUUID ? (crypto as any).randomUUID() : `uuid-${Date.now()}`);
    return this.store.create(TENANT_COLLECTION.gymEinvoiceItems, {
      ...dto,
      invoiceNumber: dto.invoiceNumber || generatedNo,
      gibUuid,
      direction: dto.direction ?? 'outbound',
      kdvRate,
      kdvAmount,
      totalAmount: dto.totalAmount != null ? Number(dto.totalAmount) : amount + kdvAmount,
      status: dto.status ?? 'draft',
      issueDate: dto.issueDate || now.toISOString(),
      issueTime: dto.issueTime || now.toTimeString().split(' ')[0],
    });
  }

  updateInvoice(id: string, dto: GymRecordDto) {
    return this.store.update(
      TENANT_COLLECTION.gymEinvoiceItems,
      id,
      ErrorCode.GYM_EINVOICE_NOT_FOUND,
      'Invoice not found',
      dto,
    );
  }

  removeInvoice(id: string) {
    return this.store.softDelete(
      TENANT_COLLECTION.gymEinvoiceItems,
      id,
      ErrorCode.GYM_EINVOICE_NOT_FOUND,
      'Invoice not found',
    );
  }
}

/** Stock category code from its name; Turkish letters simplified ("İçecek & Su" -> "icecek_su"). */
export function categoryKey(name: string): string {
  const key = name
    .toLocaleLowerCase('tr')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ı/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return key || 'cat';
}
