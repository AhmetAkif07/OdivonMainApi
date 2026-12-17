import { tombstone } from '../shared/changes';
import { matchesSearch } from '../../../shared/text/search-text';
import { Injectable, Logger } from '@nestjs/common';
import { FieldPath } from 'firebase-admin/firestore';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { createBaseFields, isDeleted, touchBaseFields } from '../../../shared/firestore/base-document';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { IdentityRepository } from '../../identity/identity.repository';
import { UserProfile } from '../../identity/entities/user-profile.entity';
import { gymCollection, listUndeleted } from '../shared/gym-collection';
import { CreateMemberDto, ListMembersQueryDto, UpdateMemberDto } from './member.dto';
import { AccessLogStore } from '../access/access-log.store';
import { GymMember } from './member.entity';

@Injectable()
export class MembersRepository {
  private readonly logger = new Logger(MembersRepository.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
    private readonly users: IdentityRepository,
  ) {}

  private collection() {
    return gymCollection(this.firebase, this.tenantContext, TENANT_COLLECTION.gymMembers);
  }

  private async findActiveByNationalId(nationalId: string, excludeUid?: string): Promise<GymMember | null> {
    const snapshot = await this.collection().where('nationalId', '==', nationalId).limit(5).get();
    for (const doc of snapshot.docs) {
      const member = doc.data() as GymMember;
      if (isDeleted(member)) continue;
      if (excludeUid && (member.uid === excludeUid || doc.id === excludeUid)) continue;
      return member;
    }
    return null;
  }

  async findByRfidCard(cardNumber: string): Promise<GymMember | null> {
    const trimmed = cardNumber.trim();
    if (!trimmed) return null;
    const snapshot = await this.collection().where('rfidCardNumber', '==', trimmed).limit(5).get();
    for (const doc of snapshot.docs) {
      const member = doc.data() as GymMember;
      if (!isDeleted(member)) return { ...member, id: member.id ?? doc.id };
    }
    return null;
  }

