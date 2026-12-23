import { randomBytes } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { MailService } from '../../../shared/mail/mail.service';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { UserProfile } from '../../identity/entities/user-profile.entity';
import { IdentityRepository } from '../../identity/identity.repository';
import { TenantService } from '../../tenant/tenant.service';
import { CustomersRepository } from './customers.repository';
import { Customer } from './entities/customer.entity';

type PortalState = Pick<Customer, 'portalAccess' | 'portalStatus' | 'portalUid'>;

export interface OpenPortalResult {
  portal: PortalState;
  /** The clinic can also share this link itself, e.g. over WhatsApp. */
  setPasswordLink: string | null;
  emailSent: boolean;
}

/**
 * Mobile accounts of the clinic's customers (pet owners).
 *
 * An account is a Firebase user plus a `users/{uid}` profile with `accountType: 'pet_owner'` and the
 * customer id. The profile has no modules and no roles, and TenantGuard lets it call only
 * `/vet/portal`, so an owner can never reach the clinic's own routes.
 */
@Injectable()
export class CustomerPortalAccountsService {
  private readonly logger = new Logger(CustomerPortalAccountsService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
    private readonly users: IdentityRepository,
    private readonly tenants: TenantService,
    private readonly mail: MailService,
    private readonly customers: CustomersRepository,
  ) {}

  /** Opens (or reopens) the account. Without a password the customer sets their own from the link. */
  async open(
    customer: Customer,
    options: { password?: string; sendPortalInvite?: boolean },
  ): Promise<OpenPortalResult> {
    const realEmail = customer.email?.trim().toLowerCase() || null;
    const email = realEmail ?? syntheticEmail(customer.phone);
    if (options.password && options.password.length < 6) {
      throw new AppException(ErrorCode.VET_PORTAL_INVALID, 'Mobil uygulama parolası en az 6 karakter olmalı.');
    }

    try {
      const uid = await this.syncAccount(customer, email, options.password);
      const portal: PortalState = {
        portalAccess: true,
        portalStatus: options.password || customer.portalStatus === 'active' ? 'active' : 'invited',
        portalUid: uid,
      };
      await this.customers.updatePortal(customer.id, portal);

      const setPasswordLink = options.password ? null : await this.firebase.auth.generatePasswordResetLink(email);
      const emailSent =
        setPasswordLink && realEmail && options.sendPortalInvite !== false
          ? await this.sendInvite(customer, realEmail, setPasswordLink)
          : false;
      return { portal, setPasswordLink, emailSent };
    } catch (error) {
      const code = authErrorCode(error);
      if (code === 'auth/email-already-exists') {
        throw new AppException(
          ErrorCode.VET_PORTAL_CONFLICT,
          'Bu e-posta veya telefonla kayıtlı başka bir Odivon hesabı var. Müşteri için farklı bir e-posta girin.',
        );
      }
      if (code === 'auth/invalid-email') {
        throw new AppException(ErrorCode.VET_PORTAL_INVALID, 'Mobil erişim için geçerli bir e-posta veya telefon gerekli.');
      }
      throw error;
    }
  }

  /** Closes the account: sign-in, open sessions and push notifications stop. */
  async close(customer: Customer): Promise<PortalState> {
    const uid = customer.portalUid ?? null;
    if (uid) {
      try {
        await this.firebase.auth.updateUser(uid, { disabled: true });
        await this.firebase.auth.revokeRefreshTokens(uid);
      } catch (error) {
        if (authErrorCode(error) !== 'auth/user-not-found') throw error;
      }
      if (await this.ownedProfile(uid, customer.id)) {
        await this.users.updateProfile(uid, { status: 'inactive', updatedAt: new Date().toISOString() });
      }
      await this.removeDevices(uid);
    }
    const portal: PortalState = { portalAccess: false, portalStatus: 'disabled', portalUid: uid };
    await this.customers.updatePortal(customer.id, portal);
    return portal;
  }

