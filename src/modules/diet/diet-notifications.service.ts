import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../shared/errors/app.exception';
import { ErrorCode } from '../../shared/errors/error-codes';
import { FirebaseService } from '../../shared/firebase/firebase.service';
import { createBaseFields, isDeleted } from '../../shared/firestore/base-document';
import { runInBackground } from '../../shared/http/background';
import { publishLive } from '../../shared/live/live-hub';
import { TenantContext } from '../../shared/tenancy/tenant.context';
import { DIET_COLLECTIONS as C } from './diet.constants';
import { ListDietNotificationsQueryDto, ReadAllDietNotificationsDto } from './diet.dto';
import { DietMediaService } from './diet-media.service';
import { DietRepository } from './diet.repository';
import {
  DEFAULT_DIET_NOTIFICATION_PREFS,
  DietDevice,
  DietNotification,
  DietNotificationKind,
  DietNotificationPrefs,
} from './diet.types';

/** Entries the inbox looks at (newest first); older ones stay in Firestore but drop out of view. */
const INBOX_WINDOW = 500;
const MAX_PUSH_TOKENS = 500;
const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
]);

/** Which per-user preference switches a push of this kind on or off. */
const PREF_FOR_KIND: Record<DietNotificationKind, keyof DietNotificationPrefs> = {
  meal_log: 'mealLogs',
  message: 'messages',
  measurement: 'measurements',
  task_done: 'tasks',
  request: 'requests',
  survey: 'surveys',
  consent: 'requests',
};

export interface DietNotificationInput {
  clientId: string;
  clientName: string;
  kind: DietNotificationKind;
  title: string;
  body?: string;
  refId?: string | null;
  image?: string | null;
}

export type DietNotificationView = Omit<DietNotification, 'readBy'> & { read: boolean };

/**
 * The clinic's notification inbox: what each client did in the portal or the app (meal photo,
 * weigh-in, message, finished task, request, survey, signed consent). Entries are per tenant;
 * read state is per staff member. Recording also pushes to staff phones that registered a device
 * (FCM), honouring each member's preferences and quiet hours (Europe/Istanbul).
 *
 * Recording never fails the client's action: errors are logged and swallowed.
 */
@Injectable()
export class DietNotificationsService {
  private readonly logger = new Logger(DietNotificationsService.name);

  constructor(
    private readonly repo: DietRepository,
    private readonly tenant: TenantContext,
    private readonly firebase: FirebaseService,
    private readonly media: DietMediaService,
  ) {}

  // ---------- recording (member side) ----------

  async record(input: DietNotificationInput): Promise<DietNotification | null> {
    try {
      const saved = input.kind === 'message' ? await this.upsertMessage(input) : await this.create(input);
      publishLive(this.tenant.tryGetStore()?.tenantId, ['diet.notifications', `diet.notifications:${input.clientId}`], {
        clientId: input.clientId,
        kind: input.kind,
      });
      void runInBackground(this.push(saved).catch(() => undefined));
      return saved;
    } catch (error) {
      this.logger.warn(`Diet notification (${input.kind}) was not stored: ${describe(error)}`);
      return null;
    }
  }

  private async create(input: DietNotificationInput): Promise<DietNotification> {
    const ref = this.repo.collection(C.notifications).doc();
    const item: DietNotification = {
      ...createBaseFields(ref.id, this.repo.userId()),
      clientId: input.clientId,
      clientName: input.clientName,
      kind: input.kind,
      title: input.title,
      body: (input.body ?? '').slice(0, 280),
      refId: input.refId ?? null,
      image: storedImage(input.image),
      count: 1,
      at: new Date().toISOString(),
      readBy: [],
    };
    await ref.set(item);
    return item;
  }

  /** One entry per client for chat messages: unread again, count grows while nobody reads it. */
  private async upsertMessage(input: DietNotificationInput): Promise<DietNotification> {
    const id = `message-${input.clientId}`;
    const ref = this.repo.collection(C.notifications).doc(id);
    const snapshot = await ref.get();
    const existing = snapshot.exists ? (snapshot.data() as DietNotification) : null;
    const now = new Date().toISOString();
    const stillUnread = existing && !isDeleted(existing) && existing.readBy.length === 0;
    const count = stillUnread ? existing.count + 1 : 1;
    const item: DietNotification = {
      ...(existing ?? createBaseFields(id, this.repo.userId())),
      updatedAt: now,
      updatedBy: this.repo.userId(),
      deletedAt: null,
      clientId: input.clientId,
      clientName: input.clientName,
      kind: 'message',
      title: count > 1 ? `${count} yeni mesaj` : input.title,
      body: (input.body ?? '').slice(0, 280),
      refId: null,
      image: null,
      count,
      at: now,
      readBy: [],
    };
    await ref.set(item);
    return item;
  }

  // ---------- inbox (staff side) ----------

  async list(query: ListDietNotificationsQueryDto) {
    const me = this.repo.userId();
    const limit = query.limit ?? 50;
    let items = await this.recent(query.clientId);
    if (query.kind) items = items.filter((n) => n.kind === query.kind);
    if (query.before) items = items.filter((n) => n.at < query.before!);
    const unread = items.filter((n) => !n.readBy.includes(me)).length;
    if (query.unread === 'true') items = items.filter((n) => !n.readBy.includes(me));
    return { items: items.slice(0, limit).map((n) => this.present(n, me)), unread };
  }

