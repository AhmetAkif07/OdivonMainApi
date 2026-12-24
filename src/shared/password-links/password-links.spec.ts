import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import type { AddressInfo } from 'net';
import { FirebaseService } from '../firebase/firebase.service';
import { ROOT_COLLECTION } from '../firebase/firestore-path';
import { MailService } from '../mail/mail.service';
import { FakeFirestore } from '../testing/fake-firestore';
import { passwordPageUrl, productLoginUrl } from './password-apps';
import { PasswordLinkService } from './password-link.service';
import { PasswordLinksController, PasswordLinkThrottlerGuard } from './password-links.controller';

const DAY = 86_400_000;
const SHARED_PAGE = 'https://mainapi.odivon.com/api/v1/identity/password?kod=';
const notFound = { errorInfo: { code: 'auth/user-not-found' } };

type FakeUser = { uid: string; email: string; displayName?: string; disabled?: boolean; password?: string; emailVerified?: boolean; metadata?: { lastSignInTime?: string } };

function setup() {
  const db = new FakeFirestore();
  const users = new Map<string, FakeUser>([
    ['u1', { uid: 'u1', email: 'ayse@salon.com', displayName: 'Ayşe' }],
    ['u2', { uid: 'u2', email: 'mert@salon.com', metadata: { lastSignInTime: 'x' } }],
  ]);
  db.docs.set('users/u1', { uid: 'u1', modules: ['spa', 'gym'], displayName: 'Ayşe <b>Demir</b>', emailVerified: true });
  const auth = {
    getUser: async (uid: string) => users.get(uid) ?? Promise.reject(notFound),
    getUserByEmail: async (email: string) => [...users.values()].find((u) => u.email === email) ?? Promise.reject(notFound),
    updateUser: async (uid: string, patch: Partial<FakeUser>) => void users.set(uid, { ...users.get(uid)!, ...patch }),
  };
  const mails: { brand: string; to: string; url: string }[] = [];
  const mail = {
    sendPasswordMail: async (brand: string, to: string, input: { cta?: { url: string } | null }) => {
      mails.push({ brand, to, url: input.cta!.url });
      return true;
    },
  };
  const service = new PasswordLinkService({ db, auth } as never, mail as never);
  const links = () => db.collection(ROOT_COLLECTION.accountPasswordLinks);
  return { db, auth, users, mail, mails, service, links };
}

const tokenOf = (url: string) => new URL(url).searchParams.get('kod')!;

afterEach(() => {
  delete process.env.PASSWORD_PAGE_PRODUCTS;
  delete process.env.APP_URL_MACHINE_CE;
});

describe('password pages', () => {
  it('opens the product page only once it is listed as released', () => {
    expect(passwordPageUrl('fgas', 'abc')).toBe(`${SHARED_PAGE}abc`);
    process.env.PASSWORD_PAGE_PRODUCTS = 'gym, fgas';
    expect(passwordPageUrl('fgas', 'abc')).toBe('https://fgas.odivon.com/sifre-belirle?kod=abc');
    expect(passwordPageUrl('spa', 'abc')).toBe(`${SHARED_PAGE}abc`);
  });

  it('knows the sign-in page of each product', () => {
    process.env.APP_URL_MACHINE_CE = 'https://ce.test/';
    expect(productLoginUrl('machine-ce')).toBe('https://ce.test/login');
    expect(productLoginUrl('hair')).toBe('https://hair.odivon.com/auth/login');
    expect(productLoginUrl('diet', true)).toBe('https://diet.odivon.com/portal/login');
    expect(productLoginUrl('cyber-ready')).toBeNull();
  });
});

