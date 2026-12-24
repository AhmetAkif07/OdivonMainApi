import { Injectable, Logger, Optional } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { MailService } from '../../shared/mail/mail.service';
import { PartnerPasswordService } from './partner-password.service';
import {
  ApplicationStatus,
  newPartnerCode,
  Partner,
  PARTNER_COLLECTION,
  PARTNER_PRODUCTS,
  PartnerApplication,
  partnerAppUrl,
  PartnerType,
} from './partner.types';

export interface PartnerApplicationInput {
  type: PartnerType;
  name: string;
  companyName?: string;
  taxNumber?: string;
  email: string;
  phone: string;
  city?: string;
  website?: string;
  products: string[];
  channel?: string;
  note?: string;
  kvkkAccepted: boolean;
}

/** Shortest gap between two approval e-mails of the same application. */
const RESEND_INTERVAL_MS = 60_000;
const trimOrNull = (value: string | undefined) => value?.trim() || null;

/** Public applications and their review in the management panel. */
@Injectable()
export class PartnerApplicationsService {
  private readonly logger = new Logger(PartnerApplicationsService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly passwords: PartnerPasswordService,
    @Optional() private readonly mail?: MailService,
  ) {}

  private get db() {
    return this.firebase.db;
  }

  private applications() {
    return this.db.collection(PARTNER_COLLECTION.applications);
  }

  /**
   * odivon.com/partnerlik form. The answer is the same whether or not the e-mail already applied,
   * so the form cannot be used to find out who is a partner.
   */
  async submit(input: PartnerApplicationInput, ip: string | null) {
    if (!input.kvkkAccepted) {
      throw new AppException(ErrorCode.PARTNER_INVALID, 'Aydınlatma metnini onaylamadan başvuru gönderilemez.');
    }
    const products = [...new Set(input.products)].filter((p) => (PARTNER_PRODUCTS as readonly string[]).includes(p));
    if (!products.length) throw new AppException(ErrorCode.PARTNER_INVALID, 'En az bir Odivon ürünü seçin.');
    if (input.type === 'company' && !input.companyName?.trim()) {
      throw new AppException(ErrorCode.PARTNER_INVALID, 'Kurumsal başvuruda şirket adı gerekli.');
    }
    const email = input.email.trim().toLowerCase();
    const open = await this.applications().where('email', '==', email).get();
    if (open.docs.some((d) => (d.data() as PartnerApplication).status !== 'rejected')) return { received: true };

    const now = new Date().toISOString();
    const ref = this.applications().doc();
    const application: PartnerApplication = {
      id: ref.id,
      type: input.type,
      name: input.name.trim(),
      companyName: input.type === 'company' ? trimOrNull(input.companyName) : null,
      taxNumber: trimOrNull(input.taxNumber),
      email,
      phone: input.phone.trim(),
      city: trimOrNull(input.city),
      website: trimOrNull(input.website),
      products,
      channel: trimOrNull(input.channel),
      note: trimOrNull(input.note),
      kvkkAcceptedAt: now,
      ip,
      status: 'new',
      reviewedAt: null,
      reviewedBy: null,
      rejectReason: null,
      partnerId: null,
      createdAt: now,
    };
    await ref.set(application);

    this.mail?.sendPartnerMail(email, {
      subject: 'Satış ortaklığı başvurunuz alındı',
      heading: 'Başvurunuz bize ulaştı',
      body: [`Merhaba ${application.name},`, 'Odivon Satış Ortaklığı Programı başvurunuz için teşekkürler. Başvurunuzu en geç 5 iş günü içinde değerlendirip size e-postayla döneceğiz.'],
      note: 'Bu e-postayı odivon.com/partnerlik formundan başvuru yaptığınız için aldınız.',
    });
    const inbox = process.env.PARTNER_NOTIFICATION_EMAIL?.trim() || process.env.SALES_NOTIFICATION_EMAIL?.trim();
    if (inbox) {
      this.mail?.sendPartnerMail(inbox, {
        subject: `Yeni satış ortaklığı başvurusu: ${application.companyName ?? application.name}`,
        heading: 'Yeni satış ortaklığı başvurusu',
        body: ['odivon.com/partnerlik formundan yeni bir başvuru geldi. Yönetim panelinde Satış Ortaklığı > Başvurular ekranından değerlendirin.'],
        rows: [
          ['Tür', application.type === 'company' ? 'Kurumsal' : 'Bireysel'],
          ['Ad soyad', application.name],
          ['Şirket', application.companyName ?? ''],
          ['E-posta', application.email],
          ['Telefon', application.phone],
          ['Ürünler', application.products.join(', ')],
          ['Kanal', application.channel ?? ''],
        ],
      });
    }
    return { received: true };
  }

