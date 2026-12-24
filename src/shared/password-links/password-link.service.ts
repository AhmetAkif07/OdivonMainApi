import * as crypto from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { UserRecord } from 'firebase-admin/auth';
import type { UserProfile } from '../../modules/identity/entities/user-profile.entity';
import { ProductModule } from '../authorization/constants';
import { AppException } from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import { FirebaseService } from '../firebase/firebase.service';
import { ROOT_COLLECTION } from '../firebase/firestore-path';
import { runInBackground } from '../http/background';
import { MailService } from '../mail/mail.service';
import { passwordPageUrl, productBrand, productLoginUrl } from './password-apps';

/** `setup`: first password, from an invitation; `reset`: "Şifremi unuttum" or an account already in use. */
export type PasswordLinkPurpose = 'setup' | 'reset';

interface PasswordLink {
  uid: string;
  /** Sign-in e-mail when the link was made; the link dies if the account's address changes. */
  email: string;
  product: ProductModule;
  purpose: PasswordLinkPurpose;
  createdAt: string;
  expiresAt: string;
}

export type PasswordLinkState =
  | { valid: false }
  | { valid: true; purpose: PasswordLinkPurpose; name: string; email: string; product: ProductModule };

const MINUTE_MS = 60_000;
/** An invitation may be opened days later; a reset is asked for and used right away. */
const LIFETIME_MS: Record<PasswordLinkPurpose, number> = { setup: 7 * 24 * 60 * MINUTE_MS, reset: 60 * MINUTE_MS };
const RESET_INTERVAL_MS = MINUTE_MS;
/** Unexpired reset links per account, so the public form cannot flood someone's inbox. */
const MAX_OPEN_RESETS = 5;
const TOKEN = /^[a-f0-9]{64}$/;

const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/**
 * Password links of every product that signs in through the shared Firebase project. They replace
 * Firebase's own links and e-mails: single use, sent from info@odivon.com under the product's name,
 * and opening the product's page. Only the SHA-256 of a token is stored. (partner.odivon.com has the
 * same scheme for partners, who are not product users: `PartnerPasswordService`.)
 */
@Injectable()
export class PasswordLinkService {
  private readonly logger = new Logger(PasswordLinkService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly mail: MailService,
  ) {}

  private links() {
    return this.firebase.db.collection(ROOT_COLLECTION.accountPasswordLinks);
  }

  /**
   * Address of the page where the owner of this e-mail's account sets a password; valid once. Lives
   * for days while the account has never been used, for an hour once it has (or when `purpose` is
   * `reset`). Takes the address the link is sent to, so it can never open somebody else's account.
   */
  async createLink(email: string, product: ProductModule, purpose?: PasswordLinkPurpose): Promise<string> {
    const user = await this.firebase.auth.getUserByEmail(email.trim().toLowerCase());
    return this.store(user, product, purpose ?? (user.metadata?.lastSignInTime ? 'reset' : 'setup'));
  }

