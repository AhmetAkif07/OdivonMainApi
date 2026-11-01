import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { TENANT_COLLECTION } from '../../../../shared/firebase/firestore-path';
import { hairInvalid } from '../../shared/hair-errors';
import { HairDoc, HairStore } from '../../shared/hair-store';
import { str } from '../../shared/hair-tx';
import { PushSubscriptionKeys, sendWebPush, VapidKeys, vapidFromEnv } from './web-push';

export interface StaffPush {
  title: string;
  body: string;
  link?: string;
  /** Only this user / staff card; otherwise everyone who works in `branchId` (or every branch). */
  recipientId?: string | null;
  branchId?: string | null;
  tag?: string;
}

const ALLOWED_PUSH_HOSTS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
  'notify.windows.com',
];

export function allowedEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && ALLOWED_PUSH_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith('.' + h));
  } catch {
    return false;
  }
}

/** Who gets a staff broadcast: the named recipient, or devices whose user works in the branch. */
export function pushTargets(subs: HairDoc[], push: Pick<StaffPush, 'recipientId' | 'branchId'>): HairDoc[] {
  return subs.filter((s) => {
    if (push.recipientId) return s['userId'] === push.recipientId || s['staffId'] === push.recipientId;
    const branches = s['branchIds'];
    return !push.branchId || branches === null || !Array.isArray(branches) || (branches as string[]).includes(push.branchId);
  });
}

/** Browser push to staff devices (VAPID_* env). Subscriptions live in `hairPushSubscriptions`. */
@Injectable()
export class HairPushService {
  private readonly logger = new Logger(HairPushService.name);
  private vapid: VapidKeys | null = vapidFromEnv();
  private fetcher: typeof fetch = (...args) => fetch(...args);

  constructor(private readonly store: HairStore) {}

  /** Tests. */
  useTransport(vapid: VapidKeys | null, fetcher: typeof fetch): void {
    this.vapid = vapid;
    this.fetcher = fetcher;
  }

  status() {
    return { configured: !!this.vapid, publicKey: this.vapid?.publicKey ?? null };
  }

  async subscribe(sub: PushSubscriptionKeys & { userAgent?: string }) {
    if (!this.vapid) throw hairInvalid('Bildirim sunucusu yapılandırılmamış.');
    if (!allowedEndpoint(sub.endpoint)) throw hairInvalid('Desteklenmeyen tarayıcı bildirim adresi.');
    const actor = await this.store.actorOrThrow();
    const id = createHash('sha256').update(sub.endpoint).digest('hex').slice(0, 40);
    const ref = this.store.ref(TENANT_COLLECTION.hairPushSubscriptions, id);
    await ref.set(
      this.store.stamp(ref, {
        userId: actor.userId,
        staffId: actor.staffId ?? null,
        branchIds: actor.branchIds,
        endpoint: sub.endpoint,
        p256dh: sub.p256dh,
        auth: sub.auth,
        userAgent: (sub.userAgent ?? '').slice(0, 200),
      }),
    );
    return { id, active: true };
  }

  async unsubscribe(endpoint: string) {
    const actor = await this.store.actorOrThrow();
    const id = createHash('sha256').update(endpoint).digest('hex').slice(0, 40);
    const existing = await this.store.find(TENANT_COLLECTION.hairPushSubscriptions, id);
    if (existing && existing['userId'] === actor.userId) await this.store.ref(TENANT_COLLECTION.hairPushSubscriptions, id).delete();
    return { id, active: false };
  }

  /** Best effort; never throws. Expired subscriptions (404/410) are removed. */
  async notify(push: StaffPush): Promise<number> {
    if (!this.vapid) return 0;
    try {
      const subs = pushTargets(await this.store.rows(TENANT_COLLECTION.hairPushSubscriptions), push);
      const payload = JSON.stringify({ title: push.title, body: push.body, link: push.link ?? '/dashboard', tag: push.tag });
      let sent = 0;
      await Promise.all(
        subs.map(async (s) => {
          const result = await sendWebPush(
            { endpoint: str(s['endpoint']), p256dh: str(s['p256dh']), auth: str(s['auth']) },
            payload,
            this.vapid!,
            this.fetcher,
          );
          if (result.ok) sent++;
          else if (result.gone) await this.store.ref(TENANT_COLLECTION.hairPushSubscriptions, s.id).delete().catch(() => undefined);
          else this.logger.warn(`Push to ${s.id} failed: ${result.error}`);
        }),
      );
      return sent;
    } catch (error) {
      this.logger.error('Push notify failed', error as Error);
      return 0;
    }
  }
}
