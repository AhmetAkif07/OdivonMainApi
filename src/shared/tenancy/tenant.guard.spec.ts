import { ExecutionContext } from '@nestjs/common';
import { AUTHENTICATED_USER_KEY } from '../auth/firebase-auth.guard';
import { TenantContext, TenantStore } from './tenant.context';
import { isPetOwnerRoute, TenantGuard } from './tenant.guard';

function setup(profile: Record<string, unknown>, rolePermissions: Record<string, unknown> = {}) {
  const getAll = jest.fn(async () => [{ exists: true, data: () => ({ permissions: rolePermissions }) }]);
  const firebase = {
    db: {
      collection: () => ({ doc: () => ({ get: async () => ({ exists: true, data: () => profile }) }) }),
      getAll,
    },
  };
  const request: Record<string, unknown> = { [AUTHENTICATED_USER_KEY]: { uid: 'u1', email: 'a@b.com' } };
  const context = { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
  const guard = new TenantGuard(firebase as never, new TenantContext());
  return { guard, context, request, getAll };
}

describe('TenantGuard', () => {
  it('loads role permissions for staff accounts', async () => {
    const { guard, context, request } = setup(
      { tenantId: 't1', role: 'user', modules: ['gym'], email: 'a@b.com', status: 'active', roleIds: ['gym-reception'] },
      { wallet: ['create'] },
    );
    await guard.canActivate(context);
    expect((request.currentUser as TenantStore).permissions).toEqual({ wallet: ['view', 'create'] });
  });

  it('never grants staff permissions or roles to a gym member account', async () => {
    const { guard, context, request, getAll } = setup(
      {
        tenantId: 't1',
        role: 'admin',
        accountType: 'gym_member',
        modules: ['gym'],
        email: 'a@b.com',
        status: 'active',
        roleIds: ['gym-manager'],
      },
      { wallet: ['create'] },
    );
    await guard.canActivate(context);
    const store = request.currentUser as TenantStore;
    expect(store.role).toBe('user');
    expect(store.accountType).toBe('gym_member');
    expect(store.permissions).toEqual({});
    expect(getAll).not.toHaveBeenCalled();
  });

  it('treats a diet portal account as a member bound to its client', async () => {
    const { guard, context, request, getAll } = setup(
      {
        tenantId: 't1',
        role: 'owner',
        accountType: 'diet_member',
        dietClientId: 'client-1',
        modules: ['diet'],
        email: 'a@b.com',
        status: 'active',
        roleIds: ['diet-dietitian'],
      },
      { dietClients: ['view'] },
    );
    await guard.canActivate(context);
    const store = request.currentUser as TenantStore;
    expect(store).toMatchObject({ role: 'user', accountType: 'diet_member', dietClientId: 'client-1', permissions: {}, allBranches: false });
    expect(getAll).not.toHaveBeenCalled();
  });

  describe('pet owner accounts', () => {
    const profile = {
      tenantId: 't1',
      role: 'owner',
      accountType: 'pet_owner',
      vetCustomerId: 'c1',
      modules: [],
      email: 'a@b.com',
      status: 'active',
      roleIds: ['vet-doctor'],
    };

    it('reach the owner routes without any permission', async () => {
      const { guard, context, request, getAll } = setup(profile, { customers: ['view'] });
      request.path = '/api/v1/vet/portal/me';
      await guard.canActivate(context);
      expect(request.currentUser).toMatchObject({ role: 'user', vetCustomerId: 'c1', permissions: {}, modules: [] });
      expect(getAll).not.toHaveBeenCalled();
    });

    it.each(['/api/v1/vet/customers', '/api/v1/vet/ai/chat', '/api/v1/identity/me', '/api/v1/vet/portal-x', undefined])(
      'are refused on %s',
      async (path) => {
        const { guard, context, request } = setup(profile);
        request.path = path;
        await expect(guard.canActivate(context)).rejects.toMatchObject({ code: 'VET_PORTAL_FORBIDDEN' });
      },
    );

    it('cannot smuggle the owner path into another route', () => {
      expect(isPetOwnerRoute('/api/v1/vet/customers/vet/portal/')).toBe(false);
      expect(isPetOwnerRoute('/x/api/v1/vet/portal')).toBe(false);
    });
  });
});
