import { FakeFirestore } from '../../shared/testing/fake-firestore';
import { TenantContext, TenantStore } from '../../shared/tenancy/tenant.context';
import { DietDomainService, normalizeDomain } from './diet-domain.service';

const owner: TenantStore = { tenantId: 'clinic-a', userId: 'u', role: 'owner', modules: ['diet'], email: '', displayName: '' };

describe('DietDomainService', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
    jest.restoreAllMocks();
  });

  it('normalizes hostnames and refuses our own', () => {
    expect(normalizeDomain(' https://Klinik.COM.tr/hakkimizda ')).toBe('klinik.com.tr');
    expect(normalizeDomain('')).toBe('');
    expect(() => normalizeDomain('x.odivon.com')).toThrow();
    expect(() => normalizeDomain('foo.workers.dev')).toThrow();
    expect(() => normalizeDomain('localhost')).toThrow();
  });

  it('registers a Cloudflare custom hostname and worker route when configured', async () => {
    process.env.DIET_CF_ZONE_ID = 'zone-1';
    process.env.DIET_CF_API_TOKEN = 'token';
    const calls: { method: string; url: string; body?: unknown }[] = [];
    let created = false;
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      let result: unknown = [];
      if (url.includes('/custom_hostnames?')) {
        result = created
          ? [{ id: 'h1', hostname: 'www.klinik.com', status: 'pending', ssl: { status: 'pending_validation' }, ownership_verification: { name: '_cf.www.klinik.com', value: 'abc' } }]
          : [];
      } else if (method === 'POST' && url.endsWith('/custom_hostnames')) {
        created = true;
        result = { id: 'h1' };
      }
      return new Response(JSON.stringify({ success: true, result }), { status: 200 });
    });
    const tenant = new TenantContext();
    const service = new DietDomainService({ db: new FakeFirestore() } as never, tenant);
    await tenant.run(owner, () => service.move('', 'www.klinik.com'));
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      expect.objectContaining({ hostname: 'www.klinik.com' }),
      { pattern: 'www.klinik.com/*', script: 'odivon-diet' },
    ]);
    await expect(service.status('www.klinik.com')).resolves.toMatchObject({
      managed: true,
      status: 'pending',
      verification: { name: '_cf.www.klinik.com', value: 'abc' },
    });
  });
});