  async create(dto: CreateMemberDto): Promise<GymMember> {
    const trimmedId = dto.nationalId?.trim();
    if (!trimmedId || !/^[1-9]\d{10}$/.test(trimmedId)) {
      throw new AppException(ErrorCode.VALIDATION_ERROR, "Geçerli bir 11 haneli T.C. Kimlik Numarası zorunludur.");
    }

    const duplicate = await this.findActiveByNationalId(trimmedId);
    if (duplicate) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        `Bu T.C. Kimlik Numarası (${trimmedId}) ile kayıtlı bir üye (${duplicate.displayName}) zaten mevcuttur.`,
      );
    }

    const store = this.tenantContext.getStore();
    let uid: string | undefined;
    try {
      const userRecord = await this.firebase.auth.createUser({
        email: dto.email,
        password: dto.password,
        displayName: dto.displayName,
        emailVerified: true,
      });
      uid = userRecord.uid;
      const now = new Date().toISOString();
      const profile: UserProfile = {
        uid,
        tenantId: store.tenantId,
        role: 'user',
        accountType: 'gym_member',
        modules: store.modules,
        email: dto.email.trim().toLowerCase(),
        displayName: dto.displayName.trim(),
        status: 'active',
        membershipStatus: dto.membershipStatus ?? 'trial',
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      };
      await this.users.createProfile(profile);
      await this.firebase.auth.setCustomUserClaims(uid, {
        tenantId: store.tenantId,
        role: 'user',
        accountType: 'gym_member',
        modules: store.modules,
      });
      const member = this.toMember(uid, dto, now);
      await this.collection().doc(uid).set(member);
      return member;
    } catch (error) {
      if (uid) {
        await this.users.hardDelete(uid).catch((err) => this.logger.error(err));
        await this.firebase.auth.deleteUser(uid).catch((err) => this.logger.error(err));
      }
      throw mapMemberAuthError(error);
    }
  }

  async getByIdOrThrow(id: string): Promise<GymMember> {
    const snapshot = await this.collection().doc(id).get();
    const member = snapshot.exists ? (snapshot.data() as GymMember) : null;
    if (!member || isDeleted(member)) {
      throw new AppException(ErrorCode.GYM_MEMBER_NOT_FOUND, 'Member not found');
    }
    return member;
  }

  /**
   * One page of undeleted members in document-id order, reading only about one page of documents
   * instead of the whole collection. Every member document has an id (unlike `createdAt`), so no
   * member is skipped and no composite index is needed. `afterId` is the last id of the previous page.
   */
  async pageById(limit: number, afterId?: string): Promise<{ items: GymMember[]; lastId: string | null; hasMore: boolean }> {
    const items: { docId: string; item: GymMember }[] = [];
    let cursor = afterId;
    let exhausted = false;
    // Soft-deleted rows are skipped, so keep reading until the page (plus one look-ahead) is full.
    while (items.length <= limit && !exhausted) {
      const remaining = limit + 1 - items.length;
      let query = this.collection().orderBy(FieldPath.documentId()).limit(remaining);
      if (cursor) {
        query = query.startAfter(cursor);
      }
      const snapshot = await query.get();
      exhausted = snapshot.docs.length < remaining;
      for (const doc of snapshot.docs) {
        const item = doc.data() as GymMember;
        if (!isDeleted(item)) {
          items.push({ docId: doc.id, item: { ...item, id: item.id ?? doc.id } });
        }
        cursor = doc.id;
      }
      if (!snapshot.docs.length) {
        exhausted = true;
      }
    }
    const hasMore = items.length > limit;
    const page = hasMore ? items.slice(0, limit) : items;
    return { items: page.map((row) => row.item), lastId: page.at(-1)?.docId ?? null, hasMore };
  }

  /**
   * Members whose `updatedAt` is at or after `since`, soft-deleted ones included (the panel drops
   * them from its cache). One range on one field, so Firestore's automatic index serves it.
   * `complete` is false when more than `limit` changed; the caller then reloads everything.
   */
  async changedSince(since: string, limit: number): Promise<{ items: GymMember[]; complete: boolean }> {
    const snapshot = await this.collection().where('updatedAt', '>=', since).limit(limit + 1).get();
    const items = snapshot.docs.slice(0, limit).map((doc) => {
      const item = doc.data() as GymMember;
      return tombstone({ ...item, id: item.id ?? doc.id });
    });
    return { items, complete: snapshot.docs.length <= limit };
  }

  async list(query: ListMembersQueryDto) {
    const term = query.q ?? '';
    const items = query.endsAfter || query.endsBefore ? await this.listEndingBetween(query.endsAfter, query.endsBefore) : await listUndeleted<GymMember>(this.collection());
    return items.filter((item) => {
      if (query.status) {
        if (query.status === 'active_or_trial') {
          if (item.isArchived) return false;
          if (item.membershipStatus !== 'active' && item.membershipStatus !== 'trial') return false;
          if (item.membershipEndsAt && new Date(item.membershipEndsAt).getTime() <= Date.now()) return false;
        } else if (item.membershipStatus !== query.status) {
          return false;
        }
      }
      if (typeof query.archived === 'boolean' && Boolean(item.isArchived) !== query.archived) {
        return false;
      }
      // Turkish letters and phone formats do not matter (shared/text/search-text.ts).
      return matchesSearch(term, item.displayName, item.email, item.phone, item.nationalId, item.memberNumber, item.rfidCardNumber);
    });
  }

  /** Members whose membership ends in the range, soonest first; reads only those documents (ISO strings sort as dates). */
  private async listEndingBetween(after?: string, before?: string): Promise<GymMember[]> {
    let ref: FirebaseFirestore.Query = this.collection();
    if (after) ref = ref.where('membershipEndsAt', '>=', new Date(after).toISOString());
    if (before) ref = ref.where('membershipEndsAt', '<=', new Date(before).toISOString());
    const snapshot = await ref.orderBy('membershipEndsAt', 'asc').get();
    return snapshot.docs.map((doc) => ({ ...(doc.data() as GymMember), id: (doc.data() as GymMember).id ?? doc.id })).filter((item) => !isDeleted(item));
  }

  async update(id: string, dto: UpdateMemberDto): Promise<GymMember> {
    const current = await this.getByIdOrThrow(id);
    if (dto.nationalId) {
      const trimmed = dto.nationalId.trim();
      if (!/^[1-9]\d{10}$/.test(trimmed)) {
        throw new AppException(ErrorCode.VALIDATION_ERROR, "Geçerli bir 11 haneli T.C. Kimlik Numarası giriniz.");
      }
      const duplicate = await this.findActiveByNationalId(trimmed, id);
      if (duplicate) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          `Bu T.C. Kimlik Numarası (${trimmed}) ile kayıtlı başka bir üye (${duplicate.displayName}) mevcuttur.`,
        );
      }
    }
    const now = new Date().toISOString();
    const updated: GymMember = {
      ...current,
      displayName: dto.displayName ?? current.displayName,
      phone: dto.phone !== undefined ? dto.phone : current.phone,
      nationalId: dto.nationalId !== undefined ? dto.nationalId || null : (current.nationalId ?? null),
      gender: dto.gender ?? current.gender,
      birthDate: dto.birthDate !== undefined ? dto.birthDate : current.birthDate,
      membershipStatus: dto.membershipStatus ?? current.membershipStatus,
      packageLabel: dto.packageLabel !== undefined ? dto.packageLabel : current.packageLabel,
      packagePrice: dto.packagePrice !== undefined ? dto.packagePrice : current.packagePrice,
      membershipStartsAt:
        dto.membershipStartDate !== undefined ? dto.membershipStartDate : current.membershipStartsAt,
      membershipEndsAt: dto.membershipEndDate !== undefined ? dto.membershipEndDate : current.membershipEndsAt,
      notes: dto.notes !== undefined ? dto.notes : current.notes,
      memberNumber: dto.memberNumber ?? current.memberNumber,
      trainerId: dto.trainerId !== undefined ? dto.trainerId : current.trainerId,
      trainerName: dto.trainerName !== undefined ? dto.trainerName : current.trainerName,
      emergencyContactName:
        dto.emergencyContactName !== undefined ? dto.emergencyContactName : current.emergencyContactName,
      emergencyContactPhone:
        dto.emergencyContactPhone !== undefined ? dto.emergencyContactPhone : current.emergencyContactPhone,
      emergencyContactRelation:
        dto.emergencyContactRelation !== undefined
          ? dto.emergencyContactRelation
          : current.emergencyContactRelation,
      bloodGroup: dto.bloodGroup !== undefined ? dto.bloodGroup : current.bloodGroup,
      allergies: dto.allergies !== undefined ? dto.allergies : current.allergies,
      chronicDiseases: dto.chronicDiseases !== undefined ? dto.chronicDiseases : current.chronicDiseases,
      specialInfo: dto.specialInfo !== undefined ? dto.specialInfo : current.specialInfo,
      photoURL: dto.photoURL !== undefined ? dto.photoURL : current.photoURL,
      rfidCardNumber: dto.rfidCardNumber !== undefined ? dto.rfidCardNumber : current.rfidCardNumber,
      cardDepositFee: dto.cardDepositFee ?? current.cardDepositFee,
      cardDepositPaid: dto.cardDepositPaid ?? current.cardDepositPaid,
      branchId: dto.branchId !== undefined ? dto.branchId : current.branchId,
      branchName: dto.branchName !== undefined ? dto.branchName : current.branchName,
      isArchived: dto.isArchived ?? current.isArchived,
      archivedAt: dto.isArchived === true ? now : dto.isArchived === false ? null : current.archivedAt,
      ...touchBaseFields(this.tenantContext.getUserId(), now),
    };
    await this.collection().doc(id).set(updated);
    if (dto.rfidCardNumber && dto.rfidCardNumber.trim() && dto.rfidCardNumber.trim() !== current.rfidCardNumber) {
      await this.backfillCardAccessLogs(updated.uid, updated.displayName, updated.photoURL ?? null, dto.rfidCardNumber.trim()).catch((err) =>
        this.logger.warn(`Card access log backfill skipped: ${err?.message ?? err}`),
      );
    }
    if (dto.displayName) {
      await this.users.updateProfile(id, { displayName: dto.displayName, updatedAt: now });
    }
    return updated;
  }

  private async backfillCardAccessLogs(uid: string, displayName: string, photoURL: string | null, cardNumber: string): Promise<void> {
    const now = new Date().toISOString();
    const patch = { userId: uid, userName: displayName, userPhoto: photoURL, rfidCardNumber: cardNumber, updatedAt: now };
    // Events since the D1 move are there; older ones are still in Firestore.
    await new AccessLogStore(this.firebase).assignCard(this.tenantContext.getTenantId(), cardNumber, patch);
    const logsCol = gymCollection(this.firebase, this.tenantContext, TENANT_COLLECTION.gymAccessLogs);
    const snap = await logsCol.where('card', '==', cardNumber).limit(50).get();
    if (snap.empty) return;
    await Promise.all(
      snap.docs.map(async (doc) => {
        const data = doc.data();
        if (!data['userId']) {
          await doc.ref.update(patch);
        }
      }),
    );
  }

  async save(member: GymMember): Promise<GymMember> {
    const updated = { ...member, ...touchBaseFields(this.tenantContext.getUserId()) };
    await this.collection().doc(member.uid).set(updated);
    return updated;
  }

  async softDelete(id: string): Promise<void> {
    await this.getByIdOrThrow(id);
    await this.collection()
      .doc(id)
      .update({
        deletedAt: new Date().toISOString(),
        ...touchBaseFields(this.tenantContext.getUserId()),
      });
    await this.users.updateProfile(id, { status: 'inactive', updatedAt: new Date().toISOString() });
    await this.firebase.auth.updateUser(id, { disabled: true }).catch((err) => this.logger.error(err));
  }

  private toMember(uid: string, dto: CreateMemberDto, now: string): GymMember {
    const isActive = (dto.membershipStatus ?? 'trial') === 'active';
    return {
      ...createBaseFields(uid, this.tenantContext.getUserId(), now),
      uid,
      email: dto.email.trim().toLowerCase(),
      displayName: dto.displayName.trim(),
      photoURL: dto.photoURL ?? null,
      phone: dto.phone?.trim() || null,
      nationalId: dto.nationalId || null,
      gender: dto.gender ?? 'unspecified',
      birthDate: dto.birthDate ?? null,
      membershipStatus: dto.membershipStatus ?? 'trial',
      membershipStartsAt: isActive ? dto.membershipStartDate ?? now : null,
      membershipEndsAt: isActive ? dto.membershipEndDate ?? null : null,
      packageLabel: isActive ? dto.packageLabel ?? null : null,
      packagePrice: dto.packagePrice ?? null,
      notes: dto.notes?.trim() || null,
      country: null,
      language: 'tr',
      walletBalance: 0,
      branchId: dto.branchId ?? null,
      branchName: dto.branchName ?? null,
      memberNumber: dto.memberNumber?.trim() || String(Math.floor(10000 + Math.random() * 90000)),
      trainerId: dto.trainerId ?? null,
      trainerName: dto.trainerName ?? null,
      emergencyContactName: dto.emergencyContactName?.trim() || null,
      emergencyContactPhone: dto.emergencyContactPhone?.trim() || null,
      emergencyContactRelation: dto.emergencyContactRelation?.trim() || null,
      bloodGroup: dto.bloodGroup ?? null,
      allergies: dto.allergies?.trim() || null,
      chronicDiseases: dto.chronicDiseases?.trim() || null,
      specialInfo: dto.specialInfo?.trim() || null,
      rfidCardNumber: dto.rfidCardNumber?.trim() || null,
      cardDepositFee: dto.cardDepositFee ?? 0,
      cardDepositPaid: dto.cardDepositPaid ?? false,
        kvkkConsent: dto.kvkkConsent ?? null,
        kvkkConsentAt: dto.kvkkConsent ? (dto.kvkkConsentAt ?? now) : null,
        commercialConsent: dto.commercialConsent ?? null,
        commercialConsentAt: dto.commercialConsent ? (dto.commercialConsentAt ?? now) : null,
        healthConsent: dto.healthConsent ?? null,
        healthConsentAt: dto.healthConsent ? (dto.healthConsentAt ?? now) : null,
      isArchived: false,
      archivedAt: null,
    };
  }
}

function mapMemberAuthError(error: unknown): AppException {
  const record = error as { code?: string; errorInfo?: { code?: string } };
  const code = record.errorInfo?.code ?? record.code ?? '';
  if (code === 'auth/email-already-exists') {
    return new AppException(ErrorCode.VALIDATION_ERROR, 'Email is already registered');
  }
  if (error instanceof AppException) {
    return error;
  }
  return new AppException(ErrorCode.VALIDATION_ERROR, 'Member create failed');
}
