import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { paginateInMemory } from '../../../shared/http/paginate-memory';
import { PagingQueryDto } from '../../../shared/http/paging.dto';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { IdentityRepository } from '../../identity/identity.repository';
import { UserProfile } from '../../identity/entities/user-profile.entity';
import { MailService } from '../../../shared/mail/mail.service';
import { PasswordLinkService } from '../../../shared/password-links/password-link.service';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { GymInfoService } from '../info/gym-info.service';
import { ensureGymDefaultRoles, staffAccess } from '../shared/gym-default-roles';
import { CreateStaffDto, UpdateStaffDto } from './staff.dto';
import { StaffRepository } from './staff.repository';
import { GymStaff } from './staff.entity';

@Injectable()
export class StaffService {
  private readonly logger = new Logger(StaffService.name);

  constructor(
    private readonly staff: StaffRepository,
    private readonly firebase: FirebaseService,
    private readonly users: IdentityRepository,
    private readonly tenantContext: TenantContext,
    private readonly mail: MailService,
    private readonly gymInfo: GymInfoService,
    private readonly passwordLinks: PasswordLinkService,
  ) {}

  async create(dto: CreateStaffDto) {
    const store = this.tenantContext.getStore();
    const email = dto.email.trim().toLowerCase();
    const rawPassword = dto.password?.trim();

    // 1. Parola Kontrolü: Yeni personel tanımlanırken parola boş olamaz
    if (!rawPassword) {
      throw new BadRequestException('Yeni personel tanımlamak için sisteme giriş parolası zorunludur.');
    }
    if (rawPassword.length < 6) {
      throw new BadRequestException('Sisteme giriş parolası en az 6 karakter olmalıdır.');
    }

    // Personel yetkisi kendini veya başkasını salon sahibi yapamaz; başka bir hesabın e-postasıyla
    // personel açılarak o hesabın şifresi değiştirilemez (aşağıda mevcut kullanıcının şifresi yenilenir).
    if (dto.role === 'owner' && store.role !== 'owner') {
      throw forbidden('Patron rolünü yalnızca salon sahibi verebilir.');
    }
    const existingAuth = await this.firebase.auth.getUserByEmail(email).catch(() => null);
    if (existingAuth) {
      const existing = await this.users.findByUid(existingAuth.uid);
      if (existing && existing.tenantId !== store.tenantId) {
        throw forbidden('Bu e-posta adresi başka bir hesapta kayıtlı; personel olarak eklenemez.');
      }
      if (existing?.role === 'owner' && store.role !== 'owner') {
        throw forbidden('Salon sahibinin hesabını yalnızca salon sahibi düzenleyebilir.');
      }
    }

    let authUid: string;
    let isNewAuthUser = false;

    // 2. Firebase Authentication Kullanıcısı Oluşturma / Eşleştirme
    try {
      let userRecord = await this.firebase.auth.getUserByEmail(email).catch(() => null);
      if (!userRecord) {
        userRecord = await this.firebase.auth.createUser({
          email,
          password: rawPassword,
          displayName: dto.displayName.trim(),
          emailVerified: true,
        });
        isNewAuthUser = true;
      } else {
        await this.firebase.auth.updateUser(userRecord.uid, {
          password: rawPassword,
          displayName: dto.displayName.trim(),
        });
      }

      if (!userRecord || !userRecord.uid) {
        throw new Error('Firebase Authentication kullanıcısı oluşturulamadı veya UID alınamadı.');
      }

      authUid = userRecord.uid;

      // 3. UserProfile kaydı oluştur veya güncelle. Antrenör / resepsiyon platformda 'user'dır;
      // izinleri varsayılan salon rolünden (roleIds) gelir, yoksa her personel ucunda 403 alır.
      const now = new Date().toISOString();
      await ensureGymDefaultRoles(this.firebase, store.tenantId, store.userId);
      const existingProfile = await this.users.findByUid(authUid);
      // Bir salon sahibini personel listesine eklemek onun sahipliğini düşürmemeli.
      const access =
        existingProfile?.role === 'owner' && existingProfile.tenantId === store.tenantId
          ? { role: 'owner' as const, roleIds: existingProfile.roleIds ?? [] }
          : staffAccess(dto.role || 'trainer', existingProfile?.roleIds ?? []);
      const profile: UserProfile = {
        uid: authUid,
        tenantId: store.tenantId,
        role: access.role,
        roleIds: access.roleIds,
        accountType: 'staff',
        modules: store.modules || ['gym'],
        email,
        displayName: dto.displayName.trim(),
        phone: dto.phone?.trim() || null,
        branchIds: dto.branchIds ?? (dto.branchId ? [dto.branchId] : []),
        allBranches: dto.role === 'owner' || dto.role === 'admin',
        status: dto.status === 'inactive' ? 'inactive' : 'active',
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      };
      await this.users.createProfile(profile);

      // 4. Custom Claims ata
      await this.firebase.auth.setCustomUserClaims(authUid, {
        tenantId: store.tenantId,
        role: access.role,
        accountType: 'staff',
        modules: store.modules || ['gym'],
      });
    } catch (err: any) {
      this.logger.error(`Personel Firebase Auth kullanıcısı oluşturulamadı (${email}): ${err?.message || err}`);
      let errorDetail = err?.message || 'Bilinmeyen bir kimlik doğrulama hatası oluştu.';
      if (err?.code === 'auth/email-already-exists') {
        errorDetail = 'Bu e-posta adresi ile kayıtlı bir kullanıcı zaten mevcut.';
      } else if (err?.code === 'auth/invalid-email') {
        errorDetail = 'Geçersiz e-posta formatı.';
      } else if (err?.code === 'auth/weak-password') {
        errorDetail = 'Belirlenen parola çok zayıf. Lütfen en az 6 karakterden oluşan güçlü bir parola belirleyin.';
      }
      // KRİTİK KURAL: Firebase Authentication oluşmadıysa kullanıcı kayıt edilmesine ASLA izin verme!
      throw new BadRequestException(`Firebase Authentication hesabı oluşturulamadığı için personel kaydedilmedi: ${errorDetail}`);
    }

    // 5. gymStaff koleksiyonuna kaydet (Yalnızca Firebase Auth başarılı olduğunda buraya gelebilir!)
    try {
      const created = await this.staff.create(dto, authUid);

      // 6. Hoş geldin & aktivasyon e-postasını gönder
      if (dto.sendWelcomeEmail !== false && created?.email) {
        this.sendStaffWelcomeSafely(created, rawPassword).catch((err) =>
          this.logger.error(`Personel karşılama e-postası gönderilemedi (${email}): ${(err as any)?.message || err}`),
        );
      }

      return created;
    } catch (dbErr: any) {
      // Eğer Firestore kaydı başarısız olursa ve Firebase kullanıcısı bu işlemde yeni oluşturulduysa geri al
      if (isNewAuthUser && authUid) {
        await this.firebase.auth.deleteUser(authUid).catch(() => null);
      }
      throw dbErr;
    }
  }