describe('PasswordLinkService', () => {
  it('makes an invitation link that lasts days, stores only its hash and works once', async () => {
    const { service, links, users } = setup();
    const token = tokenOf(await service.createLink(' Ayse@Salon.com ', 'spa'));
    const [stored] = (await links().get()).docs;
    expect(stored!.id).not.toBe(token);
    expect(JSON.stringify(stored!.data())).not.toContain(token);
    expect(Date.parse(String(stored!.data()!['expiresAt'])) - Date.now()).toBeGreaterThan(6.9 * DAY);
    await expect(service.check(token)).resolves.toEqual({ valid: true, purpose: 'setup', name: 'Ayşe <b>Demir</b>', email: 'ayse@salon.com', product: 'spa' });

    await expect(service.complete(token, 'uzun-bir-sifre')).resolves.toEqual({ email: 'ayse@salon.com', product: 'spa', loginUrl: 'https://spa.odivon.com/auth/login' });
    expect(users.get('u1')).toMatchObject({ password: 'uzun-bir-sifre', emailVerified: true });
    await expect(service.check(token)).resolves.toEqual({ valid: false });
    await expect(service.complete(token, 'baska-bir-sifre')).rejects.toMatchObject({ code: 'PASSWORD_LINK_INVALID' });
    expect(users.get('u1')?.password).toBe('uzun-bir-sifre');
  });

  it('gives an account already in use an hour, also when a manager invites it again', async () => {
    const { service, links } = setup();
    await service.createLink('mert@salon.com', 'gym');
    await service.createLink('ayse@salon.com', 'gym', 'reset');
    for (const doc of (await links().get()).docs) {
      expect(doc.data()).toMatchObject({ purpose: 'reset' });
      expect(Date.parse(String(doc.data()!['expiresAt'])) - Date.now()).toBeLessThanOrEqual(DAY / 24);
    }
  });

  it('mails a reset under the product, at most once a minute, and voids older links when used', async () => {
    const { service, mails } = setup();
    const invited = tokenOf(await service.createLink('ayse@salon.com', 'spa'));
    await expect(service.sendReset('kimse@yok.com', 'gym')).resolves.toBe(false);
    await expect(service.sendReset(' Ayse@Salon.com', 'gym')).resolves.toBe(true);
    await expect(service.sendReset('ayse@salon.com', 'gym')).resolves.toBe(false);
    expect(mails).toEqual([{ brand: 'OdivonGYM', to: 'ayse@salon.com', url: expect.stringContaining(SHARED_PAGE) }]);
    expect(service.request('kimse@yok.com', 'gym')).toEqual(service.request('ayse@salon.com', 'gym'));

    await service.complete(tokenOf(mails[0]!.url), 'uzun-bir-sifre');
    await expect(service.check(invited)).resolves.toEqual({ valid: false });
  });

  it('sends people to a product they use', async () => {
    const { service, mails } = setup();
    await service.sendReset('ayse@salon.com', 'vet');
    await service.sendReset('mert@salon.com', 'vet');
    expect(mails.map((m) => m.brand)).toEqual(['OdivonSPA', 'Odivon Vet']);
  });

  it('keeps at most five open resets and drops expired ones', async () => {
    const { service, links } = setup();
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const link = (createdAt: string, expiresAt: string) => ({ uid: 'u1', email: 'ayse@salon.com', product: 'gym', purpose: 'reset', createdAt, expiresAt });
    for (let i = 0; i < 5; i++) await links().doc(`open-${i}`).set(link(at(-120_000), at(600_000)));
    await expect(service.sendReset('ayse@salon.com', 'gym')).resolves.toBe(false);
    for (let i = 0; i < 5; i++) await links().doc(`open-${i}`).set(link(at(-7_200_000), at(-1)));
    await expect(service.sendReset('ayse@salon.com', 'gym')).resolves.toBe(true);
    expect((await links().get()).docs).toHaveLength(1);
  });

  it('refuses malformed and expired links, and links of a disabled, deleted or re-addressed account', async () => {
    const { service, users, links } = setup();
    const token = tokenOf(await service.createLink('ayse@salon.com', 'spa'));
    const original = users.get('u1')!;
    await expect(service.check('../users/u1')).resolves.toEqual({ valid: false });
    await expect(service.check('a'.repeat(64))).resolves.toEqual({ valid: false });
    users.set('u1', { ...original, disabled: true });
    await expect(service.check(token)).resolves.toEqual({ valid: false });
    await expect(service.sendReset('ayse@salon.com', 'spa')).resolves.toBe(false);
    users.set('u1', { ...original, email: 'yeni@adres.com' });
    await expect(service.complete(token, 'uzun-bir-sifre')).rejects.toThrow('süresi dolmuş');
    users.delete('u1');
    await expect(service.check(token)).resolves.toEqual({ valid: false });
    users.set('u1', original);
    await expect(service.check(token)).resolves.toMatchObject({ valid: true });
    await links().doc((await links().get()).docs[0]!.id).update({ expiresAt: new Date(Date.now() - 1).toISOString() });
    await expect(service.check(token)).resolves.toEqual({ valid: false });
  });

  it('marks an unverified profile verified', async () => {
    const { service, db } = setup();
    db.docs.set('users/u1', { uid: 'u1', modules: ['gym'], emailVerified: false, emailVerificationToken: 't' });
    await service.complete(tokenOf(await service.createLink('ayse@salon.com', 'gym')), 'uzun-bir-sifre');
    expect(db.docs.get('users/u1')).toMatchObject({ emailVerified: true, emailVerificationToken: null, emailVerifiedBy: 'link' });
  });
});

