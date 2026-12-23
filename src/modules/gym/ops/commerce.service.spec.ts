import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { GymCommerceService } from './commerce.service';

describe('GymCommerceService wallet and package sale', () => {
  const store = { create: jest.fn(), userId: jest.fn() };
  const members = { getByIdOrThrow: jest.fn(), save: jest.fn() };
  const accessSync = { syncMemberSafely: jest.fn() };
  const packages = { getByIdOrThrow: jest.fn() };
  let service: GymCommerceService;

  beforeEach(() => {
    jest.resetAllMocks();
    store.userId.mockReturnValue('staff-1');
    store.create.mockImplementation(async (_name: string, fields: object) => ({ id: 'tx', ...fields }));
    members.getByIdOrThrow.mockResolvedValue({ uid: 'm1', walletBalance: 100, membershipStatus: 'expired' });
    members.save.mockImplementation(async (member: object) => member);
    packages.getByIdOrThrow.mockResolvedValue({ id: 'p1', name: '1 Aylık', price: 1500, durationDays: 30, status: 'active' });
    service = new GymCommerceService(store as never, members as never, accessSync as never, packages as never);
  });

  async function expectCode(promise: Promise<unknown>, code: string) {
    await expect(promise).rejects.toBeInstanceOf(AppException);
    await promise.catch((error: AppException) => expect(error.code).toBe(code));
  }

  it('requires an explicit member instead of falling back to the caller', async () => {
    await expectCode(service.adjustWallet({ amount: 50 }), ErrorCode.VALIDATION_ERROR);
    expect(members.save).not.toHaveBeenCalled();
  });

  it.each([0, -50, Number.NaN])('rejects a non-positive amount (%s)', async (amount) => {
    await expectCode(service.adjustWallet({ userId: 'm1', amount }), ErrorCode.VALIDATION_ERROR);
    expect(members.save).not.toHaveBeenCalled();
  });

  it('rejects an unknown transaction type', async () => {
    await expectCode(service.adjustWallet({ userId: 'm1', amount: 5, walletType: 'gift' as never }), ErrorCode.VALIDATION_ERROR);
  });

  it('credits a deposit and debits within balance', async () => {
    await service.adjustWallet({ userId: 'm1', amount: 50, walletType: 'deposit' });
    expect(members.save).toHaveBeenLastCalledWith(expect.objectContaining({ walletBalance: 150 }));
    await service.adjustWallet({ userId: 'm1', amount: 40, walletType: 'debit' });
    expect(members.save).toHaveBeenLastCalledWith(expect.objectContaining({ walletBalance: 60 }));
    await expectCode(service.adjustWallet({ userId: 'm1', amount: 400, walletType: 'debit' }), ErrorCode.GYM_WALLET_INSUFFICIENT);
  });

  it('requires a packageId and a target member for package sales', async () => {
    await expectCode(service.purchasePackage({ userId: 'm1', amount: 0, durationDays: 3650 }), ErrorCode.VALIDATION_ERROR);
    await expectCode(service.purchasePackage({ packageId: 'p1' }), ErrorCode.VALIDATION_ERROR);
    expect(members.save).not.toHaveBeenCalled();
  });

  it('takes price, duration and name from the package, not the request body', async () => {
    const before = Date.now();
    const updated = (await service.purchasePackage({
      userId: 'm1',
      packageId: 'p1',
      amount: 1,
      price: 1,
      durationDays: 3650,
      name: 'Bedava',
      paymentMethod: 'cash',
    })) as { packagePrice: number; packageLabel: string; membershipEndsAt: string };
    expect(updated.packagePrice).toBe(1500);
    expect(updated.packageLabel).toBe('1 Aylık');
    const days = (new Date(updated.membershipEndsAt).getTime() - before) / 86_400_000;
    expect(days).toBeGreaterThan(29);
    expect(days).toBeLessThan(31);
    expect(store.create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'income', amount: 1500, userId: 'm1' }));
  });

  it('refuses a wallet sale the member cannot afford', async () => {
    await expectCode(service.purchasePackage({ userId: 'm1', packageId: 'p1', paymentMethod: 'wallet' }), ErrorCode.GYM_WALLET_INSUFFICIENT);
    expect(accessSync.syncMemberSafely).not.toHaveBeenCalled();
  });

  it('refuses an inactive package', async () => {
    packages.getByIdOrThrow.mockResolvedValue({ id: 'p1', name: 'Eski', price: 10, durationDays: 30, status: 'archived' });
    await expectCode(service.purchasePackage({ userId: 'm1', packageId: 'p1' }), ErrorCode.GYM_PACKAGE_NOT_FOUND);
  });
});

