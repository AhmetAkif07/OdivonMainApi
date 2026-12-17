import { PaytrProvider, paytrSign } from './paytr.provider';
import { forwardSchoolNotification, isSchoolMerchantOid, SchoolPaytrService, schoolKeyMatches } from './school-paytr';

const KEY = 'k'.repeat(40);

describe('OdivonSchool PayTR bridge', () => {
  const env = { ...process.env };
  const realFetch = global.fetch;
  beforeEach(() => {
    Object.assign(process.env, { PAYTR_MERCHANT_ID: '123456', PAYTR_MERCHANT_KEY: 'mkey', PAYTR_MERCHANT_SALT: 'msalt',
      SCHOOL_PAYMENT_KEY: KEY, SCHOOL_APP_URL: 'https://school.odivon.com', SCHOOL_PAYTR_MODE: 'sandbox' });
  });
  afterEach(() => { process.env = { ...env }; global.fetch = realFetch; });

  it('recognises School order ids only', () => {
    expect(isSchoolMerchantOid('OS1734460000000ABC234')).toBe(true);
    expect(isSchoolMerchantOid('7c9e6679742540de944be07fc1f90ae7')).toBe(false);
  });

  it('checks the shared key', () => {
    expect(schoolKeyMatches(KEY)).toBe(true);
    expect(schoolKeyMatches('wrong')).toBe(false);
    expect(schoolKeyMatches(undefined)).toBe(false);
  });

  it('signs the iFrame token with the platform keys', async () => {
    let sent: URLSearchParams | null = null;
    global.fetch = jest.fn(async (_url: unknown, init?: { body?: unknown }) => {
      sent = init?.body as URLSearchParams;
      return { ok: true, json: async () => ({ status: 'success', token: 'tok' }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const result = await new SchoolPaytrService(new PaytrProvider()).createToken({
      merchant_oid: 'OS1734460000000ABC234', email: 'a@b.co', payment_amount: '79000', user_basket: 'YmFza2V0',
      no_installment: '0', max_installment: '6', user_ip: '1.2.3.4', user_phone: '05551112233',
      merchant_ok_url: 'https://school.odivon.com/odeme/sonuc?durum=basarili',
      merchant_fail_url: 'https://school.odivon.com/odeme/sonuc?durum=basarisiz',
    });
    expect(result).toEqual({ token: 'tok', testMode: true });
    const form = sent as unknown as URLSearchParams;
    expect(form.get('paytr_token')).toBe(paytrSign('mkey', '123456' + '1.2.3.4' + 'OS1734460000000ABC234' + 'a@b.co' + '79000' + 'YmFza2V0' + '0' + '6' + 'TL' + '1' + 'msalt'));
  });

  it('refuses return URLs outside the School site', async () => {
    await expect(new SchoolPaytrService(new PaytrProvider()).createToken({
      merchant_oid: 'OS1734460000000ABC234', email: 'a@b.co', payment_amount: '79000', user_basket: 'x', user_phone: '05551112233',
      merchant_ok_url: 'https://evil.example/ok', merchant_fail_url: 'https://evil.example/fail',
    })).rejects.toThrow('Return URLs');
  });

  it('forwards notifications without the hash and needs OK back', async () => {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    global.fetch = jest.fn(async (url: unknown, init?: { headers?: Record<string, string>; body?: unknown }) => {
      calls.push({ url: String(url), headers: init?.headers ?? {}, body: String(init?.body) });
      return { ok: true, status: 200, text: async () => 'OK' } as unknown as Response;
    }) as unknown as typeof fetch;
    await forwardSchoolNotification({ merchant_oid: 'OS1734460000000ABC234', status: 'success', total_amount: '79000', hash: 'h' });
    expect(calls[0].url).toBe('https://school.odivon.com/api/paytrResult');
    expect(calls[0].headers['x-odivon-school-key']).toBe(KEY);
    expect(calls[0].body).not.toContain('hash');

    global.fetch = jest.fn(async () => ({ ok: false, status: 503, text: async () => 'busy' }) as unknown as Response) as unknown as typeof fetch;
    await expect(forwardSchoolNotification({ merchant_oid: 'OS1734460000000ABC234', status: 'success', total_amount: '79000' })).rejects.toThrow('did not accept');
  });
});
