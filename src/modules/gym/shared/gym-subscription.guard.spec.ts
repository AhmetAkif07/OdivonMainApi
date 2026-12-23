import { Controller, Get } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { invalidateAuthCaches } from '../../../shared/auth/auth-cache';
import { FakeFirestore } from '../../../shared/testing/fake-firestore';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { AllowExpiredGym, GymSubscriptionGuard } from './gym-subscription.guard';

@Controller('x')
class ClosedController {
  @Get()
  data() {}

  @Get('open')
  @AllowExpiredGym()
  open() {}
}

@AllowExpiredGym()
@Controller('y')
class OpenController {
  @Get()
  any() {}
}

const ctx = (cls: object, handler: (...args: never[]) => unknown) =>
  ({ getHandler: () => handler, getClass: () => cls }) as never;

describe('GymSubscriptionGuard', () => {
  const principal = {
    tenantId: 'gym-a',
    userId: 'owner-a',
    role: 'owner' as const,
    modules: ['gym' as const],
    email: 'owner@example.test',
  };
  const DAY = 24 * 60 * 60 * 1000;

  async function setup(tenantDoc: Record<string, unknown>) {
    const db = new FakeFirestore();
    const tenant = new TenantContext();
    const guard = new GymSubscriptionGuard({ db } as never, tenant, new Reflector());
    await db.doc('tenants/gym-a').set(tenantDoc);
    invalidateAuthCaches(['tenants/gym-a']);
    const run = (c: never) => tenant.run(principal, () => guard.canActivate(c));
    return { run };
  }

  it('lets an active salon and a running trial through', async () => {
    const active = await setup({
      membershipStatus: 'active',
      subscriptionEndsAt: new Date(Date.now() + 10 * DAY).toISOString(),
    });
    await expect(active.run(ctx(ClosedController, ClosedController.prototype.data))).resolves.toBe(true);
    const trial = await setup({ membershipStatus: 'trial', trialEndsAt: new Date(Date.now() + DAY).toISOString() });
    await expect(trial.run(ctx(ClosedController, ClosedController.prototype.data))).resolves.toBe(true);
  });

  it('keeps the 3 grace days, then closes data routes with 402 SUBSCRIPTION_REQUIRED', async () => {
    const grace = await setup({
      membershipStatus: 'active',
      subscriptionEndsAt: new Date(Date.now() - DAY).toISOString(),
    });
    await expect(grace.run(ctx(ClosedController, ClosedController.prototype.data))).resolves.toBe(true);
    const over = await setup({
      membershipStatus: 'active',
      subscriptionEndsAt: new Date(Date.now() - 5 * DAY).toISOString(),
    });
    await expect(over.run(ctx(ClosedController, ClosedController.prototype.data))).rejects.toMatchObject({
      code: 'SUBSCRIPTION_REQUIRED',
    });
  });

  it('closes an expired trial and a cancelled salon', async () => {
    const trial = await setup({ membershipStatus: 'trial', trialEndsAt: '2020-01-01T00:00:00.000Z' });
    await expect(trial.run(ctx(ClosedController, ClosedController.prototype.data))).rejects.toMatchObject({
      code: 'SUBSCRIPTION_REQUIRED',
    });
    const cancelled = await setup({ membershipStatus: 'cancelled' });
    await expect(cancelled.run(ctx(ClosedController, ClosedController.prototype.data))).rejects.toMatchObject({
      code: 'SUBSCRIPTION_REQUIRED',
    });
  });

  it('leaves routes marked AllowExpiredGym open for an expired salon', async () => {
    const expired = await setup({ membershipStatus: 'trial', trialEndsAt: '2020-01-01T00:00:00.000Z' });
    await expect(expired.run(ctx(ClosedController, ClosedController.prototype.open))).resolves.toBe(true);
    await expect(expired.run(ctx(OpenController, OpenController.prototype.any))).resolves.toBe(true);
  });
});

describe('gym controllers', () => {
  it('every tenant-scoped gym controller runs GymSubscriptionGuard after TenantGuard', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { GymModule } = require('../gym.module');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { TenantGuard } = require('../../../shared/tenancy/tenant.guard');
    const modules: unknown[] = [GymModule, ...(Reflect.getMetadata('imports', GymModule) ?? [])];
    const controllers = modules.flatMap((m) => (Reflect.getMetadata('controllers', m as object) ?? []) as Array<{ name: string }>);
    expect(controllers.length).toBeGreaterThan(20);
    const missing = controllers.filter((c) => {
      const guards = (Reflect.getMetadata('__guards__', c) ?? []) as unknown[];
      if (!guards.includes(TenantGuard)) return false; // agent routes: AgentAuthGuard, no tenant user
      const t = guards.indexOf(TenantGuard);
      const s = guards.indexOf(GymSubscriptionGuard);
      return s < 0 || s < t;
    });
    expect(missing.map((c) => c.name)).toEqual([]);
  });
});
