import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { ROOT_COLLECTION } from '../../shared/firebase/firestore-path';
import { getDecodedToken } from '../../shared/auth/firebase-auth.guard';
import { platformAdminCache } from '../../shared/auth/auth-cache';

export interface PlatformAdminUser {
  uid: string;
  email: string;
  status: 'active' | 'inactive';
  grantedAt?: string;
  revokedAt?: string;
  updatedAt?: string;
}

export const PLATFORM_ADMIN_KEY = 'platformAdmin';

@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(private readonly firebase: FirebaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const decoded = getDecodedToken(request);

    // Source of truth is Firestore platformAdmins/{uid}, cached per isolate for AUTH_CACHE_MS.
    const data = await platformAdminCache.get(decoded.uid, async () => {
      const doc = await this.firebase.db.collection(ROOT_COLLECTION.platformAdmins).doc(decoded.uid).get();
      return doc.exists ? (doc.data() ?? {}) : null;
    });
    if (!data) {
      throw new AppException(ErrorCode.PLATFORM_ADMIN_REQUIRED, 'Platform admin access required');
    }

    const adminData = { ...data } as PlatformAdminUser;
    if (adminData.status !== 'active') {
      throw new AppException(ErrorCode.PLATFORM_FORBIDDEN, 'Platform admin account is inactive');
    }

    (request as Request & { [PLATFORM_ADMIN_KEY]: PlatformAdminUser })[PLATFORM_ADMIN_KEY] = adminData;
    return true;
  }
}

export function getPlatformAdmin(request: Request): PlatformAdminUser {
  const admin = (request as Request & { [PLATFORM_ADMIN_KEY]?: PlatformAdminUser })[PLATFORM_ADMIN_KEY];
  if (!admin) {
    throw new AppException(ErrorCode.PLATFORM_ADMIN_REQUIRED, 'Platform admin is missing from request');
  }
  return admin;
}