  getById(id: string) {
    return this.staff.getByIdOrThrow(id);
  }

  async list(query: PagingQueryDto) {
    const items = await this.staff.list();
    return paginateInMemory(items, query.limit ?? 100, query.cursor);
  }

  async update(id: string, dto: UpdateStaffDto) {
    const current = await this.staff.getByIdOrThrow(id);
    const linked = await this.linkedProfile(current);
    this.assertCanChange(current, linked, dto);

    // Şifre yalnızca bu personel kaydına bağlı giriş hesabında değişir. Formdan gelen e-posta ile
    // hesap aranmaz: aksi halde e-posta alanına başka birinin adresi yazılarak onun şifresi değişirdi.
    if (dto.password?.trim()) {
      if (!linked) {
        throw new BadRequestException('Bu personelin bağlı bir giriş hesabı bulunamadı; şifre güncellenemedi.');
      }
      try {
        await this.firebase.auth.updateUser(linked.uid, { password: dto.password.trim() });
      } catch (err: unknown) {
        this.logger.error(`Personel şifresi Firebase'de güncellenemedi (${current.email}): ${(err as any)?.message || err}`);
      }
    }

    const updated = await this.staff.update(id, dto);
    if (dto.role && dto.role !== current.role) {
      await this.syncSignInRole(linked?.uid ?? null, dto.role);
    }
    return updated;
  }

  /** The sign-in profile behind a staff record: its `userId`, or (old records) its e-mail in this tenant. */
  private async linkedProfile(staff: GymStaff): Promise<UserProfile | null> {
    const store = this.tenantContext.getStore();
    let uid = staff.userId ?? null;
    if (!uid && staff.email) {
      uid = (await this.firebase.auth.getUserByEmail(staff.email).catch(() => null))?.uid ?? null;
    }
    if (!uid) return null;
    const profile = await this.users.findByUid(uid);
    return profile && profile.tenantId === store.tenantId ? profile : null;
  }

