import { Injectable } from '@nestjs/common';
import {
  normalizePermissionMap,
  PERMISSION_RESOURCES,
  PermissionMap,
  PermissionResource,
} from '../../../shared/authorization/permissions';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { touchBaseFields } from '../../../shared/firestore/base-document';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { ensureGymDefaultRoles } from '../shared/gym-default-roles';
import { GYM_ROLE_PERMISSIONS, GYM_STAFF_ROLE_LABELS, GYM_STAFF_ROLES, GymStaffRoleKey, gymRoleId } from '../shared/gym-roles';

/** The actions the gym permission matrix edits. Other actions (export, approve, refund) are kept as they are. */
export const GYM_MATRIX_ACTIONS = ['view', 'create', 'update', 'delete'] as const;
type MatrixAction = (typeof GYM_MATRIX_ACTIONS)[number];

/** Resources the salon owner can grant from the matrix: the gym module plus reports. */
export const GYM_MATRIX_RESOURCES = PERMISSION_RESOURCES.filter(
  (resource) => resource.group === 'gym' || resource.key === 'reports',
).map((resource) => ({ key: resource.key as PermissionResource, label: resource.label }));

const MATRIX_KEYS = new Set<string>(GYM_MATRIX_RESOURCES.map((resource) => resource.key));
const MATRIX_ACTIONS = new Set<string>(GYM_MATRIX_ACTIONS);

export interface GymRoleView {
  key: GymStaffRoleKey;
  id: string;
  label: string;
  permissions: PermissionMap;
  defaults: PermissionMap;
  updatedAt: string | null;
  updatedBy: string | null;
}

export function isGymRoleKey(value: string): value is GymStaffRoleKey {
  return (GYM_STAFF_ROLES as readonly string[]).includes(value);
}

/**
 * Replaces view/create/update/delete for each resource the request names and keeps everything else
 * (resources it does not name, `users: ['view']`, `export` actions) untouched. Any granted action
 * implies `view` (normalizePermissionMap adds it).
 */
export function applyMatrix(current: PermissionMap, input: Record<string, unknown>): PermissionMap {
  for (const [resource, actions] of Object.entries(input)) {
    if (!MATRIX_KEYS.has(resource)) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, `Bu yetki matristen düzenlenemez: ${resource}`);
    }
    if (!Array.isArray(actions) || actions.some((action) => typeof action !== 'string' || !MATRIX_ACTIONS.has(action))) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, `Geçersiz işlem listesi: ${resource}`);
    }
  }
  const result: Record<string, string[]> = {};
  for (const [resource, actions] of Object.entries(current)) {
    const kept = resource in input ? (actions ?? []).filter((action) => !MATRIX_ACTIONS.has(action)) : [...(actions ?? [])];
    if (kept.length) result[resource] = kept;
  }
  for (const [resource, actions] of Object.entries(input) as [string, MatrixAction[]][]) {
    const merged = [...new Set([...(result[resource] ?? []), ...actions])];
    if (merged.length) result[resource] = merged;
    else delete result[resource];
  }
  return normalizePermissionMap(result);
}

@Injectable()
export class GymRolesService {
  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
  ) {}

  private collection() {
    return this.firebase.db.collection(tenantCollectionPath(this.tenantContext.getTenantId(), TENANT_COLLECTION.roles));
  }

  async list(): Promise<{ resources: typeof GYM_MATRIX_RESOURCES; actions: readonly MatrixAction[]; roles: GymRoleView[] }> {
    await ensureGymDefaultRoles(this.firebase, this.tenantContext.getTenantId(), this.tenantContext.getUserId());
    const snapshots = await this.firebase.db.getAll(...GYM_STAFF_ROLES.map((key) => this.collection().doc(gymRoleId(key))));
    const roles = GYM_STAFF_ROLES.map((key, index) => {
      const data = (snapshots[index].data() ?? {}) as { permissions?: Record<string, unknown>; updatedAt?: string; updatedBy?: string };
      return {
        key,
        id: gymRoleId(key),
        label: GYM_STAFF_ROLE_LABELS[key],
        permissions: normalizePermissionMap(data.permissions ?? GYM_ROLE_PERMISSIONS[key]),
        defaults: GYM_ROLE_PERMISSIONS[key],
        updatedAt: data.updatedAt ?? null,
        updatedBy: data.updatedBy ?? null,
      };
    });
    return { resources: GYM_MATRIX_RESOURCES, actions: GYM_MATRIX_ACTIONS, roles };
  }

  async update(key: string, permissions: Record<string, unknown>): Promise<GymRoleView> {
    if (!isGymRoleKey(key)) {
      throw new AppException(ErrorCode.ROLE_NOT_FOUND, 'Salon rolü bulunamadı');
    }
    await ensureGymDefaultRoles(this.firebase, this.tenantContext.getTenantId(), this.tenantContext.getUserId());
    const ref = this.collection().doc(gymRoleId(key));
    const snapshot = await ref.get();
    const current = normalizePermissionMap((snapshot.data()?.permissions as Record<string, unknown>) ?? GYM_ROLE_PERMISSIONS[key]);
    const next = applyMatrix(current, permissions);
    const touched = touchBaseFields(this.tenantContext.getUserId());
    await ref.set({ permissions: next, ...touched }, { merge: true });
    return {
      key,
      id: gymRoleId(key),
      label: GYM_STAFF_ROLE_LABELS[key],
      permissions: next,
      defaults: GYM_ROLE_PERMISSIONS[key],
      updatedAt: touched.updatedAt,
      updatedBy: touched.updatedBy,
    };
  }
}
