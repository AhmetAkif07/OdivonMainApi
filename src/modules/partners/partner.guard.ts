import { CanActivate, createParamDecorator, ExecutionContext, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { getDecodedToken } from '../../shared/auth/firebase-auth.guard';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { PartnerAccountService } from './partner-account.service';
import type { Partner } from './partner.types';

const PARTNER_KEY = 'odivonPartner';

/**
 * After FirebaseAuthGuard: the signed-in user must be a partner. Suspended and terminated partners
 * still sign in to see their history and payouts; services refuse what needs an active partner.
 */
@Injectable()
export class PartnerGuard implements CanActivate {
  constructor(private readonly accounts: PartnerAccountService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { [PARTNER_KEY]?: Partner }>();
    const partner = await this.accounts.byUid(getDecodedToken(request).uid);
    if (!partner) throw new AppException(ErrorCode.PARTNER_FORBIDDEN, 'Bu hesap bir Odivon satış ortağı hesabı değil.');
    request[PARTNER_KEY] = partner;
    return true;
  }
}

export const CurrentPartner = createParamDecorator((_data: unknown, ctx: ExecutionContext): Partner => {
  const request = ctx.switchToHttp().getRequest<Request & { [PARTNER_KEY]?: Partner }>();
  return request[PARTNER_KEY]!;
});