  private isSelf(staff: GymStaff, linked: UserProfile | null): boolean {
    const store = this.tenantContext.getStore();
    if (linked) return linked.uid === store.userId;
    return staff.userId === store.userId;
  }

  /**
   * Personel yönetiminde rol kuralları (sunucuda; panel sadece aynı kuralı gösterir):
   * - Kimse kendi rolünü değiştiremez, kendi hesabını pasife alamaz veya silemez.
   * - Patron rolünü yalnızca salon sahibi verir; salon sahibinin kaydına yalnızca salon sahibi dokunur.
   */
  private assertCanChange(staff: GymStaff, linked: UserProfile | null, dto: UpdateStaffDto | 'delete') {
    const store = this.tenantContext.getStore();
    const actorIsOwner = store.role === 'owner';
    const targetIsOwner = staff.role === 'owner' || linked?.role === 'owner';

    if (targetIsOwner && !actorIsOwner) {
      throw forbidden('Salon sahibinin kaydını yalnızca salon sahibi düzenleyebilir.');
    }
    const self = this.isSelf(staff, linked);
    if (dto === 'delete') {
      if (self) throw forbidden('Kendi personel kaydınızı silemezsiniz.');
      return;
    }
    if (dto.role === 'owner' && staff.role !== 'owner' && !actorIsOwner) {
      throw forbidden('Patron rolünü yalnızca salon sahibi verebilir.');
    }
    if (self && dto.role && dto.role !== staff.role) {
      throw forbidden('Kendi rolünüzü değiştiremezsiniz. Bunu başka bir yetkili yapmalı.');
    }
    if (self && dto.status && dto.status !== 'active' && dto.status !== staff.status) {
      throw forbidden('Kendi hesabınızı pasife alamazsınız.');
    }
  }

  /** Keeps the sign-in profile's platform role and default gym role in step with the staff role. */
  private async syncSignInRole(uid: string | null, staffRole: string) {
    if (!uid) return;
    const store = this.tenantContext.getStore();
    const profile = await this.users.findByUid(uid);
    if (!profile || profile.tenantId !== store.tenantId || profile.accountType === 'gym_member' || profile.role === 'owner') return;
    await ensureGymDefaultRoles(this.firebase, store.tenantId, store.userId);
    const access = staffAccess(staffRole, profile.roleIds ?? []);
    await this.users.updateProfile(uid, { role: access.role, roleIds: access.roleIds, updatedAt: new Date().toISOString() });
    await this.firebase.auth
      .setCustomUserClaims(uid, { tenantId: store.tenantId, role: access.role, accountType: 'staff', modules: profile.modules ?? store.modules ?? ['gym'] })
      .catch((err: unknown) => this.logger.warn(`Personel rolü oturum bilgisine yazılamadı (${uid}): ${(err as Error)?.message ?? err}`));
  }

  async resendInvite(id: string) {
    const staff = await this.staff.getByIdOrThrow(id);
    if (!staff.email) {
      throw new Error('Personelin geçerli bir e-posta adresi bulunamadı.');
    }
    await this.sendStaffWelcomeSafely(staff);
    return { success: true, message: 'Giriş ve şifre belirleme davet e-postası başarıyla gönderildi.' };
  }

  async remove(id: string) {
    const staff = await this.staff.getByIdOrThrow(id);
    this.assertCanChange(staff, await this.linkedProfile(staff), 'delete');
    await this.staff.softDelete(id);
    if (staff.userId) {
      await this.firebase.auth.updateUser(staff.userId, { disabled: true }).catch(() => null);
    }
    return { id };
  }

  private async sendStaffWelcomeSafely(staff: GymStaff, rawPassword?: string) {
    try {
      const gymInfo = await this.gymInfo.get().catch(() => null);
      const tenantName = gymInfo?.businessName || 'Spor Salonu';
      const appUrl = process.env.APP_URL_GYM || process.env.APP_URL || 'https://gym.odivon.com';

      const resetLink = await this.passwordLinks.createLink(staff.email, 'gym').catch(() => null);

      await this.mail.sendGymStaffWelcomeEmail({
        to: staff.email,
        displayName: staff.displayName,
        tenantName,
        roleTitle: staff.title || staff.role,
        password: rawPassword,
        resetLink,
        loginUrl: `${appUrl.replace(/\/+$/, '')}/auth/login`,
      });
    } catch (err) {
      this.logger.error(`Staff welcome email error (${staff.email}): ${(err as any)?.message || err}`);
    }
  }
}

function forbidden(message: string): AppException {
  return new AppException(ErrorCode.FORBIDDEN_ROLE, message);
}
