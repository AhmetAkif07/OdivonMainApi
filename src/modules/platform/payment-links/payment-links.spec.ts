import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { paytrSign } from '../../payments/paytr.provider';
import { normalizeTrCellPhone, paytrLinkCreateToken, verifyPaytrLinkCallbackHash } from '../../payments/paytr-link.client';
import { PaymentEventsService } from '../../payments/monitoring/payment-events.service';
import { PlatformAuditService } from '../audit/platform-audit.service';
import { PlatformAdminUser } from '../platform-admin.guard';
import { PlatformPaymentLinksService, effectiveStatus, paytrExpiryDate } from './payment-links.service';

const ADMIN = { uid: 'admin-1', email: 'admin@odivon.test' } as PlatformAdminUser;
const credentials = { merchantId: '123456', merchantKey: 'merchant-key', merchantSalt: 'merchant-salt' };

function setup() {
  process.env.PAYTR_MERCHANT_ID = credentials.merchantId;
  process.env.PAYTR_MERCHANT_KEY = credentials.merchantKey;
  process.env.PAYTR_MERCHANT_SALT = credentials.merchantSalt;
  const db = new FakeFirestore();
  db.docs.set('tenants/t1', { name: 'Örnek Klinik' });
  const audit = { record: jest.fn(async () => undefined) };
  const events = { record: jest.fn(async () => undefined) };
  const service = new PlatformPaymentLinksService(
    { db } as unknown as FirebaseService,
    events as unknown as PaymentEventsService,
    audit as unknown as PlatformAuditService,
  );
  return { db, audit, events, service };
}

function callbackBody(callbackId: string, merchantOid: string, totalAmount: string, extra: Record<string, string> = {}) {
  const hash = paytrSign(credentials.merchantKey, callbackId + merchantOid + credentials.merchantSalt + 'success' + totalAmount);
  return { callback_id: callbackId, merchant_oid: merchantOid, status: 'success', total_amount: totalAmount,
    payment_amount: totalAmount, payment_type: 'card', currency: 'TL', test_mode: '1', hash, ...extra };
}

describe('PayTR link helpers', () => {
  it('signs link/create with name, price, currency, installment, type, lang, required field and salt', () => {
    const input = { name: 'Yıllık abonelik', amountMinor: 149990, currency: 'TL' as const, maxInstallment: 1, linkType: 'collection' as const,
      lang: 'tr' as const, email: 'musteri@example.com' };
    expect(paytrLinkCreateToken(credentials, input))
      .toBe(paytrSign(credentials.merchantKey, 'Yıllık abonelik149990TL1collectiontrmusteri@example.com' + credentials.merchantSalt));
    expect(paytrLinkCreateToken(credentials, { ...input, linkType: 'product', minCount: 1 }))
      .toBe(paytrSign(credentials.merchantKey, 'Yıllık abonelik149990TL1producttr1' + credentials.merchantSalt));
  });

  it('verifies the callback hash including callback_id', () => {
    const body = callbackBody('abc', 'PTR1', '1000');
    const fields = { callbackId: 'abc', merchantOid: 'PTR1', status: 'success', totalAmount: '1000', hash: body.hash };
    expect(verifyPaytrLinkCallbackHash(credentials, fields)).toBe(true);
    expect(verifyPaytrLinkCallbackHash(credentials, { ...fields, callbackId: 'other' })).toBe(false);
    expect(verifyPaytrLinkCallbackHash(credentials, { ...fields, hash: '' })).toBe(false);
  });

  it('normalizes Turkish mobile numbers to 05XXXXXXXXX', () => {
    expect(normalizeTrCellPhone('+90 555 111 22 33')).toBe('05551112233');
    expect(normalizeTrCellPhone('555 111 22 33')).toBe('05551112233');
    expect(normalizeTrCellPhone('0212 111 22 33')).toBeNull();
  });

  it('formats expiry in Turkey time and derives expired status', () => {
    expect(paytrExpiryDate('2026-12-31T20:59:00.000Z')).toBe('2026-12-31 23:59:00');
    expect(effectiveStatus({ status: 'active', expiresAt: '2020-01-01T00:00:00.000Z' })).toBe('expired');
    expect(effectiveStatus({ status: 'paid', expiresAt: '2020-01-01T00:00:00.000Z' })).toBe('paid');
  });
});

