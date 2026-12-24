import * as crypto from 'crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { runInBackground } from '../../shared/http/background';
import { MailService } from '../../shared/mail/mail.service';
import { Partner, PARTNER_COLLECTION, partnerAppUrl } from './partner.types';

/** `setup`: link in the approval e-mail; `reset`: asked for on the sign-in page. */
export type PartnerPasswordPurpose = 'setup' | 'reset';

interface PartnerPasswordLink {
  partnerId: string;
  /** Sign-in e-mail when the link was made; the link dies if the account's address changes. */
  email: string;
  purpose: PartnerPasswordPurpose;
  createdAt: string;
  expiresAt: string;
}

const MINUTE_MS = 60_000;
/** The approval e-mail may be opened days later; a reset is asked for and used right away. */
const LIFETIME_MS: Record<PartnerPasswordPurpose, number> = { setup: 7 * 24 * 60 * MINUTE_MS, reset: 60 * MINUTE_MS };
const RESET_INTERVAL_MS = MINUTE_MS;
/** Unexpired reset links per partner, so the public form cannot flood someone's inbox. */
const MAX_OPEN_RESETS = 5;
const TOKEN = /^[a-f0-9]{64}$/;

const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/**
 * Password links of partner.odivon.com. The partner programme makes its own single-use links instead
 * of Firebase's: they open the panel's own page, last long enough for an approval e-mail, and go out
 * from info@odivon.com. Only the SHA-256 of a token is stored.
 */
@Injectable()
export class PartnerPasswordService {
  private readonly logger = new Logger(PartnerPasswordService.name);

  constructor(
    private readonly firebase: FirebaseService,
    @Optional() private readonly mail?: MailService,
  ) {}

  private links() {
    return this.firebase.db.collection(PARTNER_COLLECTION.passwordLinks);
  }

  /** True when the partner already signs in with a password (e.g. an existing Odivon customer). */
  async hasPassword(partner: Partner): Promise<boolean> {
    const user = await this.firebase.auth.getUser(partner.uid);
    return Boolean(user.metadata?.lastSignInTime) && (user.providerData ?? []).some((p) => p.providerId === 'password');
  }

  /** Address of the panel page where the partner sets the password; valid once. */
  async createLink(partner: Partner, purpose: PartnerPasswordPurpose): Promise<string> {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const link: PartnerPasswordLink = {
      partnerId: partner.id,
      email: partner.email,
      purpose,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + LIFETIME_MS[purpose]).toISOString(),
    };
    await this.links().doc(hash(token)).set(link);
    return `${partnerAppUrl()}/sifre-belirle?kod=${token}`;
  }

  /** "Şifremi unuttum". Answers at once and the same way for every address, partner or not. */
  request(email: string): { received: true } {
    runInBackground(this.sendReset(email)).catch((error: unknown) =>
      this.logger.error(`Satış ortağı şifre e-postası hazırlanamadı: ${(error as Error).message}`),
    );
    return { received: true };
  }

  /** True when a reset e-mail went out. */
  async sendReset(email: string): Promise<boolean> {
    const found = await this.firebase.db
      .collection(PARTNER_COLLECTION.partners)
      .where('email', '==', email.trim().toLowerCase())
      .limit(1)
      .get();
    const partner = found.docs[0]?.data() as Partner | undefined;
    if (!partner || !this.mail) return false;

    const now = Date.now();
    const existing = await this.links().where('partnerId', '==', partner.id).get();
    const open: PartnerPasswordLink[] = [];
    for (const doc of existing.docs) {
      const link = doc.data() as PartnerPasswordLink;
      if (Date.parse(link.expiresAt) <= now) await doc.ref.delete();
      else if (link.purpose === 'reset') open.push(link);
    }
    if (open.length >= MAX_OPEN_RESETS || open.some((l) => now - Date.parse(l.createdAt) < RESET_INTERVAL_MS)) return false;

    const url = await this.createLink(partner, 'reset');
    return this.mail.sendPartnerMail(partner.email, {
      subject: 'Şifrenizi yenileyin',
      preview: 'Satış ortağı paneli için yeni şifrenizi belirleyin. Bağlantı 1 saat geçerli.',
      heading: 'Yeni şifrenizi belirleyin',
      body: [
        `Merhaba ${partner.name},`,
        'Satış ortağı paneliniz için şifre yenileme isteği aldık. Aşağıdaki düğmeyle yeni şifrenizi belirleyip panele girebilirsiniz.',
      ],
      cta: { url, label: 'Yeni şifre belirle' },
      note: 'Bağlantı 1 saat geçerlidir ve bir kez kullanılabilir. Bu isteği siz yapmadıysanız e-postayı yok sayın; şifreniz değişmez.',
    });
  }

  /** What the page shows before asking for a password. */
  async check(token: string): Promise<{ valid: false } | { valid: true; purpose: PartnerPasswordPurpose; name: string; email: string }> {
    const found = await this.find(token);
    if (!found) return { valid: false };
    return { valid: true, purpose: found.link.purpose, name: found.partner.name, email: found.partner.email };
  }

  /** Sets the password and voids every open link of the partner. The page signs in with the returned e-mail. */
  async complete(token: string, password: string): Promise<{ email: string }> {
    const found = await this.find(token);
    if (!found) {
      throw new AppException(ErrorCode.PARTNER_LINK_INVALID, 'Bağlantının süresi dolmuş veya daha önce kullanılmış. Yeni bir bağlantı isteyin.');
    }
    const { partner } = found;
    // The link reached this mailbox, which is what e-mail verification proves. Firebase also ends
    // the account's other sessions when its password changes.
    await this.firebase.auth.updateUser(partner.uid, { password, emailVerified: true });
    const links = await this.links().where('partnerId', '==', partner.id).get();
    await Promise.all(links.docs.map((doc) => doc.ref.delete()));
    return { email: partner.email };
  }

  private async find(token: string): Promise<{ link: PartnerPasswordLink; partner: Partner } | null> {
    if (!TOKEN.test(token)) return null;
    const link = (await this.links().doc(hash(token)).get()).data() as PartnerPasswordLink | undefined;
    if (!link || Date.parse(link.expiresAt) <= Date.now()) return null;
    const partner = (await this.firebase.db.collection(PARTNER_COLLECTION.partners).doc(link.partnerId).get()).data() as Partner | undefined;
    if (!partner) return null;
    // The account's address may have changed since: this mailbox must not open it any more.
    const user = await this.firebase.auth.getUser(partner.uid);
    return user.email?.toLowerCase() === link.email ? { link, partner } : null;
  }
}
