import { CanActivate, Injectable } from '@nestjs/common';
import { effectiveSubscription, TenantBillingState } from '../../modules/payments/saas-billing';
import { AppException } from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import { FirebaseService } from '../firebase/firebase.service';
import { TenantContext } from '../tenancy/tenant.context';
import { tenantCache } from '../auth/auth-cache';

/** Prevents expired tenants from using paid product data while billing routes remain reachable. */
@Injectable()
export class SubscriptionGuard implements CanActivate {
  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenant: TenantContext,
  ) {}

  async canActivate(): Promise<boolean> {
    const tenantId = this.tenant.getTenantId();
    // Cached per isolate for TENANT_CACHE_MS; a payment written through the API clears it here at once.
    const data = await tenantCache.get(tenantId, async () => {
      const snapshot = await this.firebase.db.doc(`tenants/${tenantId}`).get();
      return snapshot.exists ? (snapshot.data() ?? {}) : null;
    });
    const state = effectiveSubscription((data ?? {}) as TenantBillingState);
    if (state.membershipStatus === 'expired') {
      throw new AppException(
        ErrorCode.SUBSCRIPTION_REQUIRED,
        'Abonelik süreniz sona erdi. Devam etmek için aboneliğinizi yenileyin.',
        { subscriptionEndsAt: state.subscriptionEndsAt, graceEndsAt: state.graceEndsAt },
      );
    }
    return true;
  }
}