describe('GymCommerceService checkout receipt', () => {
  it('books one income entry with the product lines of the receipt', async () => {
    const products: Record<string, Record<string, unknown>> = {
      su: { id: 'su', name: 'Su', price: 20, stock: 10 },
      bar: { id: 'bar', name: 'Protein Bar', price: 75, stock: 5 },
    };
    const store = {
      userId: jest.fn(() => 'staff-1'),
      getOrThrow: jest.fn(async (_name: string, id: string) => products[id]),
      save: jest.fn(),
      create: jest.fn(async (_name: string, fields: object) => ({ id: `s${Math.random()}`, ...fields })),
    };
    const service = new GymCommerceService(store as never, {} as never, {} as never, {} as never);
    await service.checkout({
      paymentMethod: 'cash',
      items: [
        { productId: 'su', quantity: 2 },
        { productId: 'bar', quantity: 1 },
      ],
    });
    const entry = store.create.mock.calls.find(([name]) => name === 'gymAccountingEntries')?.[1];
    expect(entry).toMatchObject({
      type: 'income',
      amount: 115,
      items: [
        { productId: 'su', productName: 'Su', quantity: 2, unitPrice: 20, totalAmount: 40 },
        { productId: 'bar', productName: 'Protein Bar', quantity: 1, unitPrice: 75, totalAmount: 75 },
      ],
    });
  });
});

describe('GymCommerceService accounting range', () => {
  const store = { listBetweenInstants: jest.fn() };
  const service = new GymCommerceService(store as never, {} as never, {} as never, {} as never);

  beforeEach(() => store.listBetweenInstants.mockReset());

  it('reads only the asked range by entryDate and sorts newest first, each entry once', async () => {
    store.listBetweenInstants.mockResolvedValue([
      { id: 'a', entryDate: '2026-12-01T09:00:00.000Z' },
      { id: 'b', entryDate: { toMillis: () => Date.parse('2026-12-05T09:00:00.000Z') } },
      { id: 'a', entryDate: '2026-12-01T09:00:00.000Z' },
    ]);
    const items = await service.listAccountingRange('2026-11-30T21:00:00.000Z', '2026-12-31T21:00:00.000Z');
    expect(store.listBetweenInstants).toHaveBeenCalledWith(
      'gymAccountingEntries',
      'entryDate',
      '2026-11-30T21:00:00.000Z',
      '2026-12-31T21:00:00.000Z',
    );
    expect(items.map((item) => item.id)).toEqual(['b', 'a']);
  });

  it('rejects an empty, reversed or too long range', async () => {
    await expect(service.listAccountingRange('2026-12-02T00:00:00Z', '2026-12-01T00:00:00Z')).rejects.toBeInstanceOf(AppException);
    await expect(service.listAccountingRange('x', '2026-12-01T00:00:00Z')).rejects.toBeInstanceOf(AppException);
    await expect(service.listAccountingRange('2024-01-01T00:00:00Z', '2026-12-01T00:00:00Z')).rejects.toBeInstanceOf(AppException);
    expect(store.listBetweenInstants).not.toHaveBeenCalled();
  });
});

describe('GymCommerceService accounting totals', () => {
  function serviceWith(meta: object | undefined, months: object[]) {
    const where = jest.fn();
    const query = { where, get: jest.fn().mockResolvedValue({ docs: months.map((m) => ({ data: () => m })), size: months.length }) };
    where.mockReturnValue(query);
    const collection = { doc: () => ({ get: async () => ({ data: () => meta }) }), where };
    const store = { collection: jest.fn().mockReturnValue(collection) };
    return { service: new GymCommerceService(store as never, {} as never, {} as never, {} as never), query };
  }

  it('sums the monthly counters instead of reading entries', async () => {
    const { service, query } = serviceWith({ status: 'ready' }, [
      { income: 1000.5, expense: 200 },
      { income: 300, expense: 50.25 },
    ]);
    await expect(service.accountingTotals()).resolves.toEqual({ ready: true, income: 1300.5, expense: 250.25, net: 1050.25, months: 2 });
    expect(query.get).toHaveBeenCalledTimes(1);
  });

  it('says not ready before the counters exist', async () => {
    const { service, query } = serviceWith(undefined, []);
    await expect(service.accountingTotals()).resolves.toMatchObject({ ready: false });
    expect(query.get).not.toHaveBeenCalled();
  });
});

