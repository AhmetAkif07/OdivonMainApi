import { Injectable, Logger } from '@nestjs/common';
import * as net from 'net';
import type { Transporter } from 'nodemailer';
import * as tls from 'tls';
import { runInBackground } from '../http/background';
import {
  buildDietNoticeEmail,
  buildDietPortalInviteEmail,
  type DietNoticeInput,
  buildModuleWelcomeEmail,
  buildStaffInviteEmail,
  buildVetPortalInviteEmail,
  DietPortalInviteInput,
  escapeHtml,
  ModuleWelcomeInput,
  StaffInviteInput,
  VetPortalInviteInput,
  WelcomeModule,
} from './welcome-templates';
import { buildPartnerEmail, type PartnerMailInput } from './partner-templates';
import { ProductModule } from '../authorization/constants';

export interface SendMemberWelcomeInput {
  to: string;
  displayName: string;
  tenantName: string;
  password?: string;
  memberNumber?: string;
  template?: {
    subject?: string;
    heading?: string;
    customMessage?: string;
    includeCredentials?: boolean;
    includeQrCodeInfo?: boolean;
    mobileAppUrl?: string;
  } | null;
}

export interface SendVerificationEmailInput {
  to: string;
  displayName?: string | null;
  tenantName: string;
  verificationLink: string;
  module: ProductModule;
}

export interface SendWelcomeGymOwnerInput {
  to: string;
  displayName?: string | null;
  tenantName: string;
}

export interface SendDailyCloseEmailInput {
  to: string;
  recipientName?: string;
  closingNumber: string;
  date: string;
  closedByStaffName: string;
  openingCash: number;
  actualCashCounted: number;
  expectedCash: number;
  cashDifference: number;
  actualPosCounted: number;
  expectedPos: number;
  posDifference: number;
  retainedCashForNextDay?: number;
  bankDepositAmount?: number;
  notes?: string;
  branchName?: string | null;
  gymName?: string;
}

