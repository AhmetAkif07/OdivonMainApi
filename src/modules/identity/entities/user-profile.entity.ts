import { ProductModule, UserRole } from '../../../shared/authorization/constants';

export type UserStatus = 'active' | 'inactive';

export type MembershipStatus = 'trial' | 'active' | 'expired' | 'cancelled';

export type AccountType = 'gym_member' | 'diet_member' | 'pet_owner' | 'staff';

export interface UserProfile {
  uid: string;
  tenantId: string;
  role: UserRole;
  accountType?: AccountType;
  modules: ProductModule[];
  email: string;
  emailVerified?: boolean;
  emailVerificationToken?: string | null;
  emailVerificationExpiresAt?: string | null;
  /** When the address was verified (missing on older profiles). */
  emailVerifiedAt?: string | null;
  /** How it was verified: the user clicked the link, or a platform admin marked it. */
  emailVerifiedBy?: 'link' | 'platform' | null;
  displayName?: string | null;
  roleIds?: string[];
  /** OdivonDiet portal account: the diet client this member is. */
  dietClientId?: string | null;
  /** OdivonVet mobile account: the clinic customer this pet owner is. */
  vetCustomerId?: string | null;
  branchIds?: string[];
  allBranches?: boolean;
  status: UserStatus;
  suspendedByPlatform?: boolean;
  phone?: string | null;
  membershipStatus?: MembershipStatus;
  trialStartedAt?: string | null;
  trialEndsAt?: string | null;
  createdAt: string;
  updatedAt: string;
}
