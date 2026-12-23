import { ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SubscriptionGuard } from '../../../shared/authorization/subscription.guard';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TenantContext } from '../../../shared/tenancy/tenant.context';

export const ALLOW_EXPIRED_GYM_KEY = 'gym:allowExpiredSubscription';

/**
 * Leaves a gym route (or a whole controller) reachable after the salon's subscription ends:
 * the subscription screen and what the panel shell needs to show the locked salon.
 */
export const AllowExpiredGym = () => SetMetadata(ALLOW_EXPIRED_GYM_KEY, true);

/**
 * Closes gym data routes on the server once the trial, or the paid period plus grace days, is over
 * (402 SUBSCRIPTION_REQUIRED), and for a cancelled salon. The panel locks the same salons
 * (auth.service isSaasLocked); this guard stops direct API use. Put it after TenantGuard.
 * The turnstile agent routes (AgentAuthGuard) are not closed by it.
 */
@Injectable()
export class GymSubscriptionGuard extends SubscriptionGuard {
  protected override readonly blockedStatuses: readonly string[] = ['expired', 'cancelled'];

  constructor(
    firebase: FirebaseService,
    tenant: TenantContext,
    private readonly reflector: Reflector,
  ) {
    super(firebase, tenant);
  }

  protected override isExempt(context?: ExecutionContext): boolean {
    if (!context) return false;
    return !!this.reflector.getAllAndOverride<boolean>(ALLOW_EXPIRED_GYM_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
  }
}
