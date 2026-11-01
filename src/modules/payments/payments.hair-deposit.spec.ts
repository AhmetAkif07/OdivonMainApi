import { FirebaseService } from '../../shared/firebase/firebase.service';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { GymPaymentCredentialsService } from './gym-payment-credentials.service';
import { IyzicoProvider } from './iyzico.provider';
import { PaymentsService } from './payments.service';

describe('PaymentsService hair booking deposit', () => {
  const documents = new Map<string, Record<string, unknown>>();
  const get = (path: string) => Promise.resolve({ exists: documents.has(path), data: () => documents.get(path) });
  const doc = (path: string) => ({ path, get: () => get(path) });
  const tx = {
    get: (ref: { path: string }) => get(ref.path),
    update: (ref: { path: string }, data: Record<string, unknown>) => {
      documents.set(ref.path, { ...documents.get(ref.path), ...data });
    },
    set: (ref: { path: string }, data: Record<string, unknown>) => { documents.set(ref.path, data); },
  };
  const db = {
    doc,
    runTransaction: (work: (transaction: typeof tx) => Promise<unknown>) => work(tx),
    collection: (name: string) => ({ doc: (id: string) => doc(`${name}/${id}`) }),
  };
  const tenant = { getTenantId: () => 'salon-a', getUserId: () => 'public-booking', getStore: () => ({}) } as unknown as TenantContext;
  const iyzico = { id: 'iyzico', verifyCheckout: jest.fn() } as unknown as IyzicoProvider;
  const credentials = {
    resolve: jest.fn().mockResolvedValue({ apiKey: 'k', secretKey: 's', mode: 'sandbox' }),
    isAvailable: jest.fn().mockResolvedValue(true),
  } as unknown as GymPaymentCredentialsService;
  const service = new PaymentsService({ db } as unknown as FirebaseService, tenant, iyzico, credentials);

  const seed = (appointment: Record<string, unknown> | null, autoConfirm = true) => {
    documents.clear();
    documents.set('paymentSessions/dep-1', {
      id: 'dep-1', tenantId: 'salon-a', provider: 'iyzico', source: 'hair_booking_deposit', sourceId: 'apt-1',
      amountKurus: 15000, token: 'tok', status: 'pending', credentialScope: 'tenant',
      returnOrigin: 'https://hair.odivon.com', returnPath: '/booking/salon/confirm?id=apt-1&token=t',
    });
    documents.set('tenants/salon-a/paymentReservations/hair_booking_deposit_apt-1', { sessionId: 'dep-1', status: 'pending' });
    documents.set('tenants/salon-a/hairSettings/salon-a', { autoConfirmOnlineBooking: autoConfirm });
    if (appointment) documents.set('tenants/salon-a/hairAppointments/apt-1', appointment);
    (iyzico.verifyCheckout as jest.Mock).mockResolvedValue({ status: 'succeeded', providerPaymentId: 'pay-1' });
  };

  it('records the paid deposit on the appointment and confirms it once', async () => {
    seed({ status: 'pending', depositAmount: 150, version: 3 });
    await service.handleCallback('dep-1', 'tok');
    const appointment = documents.get('tenants/salon-a/hairAppointments/apt-1')!;
    expect(appointment).toMatchObject({ depositPaidAmount: 150, depositPaymentSessionId: 'dep-1', status: 'confirmed', version: 4 });
    expect(documents.get('paymentSessions/dep-1')).toMatchObject({ status: 'succeeded' });
    expect(documents.get('paymentSessions/dep-1')?.fulfilledAt).toBeTruthy();
    await service.handleCallback('dep-1', 'tok');
    expect(documents.get('tenants/salon-a/hairAppointments/apt-1')?.version).toBe(4);
  });

  it('keeps the booking pending when the salon confirms bookings by hand', async () => {
    seed({ status: 'pending', depositAmount: 150, version: 1 }, false);
    await service.handleCallback('dep-1', 'tok');
    expect(documents.get('tenants/salon-a/hairAppointments/apt-1')).toMatchObject({ status: 'pending', depositPaidAmount: 150 });
  });

  it('flags the payment for review when the appointment is gone', async () => {
    seed(null);
    await service.handleCallback('dep-1', 'tok');
    expect(documents.get('paymentSessions/dep-1')).toMatchObject({ status: 'succeeded', reviewPending: true });
  });

  it('returns the browser to the booking confirmation page', async () => {
    seed({ status: 'pending', depositAmount: 150 });
    await expect(service.returnUrl('dep-1', 'succeeded')).resolves.toBe(
      'https://hair.odivon.com/booking/salon/confirm?id=apt-1&token=t&paymentSession=dep-1&status=succeeded',
    );
  });

  it('only shows a deposit session for its own appointment', async () => {
    seed({ status: 'pending', depositAmount: 150 });
    await expect(service.hairDepositSession('dep-1', 'other-apt', false)).rejects.toThrow('not found');
    await expect(service.hairDepositSession('dep-1', 'apt-1', false)).resolves.toMatchObject({ status: 'pending', amountKurus: 15000 });
  });
});
