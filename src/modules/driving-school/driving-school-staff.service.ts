import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../shared/firebase/firestore-path';
import { createBaseFields, isDeleted, touchBaseFields } from '../../shared/firestore/base-document';
import { MailService } from '../../shared/mail/mail.service';
import { PasswordLinkService } from '../../shared/password-links/password-link.service';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { UserProfile } from '../identity/entities/user-profile.entity';
import { IdentityRepository } from '../identity/identity.repository';
import { Role } from '../identity/roles/role.entity';
import { TenantService } from '../tenant/tenant.service';
import { DRIVING_SCHOOL_ROLE_TEMPLATES } from './driving-school-role-templates';
import { InviteDrivingSchoolStaffDto, UpdateDrivingSchoolStaffDto } from './driving-school.dto';

export type DrivingSchoolStaffRoleKey = 'course_admin' | 'staff' | 'instructor';
export const DRIVING_SCHOOL_STAFF_ROLE_KEYS: readonly DrivingSchoolStaffRoleKey[] = ['course_admin', 'staff', 'instructor'];

export interface DrivingSchoolStaffAccount {
  uid: string;
  displayName: string;
  email: string;
  isOwner: boolean;
  roleKey: DrivingSchoolStaffRoleKey | null;
  roleLabel: string;
  status: 'active' | 'inactive';
  isMe: boolean;
  createdAt: string;
}

/**
 * Real Firebase Auth + RBAC staff management for Odivon Driving School.
 * Inviting a team member provisions their Firebase Auth account, tenant profile,
 * role template permissions (course_admin / staff / instructor), and emails a
 * secure set-password link via MailService.
 */
@Injectable()
export class DrivingSchoolStaffService {
  private readonly logger = new Logger(DrivingSchoolStaffService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenant: TenantContext,
    private readonly users: IdentityRepository,
    private readonly tenants: TenantService,
    private readonly mail: MailService,
    private readonly passwordLinks: PasswordLinkService,
  ) {}

  async list(): Promise<DrivingSchoolStaffAccount[]> {
    const me = this.tenant.getUserId();
    const profiles = await this.users.listByCurrentTenant();
    return profiles
      .filter((p) => p.accountType !== 'diet_member' && p.accountType !== 'gym_member')
      .map((p) => this.toAccount(p, me))
      .sort((a, b) => Number(b.isOwner) - Number(a.isOwner) || a.displayName.localeCompare(b.displayName, 'tr'));
  }

  async invite(dto: InviteDrivingSchoolStaffDto) {
    const store = this.tenant.getStore();
    const email = dto.email.trim().toLowerCase();
    const displayName = dto.displayName.trim();
    await this.ensureRole(dto.role);

    let uid: string | undefined;
    let profileCreated = false;
    const now = new Date().toISOString();
    let profile: UserProfile;
    try {
      const record = await this.firebase.auth.createUser({
        email,
        password: randomBytes(24).toString('base64url'),
        displayName,
        emailVerified: true,
      });
      uid = record.uid;
      profile = {
        uid,
        tenantId: store.tenantId,
        role: 'user',
        accountType: 'staff',
        modules: store.modules,
        email,
        displayName,
        roleIds: [dto.role],
        status: 'active',
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      };
      await this.users.createProfile(profile);
      profileCreated = true;
      await this.firebase.auth.setCustomUserClaims(uid, { tenantId: store.tenantId, role: 'user', modules: store.modules });
    } catch (error) {
      if (uid) {
        if (profileCreated) await this.users.hardDelete(uid).catch((err) => this.logger.error(err));
        await this.firebase.auth.deleteUser(uid).catch((err) => this.logger.error(err));
      }
      const info = error as { code?: string; errorInfo?: { code?: string } };
      if ((info?.errorInfo?.code ?? info?.code) === 'auth/email-already-exists') {
        throw new AppException(ErrorCode.DRIVING_SCHOOL_CONFLICT, 'Bu e-posta adresiyle kayıtlı bir Odivon hesabı zaten var.');
      }
      throw error;
    }

    const setPasswordLink = await this.passwordLinks.createLink(email, 'drivingschool');
    const emailSent = await this.sendInvite(email, displayName, setPasswordLink);
    return { staff: this.toAccount(profile, store.userId), emailSent, setPasswordLink };
  }

  async resendInvite(uid: string) {
    const profile = await this.manageable(uid);
    const setPasswordLink = await this.passwordLinks.createLink(profile.email, 'drivingschool');
    const emailSent = await this.sendInvite(profile.email, profile.displayName ?? profile.email, setPasswordLink);
    return { staff: this.toAccount(profile, this.tenant.getUserId()), emailSent, setPasswordLink };
  }