describe('password endpoints', () => {
  let app: INestApplication;
  let base: string;
  let fake: ReturnType<typeof setup>;

  beforeEach(async () => {
    fake = setup();
    const module = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 100 }])],
      controllers: [PasswordLinksController],
      providers: [
        PasswordLinkService,
        PasswordLinkThrottlerGuard,
        { provide: FirebaseService, useValue: { db: fake.db, auth: fake.auth } },
        { provide: MailService, useValue: fake.mail },
      ],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/identity/password`;
  });
  afterEach(() => app.close());

  const post = (path: string, body: unknown) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const submit = (fields: Record<string, string>) => fetch(base, { method: 'POST', body: new URLSearchParams(fields) });

  it('answers every address alike, refuses unknown products and limits requests per caller', async () => {
    const known = await post('/request', { email: 'ayse@salon.com', product: 'spa' });
    const unknown = await post('/request', { email: 'kimse@yok.com', product: 'spa' });
    expect([known.status, await known.text()]).toEqual([unknown.status, await unknown.text()]);
    expect(known.status).toBe(200);
    expect((await post('/request', { email: 'ayse@salon.com', product: 'x' })).status).toBe(400);
    await post('/request', { email: 'ayse@salon.com', product: 'spa' });
    await post('/request', { email: 'ayse@salon.com', product: 'spa' });
    expect((await post('/request', { email: 'ayse@salon.com', product: 'spa' })).status).toBe(429);
  });

  it('sets the password with the shared page, without spending the link when it is opened', async () => {
    const url = await fake.service.createLink('ayse@salon.com', 'spa');
    const token = tokenOf(url);
    for (let i = 0; i < 2; i++) {
      const page = await fetch(`${base}?kod=${token}`);
      const html = await page.text();
      expect(page.status).toBe(200);
      expect(page.headers.get('cache-control')).toBe('no-store');
      expect(page.headers.get('referrer-policy')).toBe('no-referrer');
      expect(html).toContain('OdivonSPA');
      expect(html).toContain('Ayşe &lt;b&gt;Demir&lt;/b&gt;');
    }
    const short = await submit({ token, email: 'ayse@salon.com', password: 'kisa' });
    expect(await short.text()).toContain('Şifre 8 ile 128 karakter arasında olmalı.');
    expect(fake.users.get('u1')?.password).toBeUndefined();

    const saved = await submit({ token, email: 'ayse@salon.com', password: 'uzun-bir-sifre' });
    expect(await saved.text()).toContain('href="https://spa.odivon.com/auth/login"');
    expect(fake.users.get('u1')?.password).toBe('uzun-bir-sifre');
    expect((await submit({ token, password: 'baska-bir-sifre' })).status).toBe(410);
    expect((await fetch(`${base}?kod=${token}`)).status).toBe(410);
    expect((await fetch(`${base}?kod=a&kod=b`)).status).toBe(410);
  });
});