describe('PlatformPaymentLinksService', () => {
  const originalFetch = global.fetch;
  afterEach(() => { global.fetch = originalFetch; });

  it('creates a PayTR link with a callback and stores it', async () => {
    const { db, audit, service } = setup();
    const fetchMock = jest.fn().mockResolvedValue(new Response(JSON.stringify({ status: 'success', id: 'NB2Zlz3', link: 'https://www.paytr.com/link/NB2Zlz3', base64_qr: 'iVBOR' })));
    global.fetch = fetchMock as unknown as typeof fetch;

    const link = await service.create({ name: 'Odivon yıllık lisans', amount: 1499.9, email: 'musteri@example.com', tenantId: 't1',
      customerPhone: '0555 111 22 33' }, ADMIN);

    expect(link).toMatchObject({ paytrId: 'NB2Zlz3', url: 'https://www.paytr.com/link/NB2Zlz3', amountMinor: 149990, status: 'active',
      linkType: 'collection', tenantName: 'Örnek Klinik', customerPhone: '05551112233', qrPngBase64: 'iVBOR' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://www.paytr.com/odeme/api/link/create');
    const form = init.body as URLSearchParams;
    expect(form.get('price')).toBe('149990');
    expect(form.get('callback_id')).toBe(link.id);
    expect(form.get('callback_link')).toBe('https://mainapi.odivon.com/api/v1/payments/callback/paytr-link');
    expect(db.docs.get(`paymentLinks/${link.id}`)).toMatchObject({ paytrId: 'NB2Zlz3' });
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'PAYMENT_LINK_CREATED' }));
  });

  it('refuses a collection link without e-mail', async () => {
    const { service } = setup();
    await expect(service.create({ name: 'Tahsilat', amount: 10 }, ADMIN)).rejects.toThrow(/e-posta/);
  });

  it('records a signed payment once and marks a collection link paid', async () => {
    const { db, events, service } = setup();
    db.docs.set('paymentLinks/l1', { id: 'l1', paytrId: 'X', name: 'Lisans', amountMinor: 1000, currency: 'TL', linkType: 'collection',
      maxCount: null, status: 'active', paidCount: 0, paidQuantity: 0, paidTotalMinor: 0, payments: [], tenantId: null });

    await expect(service.handleCallback(callbackBody('l1', 'PTR1', '1000'))).resolves.toEqual({ applied: true });
    await expect(service.handleCallback(callbackBody('l1', 'PTR1', '1000'))).resolves.toEqual({ applied: false });

    const stored = db.docs.get('paymentLinks/l1') as Record<string, unknown>;
    expect(stored).toMatchObject({ status: 'paid', paidCount: 1, paidTotalMinor: 1000 });
    expect((stored['payments'] as unknown[]).length).toBe(1);
    expect(events.record).toHaveBeenCalledWith(expect.objectContaining({ type: 'link_paid', mode: 'sandbox' }));
  });

  it('keeps a product link active until its stock is sold', async () => {
    const { db, service } = setup();
    db.docs.set('paymentLinks/p1', { id: 'p1', paytrId: 'Y', name: 'Ürün', amountMinor: 500, currency: 'TL', linkType: 'product',
      maxCount: 3, status: 'active', paidCount: 0, paidQuantity: 0, paidTotalMinor: 0, payments: [], tenantId: null });
    await service.handleCallback(callbackBody('p1', 'A', '1000'));
    expect(db.docs.get('paymentLinks/p1')).toMatchObject({ status: 'active', paidQuantity: 2 });
    await service.handleCallback(callbackBody('p1', 'B', '500'));
    expect(db.docs.get('paymentLinks/p1')).toMatchObject({ status: 'paid', paidQuantity: 3, paidCount: 2 });
  });

  it('rejects an unsigned notification and acknowledges an unknown link', async () => {
    const { service } = setup();
    await expect(service.handleCallback({ ...callbackBody('l1', 'PTR1', '1000'), hash: 'bad' })).rejects.toThrow(/verified/);
    await expect(service.handleCallback(callbackBody('missing', 'PTR9', '1000'))).resolves.toEqual({ applied: false });
  });
});