  /** Unread counts for the bell and the client list. */
  async summary() {
    const me = this.repo.userId();
    const unread = (await this.recent()).filter((n) => !n.readBy.includes(me));
    const byClient = new Map<string, { clientId: string; clientName: string; unread: number; lastAt: string; kinds: DietNotificationKind[] }>();
    const byKind: Partial<Record<DietNotificationKind, number>> = {};
    for (const n of unread) {
      byKind[n.kind] = (byKind[n.kind] ?? 0) + n.count;
      const row = byClient.get(n.clientId) ?? { clientId: n.clientId, clientName: n.clientName, unread: 0, lastAt: n.at, kinds: [] };
      row.unread += n.count;
      if (n.at > row.lastAt) row.lastAt = n.at;
      if (!row.kinds.includes(n.kind)) row.kinds.push(n.kind);
      byClient.set(n.clientId, row);
    }
    return {
      unread: unread.reduce((sum, n) => sum + n.count, 0),
      byKind,
      byClient: [...byClient.values()].sort((a, b) => b.lastAt.localeCompare(a.lastAt)),
    };
  }

  async markRead(id: string) {
    const me = this.repo.userId();
    const ref = this.repo.collection(C.notifications).doc(id);
    const snapshot = await ref.get();
    const item = snapshot.exists ? (snapshot.data() as DietNotification) : null;
    if (!item || isDeleted(item)) throw new AppException(ErrorCode.DIET_RECORD_NOT_FOUND, 'Bildirim bulunamadı.');
    if (!item.readBy.includes(me)) await ref.set({ ...item, readBy: [...item.readBy, me] });
    return this.present({ ...item, readBy: [...new Set([...item.readBy, me])] }, me);
  }

  async markAllRead(dto: ReadAllDietNotificationsDto) {
    const me = this.repo.userId();
    const targets = (await this.recent(dto.clientId)).filter((n) => (!dto.kind || n.kind === dto.kind) && !n.readBy.includes(me));
    for (let i = 0; i < targets.length; i += 400) {
      const batch = this.firebase.db.batch();
      for (const n of targets.slice(i, i + 400)) {
        batch.set(this.repo.collection(C.notifications).doc(n.id), { ...n, readBy: [...n.readBy, me] });
      }
      await batch.commit();
    }
    return { updated: targets.length };
  }

  private async recent(clientId?: string): Promise<DietNotification[]> {
    const items = clientId
      ? await this.repo.where<DietNotification>(C.notifications, 'clientId', clientId)
      : (await this.repo.collection(C.notifications).orderBy('at', 'desc').limit(INBOX_WINDOW).get()).docs
          .map((doc) => doc.data() as DietNotification)
          .filter((n) => !isDeleted(n));
    return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, INBOX_WINDOW);
  }

  private present(n: DietNotification, me: string): DietNotificationView {
    const { readBy, ...rest } = n;
    return { ...rest, image: this.media.url(n.image), read: readBy.includes(me) };
  }

  // ---------- push to staff phones ----------

  private async push(n: DietNotification): Promise<void> {
    try {
      const devices = (await this.repo.all<DietDevice>(C.devices)).filter((d) => d.token && d.platform !== 'web');
      if (!devices.length) return;
      const prefKey = PREF_FOR_KIND[n.kind];
      const allowed = new Map<string, boolean>();
      for (const userId of new Set(devices.map((d) => d.userId))) {
        const saved = await this.repo.readRaw<Partial<DietNotificationPrefs>>(C.notificationPrefs, userId);
        const prefs = { ...DEFAULT_DIET_NOTIFICATION_PREFS, ...(saved ?? {}) };
        allowed.set(userId, Boolean(prefs[prefKey]) && !inQuietHours(prefs));
      }
      const targets = devices.filter((d) => allowed.get(d.userId)).slice(0, MAX_PUSH_TOKENS);
      if (!targets.length) return;
      const response = await this.firebase.messaging.sendEachForMulticast({
        tokens: targets.map((d) => d.token),
        notification: { title: `${n.clientName} · ${n.title}`, body: n.body || n.title },
        data: { type: 'diet.notification', kind: n.kind, notificationId: n.id, clientId: n.clientId, refId: n.refId ?? '' },
        android: { priority: 'high', notification: { channelId: 'clients', tag: n.kind === 'message' ? n.id : undefined } },
      });
      const dead = response.responses
        .map((result, index) => (!result.success && DEAD_TOKEN_CODES.has(result.error?.code ?? '') ? targets[index] : null))
        .filter((d): d is DietDevice => d !== null);
      await Promise.all(dead.map((d) => this.repo.deleteRaw(C.devices, d.id)));
    } catch (error) {
      this.logger.warn(`Diet push (${n.kind}) failed: ${describe(error)}`);
    }
  }
}

function storedImage(value: string | null | undefined): string | null {
  return value && value.startsWith('r2:') ? value : null;
}

/** True when the current Istanbul time falls in the user's quiet hours (which may cross midnight). */
export function inQuietHours(prefs: Pick<DietNotificationPrefs, 'quietHoursStart' | 'quietHoursEnd'>, now = new Date()): boolean {
  const { quietHoursStart: start, quietHoursEnd: end } = prefs;
  if (!start || !end || start === end) return false;
  const time = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Istanbul' });
  return start < end ? time >= start && time < end : time >= start || time < end;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
