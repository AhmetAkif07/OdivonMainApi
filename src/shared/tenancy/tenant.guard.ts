import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { ProductModule, UserRole } from '../authorization/constants';
import {
  fullPermissionMap,
  mergePermissionMaps,
  normalizePermissionMap,
  PermissionMap,
} from '../authorization/permissions';
import { AppException } from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import { FirebaseService } from '../firebase/firebase.service';
import {
  ROOT_COLLECTION,
  TENANT_COLLECTION,
  tenantCollectionPath,
} from '../firebase/firestore-path';
import { TenantContext, TenantStore, RequestWithTenant } from './tenant.context';
import { getDecodedToken } from '../auth/firebase-auth.guard';
import { permissionCache, permissionKey, profileCache } from '../auth/auth-cache';

interface UserProfileDoc {
  tenantId: string;
  role: UserRole;
  modules: ProductModule[];
  email: string;
  status: string;
  roleIds?: string[];
  accountType?: 'gym_member' | 'diet_member' | 'pet_owner' | 'staff';
  dietClientId?: string | null;
  vetCustomerId?: string | null;
  displayName?: string | null;
  phone?: string | null;
  emailVerified?: boolean;
  branchIds?: string[];
  allBranches?: boolean;
}

interface RoleDoc {
  permissions?: Record<string, unknown>;
  deletedAt?: string | null;
}

/** The only routes a pet owner account may call. */
export function isPetOwnerRoute(path: string | undefined): boolean {
  return /^\/(?:api\/v\d+\/)?vet\/portal(?:\/|$)/.test(path ?? '');
}

@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & RequestWithTenant>();
    const decoded = getDecodedToken(request);
    // Cached per isolate for AUTH_CACHE_MS (shared/auth/auth-cache); a copy, so edits below stay local.
    const data = await profileCache.get(decoded.uid, async () => {
      const snapshot = await this.firebase.db.collection(ROOT_COLLECTION.users).doc(decoded.uid).get();
      return snapshot.exists ? (snapshot.data() ?? {}) : null;
    });
    if (!data) {
      throw new AppException(ErrorCode.USER_NOT_FOUND, 'User profile was not found');
    }

    const profile = { ...data } as UserProfileDoc;
    if (!profile.tenantId) {
      throw new AppException(ErrorCode.TENANT_NOT_FOUND, 'User is not assigned to a tenant');
    }
    if (profile.status && profile.status !== 'active') {
      throw new AppException(ErrorCode.USER_INACTIVE, 'User account is inactive');
    }

    // Auto-sync emailVerified if Firebase Auth ID token indicates it was verified
    if (decoded.email_verified === true && profile.emailVerified !== true) {
      profile.emailVerified = true;
      this.firebase.db
        .collection(ROOT_COLLECTION.users)
        .doc(decoded.uid)
        .update({
          emailVerified: true,
          emailVerificationToken: null,
          emailVerificationExpiresAt: null,
          updatedAt: new Date().toISOString(),
        })
        .catch(() => undefined);
    }

    // Pet owners are denied by default: many staff routes check only the tenant or the module, so an
    // owner account passes this guard on the owner routes and nowhere else.
    if (profile.accountType === 'pet_owner' && !isPetOwnerRoute(request.path)) {
      throw new AppException(ErrorCode.VET_PORTAL_FORBIDDEN, 'Bu bölüm yalnızca klinik personeline açıktır.');
    }

    // A member account (gym member, diet portal client, pet owner) is always a plain user without staff
    // permissions, even if its profile was edited to carry another role or roleIds: members only
    // reach their own /gym/mobile, /diet/portal or /vet/portal routes.
    const isMember =
      profile.accountType === 'gym_member' ||
      profile.accountType === 'diet_member' ||
      profile.accountType === 'pet_owner';
    const role: UserRole = isMember ? 'user' : profile.role;
    const store: TenantStore = {
      tenantId: profile.tenantId,
      userId: decoded.uid,
      role,
      modules: profile.modules ?? [],
      email: profile.email ?? decoded.email ?? '',
      accountType: profile.accountType,
      dietClientId: profile.accountType === 'diet_member' ? (profile.dietClientId ?? null) : null,
      vetCustomerId: profile.accountType === 'pet_owner' ? (profile.vetCustomerId ?? null) : null,
      roleIds: profile.roleIds ?? [],
      displayName: profile.displayName ?? null,
      phone: profile.phone ?? decoded.phone_number ?? null,
      emailVerified: profile.emailVerified,
      branchIds: profile.branchIds ?? [],
      allBranches: !isMember && (profile.role === 'owner' || profile.allBranches === true),
      permissions:
        role === 'owner'
          ? fullPermissionMap(profile.modules ?? [])
          : isMember
            ? {}
            : await this.loadPermissions(profile.tenantId, profile.roleIds ?? []),
    };

    this.tenantContext.enter(store);
    request.currentUser = store;
    return true;
  }

  private async loadPermissions(tenantId: string, roleIds: string[]): Promise<PermissionMap> {
    const unique = [...new Set(roleIds.filter(Boolean))];
    if (unique.length === 0) {
      return {};
    }
    return permissionCache.get(permissionKey(tenantId, unique), () => this.readPermissions(tenantId, unique));
  }

  private async readPermissions(tenantId: string, unique: string[]): Promise<PermissionMap> {
    const collection = this.firebase.db.collection(
      tenantCollectionPath(tenantId, TENANT_COLLECTION.roles),
    );
    const snapshots = await this.firebase.db.getAll(...unique.map((id) => collection.doc(id)));
    const maps = snapshots
      .filter((doc) => doc.exists)
      .map((doc) => doc.data() as RoleDoc)
      .filter((role) => !role.deletedAt)
      .map((role) => normalizePermissionMap(role.permissions));
    return mergePermissionMaps(maps);
  }
}
