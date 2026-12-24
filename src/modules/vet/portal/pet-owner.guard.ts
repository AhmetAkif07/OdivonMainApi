import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { resolveRequestTenant, TenantContext } from '../../../shared/tenancy/tenant.context';

/** Owner routes: only pet owner accounts bound to a customer record; clinic staff use /vet. */
@Injectable()
export class PetOwnerGuard implements CanActivate {
  constructor(private readonly tenantContext: TenantContext) {}

  canActivate(context: ExecutionContext): boolean {
    const current = resolveRequestTenant(context, this.tenantContext);
    if (current.accountType !== 'pet_owner' || !current.vetCustomerId) {
      throw new AppException(ErrorCode.VET_PORTAL_FORBIDDEN, 'Bu bölüm yalnızca müşteri hesaplarına açıktır.');
    }
    return true;
  }
}
