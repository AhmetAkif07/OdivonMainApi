import { FirebaseService } from '../../shared/firebase/firebase.service';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { IyzicoProvider } from './iyzico.provider';
import { PaymentsService } from './payments.service';
import { SAAS_SANDBOX_PRICES } from './saas-prices';

const PRO_YEARLY_KURUS = SAAS_SANDBOX_PRICES.pro.yearly * 100;

describe('PaymentsService tenant and source boundaries', () => {
  const documents = new Map<string, Record<string, unknown>>();
  const get = (path: string) => Promise.resolve({ exists: documents.has(path), data: () => documents.get(path) });
  const doc = (path: string) => ({
    path, get: () => get(path),
    set: async (data: Record<string, unknown>) => { documents.set(path, data); },
  });
  const tx = {
    get: (ref: { path: string }) => get(ref.path),
    update: (ref: { path: string }, data: Record<string, unknown>) => {
      documents.set(ref.path, { ...documents.get(ref.path), ...data });
    },
    set: (ref: { path: string }, data: Record<string, unknown>) => {
      documents.set(ref.path, data);
    },
  };
  let autoId = 0;
  const db = {
    doc,
    runTransaction: (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
    collection: (name: string) => ({
      doc: (id?: string) => ({ ...doc(`${name}/${id ?? `auto-${++autoId}`}`), id: id ?? `auto-${autoId}` }),
      where: (_field: string, _operator: string, value: string) => ({ get: async () => ({
        docs: [...documents.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && data.saleId === value)
          .map(([, data]) => ({ data: () => data })),
      }) }),
    }),
  };
  const firebase = { db } as unknown as FirebaseService;
  let role: 'owner' | 'admin' = 'owner';
  let modules: string[] | undefined;
  const tenant = { getTenantId: () => 'tenant-a', getUserId: () => 'staff-a',
    getStore: () => ({ role, modules }) } as TenantContext;
  const iyzico = { id: 'iyzico', verifyCheckout: jest.fn() } as unknown as IyzicoProvider;
  const service = new PaymentsService(firebase, tenant, iyzico);

  beforeEach(() => { documents.clear(); role = 'owner'; modules = undefined; jest.clearAllMocks(); });

  it('derives the vet charge from the tenant sale minus recorded collections', async () => {
    documents.set('tenants/tenant-a/sales/sale-1', { type: 'sale', customerId: 'customer-1', total: 120.5 });
    documents.set('tenants/tenant-a/collections/paid-1', { saleId: 'sale-1', kind: 'collection', amount: 20.25 });
    documents.set('tenants/tenant-b/collections/paid-2', { saleId: 'sale-1', kind: 'collection', amount: 999 });
    await expect(service['resolveSource']('tenant-a', 'vet_sale', 'sale-1')).resolves.toEqual({
      amountKurus: 10025, buyerId: 'customer-1',
    });
  });

  it('uses only the open gym receivable remaining amount', async () => {
    documents.set('tenants/tenant-a/gymReceivables/plan-1', { status: 'open', userId: 'member-1', remainingAmount: 65.75 });
    await expect(service['resolveSource']('tenant-a', 'gym_receivable', 'plan-1')).resolves.toEqual({
      amountKurus: 6575, buyerId: 'member-1',
    });
    documents.set('tenants/tenant-a/gymReceivables/plan-1', { status: 'paid', userId: 'member-1', remainingAmount: 0 });
    await expect(service['resolveSource']('tenant-a', 'gym_receivable', 'plan-1')).rejects.toThrow('not open');
  });

  it('does not expose another tenant payment session', async () => {
    documents.set('paymentSessions/foreign', { id: 'foreign', tenantId: 'tenant-b', token: 'token' });
    await expect(service.get('foreign')).rejects.toThrow('not found');
  });

  it('rejects a callback token before asking the provider', async () => {
    documents.set('paymentSessions/attempt', { id: 'attempt', tenantId: 'tenant-a',
      provider: 'iyzico', token: 'real-token', status: 'pending' });
    await expect(service.handleCallback('attempt', 'forged-token')).rejects.toThrow('Invalid checkout token');
    expect(iyzico.verifyCheckout).not.toHaveBeenCalled();
  });

  it('uses server prices for SaaS orders and records sandbox success without activating the license', async () => {
    const order = await service.createSaasOrder({ planId: 'pro', billingCycle: 'yearly' });
    expect(order.amountKurus).toBe(PRO_YEARLY_KURUS);
    await expect(service['resolveSource']('tenant-a', 'saas_subscription', order.id)).resolves.toEqual({
      amountKurus: PRO_YEARLY_KURUS, buyerId: 'tenant-a', planId: 'pro', billingCycle: 'yearly',
    });
    documents.set('paymentSessions/saas-session', {
      id: 'saas-session', tenantId: 'tenant-a', provider: 'iyzico', source: 'saas_subscription',
      sourceId: order.id, amountKurus: PRO_YEARLY_KURUS, token: 'valid-token', status: 'pending',
    });
    documents.set(`tenants/tenant-a/paymentReservations/saas_subscription_${order.id}`, {
      sessionId: 'saas-session', status: 'pending',
    });
    (iyzico.verifyCheckout as jest.Mock).mockResolvedValue({ status: 'succeeded', providerPaymentId: 'iyzico-1' });
    await service.handleCallback('saas-session', 'valid-token');
    expect(documents.get(`tenants/tenant-a/paymentSaasOrders/${order.id}`)?.status).toBe('sandbox_succeeded');
    expect(documents.has('tenants/tenant-a/gymSaasSubscription/default')).toBe(false);
    await service.handleCallback('saas-session', 'valid-token');
    expect(documents.get('paymentSessions/saas-session')?.status).toBe('succeeded');
  });

  it('marks a clinic website order paid by card and issues its gift voucher once', async () => {
    const hook = jest.fn().mockResolvedValue(undefined);
    service.onDietOrderPaid(hook);
    documents.set('tenants/tenant-a/dietOrders/ord-1', {
      id: 'ord-1', kind: 'voucher', title: '500 ₺ hediye çeki', amountTl: 500, recipientName: 'Ece',
      status: 'awaiting_payment', voucherCode: null, deletedAt: null,
    });
    documents.set('paymentSessions/diet-session', {
      id: 'diet-session', tenantId: 'tenant-a', provider: 'iyzico', source: 'diet_order', sourceId: 'ord-1',
      amountKurus: 50000, token: 'diet-token', status: 'pending', returnOrigin: 'https://diet.odivon.com', returnPath: '/k/arslan',
    });
    documents.set('tenants/tenant-a/paymentReservations/diet_order_ord-1', { sessionId: 'diet-session', status: 'pending' });
    (iyzico.verifyCheckout as jest.Mock).mockResolvedValue({ status: 'succeeded', providerPaymentId: 'iyzico-9' });
    await service.handleCallback('diet-session', 'diet-token');
    const order = documents.get('tenants/tenant-a/dietOrders/ord-1')!;
    expect(order).toMatchObject({ status: 'paid', paymentMethod: 'card', paymentSessionId: 'diet-session' });
    expect(order.voucherCode).toMatch(/^HDY-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const vouchers = [...documents.entries()].filter(([path]) => path.startsWith('tenants/tenant-a/dietVouchers/'));
    expect(vouchers).toHaveLength(1);
    expect(vouchers[0][1]).toMatchObject({ code: order.voucherCode, amountTl: 500, orderId: 'ord-1', status: 'active' });
    expect(hook).toHaveBeenCalledWith('tenant-a', 'ord-1');
    expect(documents.get('paymentSessions/diet-session')?.fulfilledAt).toBeTruthy();
    await expect(service.returnUrl('diet-session', 'succeeded')).resolves.toBe(
      'https://diet.odivon.com/k/arslan?paymentSession=diet-session&status=succeeded',
    );
  });

  it('refuses a clinic order whose amount changed after the checkout', async () => {
    documents.set('tenants/tenant-a/dietOrders/ord-2', { id: 'ord-2', kind: 'package', amountTl: 900, status: 'awaiting_payment', deletedAt: null });
    documents.set('paymentSessions/diet-2', {
      id: 'diet-2', tenantId: 'tenant-a', provider: 'iyzico', source: 'diet_order', sourceId: 'ord-2',
      amountKurus: 50000, token: 't2', status: 'pending',
    });
    documents.set('tenants/tenant-a/paymentReservations/diet_order_ord-2', { sessionId: 'diet-2', status: 'pending' });
    (iyzico.verifyCheckout as jest.Mock).mockResolvedValue({ status: 'succeeded', providerPaymentId: 'iyzico-10' });
    await service.handleCallback('diet-2', 't2').catch(() => undefined);
    expect(documents.get('tenants/tenant-a/dietOrders/ord-2')?.status).toBe('awaiting_payment');
  });

  it('returns the browser to the paying panel, or to the live panel of the payment product', () => {
    const back = (origin: string | undefined, source: string) => service['returnOrigin'](origin, source as never);
    // any origin allowed to call the API is a valid return origin
    expect(back('https://hair.odivon.com', 'saas_subscription')).toBe('https://hair.odivon.com');
    expect(back('https://rent.odivon.com', 'rentacar_reservation')).toBe('https://rent.odivon.com');
    expect(back('https://odivon-management.dogangns-98.workers.dev', 'saas_subscription')).toBe('https://odivon-management.dogangns-98.workers.dev');
    // unknown origins never leave the Odivon domains and land on the product's live panel
    expect(back('https://evil.example', 'gym_wallet_topup')).toBe('https://gym.odivon.com');
    expect(back(undefined, 'rentacar_reservation')).toBe('https://rent.odivon.com');
    expect(back(undefined, 'vet_sale')).toBe('https://vet.odivon.com');
    modules = ['hair'];
    expect(back(undefined, 'saas_subscription')).toBe('https://hair.odivon.com');
    modules = ['parking'];
    expect(back(undefined, 'saas_subscription')).toBe('https://park.odivon.com');
    modules = ['fgas'];
    expect(back(undefined, 'saas_subscription')).toBe('https://gym.odivon.com');
  });

  it('rejects SaaS order creation by a tenant admin', async () => {
    role = 'admin';
    await expect(service.createSaasOrder({ planId: 'starter', billingCycle: 'monthly' }))
      .rejects.toThrow('tenant owner');
    expect([...documents.keys()]).toEqual([]);
  });

  it('sells the APM packages only to APM tenants, at exact kuruş amounts', async () => {
    modules = ['apm'];
    expect(Object.keys(await service.saasPlans())).toEqual(['apm_limited', 'apm_premium']);
    expect((await service.createSaasOrder({ planId: 'apm_limited', billingCycle: 'monthly' })).amountKurus).toBe(3999);
    expect((await service.createSaasOrder({ planId: 'apm_premium', billingCycle: 'monthly' })).amountKurus).toBe(5999);
    await expect(service.createSaasOrder({ planId: 'pro', billingCycle: 'monthly' })).rejects.toThrow('not available');
    await expect(service.createSaasOrder({ planId: 'apm_premium', billingCycle: 'yearly' })).rejects.toThrow('Invalid SaaS plan');

    modules = ['gym'];
    expect(Object.keys(await service.saasPlans())).toEqual(['starter', 'pro', 'enterprise']);
    await expect(service.createSaasOrder({ planId: 'apm_limited', billingCycle: 'monthly' })).rejects.toThrow('not available');
  });
});
