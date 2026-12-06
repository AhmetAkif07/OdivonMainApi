import { ExecutionContext } from '@nestjs/common';
import { TtlCache } from '../cache/ttl-cache';
import { TenantContext, TenantStore } from '../tenancy/tenant.context';
import { TenantGuard } from '../tenancy/tenant.guard';
import { AUTHENTICATED_USER_KEY, FirebaseAuthGuard } from './firebase-auth.guard';
import {
  AUTH_CACHE_MS,
  invalidateAuthCaches,
  parkingAgentCache,
  permissionCache,
  permissionKey,
  platformAdminCache,
  profileCache,
  tenantCache,
  tokenCache,
} from './auth-cache';

describe('TtlCache', () => {
  it('shares one load per key until the entry expires', async () => {
    const cache = new TtlCache<number>(1000);
    const load = jest.fn(async () => 7);
    await Promise.all([cache.get('a', load, 0), cache.get('a', load, 10)]);
    await cache.get('a', load, 999);
    expect(load).toHaveBeenCalledTimes(1);
    await cache.get('a', load, 1000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps neither failures nor values `keep` rejects', async () => {
    const cache = new TtlCache<string | null>(1000, 10, (v) => v !== null);
    await expect(cache.get('x', async () => Promise.reject(new Error('down')), 0)).rejects.toThrow('down');
    expect(await cache.get('x', async () => null, 1)).toBeNull();
    await Promise.resolve();
    expect(await cache.get('x', async () => 'found', 2)).toBe('found');
    expect(await cache.get('x', async () => 'other', 3)).toBe('found');
  });

  it('drops the oldest entries when full', async () => {
    const cache = new TtlCache<number>(1000, 10);
    for (let i = 0; i < 11; i++) await cache.get(`k${i}`, async () => i, 0);
    expect(cache.size).toBe(10);
    expect(await cache.get('k0', async () => -1, 0)).toBe(-1);
    expect(await cache.get('k10', async () => -1, 0)).toBe(10);
  });
});

describe('invalidateAuthCaches', () => {
  it('drops exactly what a written document can affect', async () => {
    const put = <T>(cache: TtlCache<T>, key: string, value: T) => cache.get(key, async () => value);
    await put(profileCache, 'u1', { tenantId: 't1' });
    await put(profileCache, 'u2', { tenantId: 't1' });
    await put(permissionCache, permissionKey('t1', ['r2', 'r1']), {});
    await put(permissionCache, permissionKey('t2', ['r1']), {});
    await put(tenantCache, 't1', {});
    await put(platformAdminCache, 'u1', { status: 'active' });
    await put(parkingAgentCache, 'ag1|hash', {});

    invalidateAuthCaches(['users/u1', 'tenants/t1/roles/r1', 'tenants/t1/gymMembers/m1']);
    expect(profileCache.size).toBe(1); // u2 stays
    expect(permissionCache.size).toBe(1); // t2's roles stay
    expect(tenantCache.size).toBe(1); // a tenant sub-document is not the tenant
    invalidateAuthCaches(['tenants/t1', 'platformAdmins/u1', 'parkingAgentIndex/ag1']);
    expect(tenantCache.size).toBe(0);
    expect(platformAdminCache.size).toBe(0);
    expect(parkingAgentCache.size).toBe(0);
  });

  it('keys role permissions independent of order and duplicates', () => {
    expect(permissionKey('t1', ['b', 'a', 'a', ''])).toBe(permissionKey('t1', ['a', 'b']));
  });
});

describe('TenantGuard with the profile cache', () => {
  function setup(profile: Record<string, unknown>) {
    const get = jest.fn(async () => ({ exists: true, data: () => ({ ...profile }) }));
    const update = jest.fn(async () => undefined);
    const getAll = jest.fn(async () => [{ exists: true, data: () => ({ permissions: { wallet: ['create'] } }) }]);
    const firebase = { db: { collection: () => ({ doc: () => ({ get, update }) }), getAll } };
    const guard = new TenantGuard(firebase as never, new TenantContext());
    const run = async (decoded: Record<string, unknown> = { uid: 'u1', email: 'a@b.com' }) => {
      const request: Record<string, unknown> = { [AUTHENTICATED_USER_KEY]: decoded };
      await guard.canActivate({ switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext);
      return request.currentUser as TenantStore;
    };
    return { run, get, getAll, update };
  }

  it('reads the profile and roles once per cache window', async () => {
    const { run, get, getAll } = setup({ tenantId: 't1', role: 'user', modules: ['gym'], status: 'active', roleIds: ['r1'] });
    const first = await run();
    const second = await run();
    expect(second.permissions).toEqual(first.permissions);
    expect(get).toHaveBeenCalledTimes(1);
    expect(getAll).toHaveBeenCalledTimes(1);

    invalidateAuthCaches(['users/u1']);
    await run();
    expect(get).toHaveBeenCalledTimes(2);
    expect(getAll).toHaveBeenCalledTimes(1); // roles unchanged
  });

  it('sees a deactivated user after the window even without a local write', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const profile = { tenantId: 't1', role: 'owner', modules: ['gym'], status: 'active' };
    const { run, get } = setup(profile);
    await run();
    get.mockResolvedValue({ exists: true, data: () => ({ ...profile, status: 'inactive' }) });
    await expect(run()).resolves.toBeDefined(); // still cached in this isolate
    now.mockReturnValue(1_000_000 + AUTH_CACHE_MS);
    await expect(run()).rejects.toMatchObject({ code: 'USER_INACTIVE' });
    now.mockRestore();
  });

  it('does not change the cached profile when syncing emailVerified', async () => {
    const { run, update } = setup({ tenantId: 't1', role: 'owner', modules: ['gym'], status: 'active', emailVerified: false });
    const store = await run({ uid: 'u1', email: 'a@b.com', email_verified: true });
    expect(store.emailVerified).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);
    expect((await profileCache.get('u1', async () => null))?.['emailVerified']).toBe(false);
  });
});

describe('FirebaseAuthGuard token cache', () => {
  function setup(exp: number) {
    const verifyIdToken = jest.fn(async () => ({ uid: 'u1', exp, auth_time: Math.floor(Date.now() / 1000) }));
    const guard = new FirebaseAuthGuard({ auth: { verifyIdToken } } as never);
    const run = (token = 'tok') =>
      guard.canActivate({
        switchToHttp: () => ({ getRequest: () => ({ header: () => `Bearer ${token}` }) }),
      } as unknown as ExecutionContext);
    return { run, verifyIdToken };
  }

  it('verifies a token once and reuses it until it expires', async () => {
    const { run, verifyIdToken } = setup(Math.floor(Date.now() / 1000) + 3600);
    await run();
    await run();
    expect(verifyIdToken).toHaveBeenCalledTimes(1);
    await run('other');
    expect(verifyIdToken).toHaveBeenCalledTimes(2);
  });

  it('does not keep a token past its exp', async () => {
    const { run, verifyIdToken } = setup(Math.floor(Date.now() / 1000) - 1);
    await run();
    await run();
    expect(verifyIdToken).toHaveBeenCalledTimes(2);
    expect(tokenCache.get('tok')).toBeNull();
  });
});