  async list(status?: ApplicationStatus) {
    const query = status ? this.applications().where('status', '==', status) : this.applications();
    const snapshot = await query.get();
    return snapshot.docs
      .map((d) => d.data() as PartnerApplication)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private async get(id: string): Promise<PartnerApplication> {
    const application = (await this.applications().doc(id).get()).data() as PartnerApplication | undefined;
    if (!application) throw new AppException(ErrorCode.PARTNER_NOT_FOUND, 'Başvuru bulunamadı.');
    return application;
  }

  /**
   * Approves an application: a Firebase sign-in (reused when the e-mail already has one), the
   * partner record with a unique code, and an e-mail with a link to set the password.
   */
  async approve(id: string, by: string): Promise<{ application: PartnerApplication; partner: Partner }> {
    const application = await this.get(id);
    if (application.status !== 'new') {
      throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Bu başvuru zaten değerlendirilmiş.');
    }
    const existing = await this.db.collection(PARTNER_COLLECTION.partners).where('email', '==', application.email).limit(1).get();
    if (!existing.empty) throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Bu e-posta ile kayıtlı bir satış ortağı zaten var.');

    const uid = await this.signInFor(application);
    const now = new Date().toISOString();
    const partnerRef = this.db.collection(PARTNER_COLLECTION.partners).doc();
    const applicationRef = this.applications().doc(id);
    const partner = await this.db.runTransaction(async (tx) => {
      const latest = (await tx.get(applicationRef)).data() as PartnerApplication | undefined;
      if (!latest || latest.status !== 'new') {
        throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Bu başvuru zaten değerlendirilmiş.');
      }
      let code = '';
      for (let attempt = 0; attempt < 5 && !code; attempt++) {
        const candidate = newPartnerCode();
        if (!(await tx.get(this.db.collection(PARTNER_COLLECTION.codes).doc(candidate))).exists) code = candidate;
      }
      if (!code) throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Satış ortağı kodu oluşturulamadı, tekrar deneyin.');
      const record: Partner = {
        id: partnerRef.id,
        uid,
        applicationId: id,
        type: latest.type,
        name: latest.name,
        companyName: latest.companyName,
        taxNumber: latest.taxNumber,
        email: latest.email,
        phone: latest.phone,
        code,
        status: 'active',
        statusReason: null,
        commissionUntil: null,
        contractAcceptedAt: null,
        contractVersion: null,
        createdAt: now,
        updatedAt: now,
      };
      tx.set(partnerRef, record);
      tx.set(this.db.collection(PARTNER_COLLECTION.codes).doc(code), { code, partnerId: partnerRef.id, createdAt: now });
      tx.update(applicationRef, { status: 'approved', reviewedAt: now, reviewedBy: by, partnerId: partnerRef.id });
      return record;
    });

    const sent = await this.sendApprovalMail(application, partner);
    const mail = { approvalMailSentAt: sent ? new Date().toISOString() : null, approvalMailCount: sent ? 1 : 0 };
    await applicationRef.update(mail);
    return {
      application: { ...application, status: 'approved', reviewedAt: now, reviewedBy: by, partnerId: partner.id, ...mail },
      partner,
    };
  }

  /**
   * Sends the approval e-mail of an approved application again (lost or never delivered), with a
   * fresh password link. Refused for terminated partners and within a minute of the last send.
   */
  async resendApprovalMail(id: string): Promise<{ email: string; approvalMailSentAt: string; approvalMailCount: number }> {
    const application = await this.get(id);
    if (application.status !== 'approved' || !application.partnerId) {
      throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Onay e-postası yalnızca onaylanmış başvurular için gönderilebilir.');
    }
    const partner = (await this.db.collection(PARTNER_COLLECTION.partners).doc(application.partnerId).get()).data() as Partner | undefined;
    if (!partner) throw new AppException(ErrorCode.PARTNER_NOT_FOUND, 'Satış ortağı bulunamadı.');
    if (partner.status === 'terminated') {
      throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Sözleşmesi feshedilmiş satış ortağına onay e-postası gönderilemez.');
    }
    if (application.approvalMailSentAt && Date.now() - Date.parse(application.approvalMailSentAt) < RESEND_INTERVAL_MS) {
      throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Onay e-postası az önce gönderildi; bir dakika sonra tekrar deneyin.');
    }
    if (!(await this.sendApprovalMail(application, partner))) {
      throw new AppException(ErrorCode.PARTNER_MAIL_FAILED, 'Onay e-postası gönderilemedi. E-posta adresini ve e-posta sağlayıcısını kontrol edip tekrar deneyin.');
    }
    const patch = { approvalMailSentAt: new Date().toISOString(), approvalMailCount: (application.approvalMailCount ?? 1) + 1 };
    await this.applications().doc(id).update(patch);
    return { email: partner.email, ...patch };
  }

  /** Code, panel address and the way in; true once the mail provider accepted the message. */
  private async sendApprovalMail(application: PartnerApplication, partner: Partner): Promise<boolean> {
    if (!this.mail) return false;
    const contractSteps = ['Panelde satış ortaklığı sözleşmesini onaylayın.', 'Kodunuz açılır; bağlantınızı paylaşmaya başlayın.'];
    const shared = {
      subject: 'Satış ortaklığı başvurunuz onaylandı',
      heading: 'Odivon satış ortağı oldunuz',
      rows: [['Satış ortağı kodunuz', partner.code], ['Giriş e-postanız', partner.email]] as const,
    };
    // An existing Odivon customer keeps the password they already use.
    if (await this.passwords.hasPassword(partner).catch(() => false)) {
      return this.mail.sendPartnerMail(partner.email, {
        ...shared,
        preview: 'Mevcut Odivon şifrenizle satış ortağı panelinize girin.',
        body: [`Merhaba ${application.name},`, 'Başvurunuzu onayladık. Bu e-postayla zaten bir Odivon hesabınız var; satış ortağı panelinize aynı şifreyle girebilirsiniz.'],
        cta: { url: partnerAppUrl(), label: 'Panele giriş yap' },
        steps: contractSteps,
        note: 'Şifrenizi hatırlamıyorsanız giriş sayfasındaki "Şifremi unuttum" bağlantısını kullanın.',
      });
    }
    let url: string;
    try {
      url = await this.passwords.createLink(partner, 'setup');
    } catch (error) {
      this.logger.error(`Satış ortağı şifre bağlantısı üretilemedi (${partner.id}): ${(error as Error).message}`);
      return false;
    }
    return this.mail.sendPartnerMail(partner.email, {
      ...shared,
      preview: 'Şifrenizi belirleyip satış ortağı panelinize girin.',
      body: [`Merhaba ${application.name},`, 'Başvurunuzu onayladık. Şifrenizi belirleyin, satış ortağı paneliniz hemen açılsın.'],
      cta: { url, label: 'Şifremi belirle' },
      steps: ['Şifrenizi belirleyin.', ...contractSteps],
      note: 'Bağlantı 7 gün geçerlidir ve bir kez kullanılabilir. Süresi dolarsa partner.odivon.com giriş sayfasındaki "Şifremi unuttum" ile yenisini isteyebilirsiniz.',
    });
  }

  async reject(id: string, reason: string, by: string): Promise<PartnerApplication> {
    const application = await this.get(id);
    if (application.status !== 'new') {
      throw new AppException(ErrorCode.PARTNER_CONFLICT, 'Bu başvuru zaten değerlendirilmiş.');
    }
    const now = new Date().toISOString();
    const patch = { status: 'rejected' as const, reviewedAt: now, reviewedBy: by, rejectReason: reason.trim() };
    await this.applications().doc(id).update(patch);
    this.mail?.sendPartnerMail(application.email, {
      subject: 'Satış ortaklığı başvurunuz hakkında',
      heading: 'Başvurunuzu değerlendirdik',
      body: [`Merhaba ${application.name},`, 'Odivon Satış Ortaklığı Programı başvurunuzu şu an için kabul edemiyoruz.'],
      rows: [['Gerekçe', patch.rejectReason]],
      note: 'Durumunuz değiştiğinde odivon.com/partnerlik üzerinden yeniden başvurabilirsiniz.',
    });
    return { ...application, ...patch };
  }

  private async signInFor(application: PartnerApplication): Promise<string> {
    try {
      return (await this.firebase.auth.getUserByEmail(application.email)).uid;
    } catch (error) {
      if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
    }
    const created = await this.firebase.auth.createUser({
      email: application.email,
      displayName: application.companyName ?? application.name,
      emailVerified: false,
    });
    return created.uid;
  }
}