  private async store(user: UserRecord, product: ProductModule, purpose: PasswordLinkPurpose): Promise<string> {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    const link: PasswordLink = {
      uid: user.uid,
      email: user.email!.toLowerCase(),
      product,
      purpose,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + LIFETIME_MS[purpose]).toISOString(),
    };
    await this.links().doc(hash(token)).set(link);
    return passwordPageUrl(product, token);
  }

  /** "Şifremi unuttum". Answers at once and the same way for every address, registered or not. */
  request(email: string, product: ProductModule): { received: true } {
    runInBackground(this.sendReset(email, product)).catch((error: unknown) =>
      this.logger.error(`Şifre yenileme e-postası hazırlanamadı [${product}]: ${(error as Error).message}`),
    );
    return { received: true };
  }

  /** True when a reset e-mail went out. */
  async sendReset(email: string, requested: ProductModule): Promise<boolean> {
    const user = await this.firebase.auth.getUserByEmail(email.trim().toLowerCase()).catch((error: unknown) => {
      if (authErrorCode(error) === 'auth/user-not-found') return null;
      throw error;
    });
    if (!user?.email || user.disabled) return false;

    const now = Date.now();
    const existing = await this.links().where('uid', '==', user.uid).get();
    const open: PasswordLink[] = [];
    for (const doc of existing.docs) {
      const link = doc.data() as PasswordLink;
      if (Date.parse(link.expiresAt) <= now) await doc.ref.delete();
      else if (link.purpose === 'reset') open.push(link);
    }
    if (open.length >= MAX_OPEN_RESETS || open.some((link) => now - Date.parse(link.createdAt) < RESET_INTERVAL_MS)) return false;

    const profile = await this.profile(user.uid);
    // Someone may ask on the page of a product they do not use: the link must open one they do.
    const product = !profile?.modules?.length || profile.modules.includes(requested) ? requested : profile.modules[0]!;
    const brand = productBrand(product);
    const name = displayName(user, profile);
    const url = await this.store(user, product, 'reset');
    return this.mail.sendPasswordMail(brand, user.email, {
      subject: `${brand} şifrenizi yenileyin`,
      preview: `${brand} hesabınız için yeni şifrenizi belirleyin. Bağlantı 1 saat geçerli.`,
      heading: 'Yeni şifrenizi belirleyin',
      body: [
        name ? `Merhaba ${name},` : 'Merhaba,',
        `${brand} hesabınız için şifre yenileme isteği aldık. Aşağıdaki düğmeyle yeni şifrenizi belirleyebilirsiniz.`,
      ],
      cta: { url, label: 'Yeni şifre belirle' },
      note: 'Bağlantı 1 saat geçerlidir ve bir kez kullanılabilir. Bu isteği siz yapmadıysanız e-postayı yok sayın; şifreniz değişmez.',
    });
  }

  /** What the page shows before asking for a password. */
  async check(token: string): Promise<PasswordLinkState> {
    const found = await this.find(token);
    if (!found) return { valid: false };
    const { link, user } = found;
    const name = displayName(user, await this.profile(user.uid));
    return { valid: true, purpose: link.purpose, name, email: link.email, product: link.product };
  }

  /** Sets the password and voids every open link of the account. */
  async complete(token: string, password: string): Promise<{ email: string; product: ProductModule; loginUrl: string | null }> {
    const found = await this.find(token);
    if (!found) {
      throw new AppException(ErrorCode.PASSWORD_LINK_INVALID, 'Bağlantının süresi dolmuş veya daha önce kullanılmış. Yeni bir bağlantı isteyin.');
    }
    const { link, user } = found;
    // The link went to this mailbox, which is what e-mail verification proves (Firebase's own reset
    // does the same). Firebase also ends the account's other sessions when its password changes.
    await this.firebase.auth.updateUser(user.uid, { password, emailVerified: true });
    const links = await this.links().where('uid', '==', user.uid).get();
    await Promise.all(links.docs.map((doc) => doc.ref.delete()));

    const profile = await this.profile(user.uid);
    if (profile?.emailVerified === false) {
      const now = new Date().toISOString();
      await this.firebase.db.collection(ROOT_COLLECTION.users).doc(user.uid).update({
        emailVerified: true,
        emailVerificationToken: null,
        emailVerificationExpiresAt: null,
        emailVerifiedAt: now,
        emailVerifiedBy: 'link',
        updatedAt: now,
      });
    }
    return { email: link.email, product: link.product, loginUrl: productLoginUrl(link.product, profile?.accountType === 'diet_member') };
  }

  private async profile(uid: string): Promise<UserProfile | undefined> {
    return (await this.firebase.db.collection(ROOT_COLLECTION.users).doc(uid).get()).data() as UserProfile | undefined;
  }

  private async find(token: string): Promise<{ link: PasswordLink; user: UserRecord } | null> {
    if (!TOKEN.test(token)) return null;
    const link = (await this.links().doc(hash(token)).get()).data() as PasswordLink | undefined;
    if (!link || Date.parse(link.expiresAt) <= Date.now()) return null;
    const user = await this.firebase.auth.getUser(link.uid).catch((error: unknown) => {
      if (authErrorCode(error) === 'auth/user-not-found') return null;
      throw error;
    });
    // The account's address may have changed since: the old mailbox must not open it any more.
    return user && !user.disabled && user.email?.toLowerCase() === link.email ? { link, user } : null;
  }
}

function displayName(user: UserRecord, profile: UserProfile | undefined): string {
  return profile?.displayName?.trim() || user.displayName?.trim() || '';
}

function authErrorCode(error: unknown): string | undefined {
  const info = error as { code?: string; errorInfo?: { code?: string } };
  return info?.errorInfo?.code ?? info?.code;
}