  async update(uid: string, dto: UpdateDrivingSchoolStaffDto) {
    const profile = await this.manageable(uid);
    const patch: Partial<UserProfile> = { updatedAt: new Date().toISOString() };
    if (dto.role) {
      await this.ensureRole(dto.role);
      patch.roleIds = [
        ...(profile.roleIds ?? []).filter((id) => !DRIVING_SCHOOL_STAFF_ROLE_KEYS.includes(id as DrivingSchoolStaffRoleKey)),
        dto.role,
      ];
    }
    if (dto.displayName?.trim()) {
      patch.displayName = dto.displayName.trim();
      await this.firebase.auth.updateUser(uid, { displayName: patch.displayName });
    }
    if (dto.status) {
      patch.status = dto.status;
      await this.firebase.auth.updateUser(uid, { disabled: dto.status === 'inactive' });
      if (dto.status === 'inactive') {
        await this.firebase.auth.revokeRefreshTokens(uid).catch((err) => this.logger.error(err));
      }
    }
    await this.users.updateProfile(uid, patch);
    return this.toAccount({ ...profile, ...patch }, this.tenant.getUserId());
  }

  async remove(uid: string) {
    await this.manageable(uid);
    await this.firebase.auth.updateUser(uid, { disabled: true }).catch((err) => this.logger.warn(err));
    await this.firebase.auth.revokeRefreshTokens(uid).catch((err) => this.logger.warn(err));
    await this.users.hardDelete(uid);
    await this.firebase.auth.deleteUser(uid).catch((err) => this.logger.warn(err));
    return { uid };
  }

  private async manageable(uid: string): Promise<UserProfile> {
    const store = this.tenant.getStore();
    const profile = await this.users.findByUid(uid);
    if (!profile || profile.tenantId !== store.tenantId || profile.accountType === 'diet_member' || profile.accountType === 'gym_member') {
      throw new AppException(ErrorCode.USER_NOT_FOUND, 'Personel hesabı bulunamadı.');
    }
    if (profile.role === 'owner' || uid === store.userId) {
      throw new AppException(ErrorCode.FORBIDDEN_ROLE, 'Kurum sahibinin hesabı buradan değiştirilemez veya silinemez.');
    }
    return profile;
  }

  private async ensureRole(key: DrivingSchoolStaffRoleKey): Promise<void> {
    const template = DRIVING_SCHOOL_ROLE_TEMPLATES.find((t) => t.key === key);
    if (!template) throw new AppException(ErrorCode.ROLE_NOT_FOUND, 'Rol şablonu bulunamadı.');
    const ref = this.firebase.db.collection(tenantCollectionPath(this.tenant.getTenantId(), TENANT_COLLECTION.roles)).doc(key);
    const snapshot = await ref.get();
    const current = snapshot.exists ? (snapshot.data() as Role) : null;
    if (current && !isDeleted(current)) return;
    const userId = this.tenant.getUserId();
    const role: Role = {
      ...(current ?? createBaseFields(key, userId)),
      ...touchBaseFields(userId),
      id: key,
      deletedAt: null,
      name: template.name,
      description: 'Odivon Driving School rol şablonu',
      permissions: JSON.parse(JSON.stringify(template.permissions)),
    };
    await ref.set(role);
  }

  private async sendInvite(to: string, displayName: string, setPasswordLink: string): Promise<boolean> {
    try {
      const tenant = await this.tenants.getById(this.tenant.getTenantId());
      return await this.mail.sendStaffInvite({
        module: 'drivingschool',
        to,
        displayName,
        tenantName: tenant.name,
        setPasswordLink,
      });
    } catch (error) {
      this.logger.error(error);
      return false;
    }
  }

  private toAccount(profile: UserProfile, me: string): DrivingSchoolStaffAccount {
    const isOwner = profile.role === 'owner';
    const roleKey = (profile.roleIds ?? []).find((id) =>
      DRIVING_SCHOOL_STAFF_ROLE_KEYS.includes(id as DrivingSchoolStaffRoleKey),
    ) as DrivingSchoolStaffRoleKey | undefined;
    const template = roleKey ? DRIVING_SCHOOL_ROLE_TEMPLATES.find((t) => t.key === roleKey) : undefined;
    return {
      uid: profile.uid,
      displayName: profile.displayName || profile.email,
      email: profile.email,
      isOwner,
      roleKey: isOwner ? null : (roleKey ?? 'staff'),
      roleLabel: isOwner ? 'Kurs Sahibi' : (template?.name ?? 'Kayıt Personeli'),
      status: profile.status === 'inactive' ? 'inactive' : 'active',
      isMe: profile.uid === me,
      createdAt: profile.createdAt ?? '',
    };
  }
}