  /**
   * Deletes the account at the owner's request. The clinic keeps its medical and financial records;
   * only the sign-in, the profile, the devices and the notification inbox go away.
   */
  async remove(customer: Customer): Promise<void> {
    const uid = customer.portalUid;
    if (!uid) return;
    await this.customers.updatePortal(customer.id, { portalAccess: false, portalStatus: 'disabled', portalUid: null });
    await this.removeDevices(uid);
    await this.deleteWhere(TENANT_COLLECTION.vetOwnerNotifications, 'customerId', customer.id);
    await this.users.hardDelete(uid);
    try {
      await this.firebase.auth.deleteUser(uid);
    } catch (error) {
      if (authErrorCode(error) !== 'auth/user-not-found') throw error;
    }
  }

  private async syncAccount(customer: Customer, email: string, password?: string): Promise<string> {
    const displayName = `${customer.firstName} ${customer.lastName}`.trim();
    if (customer.portalUid) {
      try {
        await this.firebase.auth.updateUser(customer.portalUid, {
          email,
          displayName,
          disabled: false,
          emailVerified: true,
          ...(password ? { password } : {}),
        });
        // Accounts opened before the owner app existed have no profile: this creates it.
        await this.saveProfile(customer, customer.portalUid, email, displayName);
        return customer.portalUid;
      } catch (error) {
        if (authErrorCode(error) !== 'auth/user-not-found') throw error;
      }
    }

    const { uid } = await this.firebase.auth.createUser({
      email,
      displayName,
      password: password ?? randomBytes(24).toString('base64url'),
      // The clinic knows the address, and only its owner can open the invitation link.
      emailVerified: true,
    });
    try {
      await this.saveProfile(customer, uid, email, displayName);
    } catch (error) {
      await this.users.hardDelete(uid).catch((err) => this.logger.error(err));
      await this.firebase.auth.deleteUser(uid).catch((err) => this.logger.error(err));
      throw error;
    }
    return uid;
  }

  private async saveProfile(customer: Customer, uid: string, email: string, displayName: string): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    const now = new Date().toISOString();
    const existing = await this.users.findByUid(uid);
    if (existing && (existing.accountType !== 'pet_owner' || existing.vetCustomerId !== customer.id)) {
      throw new AppException(ErrorCode.VET_PORTAL_CONFLICT, 'Bu hesap başka bir kullanıcıya ait.');
    }
    const profile: UserProfile = {
      uid,
      tenantId,
      role: 'user',
      accountType: 'pet_owner',
      vetCustomerId: customer.id,
      modules: [],
      email,
      displayName,
      phone: customer.phone || null,
      roleIds: [],
      status: 'active',
      emailVerified: true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    await this.users.createProfile(profile);
    // The app picks the owner or the clinic area from accountType.
    await this.firebase.auth.setCustomUserClaims(uid, {
      tenantId,
      role: 'customer',
      accountType: 'pet_owner',
      customerId: customer.id,
    });
  }

  private async ownedProfile(uid: string, customerId: string): Promise<boolean> {
    const profile = await this.users.findByUid(uid);
    return profile?.accountType === 'pet_owner' && profile.vetCustomerId === customerId;
  }

  private async sendInvite(customer: Customer, to: string, setPasswordLink: string): Promise<boolean> {
    const tenant = await this.tenants.getById(this.tenantContext.getTenantId()).catch(() => null);
    return this.mail.sendVetPortalInvite({
      to,
      displayName: customer.firstName,
      clinicName: tenant?.name ?? '',
      setPasswordLink,
    });
  }

  private removeDevices(uid: string): Promise<void> {
    return this.deleteWhere(TENANT_COLLECTION.vetPushDevices, 'userId', uid);
  }

  private async deleteWhere(collection: string, field: string, value: string): Promise<void> {
    const snapshot = await this.firebase.db
      .collection(tenantCollectionPath(this.tenantContext.getTenantId(), collection))
      .where(field, '==', value)
      .get();
    for (let index = 0; index < snapshot.docs.length; index += 400) {
      const batch = this.firebase.db.batch();
      snapshot.docs.slice(index, index + 400).forEach((doc) => batch.delete(doc.ref));
      await batch.commit();
    }
  }
}

/** Customers without an e-mail sign in with their phone number, which the app turns into this address. */
export function syntheticEmail(phone: string): string {
  return `${phone.replace(/\D/g, '')}@odivonmobile.internal`;
}

function authErrorCode(error: unknown): string | undefined {
  const info = error as { code?: string; errorInfo?: { code?: string } };
  return info?.errorInfo?.code ?? info?.code;
}