export type SendModuleWelcomeInput = Omit<ModuleWelcomeInput, 'loginUrl'>;
export type SendStaffInviteInput = Omit<StaffInviteInput, 'loginUrl'>;
export type SendDietPortalInviteInput = Omit<DietPortalInviteInput, 'loginUrl'>;

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: Transporter | null = null;

  constructor() {
    if (!process.env.SMTP_PASS && !this.hostingerApiConfigured()) {
      this.logger.warn(
        'SMTP_PASS veya Hostinger Mail API yapılandırması yok. E-posta gönderimi pasif durumda.',
      );
    }
  }

  private hostingerApiConfigured(): boolean {
    return Boolean(process.env.HOSTINGER_MAIL_API_TOKEN && process.env.HOSTINGER_MAILBOX_RESOURCE_ID);
  }

  private async sendMessage(message: {
    from: string | { name: string; address: string };
    to: string;
    subject: string;
    html: string;
  }): Promise<{ messageId: string }> {
    if (this.hostingerApiConfigured()) {
      const mailboxId = encodeURIComponent(process.env.HOSTINGER_MAILBOX_RESOURCE_ID!);
      const displayName = typeof message.from === 'string'
        ? message.from.match(/^\s*"?([^"<]+)"?\s*</)?.[1]?.trim() || 'OdivonGYM'
        : message.from.name;
      const response = await fetch(`https://api.mail.hostinger.com/api/v1/mailboxes/${mailboxId}/send`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.HOSTINGER_MAIL_API_TOKEN}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          to: [message.to],
          displayName,
          subject: message.subject,
          html: message.html,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (response.status !== 204) {
        throw new Error(`Hostinger Mail API HTTP ${response.status}`);
      }
      return { messageId: 'Hostinger Mail API accepted' };
    }

    if (!this.transporter) {
      throw new Error('SMTP transport unavailable');
    }
    return this.transporter.sendMail(message);
  }

  // nodemailer is loaded and the transport created on the first send, not at application
  // startup: the Worker boots inside the isolate startup CPU budget.
  private async initTransporter(): Promise<void> {
    const host = process.env.SMTP_HOST || 'smtp.hostinger.com';
    const port = Number(process.env.SMTP_PORT || 465);
    const user = process.env.SMTP_USER || 'info@odivon.com';
    const pass = process.env.SMTP_PASS;
    const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;

    if (!pass) return;

    try {
      const nodemailer = await import('nodemailer');
      this.transporter = nodemailer.createTransport({
        host,
        port,
        secure,
        auth: {
          user,
          pass,
        },
        // nodemailer resolves the host itself and connects to the IP with an SNI override, which
        // Cloudflare Workers sockets do not support. Connecting by host name works on both
        // runtimes, so the socket is opened here and handed over.
        getSocket: (_options, callback) => {
          const socket = secure ? tls.connect({ host, port, servername: host }) : net.connect(port, host);
          const onError = (error: Error) => callback(error, undefined);
          socket.once('error', onError);
          socket.once(secure ? 'secureConnect' : 'connect', () => {
            socket.removeListener('error', onError);
            callback(null, { connection: socket, secured: secure });
          });
        },
      });
      this.logger.log(`SMTP istemcisi yapılandırıldı: ${host}:${port} (${user})`);
    } catch (error) {
      this.logger.error('SMTP transport oluşturulamadı', error);
    }
  }

  sendWelcomeGymOwner(input: SendWelcomeGymOwnerInput): Promise<boolean> {
    return runInBackground(this.deliverWelcomeGymOwner(input));
  }

  private async deliverWelcomeGymOwner(input: SendWelcomeGymOwnerInput): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(
          `Hoş geldin maili gönderilemedi (${input.to}): e-posta sağlayıcısı yapılandırılmamış.`,
        );
        return false;
      }
    }

    const from = process.env.SMTP_FROM || '"OdivonGYM" <info@odivon.com>';
    const appUrl = process.env.APP_URL || 'https://gym.odivon.com';
    const loginUrl = `${appUrl}/auth/login`;
    const recipientName = input.displayName?.trim() || 'Salon Yöneticisi';
    const tenantName = input.tenantName.trim();

    const subject = `OdivonGYM'e Hoş Geldiniz! 🚀 (${tenantName})`;

    const html = `
<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>OdivonGYM'e Hoş Geldiniz</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f8fafc;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #0b1120; padding: 40px 16px;">
    <tr>
      <td align="center">
        <!-- Container -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 600px; background-color: #0f172a; border: 1px solid #1e293b; border-radius: 24px; overflow: hidden; box-shadow: 0 20px 50px rgba(0,0,0,0.5);">
          
          <!-- Header Banner -->
          <tr>
            <td style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 50%, #db2777 100%); padding: 36px 32px; text-align: left;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td>
                    <div style="display: inline-block; background-color: rgba(255,255,255,0.2); padding: 6px 14px; border-radius: 20px; font-size: 11px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; color: #ffffff; margin-bottom: 12px;">
                      SPOR SALONU YÖNETİM PLATFORMU
                    </div>
                    <h1 style="margin: 0; font-size: 26px; font-weight: 900; color: #ffffff; letter-spacing: -0.5px; line-height: 1.2;">
                      Aramıza Hoş Geldiniz! 🏋️‍♂️
                    </h1>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Body -->
          <tr>
            <td style="padding: 36px 32px;">
              <p style="margin: 0 0 16px; font-size: 16px; font-weight: 700; color: #f8fafc;">
                Sayın ${recipientName},
              </p>
              <p style="margin: 0 0 24px; font-size: 14px; color: #94a3b8; line-height: 1.6;">
                <strong style="color: #6366f1;">${tenantName}</strong> spor salonunuz için OdivonGYM SaaS hesabınız başarıyla oluşturuldu. 14 günlük tam sürüm ücretsiz deneme süreniz an itibarıyla başladı!
              </p>

              <!-- Highlights Card -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #1e293b; border: 1px solid #334155; border-radius: 16px; margin-bottom: 28px; padding: 20px;">
                <tr>
                  <td>
                    <div style="font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; color: #818cf8; margin-bottom: 12px;">
                      HESAP & DENEME DETAYLARI
                    </div>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size: 13px; color: #cbd5e1;">
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Salon Adı:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #ffffff; text-align: right;">${tenantName}</td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Yönetici E-posta:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #ffffff; text-align: right;">${input.to}</td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Deneme Süresi:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #10b981; text-align: right;">14 Gün (Kredi Kartı Gerekmez)</td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <!-- Steps Guide -->
              <div style="font-size: 13px; font-weight: 700; color: #f8fafc; margin-bottom: 12px;">
                Hemen Başlamak İçin 3 Kolay Adım:
              </div>
              <ul style="margin: 0 0 28px; padding-left: 20px; font-size: 13px; color: #94a3b8; line-height: 1.8;">
                <li><strong style="color: #cbd5e1;">Şube ve Alanlar:</strong> Salonunuzun antrenman alanlarını ve çalışma saatlerini belirleyin.</li>
                <li><strong style="color: #cbd5e1;">Üyelik Paketleri:</strong> Aylık, yıllık veya seanslık paketlerinizi tanımlayın.</li>
                <li><strong style="color: #cbd5e1;">Turnike & QR Geçiş:</strong> Donanım veya mobil QR kod ile kaçak geçişleri anında sıfırlayın.</li>
              </ul>

              <!-- CTA Button -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-bottom: 28px;">
                <tr>
                  <td align="center">
                    <a href="${loginUrl}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%); color: #ffffff; font-size: 14px; font-weight: 800; text-decoration: none; padding: 14px 36px; border-radius: 12px; box-shadow: 0 10px 25px rgba(99,102,241,0.4); text-transform: uppercase; letter-spacing: 0.5px;">
                      Yönetim Paneline Giriş Yap →
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 0; font-size: 12px; color: #64748b; line-height: 1.5; text-align: center;">
                Herhangi bir sorunuz olursa <a href="mailto:info@odivon.com" style="color: #818cf8; text-decoration: underline;">info@odivon.com</a> üzerinden bize 7/24 ulaşabilirsiniz.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #090d16; padding: 24px 32px; border-top: 1px solid #1e293b; text-align: center;">
              <p style="margin: 0 0 6px; font-size: 11px; font-weight: 700; color: #94a3b8;">
                © ${new Date().getFullYear()} OdivonGYM · Tüm Hakları Saklıdır.
              </p>
              <p style="margin: 0; font-size: 10px; color: #475569;">
                Bu e-posta OdivonGYM'e üye olduğunuz için otomatik olarak gönderilmiştir.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`.trim();

    try {
      const info = await this.sendMessage({
        from,
        to: input.to,
        subject,
        html,
      });
      this.logger.log(`Hoş geldin maili başarıyla gönderildi: ${input.to} (MessageId: ${info.messageId})`);
      return true;
    } catch (error: any) {
      this.logger.error(`Hoş geldin maili gönderim hatası (${input.to}): ${error?.message || error}`);
      return false;
    }
  }

  /**
   * Owner welcome mail for every module except gym (see `sendWelcomeGymOwner`). The panel button
   * needs `APP_URL_<MODULE>` (e.g. `APP_URL_VET`); without it the mail goes out with no button.
   */
  sendModuleWelcome(input: SendModuleWelcomeInput): Promise<boolean> {
    return runInBackground(this.deliverModuleWelcome(input));
  }

  private async deliverModuleWelcome(input: SendModuleWelcomeInput): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(
          `Hoş geldin maili gönderilemedi (${input.to}): e-posta sağlayıcısı yapılandırılmamış.`,
        );
        return false;
      }
    }

    try {
      const { brand, subject, html } = buildModuleWelcomeEmail({
        ...input,
        loginUrl: moduleLoginUrl(input.module),
      });
      const info = await this.sendMessage({
        from: { name: brand, address: fromAddress() },
        to: input.to,
        subject,
        html,
      });
      this.logger.log(
        `Hoş geldin maili başarıyla gönderildi [${input.module}]: ${input.to} (MessageId: ${info.messageId})`,
      );
      return true;
    } catch (error: any) {
      this.logger.error(
        `Hoş geldin maili gönderim hatası [${input.module}] (${input.to}): ${error?.message || error}`,
      );
      return false;
    }
  }

  /**
   * Staff invitation with a set-password link. Awaited by the caller so the panel can tell the salon
   * whether the mail went out; resolves false (never throws) when no provider is configured or sending fails.
   */
  async sendStaffInvite(input: SendStaffInviteInput): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(`Personel davet maili gönderilemedi (${input.to}): e-posta sağlayıcısı yapılandırılmamış.`);
        return false;
      }
    }
    try {
      const { brand, subject, html } = buildStaffInviteEmail({ ...input, loginUrl: moduleLoginUrl(input.module) });
      const info = await this.sendMessage({ from: { name: brand, address: fromAddress() }, to: input.to, subject, html });
      this.logger.log(`Personel davet maili gönderildi [${input.module}]: ${input.to} (MessageId: ${info.messageId})`);
      return true;
    } catch (error: any) {
      this.logger.error(`Personel davet maili gönderim hatası [${input.module}] (${input.to}): ${error?.message || error}`);
      return false;
    }
  }

  /**
   * OdivonDiet client portal invitation with a set-password link. Awaited by the caller so the panel
   * can say whether the mail went out; resolves false (never throws) when sending is not possible.
   */
  async sendDietPortalInvite(input: SendDietPortalInviteInput): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(`Danışan portal daveti gönderilemedi (${input.to}): e-posta sağlayıcısı yapılandırılmamış.`);
        return false;
      }
    }
    try {
      const { brand, subject, html } = buildDietPortalInviteEmail({ ...input, loginUrl: dietPortalLoginUrl() });
      const info = await this.sendMessage({ from: { name: brand, address: fromAddress() }, to: input.to, subject, html });
      this.logger.log(`Danışan portal daveti gönderildi: ${input.to} (MessageId: ${info.messageId})`);
      return true;
    } catch (error: any) {
      this.logger.error(`Danışan portal daveti gönderim hatası (${input.to}): ${error?.message || error}`);
      return false;
    }
  }

  /** Partner programme e-mails (application, approval, password); resolves false when not sent, never throws. */
  sendPartnerMail(to: string, input: PartnerMailInput): Promise<boolean> {
    return runInBackground(this.deliverPartnerMail(to, input));
  }

  /** Password e-mail of a product, in the look of odivon.com and under the product's name; never throws. */
  sendPasswordMail(brand: string, to: string, input: PartnerMailInput): Promise<boolean> {
    return runInBackground(this.deliverPasswordMail(brand, to, input));
  }

  private async deliverPasswordMail(brand: string, to: string, input: PartnerMailInput): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(`Şifre e-postası gönderilemedi (${to}): e-posta sağlayıcısı yapılandırılmamış.`);
        return false;
      }
    }
    try {
      const { subject, html } = buildPartnerEmail(input);
      await this.sendMessage({ from: { name: brand, address: fromAddress() }, to, subject, html });
      return true;
    } catch (error: any) {
      this.logger.error(`Şifre e-postası gönderim hatası (${to}): ${error?.message || error}`);
      return false;
    }
  }

  private async deliverPartnerMail(to: string, input: PartnerMailInput): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(`Satış ortağı e-postası gönderilemedi (${to}): e-posta sağlayıcısı yapılandırılmamış.`);
        return false;
      }
    }
    try {
      const { brand, subject, html } = buildPartnerEmail(input);
      await this.sendMessage({ from: { name: brand, address: fromAddress() }, to, subject, html });
      return true;
    } catch (error: any) {
      this.logger.error(`Satış ortağı e-postası gönderim hatası (${to}): ${error?.message || error}`);
      return false;
    }
  }

  /** OdivonVet mobile app invitation for a pet owner. Awaited; resolves false when it cannot be sent. */
  async sendVetPortalInvite(input: VetPortalInviteInput): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(`Müşteri mobil daveti gönderilemedi (${input.to}): e-posta sağlayıcısı yapılandırılmamış.`);
        return false;
      }
    }
    try {
      const { brand, subject, html } = buildVetPortalInviteEmail(input);
      await this.sendMessage({ from: { name: brand, address: fromAddress() }, to: input.to, subject, html });
      return true;
    } catch (error) {
      this.logger.error(`Müşteri mobil daveti gönderim hatası (${input.to}): ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  /** Booking / order notices of the OdivonDiet clinic website; never throws. */
  sendDietNotice(to: string, input: DietNoticeInput): Promise<boolean> {
    return runInBackground(this.deliverDietNotice(to, input));
  }

  private async deliverDietNotice(to: string, input: DietNoticeInput): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(`Diet bildirimi gönderilemedi (${to}): e-posta sağlayıcısı yapılandırılmamış.`);
        return false;
      }
    }
    try {
      const { brand, subject, html } = buildDietNoticeEmail(input);
      await this.sendMessage({ from: { name: brand, address: fromAddress() }, to, subject, html });
      return true;
    } catch (error: any) {
      this.logger.error(`Diet bildirimi gönderim hatası (${to}): ${error?.message || error}`);
      return false;
    }
  }

  /** A provider (SMTP or Hostinger Mail API) is configured. */
  isConfigured(): boolean {
    return Boolean(process.env.SMTP_PASS) || this.hostingerApiConfigured();
  }

  /**
   * Plain transactional mail sent in a salon's name (appointment messages to its customers).
   * Awaited; resolves false (never throws) when no provider is configured or sending fails.
   */
  async sendTenantEmail(input: { to: string; fromName: string; subject: string; html: string }): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) return false;
    }
    try {
      await this.sendMessage({
        from: { name: input.fromName.replace(/["<>]/g, '').slice(0, 60) || 'Odivon', address: fromAddress() },
        to: input.to,
        subject: input.subject,
        html: input.html,
      });
      return true;
    } catch (error) {
      this.logger.error(`Salon e-postası gönderilemedi (${input.to})`, error as Error);
      return false;
    }
  }

  sendVerificationEmail(input: SendVerificationEmailInput): Promise<boolean> {
    return runInBackground(this.deliverVerificationEmail(input));
  }

  private async deliverVerificationEmail(input: SendVerificationEmailInput): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(
          `Doğrulama maili gönderilemedi (${input.to}): e-posta sağlayıcısı yapılandırılmamış.`,
        );
        return false;
      }
    }

    const brand = input.module === 'gym' ? 'OdivonGYM' : MODULE_VERIFICATION_NAMES[input.module];
    const tenantLabel =
      input.module === 'gym'
        ? 'Salon Adı'
        : input.module === 'vet'
          ? 'Klinik Adı'
          : input.module === 'farm'
            ? 'Çiftlik Adı'
            : input.module === 'drivingschool'
              ? 'Kurs Adı'
              : 'İşletme Adı';
    const accountDescription =
      input.module === 'gym'
        ? 'spor salonunuz'
        : input.module === 'vet'
          ? 'kliniğiniz'
          : input.module === 'farm'
            ? 'çiftliğiniz'
            : input.module === 'drivingschool'
              ? 'sürücü kursunuz'
              : 'işletmeniz';
    const from = { name: brand, address: fromAddress() };
    const rawTenantName = input.tenantName.replace(/[\r\n]+/g, ' ').trim();
    const recipientName = escapeHtml(input.displayName?.trim() || 'İşletme Yöneticisi');
    const tenantName = escapeHtml(rawTenantName);
    const recipientEmail = escapeHtml(input.to);
    const safeLink = escapeHtml(input.verificationLink);
    const subject = `${brand} Hesabınızı Doğrulayın ✉️ (${rawTenantName})`;

    const html = `
<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${brand} E-posta Doğrulama</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f8fafc;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #0b1120; padding: 40px 16px;">
    <tr>
      <td align="center">
        <!-- Container -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 600px; background-color: #0f172a; border: 1px solid #1e293b; border-radius: 24px; overflow: hidden; box-shadow: 0 20px 50px rgba(0,0,0,0.5);">
          
          <!-- Header Banner -->
          <tr>
            <td style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 50%, #db2777 100%); padding: 36px 32px; text-align: left;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td>
                    <div style="display: inline-block; background-color: rgba(255,255,255,0.2); padding: 6px 14px; border-radius: 20px; font-size: 11px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; color: #ffffff; margin-bottom: 12px;">
                      HESAP DOĞRULAMA & GÜVENLİK ✉️
                    </div>
                    <h1 style="margin: 0; font-size: 26px; font-weight: 900; color: #ffffff; letter-spacing: -0.5px; line-height: 1.2;">
                      E-Posta Adresinizi Doğrulayın
                    </h1>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Body -->
          <tr>
            <td style="padding: 36px 32px;">
              <p style="margin: 0 0 16px; font-size: 16px; font-weight: 700; color: #f8fafc;">
                Sayın ${recipientName},
              </p>
              <p style="margin: 0 0 24px; font-size: 14px; color: #94a3b8; line-height: 1.6;">
                <strong style="color: #818cf8;">${tenantName}</strong> ${accountDescription} için ${brand} hesabınız başarıyla oluşturuldu. Hesabınızı güvenle aktifleştirmek ve yönetim paneline giriş yapabilmek için lütfen aşağıdaki butona tıklayarak e-posta adresinizi doğrulayın.
              </p>

              <!-- Highlights Card -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #1e293b; border: 1px solid #334155; border-radius: 16px; margin-bottom: 28px; padding: 20px;">
                <tr>
                  <td>
                    <div style="font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; color: #818cf8; margin-bottom: 12px;">
                      HESAP BİLGİLERİ
                    </div>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size: 13px; color: #cbd5e1;">
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">${tenantLabel}:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #ffffff; text-align: right;">${tenantName}</td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Yönetici E-posta:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #ffffff; text-align: right;">${recipientEmail}</td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Bağlantı Geçerliliği:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #10b981; text-align: right;">24 Saat</td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <!-- CTA Button -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-bottom: 28px;">
                <tr>
                  <td align="center">
                    <a href="${safeLink}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%); color: #ffffff; font-size: 14px; font-weight: 800; text-decoration: none; padding: 16px 40px; border-radius: 12px; box-shadow: 0 10px 25px rgba(99,102,241,0.4); text-transform: uppercase; letter-spacing: 0.5px;">
                      E-Posta Adresimi Doğrula →
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 0 0 12px; font-size: 12px; color: #64748b; line-height: 1.5;">
                Buton çalışmıyorsa aşağıdaki bağlantıyı kopyalayıp tarayıcınızın adres çubuğuna yapıştırabilirsiniz:
              </p>
              <p style="margin: 0 0 24px; font-size: 11px; word-break: break-all; color: #818cf8; background-color: #0b1120; padding: 10px 14px; border-radius: 8px; border: 1px solid #1e293b;">
                <a href="${safeLink}" style="color: #818cf8; text-decoration: underline;">${safeLink}</a>
              </p>

              <p style="margin: 0; font-size: 12px; color: #64748b; line-height: 1.5; text-align: center;">
                Herhangi bir sorunuz olursa <a href="mailto:info@odivon.com" style="color: #818cf8; text-decoration: underline;">info@odivon.com</a> üzerinden bize 7/24 ulaşabilirsiniz.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #090d16; padding: 24px 32px; border-top: 1px solid #1e293b; text-align: center;">
              <p style="margin: 0 0 6px; font-size: 11px; font-weight: 700; color: #94a3b8;">
                © ${new Date().getFullYear()} ${brand} · Tüm Hakları Saklıdır.
              </p>
              <p style="margin: 0; font-size: 10px; color: #475569;">
                Bu e-posta ${brand} hesabınızı doğrulamak amacıyla gönderilmiştir. Eğer bu hesabı siz açmadıysanız dikkate almayınız.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`.trim();

    try {
      const info = await this.sendMessage({
        from,
        to: input.to,
        subject,
        html,
      });
      this.logger.log(`Doğrulama maili başarıyla gönderildi: ${input.to} (MessageId: ${info.messageId})`);
      return true;
    } catch (error: any) {
      this.logger.error(`Doğrulama maili gönderim hatası (${input.to}): ${error?.message || error}`);
      return false;
    }
  }

  sendMemberWelcomeEmail(input: SendMemberWelcomeInput): Promise<boolean> {
    return runInBackground(this.deliverMemberWelcomeEmail(input));
  }

  private async deliverMemberWelcomeEmail(input: SendMemberWelcomeInput): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(
          `Üye hoş geldin maili gönderilemedi (${input.to}): e-posta sağlayıcısı yapılandırılmamış.`,
        );
        return false;
      }
    }

    const from = process.env.SMTP_FROM || '"OdivonGYM" <info@odivon.com>';
    const appUrl = input.template?.mobileAppUrl?.trim() || process.env.APP_URL || 'https://gym.odivon.com';
    const loginUrl = `${appUrl}/auth/login`;
    const recipientName = input.displayName.trim() || 'Değerli Üyemiz';
    const tenantName = input.tenantName.trim();
    const password = input.password || '******';
    const memberNumber = input.memberNumber || '';

    const template = input.template;
    const includeCredentials = template?.includeCredentials !== false;
    const includeQrCodeInfo = template?.includeQrCodeInfo !== false;

    // Helper for placeholder replacement
    const replaceVars = (text: string): string => {
      if (!text) return '';
      return text
        .replace(/\{\{\s*memberName\s*\}\}/gi, recipientName)
        .replace(/\{\{\s*tenantName\s*\}\}/gi, tenantName)
        .replace(/\{\{\s*email\s*\}\}/gi, input.to)
        .replace(/\{\{\s*password\s*\}\}/gi, password)
        .replace(/\{\{\s*memberNumber\s*\}\}/gi, memberNumber || '-')
        .replace(/\{\{\s*appUrl\s*\}\}/gi, appUrl)
        .replace(/\{\{\s*loginUrl\s*\}\}/gi, loginUrl);
    };

    const subjectRaw = template?.subject?.trim() || '{{tenantName}} Ailesine Hoş Geldiniz! 🏋️‍♂️';
    const subject = replaceVars(subjectRaw);

    const headingRaw = template?.heading?.trim() || 'Aramıza Hoş Geldiniz! 🏋️‍♂️';
    const heading = replaceVars(headingRaw);

    const customMessageRaw =
      template?.customMessage?.trim() ||
      'Salonumuza kaydınız başarıyla tamamlanmıştır. Sağlıklı, dinamik ve hedeflerinize ulaştığınız bir antrenman dönemi dileriz!';
    const customMessage = replaceVars(customMessageRaw);

    const credentialsHtml = includeCredentials
      ? `
              <!-- Credentials Card -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #1e293b; border: 1px solid #334155; border-radius: 16px; margin-bottom: 24px; padding: 20px;">
                <tr>
                  <td>
                    <div style="font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; color: #818cf8; margin-bottom: 12px;">
                      GİRİŞ & HESAP BİLGİLERİNİZ 🔐
                    </div>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size: 13px; color: #cbd5e1;">
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Spor Salonu:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #ffffff; text-align: right;">${tenantName}</td>
                      </tr>
                      ${
                        memberNumber
                          ? `<tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Üye Numarası:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #ffffff; text-align: right;">${memberNumber}</td>
                      </tr>`
                          : ''
                      }
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Giriş E-Postası:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #ffffff; text-align: right;">${input.to}</td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Giriş Parolası:</td>
                        <td style="padding: 6px 0; text-align: right;">
                          <span style="display: inline-block; font-family: monospace, Courier, sans-serif; background-color: #312e81; color: #c7d2fe; padding: 4px 10px; border-radius: 6px; font-weight: 800; font-size: 13px; letter-spacing: 0.5px;">
                            ${password}
                          </span>
                        </td>
                      </tr>
                    </table>
                    <div style="margin-top: 12px; padding-top: 10px; border-top: 1px solid #334155; font-size: 11px; color: #94a3b8;">
                      * Güvenliğiniz için ilk girişinizden sonra şifrenizi profil ayarlarından güncelleyebilirsiniz.
                    </div>
                  </td>
                </tr>
              </table>`
      : '';

    const qrPassHtml = includeQrCodeInfo
      ? `
              <!-- QR Code & Turnstile Info Card -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #0f172a; border: 1px solid #4338ca; border-radius: 16px; margin-bottom: 24px; padding: 20px;">
                <tr>
                  <td>
                    <div style="display: inline-block; background-color: rgba(99,102,241,0.2); padding: 4px 10px; border-radius: 12px; font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; color: #a5b4fc; margin-bottom: 10px;">
                      TEMASSIZ QR KOD İLE TURNİKE GEÇİŞİ 📲
                    </div>
                    <p style="margin: 0 0 12px; font-size: 13px; color: #cbd5e1; line-height: 1.6;">
                      Spor salonumuza giriş yaparken kart taşımanıza gerek yok! Telefonunuzdan OdivonGYM mobil uygulamasına giriş yaparak profilinizdeki <strong>dinamik QR kodu</strong> turnike okuyucusuna gösterip anında geçiş yapabilirsiniz.
                    </p>
                    <ul style="margin: 0; padding-left: 18px; font-size: 12px; color: #94a3b8; line-height: 1.7;">
                      <li><strong style="color: #cbd5e1;">Turnike Girişi:</strong> Telefonunuzdaki dinamik QR kod ile turnikelerden temassız geçiş.</li>
                      <li><strong style="color: #cbd5e1;">Antrenman & Program:</strong> Antrenörünüzün tanımladığı programı ve egzersizleri takip edin.</li>
                      <li><strong style="color: #cbd5e1;">Grup Dersleri:</strong> Ders takvimini görüntüleyin ve saniyeler içinde yerinizi ayırtın.</li>
                    </ul>
                  </td>
                </tr>
              </table>`
      : '';

    const html = `
<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${subject}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f8fafc;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #0b1120; padding: 40px 16px;">
    <tr>
      <td align="center">
        <!-- Container -->
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 600px; background-color: #0f172a; border: 1px solid #1e293b; border-radius: 24px; overflow: hidden; box-shadow: 0 20px 50px rgba(0,0,0,0.5);">
          
          <!-- Header Banner -->
          <tr>
            <td style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 50%, #db2777 100%); padding: 36px 32px; text-align: left;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td>
                    <div style="display: inline-block; background-color: rgba(255,255,255,0.2); padding: 6px 14px; border-radius: 20px; font-size: 11px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; color: #ffffff; margin-bottom: 12px;">
                      ${tenantName.toUpperCase()}
                    </div>
                    <h1 style="margin: 0; font-size: 26px; font-weight: 900; color: #ffffff; letter-spacing: -0.5px; line-height: 1.2;">
                      ${heading}
                    </h1>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Body -->
          <tr>
            <td style="padding: 36px 32px;">
              <p style="margin: 0 0 16px; font-size: 16px; font-weight: 700; color: #f8fafc;">
                Sayın ${recipientName},
              </p>
              <p style="margin: 0 0 24px; font-size: 14px; color: #94a3b8; line-height: 1.6;">
                ${customMessage}
              </p>

              ${credentialsHtml}
              ${qrPassHtml}

              <!-- CTA Button -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-bottom: 24px;">
                <tr>
                  <td align="center">
                    <a href="${loginUrl}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%); color: #ffffff; font-size: 14px; font-weight: 800; text-decoration: none; padding: 16px 36px; border-radius: 12px; box-shadow: 0 10px 25px rgba(99,102,241,0.4); text-transform: uppercase; letter-spacing: 0.5px;">
                      Mobil Uygulamaya / Portala Giriş Yap →
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 0; font-size: 12px; color: #64748b; line-height: 1.5; text-align: center;">
                Herhangi bir sorunuz olduğunda ${tenantName} resepsiyonuna veya <a href="mailto:info@odivon.com" style="color: #818cf8; text-decoration: underline;">info@odivon.com</a> adresine danışabilirsiniz.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color: #090d16; padding: 24px 32px; border-top: 1px solid #1e293b; text-align: center;">
              <p style="margin: 0 0 6px; font-size: 11px; font-weight: 700; color: #94a3b8;">
                © ${new Date().getFullYear()} ${tenantName} · OdivonGYM Altyapısı ile Güçlendirilmiştir.
              </p>
              <p style="margin: 0; font-size: 10px; color: #475569;">
                Bu e-posta ${tenantName} spor salonuna üye kaydınız yapıldığı için bilgilendirme amaçlı gönderilmiştir.
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`.trim();

    try {
      const info = await this.sendMessage({
        from,
        to: input.to,
        subject,
        html,
      });
      this.logger.log(`Üye hoş geldin maili gönderildi: ${input.to} (MessageId: ${info.messageId})`);
      return true;
    } catch (error: any) {
      this.logger.error(`Üye hoş geldin maili gönderim hatası (${input.to}): ${error?.message || error}`);
      return false;
    }
  }


  sendGymStaffWelcomeEmail(input: {
    to: string;
    displayName: string;
    tenantName: string;
    roleTitle?: string;
    password?: string;
    resetLink?: string | null;
    loginUrl?: string;
  }): Promise<boolean> {
    return runInBackground(this.deliverGymStaffWelcomeEmail(input));
  }

  private async deliverGymStaffWelcomeEmail(input: {
    to: string;
    displayName: string;
    tenantName: string;
    roleTitle?: string;
    password?: string;
    resetLink?: string | null;
    loginUrl?: string;
  }): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(`Personel hos geldin maili gonderilemedi (${input.to}): e-posta saglayicisi yapilandirilmamis.`);
        return false;
      }
    }

    const from = process.env.SMTP_FROM || '"OdivonGYM" <info@odivon.com>';
    const appUrl = process.env.APP_URL_GYM || process.env.APP_URL || 'https://gym.odivon.com';
    const loginUrl = input.loginUrl || `${appUrl}/auth/login`;
    const actionUrl = input.resetLink || loginUrl;
    const recipientName = input.displayName.trim() || 'Degerli Calisanimiz';
    const tenantName = input.tenantName.trim();
    const roleTitle = input.roleTitle?.trim() || 'Kulup Personeli';
    const password = input.password?.trim() || '';

    const subject = `${tenantName} Ekibine Hos Geldiniz! 🚀 Giris Bilgileriniz`;

    const credentialsHtml = password
      ? `
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #1e293b; border: 1px solid #334155; border-radius: 16px; margin-bottom: 24px; padding: 20px;">
                <tr>
                  <td>
                    <div style="font-size: 12px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; color: #818cf8; margin-bottom: 12px;">
                      SISTEME GIRIS BILGILERINIZ 🔑
                    </div>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size: 13px; color: #cbd5e1;">
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Kurum / Salon:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #ffffff; text-align: right;">${tenantName}</td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Gorev / Rol:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #ffffff; text-align: right;">${roleTitle}</td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Giris E-Postasi:</td>
                        <td style="padding: 6px 0; font-weight: 700; color: #ffffff; text-align: right;">${input.to}</td>
                      </tr>
                      <tr>
                        <td style="padding: 6px 0; color: #94a3b8;">Gecici Sifreniz:</td>
                        <td style="padding: 6px 0; text-align: right;">
                          <span style="display: inline-block; font-family: monospace, Courier, sans-serif; background-color: #312e81; color: #c7d2fe; padding: 4px 10px; border-radius: 6px; font-weight: 800; font-size: 13px; letter-spacing: 0.5px;">
                            ${password}
                          </span>
                        </td>
                      </tr>
                    </table>
                    <div style="margin-top: 12px; padding-top: 10px; border-top: 1px solid #334155; font-size: 11px; color: #94a3b8;">
                      * Bu gecici sifre ile sisteme dogrudan giris yapabilir veya asagidaki buton ile kendi kalici sifrenizi belirleyebilirsiniz.
                    </div>
                  </td>
                </tr>
              </table>`
      : '';

    const html = `
<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${tenantName} Personel Giris Bilgileri</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f8fafc;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #0b1120; padding: 40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 600px; background-color: #0f172a; border: 1px solid #1e293b; border-radius: 24px; overflow: hidden; box-shadow: 0 20px 50px rgba(0,0,0,0.5);">
          <tr>
            <td style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 50%, #db2777 100%); padding: 36px 32px; text-align: left;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td>
                    <div style="display: inline-block; background-color: rgba(255,255,255,0.2); padding: 6px 14px; border-radius: 20px; font-size: 11px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; color: #ffffff; margin-bottom: 12px;">
                      PERSONEL YETKILENDIRME 🔑
                    </div>
                    <h1 style="margin: 0; font-size: 26px; font-weight: 900; color: #ffffff; letter-spacing: -0.5px; line-height: 1.2;">
                      OdivonGYM Ekibine Hos Geldiniz!
                    </h1>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding: 36px 32px;">
              <p style="margin: 0 0 16px; font-size: 16px; font-weight: 700; color: #f8fafc;">
                Sayin ${recipientName},
              </p>
              <p style="margin: 0 0 24px; font-size: 14px; color: #94a3b8; line-height: 1.6;">
                <strong>${tenantName}</strong> bunyesinde <strong>${roleTitle}</strong> goreviyle kaydiniz gerceklestirilmistir. OdivonGYM yonetim portalina ve operasyon modullerine erisim saglamak icin kullanacaginiz hesap bilgileriniz asagidadir:
              </p>

              ${credentialsHtml}

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-bottom: 24px;">
                <tr>
                  <td align="center">
                    <a href="${actionUrl}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%); color: #ffffff; font-size: 14px; font-weight: 800; text-decoration: none; padding: 16px 36px; border-radius: 12px; box-shadow: 0 10px 25px rgba(99,102,241,0.4); text-transform: uppercase; letter-spacing: 0.5px;">
                      ${input.resetLink ? 'Sifrenizi Belirleyin & Giris Yapin ➜' : 'Yonetim Paneline Giris Yap ➜'}
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 0; font-size: 12px; color: #64748b; line-height: 1.5; text-align: center;">
                Giris yapmakta sorun yasarsaniz yoneticinize veya <a href="mailto:info@odivon.com" style="color: #818cf8; text-decoration: underline;">info@odivon.com</a> adresine danisabilirsiniz.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color: #090d16; padding: 24px 32px; border-top: 1px solid #1e293b; text-align: center;">
              <p style="margin: 0 0 6px; font-size: 11px; font-weight: 700; color: #94a3b8;">
                © ${new Date().getFullYear()} ${tenantName} • OdivonGYM
              </p>
              <p style="margin: 0; font-size: 10px; color: #475569;">
                Bu e-posta personel yetkilendirme islemi nedeniyle gonderilmistir.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`.trim();

    try {
      const info = await this.sendMessage({
        from,
        to: input.to,
        subject,
        html,
      });
      this.logger.log(`Personel hos geldin maili gonderildi: ${input.to} (MessageId: ${info.messageId})`);
      return true;
    } catch (error: any) {
      this.logger.error(`Personel hos geldin maili gonderim hatasi (${input.to}): ${error?.message || error}`);
      return false;
    }
  }

  /** Short-lived code used by the public Rent A Car booking portal. */
  async sendRentacarOtp(to: string, code: string, tenantName: string): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) return false;
    }
    try {
      await this.sendMessage({
        from: { name: 'Odivon Rent A Car', address: fromAddress() },
        to,
        subject: `${tenantName} rezervasyon doğrulama kodunuz`,
        html: `<div style="background:#0b1120;color:#f8fafc;padding:32px;font-family:Arial,sans-serif"><div style="max-width:480px;margin:auto;background:#0f172a;border:1px solid #334155;border-radius:24px;padding:32px;text-align:center"><div style="font-size:12px;color:#a5b4fc;font-weight:800;letter-spacing:.08em">ODIVON RENT A CAR</div><h1 style="font-size:22px">Rezervasyon doğrulama kodu</h1><div style="font-size:36px;letter-spacing:.25em;font-weight:900;color:#c4b5fd;margin:24px 0">${code}</div><p style="color:#94a3b8;font-size:13px">Kod 10 dakika geçerlidir. Bu kodu kimseyle paylaşmayın.</p></div></div>`,
      });
      return true;
    } catch (error) {
      this.logger.error(`Rent A Car OTP e-postası gönderilemedi (${to})`, error as Error);
      return false;
    }
  }

  /** Short-lived code used by the public Odivon APM booking flow. */
  async sendApmBookingOtp(to: string, code: string, tenantName: string): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) return false;
    }
    try {
      await this.sendMessage({
        from: { name: 'Odivon APM', address: fromAddress() },
        to,
        subject: `${tenantName} randevu doğrulama kodunuz`,
        html: `<div style="background:#0b1120;color:#f8fafc;padding:32px;font-family:Arial,sans-serif"><div style="max-width:480px;margin:auto;background:#0f172a;border:1px solid #334155;border-radius:24px;padding:32px;text-align:center"><div style="font-size:12px;color:#a5b4fc;font-weight:800;letter-spacing:.08em">ODIVON APM</div><h1 style="font-size:22px">Randevu doğrulama kodu</h1><div style="font-size:36px;letter-spacing:.25em;font-weight:900;color:#c4b5fd;margin:24px 0">${code}</div><p style="color:#94a3b8;font-size:13px">Kod 10 dakika geçerlidir. Bu kodu kimseyle paylaşmayın.</p></div></div>`,
      });
      return true;
    } catch (error) {
      this.logger.error(`APM OTP e-postası gönderilemedi (${to})`, error as Error);
      return false;
    }
  }

  async sendApmAppointmentStatus(input: {
    to: string;
    tenantName: string;
    branchName: string;
    serviceName: string;
    startAt: string;
    status: string;
    manageUrl: string;
  }): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) return false;
    }
    const labels: Record<string, string> = {
      Pending: 'Onay bekliyor', Confirmed: 'Onaylandı', InProgress: 'Başladı', Completed: 'Tamamlandı', Cancelled: 'İptal edildi',
    };
    try {
      await this.sendMessage({
        from: { name: 'Odivon APM', address: fromAddress() },
        to: input.to,
        subject: `${input.tenantName} randevunuz: ${labels[input.status] ?? input.status}`,
        html: `<div style="font-family:Arial,sans-serif;background:#f8fafc;padding:28px"><div style="max-width:520px;margin:auto;background:white;border:1px solid #e2e8f0;border-radius:20px;padding:28px"><h1 style="font-size:20px;color:#0f172a">Randevu durumu: ${labels[input.status] ?? input.status}</h1><p style="color:#475569"><strong>${input.serviceName}</strong><br>${input.branchName}<br>${new Date(input.startAt).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul' })}</p><a href="${input.manageUrl}" style="display:inline-block;background:#4f46e5;color:white;text-decoration:none;padding:12px 18px;border-radius:12px;font-weight:700">Randevuyu görüntüle</a></div></div>`,
      });
      return true;
    } catch (error) {
      this.logger.error(`APM durum e-postası gönderilemedi (${input.to})`, error as Error);
      return false;
    }
  }

  sendDailyCloseEmail(input: SendDailyCloseEmailInput): Promise<boolean> {
    return runInBackground(this.deliverDailyCloseEmail(input));
  }

  private async deliverDailyCloseEmail(input: SendDailyCloseEmailInput): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(`Gün sonu bildirim maili gönderilemedi (${input.to}): e-posta sağlayıcısı yapılandırılmamış.`);
        return false;
      }
    }

    const appUrl = process.env.APP_URL_GYM || process.env.APP_URL || 'https://gym.odivon.com';
    const reportUrl = `${appUrl.replace(/\/+$/, '')}/admin/accounting?tab=daily-close`;
    const recipientName = input.recipientName?.trim() || 'Salon Sahibi / Yöneticisi';
    const gymName = input.gymName?.trim() || 'OdivonGYM';
    const cashDiff = Number(input.cashDifference || 0);

    let diffBadgeColor = '#10b981';
    let diffBadgeBg = '#ecfdf5';
    let diffBadgeBorder = '#a7f3d0';
    let diffBadgeText = '0,00 ₺ (Kasa Tam - Mutabık)';

    if (cashDiff < 0) {
      diffBadgeColor = '#ef4444';
      diffBadgeBg = '#fef2f2';
      diffBadgeBorder = '#fecaca';
      diffBadgeText = `${cashDiff.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺ (Kasa Eksiği)`;
    } else if (cashDiff > 0) {
      diffBadgeColor = '#3b82f6';
      diffBadgeBg = '#eff6ff';
      diffBadgeBorder = '#bfdbfe';
      diffBadgeText = `+${cashDiff.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺ (Kasa Fazlası)`;
    }

    const fmtMoney = (val: number | undefined | null) => (Number(val || 0)).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₺';

    const subject = `[Z Raporu] ${input.date} Gün Sonu Kasa Raporu (${input.closingNumber})`;

    const html = `
<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Gün Sonu Kasa Kapanış Raporu</title>
</head>
<body style="margin: 0; padding: 0; background-color: #0b1120; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f8fafc;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #0b1120; padding: 40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 620px; background-color: #0f172a; border: 1px solid #1e293b; border-radius: 24px; overflow: hidden; box-shadow: 0 20px 50px rgba(0,0,0,0.5);">
          <!-- Header Banner -->
          <tr>
            <td style="background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 50%, #db2777 100%); padding: 32px 28px; text-align: left;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
                <tr>
                  <td>
                    <div style="display: inline-block; background-color: rgba(255,255,255,0.2); padding: 5px 12px; border-radius: 16px; font-size: 11px; font-weight: 800; letter-spacing: 1px; text-transform: uppercase; color: #ffffff; margin-bottom: 10px;">
                      ODIVONGYM GÜN SONU BİLDİRİMİ
                    </div>
                    <h1 style="margin: 0; font-size: 24px; font-weight: 900; color: #ffffff; letter-spacing: -0.5px; line-height: 1.2;">
                      Gün Sonu Kapanışı (Z Raporu) 📊
                    </h1>
                    <div style="margin-top: 6px; font-size: 13px; color: #e0e7ff; font-weight: 600;">
                      Rapor No: ${input.closingNumber} | Tarih: ${input.date}
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Content -->
          <tr>
            <td style="padding: 32px 28px;">
              <p style="margin: 0 0 14px; font-size: 15px; font-weight: 700; color: #f8fafc;">
                Sayın ${recipientName},
              </p>
              <p style="margin: 0 0 24px; font-size: 14px; color: #94a3b8; line-height: 1.6;">
                <strong style="color: #818cf8;">${gymName}</strong> salonunuzda <strong style="color: #ffffff;">${input.date}</strong> tarihli kasa sayımı ve gün sonu kapanışı <strong>${input.closedByStaffName}</strong> tarafından tamamlanmıştır.
              </p>

              <!-- Kasa Mutabakat Özeti Tablosu -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #1e293b; border: 1px solid #334155; border-radius: 16px; margin-bottom: 24px; padding: 20px;">
                <tr>
                  <td>
                    <div style="font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.5px; color: #818cf8; margin-bottom: 14px;">
                      KASA VE POS SAYIM ÖZETİ
                    </div>
                    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size: 13px; color: #cbd5e1;">
                      <tr>
                        <td style="padding: 7px 0; color: #94a3b8;">Fiziki Sayılan Nakit Kasa:</td>
                        <td style="padding: 7px 0; font-weight: 800; color: #ffffff; text-align: right; font-size: 14px;">${fmtMoney(input.actualCashCounted)}</td>
                      </tr>
                      <tr>
                        <td style="padding: 7px 0; color: #94a3b8;">Sistemde Beklenen Nakit Kasa:</td>
                        <td style="padding: 7px 0; font-weight: 700; color: #94a3b8; text-align: right;">${fmtMoney(input.expectedCash)}</td>
                      </tr>
                      <tr style="border-top: 1px dashed #334155;">
                        <td style="padding: 10px 0; font-weight: 700; color: #ffffff;">Kasa Farkı / Mutabakat:</td>
                        <td style="padding: 10px 0; text-align: right;">
                          <span style="display: inline-block; background-color: ${diffBadgeBg}; color: ${diffBadgeColor}; border: 1px solid ${diffBadgeBorder}; padding: 4px 10px; border-radius: 8px; font-weight: 800; font-size: 12px;">
                            ${diffBadgeText}
                          </span>
                        </td>
                      </tr>
                      <tr style="border-top: 1px solid #334155;">
                        <td style="padding: 8px 0; color: #94a3b8;">Fiziki POS Toplamı:</td>
                        <td style="padding: 8px 0; font-weight: 800; color: #38bdf8; text-align: right; font-size: 14px;">${fmtMoney(input.actualPosCounted)}</td>
                      </tr>
                      ${input.retainedCashForNextDay !== undefined ? `
                      <tr>
                        <td style="padding: 7px 0; color: #94a3b8;">Ertesi Güne Devreden Nakit:</td>
                        <td style="padding: 7px 0; font-weight: 700; color: #cbd5e1; text-align: right;">${fmtMoney(input.retainedCashForNextDay)}</td>
                      </tr>` : ''}
                      ${input.bankDepositAmount !== undefined && input.bankDepositAmount > 0 ? `
                      <tr>
                        <td style="padding: 7px 0; color: #94a3b8;">Bankaya Yatırılacak Tutar:</td>
                        <td style="padding: 7px 0; font-weight: 700; color: #34d399; text-align: right;">${fmtMoney(input.bankDepositAmount)}</td>
                      </tr>` : ''}
                    </table>
                  </td>
                </tr>
              </table>

              ${input.notes ? `
              <div style="background-color: #0b1120; border-left: 3px solid #818cf8; padding: 12px 16px; border-radius: 0 10px 10px 0; margin-bottom: 24px; font-size: 13px; color: #94a3b8;">
                <strong style="color: #cbd5e1;">Kapanış Notu:</strong> ${input.notes}
              </div>` : ''}

              <!-- CTA Button -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-bottom: 20px;">
                <tr>
                  <td align="center">
                    <a href="${reportUrl}" target="_blank" style="display: inline-block; background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%); color: #ffffff; font-size: 14px; font-weight: 800; text-decoration: none; padding: 14px 32px; border-radius: 12px; box-shadow: 0 10px 25px rgba(99,102,241,0.4);">
                      Z Raporunu ve Kasa Detaylarını İncele →
                    </a>
                  </td>
                </tr>
              </table>

              <p style="margin: 20px 0 0; font-size: 11px; color: #64748b; text-align: center; line-height: 1.5;">
                Bu e-posta, ${gymName} bünyesinde gün sonu kasa işlemi tamamlandığında Patron yetkisine sahip yöneticilere bilgilendirme amaçlı otomatik olarak iletilir.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`;

    try {
      await this.sendMessage({
        from: { name: `${gymName} Kasa`, address: fromAddress() },
        to: input.to,
        subject,
        html,
      });
      this.logger.log(`Gün sonu bildirim maili gönderildi: ${input.to} (${input.closingNumber})`);
      return true;
    } catch (error) {
      this.logger.error(`Gün sonu bildirim maili gönderilemedi (${input.to})`, error as Error);
      return false;
    }
  }

  /**
   * Notifies the Odivon sales team about a new Driving School demo request and sends
   * an automatic confirmation email to the requester.
   */
  async sendDrivingSchoolDemoNotification(input: {
    schoolName: string;
    contactName: string;
    email: string;
    phone?: string;
    note?: string;
    lang?: string;
  }): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(`DrivingSchool demo bildirimi gönderilemedi (${input.email}): e-posta sağlayıcısı yok.`);
        return false;
      }
    }
    const salesTo = process.env.SALES_NOTIFICATION_EMAIL?.trim() || fromAddress();
    const school = escapeHtml(input.schoolName);
    const contact = escapeHtml(input.contactName);
    const email = escapeHtml(input.email);
    const phone = escapeHtml(input.phone || 'Belirtilmedi');
    const note = escapeHtml(input.note || 'Not bırakılmadı');

    const adminHtml = `
      <div style="font-family:Inter,Arial,sans-serif;max-width:600px;margin:0 auto;background:#0f172a;color:#e2e8f0;padding:28px;border-radius:16px;">
        <p style="margin:0;font-size:11px;font-weight:800;letter-spacing:1.4px;color:#818cf8;text-transform:uppercase;">ODIVON DRIVING SCHOOL · YENİ DEMO TALEBİ</p>
        <h2 style="margin:10px 0 18px;color:#ffffff;font-size:20px;">${school}</h2>
        <table style="width:100%;border-collapse:collapse;font-size:14px;">
          <tr><td style="padding:8px 0;color:#94a3b8;">Yetkili:</td><td style="padding:8px 0;font-weight:700;color:#fff;">${contact}</td></tr>
          <tr><td style="padding:8px 0;color:#94a3b8;">E-posta:</td><td style="padding:8px 0;font-weight:700;color:#a5b4fc;">${email}</td></tr>
          <tr><td style="padding:8px 0;color:#94a3b8;">Telefon:</td><td style="padding:8px 0;font-weight:700;color:#fff;">${phone}</td></tr>
          <tr><td style="padding:8px 0;color:#94a3b8;">Dil:</td><td style="padding:8px 0;color:#cbd5e1;">${escapeHtml(input.lang || 'tr')}</td></tr>
        </table>
        <div style="margin-top:16px;padding:14px;background:#1e293b;border-left:3px solid #6366f1;border-radius:8px;font-size:13px;color:#cbd5e1;">
          <strong>Not:</strong> ${note}
        </div>
      </div>
    `;

    const confirmHtml = `
      <div style="font-family:Inter,Arial,sans-serif;max-width:600px;margin:0 auto;background:#ffffff;color:#0f172a;padding:28px;border:1px solid #e2e8f0;border-radius:16px;">
        <p style="margin:0;font-size:11px;font-weight:800;letter-spacing:1.4px;color:#4f46e5;text-transform:uppercase;">ODIVON DRIVING SCHOOL</p>
        <h2 style="margin:10px 0 12px;font-size:20px;">Demo talebinizi aldık, ${contact}!</h2>
        <p style="font-size:14px;line-height:1.6;color:#475569;">
          <strong>${school}</strong> için oluşturduğunuz demo ve kurulum talebi ekibimize ulaştı. En geç 1 iş günü içinde sizinle iletişime geçeceğiz.
        </p>
        <p style="margin-top:16px;">
          <a href="https://driving.odivon.com/auth/login?mode=register" style="display:inline-block;background:#4f46e5;color:#ffffff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:700;font-size:14px;">
            14 Günlük Ücretsiz Denemeyi Hemen Başlat →
          </a>
        </p>
      </div>
    `;

    try {
      await this.sendMessage({
        from: { name: 'Odivon Driving School', address: fromAddress() },
        to: salesTo,
        subject: `[Demo Talebi] ${input.schoolName} — ${input.contactName}`,
        html: adminHtml,
      });
      await this.sendMessage({
        from: { name: 'Odivon Driving School', address: fromAddress() },
        to: input.email,
        subject: 'Odivon Driving School — Demo Talebiniz Alındı',
        html: confirmHtml,
      }).catch((err) => this.logger.warn(`Demo onay maili gönderilemedi (${input.email}): ${err}`));
      return true;
    } catch (error) {
      this.logger.error(`DrivingSchool demo bildirimi hatası (${input.email})`, error as Error);
      return false;
    }
  }

  /**
   * Sends an operational reminder email (lesson, overdue installment, exam, missing MEB document)
   * on behalf of a driving school tenant.
   */
  async sendDrivingSchoolReminderEmail(input: {
    to: string;
    recipientName: string;
    schoolName: string;
    subject: string;
    message: string;
    categoryLabel: string;
  }): Promise<boolean> {
    if (!this.transporter && !this.hostingerApiConfigured()) {
      await this.initTransporter();
      if (!this.transporter) {
        this.logger.warn(`Hatırlatma maili gönderilemedi (${input.to}): e-posta sağlayıcısı yapılandırılmamış.`);
        return false;
      }
    }
    const html = `
      <div style="font-family:Inter,Arial,sans-serif;max-width:580px;margin:0 auto;background:#ffffff;color:#0f172a;padding:28px;border:1px solid #e2e8f0;border-radius:16px;">
        <p style="margin:0;font-size:11px;font-weight:800;letter-spacing:1.2px;color:#4f46e5;text-transform:uppercase;">${escapeHtml(input.schoolName)} · ${escapeHtml(input.categoryLabel)}</p>
        <h2 style="margin:10px 0 14px;font-size:19px;">Sayın ${escapeHtml(input.recipientName)},</h2>
        <div style="padding:16px;background:#f8fafc;border-left:4px solid #4f46e5;border-radius:10px;font-size:14px;line-height:1.65;color:#334155;white-space:pre-line;">
          ${escapeHtml(input.message)}
        </div>
        <p style="margin:18px 0 0;font-size:11px;color:#94a3b8;">
          Bu bilgilendirme ${escapeHtml(input.schoolName)} adına Odivon Driving School üzerinden gönderilmiştir.
        </p>
      </div>
    `;
    try {
      await this.sendMessage({
        from: { name: input.schoolName || 'Odivon Driving School', address: fromAddress() },
        to: input.to,
        subject: input.subject,
        html,
      });
      return true;
    } catch (error) {
      this.logger.error(`DrivingSchool hatırlatma maili gönderilemedi (${input.to})`, error as Error);
      return false;
    }
  }
}

