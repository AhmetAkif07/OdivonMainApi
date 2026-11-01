import { allowedEndpoint, HairPushService, pushTargets } from './hair-push.service';
import { b64urlDecode, b64urlEncode, deriveKeys, encryptPayload, sendWebPush, vapidAuthorization } from './web-push';

const subtle = globalThis.crypto.subtle;

async function userAgentKeys() {
  const pair = (await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const pub = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const auth = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return { pair, p256dh: b64urlEncode(pub), auth: b64urlEncode(auth) };
}

async function vapidKeys() {
  const pair = (await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = await subtle.exportKey('jwk', pair.privateKey);
  const pub = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  return { pair, keys: { publicKey: b64urlEncode(pub), privateKey: jwk.d!, subject: 'mailto:test@odivon.com' } };
}

describe('web push', () => {
  it('encrypts a payload the browser can decrypt (RFC 8291)', async () => {
    const ua = await userAgentKeys();
    const body = await encryptPayload({ endpoint: 'https://fcm.googleapis.com/x', p256dh: ua.p256dh, auth: ua.auth }, '{"title":"Merhaba"}');
    const salt = body.slice(0, 16);
    expect(new DataView(body.buffer).getUint32(16)).toBe(4096);
    const idLen = body[20];
    const asPublic = body.slice(21, 21 + idLen);
    const cipher = body.slice(21 + idLen);
    const asKey = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const secret = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey } as EcdhKeyDeriveParams, ua.pair.privateKey, 256));
    const { cek, nonce } = await deriveKeys(secret, b64urlDecode(ua.auth), b64urlDecode(ua.p256dh), asPublic, salt);
    const key = await subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt']);
    const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, cipher));
    expect(plain[plain.length - 1]).toBe(2);
    expect(new TextDecoder().decode(plain.slice(0, -1))).toBe('{"title":"Merhaba"}');
  });

  it('signs a VAPID token for the push service origin', async () => {
    const { pair, keys } = await vapidKeys();
    const header = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', keys, Date.UTC(2026, 10, 1));
    const [, t, k] = header.match(/^vapid t=([^,]+), k=(.+)$/)!;
    expect(k).toBe(keys.publicKey);
    const [h, c, sig] = t.split('.');
    expect(JSON.parse(Buffer.from(c, 'base64url').toString()).aud).toBe('https://fcm.googleapis.com');
    const valid = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, b64urlDecode(sig) as BufferSource, new TextEncoder().encode(`${h}.${c}`));
    expect(valid).toBe(true);
  });

  it('reports expired subscriptions as gone', async () => {
    const ua = await userAgentKeys();
    const { keys } = await vapidKeys();
    const fetcher = (async () => new Response(null, { status: 410 })) as unknown as typeof fetch;
    const result = await sendWebPush({ endpoint: 'https://fcm.googleapis.com/x', p256dh: ua.p256dh, auth: ua.auth }, 'x', keys, fetcher);
    expect(result).toEqual(expect.objectContaining({ ok: false, gone: true }));
  });

  it('accepts only known push services', () => {
    expect(allowedEndpoint('https://fcm.googleapis.com/fcm/send/1')).toBe(true);
    expect(allowedEndpoint('https://web.push.apple.com/abc')).toBe(true);
    expect(allowedEndpoint('https://evil.example.com/x')).toBe(false);
    expect(allowedEndpoint('http://fcm.googleapis.com/x')).toBe(false);
  });

  it('targets the recipient or the branch staff', () => {
    const subs = [
      { id: '1', userId: 'u1', staffId: 's1', branchIds: ['b1'] },
      { id: '2', userId: 'u2', staffId: 's2', branchIds: ['b2'] },
      { id: '3', userId: 'owner', staffId: null, branchIds: null },
    ];
    expect(pushTargets(subs as never, { branchId: 'b1' }).map((s) => s.id)).toEqual(['1', '3']);
    expect(pushTargets(subs as never, { recipientId: 's2' }).map((s) => s.id)).toEqual(['2']);
    expect(pushTargets(subs as never, {}).map((s) => s.id)).toEqual(['1', '2', '3']);
  });

  it('removes subscriptions the push service no longer knows', async () => {
    const ua = await userAgentKeys();
    const { keys } = await vapidKeys();
    const deleted: string[] = [];
    const store = {
      rows: async () => [{ id: 'x', endpoint: 'https://fcm.googleapis.com/x', p256dh: ua.p256dh, auth: ua.auth, branchIds: null }],
      ref: (_c: string, id: string) => ({ delete: async () => deleted.push(id) }),
    };
    const service = new HairPushService(store as never);
    service.useTransport(keys, (async () => new Response(null, { status: 404 })) as unknown as typeof fetch);
    expect(await service.notify({ title: 'a', body: 'b' })).toBe(0);
    expect(deleted).toEqual(['x']);
  });
});