describe('GymCommerceService bank selection and supplement commissions', () => {
  function createHarness() {
    const db: Record<string, Record<string, Record<string, unknown>>> = {
      gymShopProducts: {
        whey: { id: 'whey', name: 'Whey Protein', category: 'protein', price: 1500, cost: 900, stock: 10 },
        water: { id: 'water', name: 'Su', category: 'drink', price: 20, cost: 5, stock: 50 },
      },
      gymShopCategories: {
        cat1: { id: 'cat1', key: 'protein', name: 'Protein & Tozlar', isSupplement: true },
        cat2: { id: 'cat2', key: 'drink', name: 'İçecek & Su', isSupplement: false },
      },
      gymBanks: {
        b1: { id: 'b1', bankName: 'Garanti BBVA', hasPos: true, status: 'active' },
        b2: { id: 'b2', bankName: 'Pasif Banka', hasPos: true, status: 'inactive' },
      },
      gymStaff: {
        coach1: { id: 'coach1', displayName: 'Ahmet Hoca', role: 'trainer', monthlySalary: 20000 },
      },
      gymShopSales: {},
      gymAccountingEntries: {},
      gymStaffCommissions: {},
      gymExitPayments: {},
    };
    let seq = 1;
    const store = {
      userId: jest.fn(() => 'cashier-1'),
      list: jest.fn(async (col: string) => Object.values(db[col] ?? {})),
      get: jest.fn(async (col: string, id: string) => db[col]?.[id] ?? null),
      getOrThrow: jest.fn(async (col: string, id: string, code: string) => {
        const found = db[col]?.[id];
        if (!found) throw new AppException(code as ErrorCode, 'not found');
        return found;
      }),
      create: jest.fn(async (col: string, fields: Record<string, unknown>) => {
        const id = `${col}-${seq++}`;
        const doc = { id, ...fields };
        db[col] ??= {};
        db[col][id] = doc;
        return doc;
      }),
      save: jest.fn(async (col: string, doc: Record<string, unknown>) => {
        db[col] ??= {};
        db[col][String(doc['id'])] = doc;
        return doc;
      }),
      update: jest.fn(async (col: string, id: string, code: string, _msg: string, patch: Record<string, unknown>) => {
        const found = db[col]?.[id];
        if (!found) throw new AppException(code as ErrorCode, 'not found');
        const next = { ...found, ...patch };
        db[col][id] = next;
        return next;
      }),
      softDelete: jest.fn(async (col: string, id: string) => {
        delete db[col]?.[id];
        return { id, deleted: true };
      }),
    };
    const service = new GymCommerceService(store as never, {} as never, {} as never, {} as never);
    return { db, store, service };
  }

  it('requires bank selection for card sales when active POS banks exist and persists bankId/bankName', async () => {
    const { db, service } = createHarness();
    await expect(
      service.checkout({ paymentMethod: 'card', items: [{ productId: 'water', quantity: 1 }] }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });

    await expect(
      service.checkout({ paymentMethod: 'card', bankId: 'b2', items: [{ productId: 'water', quantity: 1 }] }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_ERROR });

    await service.checkout({ paymentMethod: 'card', bankId: 'b1', items: [{ productId: 'water', quantity: 2 }] });
    const sale = Object.values(db['gymShopSales'])[0];
    const entry = Object.values(db['gymAccountingEntries'])[0];
    expect(sale).toMatchObject({ paymentMethod: 'card', bankId: 'b1', bankName: 'Garanti BBVA' });
    expect(entry).toMatchObject({ paymentMethod: 'card', bankId: 'b1', bankName: 'Garanti BBVA', amount: 40 });
  });

  it('accrues 50% of profit for supplement sales sold by a trainer, ignores non-supplements, and reverses on refund', async () => {
    const { db, service } = createHarness();
    await service.checkout({
      paymentMethod: 'card',
      bankId: 'b1',
      sellerStaffId: 'coach1',
      items: [
        { productId: 'whey', quantity: 2 }, // rev 3000, cost 1800, profit 1200 -> 50% = 600
        { productId: 'water', quantity: 1 }, // non-supplement -> 0
      ],
    });

    const commissions = Object.values(db['gymStaffCommissions']);
    expect(commissions).toHaveLength(1);
    expect(commissions[0]).toMatchObject({
      staffId: 'coach1',
      staffName: 'Ahmet Hoca',
      sourceType: 'supplement-sale',
      saleAmount: 3000,
      costAmount: 1800,
      profitAmount: 1200,
      commissionRate: 50,
      commissionAmount: 600,
      status: 'pending',
    });

    // Refund while pending cancels the commission.
    const wheySale = Object.values(db['gymShopSales']).find((s) => s['productId'] === 'whey')!;
    await service.refundSale(String(wheySale['id']));
    expect(db['gymStaffCommissions'][String(commissions[0]['id'])]).toMatchObject({ status: 'cancelled' });
  });

  it('creates a negative adjustment when refunding an already-paid supplement commission and supports payout', async () => {
    const { db, service } = createHarness();
    await service.checkout({
      paymentMethod: 'cash',
      sellerStaffId: 'coach1',
      items: [{ productId: 'whey', quantity: 1 }], // profit 600 -> commission 300
    });
    const sale = Object.values(db['gymShopSales'])[0];
    const comm = Object.values(db['gymStaffCommissions'])[0];
    const period = String(comm['periodKey']);

    const payout = await service.payoutStaffCommissions('coach1', {
      period,
      salaryAmount: 20000,
      paymentMethod: 'transfer',
    });
    expect(payout).toMatchObject({ salaryAmount: 20000, commissionAmount: 300, totalPaid: 20300, paidCommissionCount: 1 });
    expect(db['gymStaffCommissions'][String(comm['id'])]['status']).toBe('paid');

    await service.refundSale(String(sale['id']));
    const adjustments = Object.values(db['gymStaffCommissions']).filter(
      (c) => c['sourceType'] === 'supplement-refund-adjustment',
    );
    expect(adjustments).toHaveLength(1);
    expect(adjustments[0]).toMatchObject({ staffId: 'coach1', commissionAmount: -300, status: 'pending' });
  });
});