const MODULE_VERIFICATION_NAMES: Record<Exclude<ProductModule, 'gym'>, string> = {
  vet: 'Odivon Vet',
  farm: 'OdivonFARM',
  spa: 'OdivonSPA',
  hair: 'OdivonPro Hair',
  beauty: 'Odivon Beauty',
  apm: 'Odivon APM',
  rentacar: 'Odivon Rent A Car',
  drivingschool: 'Odivon Driving School',
  parking: 'OdivonPark',
  fgas: 'OdivonF-Gas',
  'machine-ce': 'OdivonMachineCE',
  'food-label': 'OdivonFoodLabel',
  'product-safe': 'OdivonProductSafe',
  'fire-safe': 'OdivonFireSafe',
  'pay-fair': 'OdivonPayFair',
  'cargo-docs': 'OdivonCargoDocs',
  kids: 'OdivonKids',
  'cyber-ready': 'OdivonCyberReady',
  diet: 'OdivonDiet',
};

function moduleLoginUrl(module: WelcomeModule): string | null {
  const appUrl = process.env[`APP_URL_${module.toUpperCase()}`]?.trim();
  const path = module === 'vet' ? '/login' : '/auth/login';
  if (appUrl) return `${appUrl.replace(/\/+$/, '')}${path}`;
  if (module === 'drivingschool') return 'https://driving.odivon.com/auth/login';
  return null;
}

/** Member portal sign-in page of the OdivonDiet web app (`APP_URL_DIET` overrides the live address). */
function dietPortalLoginUrl(): string {
  return `${dietAppUrl()}/portal/login`;
}

/** OdivonDiet web app (`APP_URL_DIET` overrides the live address). */
export function dietAppUrl(): string {
  const appUrl = process.env.APP_URL_DIET?.trim() || 'https://diet.odivon.com';
  return appUrl.replace(/\/+$/, '');
}

/** Sender address of `SMTP_FROM` (`"Name" <address>` or a bare address); the display name is per module. */
function fromAddress(): string {
  const from = process.env.SMTP_FROM?.trim();
  const address = from?.match(/<([^>]+)>/)?.[1] ?? from;
  return address && address.includes('@') ? address.trim() : process.env.SMTP_USER || 'info@odivon.com';
}
