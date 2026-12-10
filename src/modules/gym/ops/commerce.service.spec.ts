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
