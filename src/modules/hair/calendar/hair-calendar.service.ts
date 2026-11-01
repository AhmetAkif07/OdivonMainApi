import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { involvesStaff } from '../appointments/hair-appointments.service';
import { hairForbidden, hairNotFound } from '../shared/hair-errors';
import { HairDoc, HairStore } from '../shared/hair-store';
import { str } from '../shared/hair-tx';
import { buildIcs, IcsEvent } from './ics';

/** Root index `hairCalendarFeeds/{sha256(token)}` → { tenantId, staffId }. Server-only. */
export const CALENDAR_FEEDS_COLLECTION = 'hairCalendarFeeds';
const FEED_USER = 'calendar-feed';
const PAST_DAYS = 30;
const FUTURE_DAYS = 120;
const HIDDEN_STATUSES = ['cancelled', 'noShow'];

export function feedHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function feedUrl(token: string): string {
  const api = (process.env.PUBLIC_API_URL?.trim() || 'https://mainapi.odivon.com').replace(/\/+$/, '');
  return `${api}/api/v1/hair/public/calendar/${token}.ics`;
}

/** Appointment lines of one staff member as calendar events (cancelled / no-show left out). */
export function appointmentEvents(rows: HairDoc[], staffId: string, branchNames: Map<string, string>): IcsEvent[] {
  return rows
    .filter((a) => !HIDDEN_STATUSES.includes(str(a['status'])) && involvesStaff(a, staffId) && a['startAt'] && a['endAt'])
    .map((a) => {
      const lines = Array.isArray(a['services']) ? (a['services'] as HairDoc[]) : [];
      const mine = lines.filter((l) => !l['staffId'] || l['staffId'] === staffId);
      const services = (mine.length ? mine : lines).map((l) => str(l['serviceName'])).filter(Boolean).join(', ');
      return {
        uid: `${a.id}@hair.odivon.com`,
        start: str(a['startAt']),
        end: str(a['endAt']),
        summary: [str(a['customerName']) || 'Randevu', services].filter(Boolean).join(' · '),
        description: services ? `Hizmet: ${services}` : undefined,
        location: branchNames.get(str(a['branchId'])) || undefined,
        tentative: str(a['status']) === 'pending',
        updatedAt: str(a['updatedAt']) || undefined,
      };
    });
}

/**
 * Private iCal feed per staff member (Google / Apple / Outlook calendar subscription). The URL
 * carries a random token; only its hash is stored, so a new link replaces the old one.
 */
@Injectable()
export class HairCalendarService {
  constructor(
    private readonly store: HairStore,
    private readonly tenantContext: TenantContext,
  ) {}

  private async target(staffId: string | undefined): Promise<HairDoc> {
    const actor = await this.store.actorOrThrow();
    const id = staffId || actor.staffId;
    if (!id) throw hairForbidden('Personel kartınız bulunamadı.');
    if (id !== actor.staffId && actor.role !== 'admin' && actor.role !== 'manager') {
      throw hairForbidden('Yalnızca kendi takviminizin linkini oluşturabilirsiniz.');
    }
    return this.store.getOrThrow(TENANT_COLLECTION.hairStaff, id, 'Personel bulunamadı.');
  }

  async status(staffId?: string) {
    const staff = await this.target(staffId);
    return { staffId: staff.id, active: !!staff['calendarFeedHash'], createdAt: staff['calendarFeedCreatedAt'] ?? null };
  }

  async create(staffId?: string) {
    const staff = await this.target(staffId);
    const token = randomBytes(24).toString('base64url');
    const hash = feedHash(token);
    const createdAt = new Date().toISOString();
    const old = str(staff['calendarFeedHash']);
    const batch = this.store.db.batch();
    if (old) batch.delete(this.store.db.collection(CALENDAR_FEEDS_COLLECTION).doc(old));
    batch.set(this.store.db.collection(CALENDAR_FEEDS_COLLECTION).doc(hash), {
      tenantId: this.store.tenantId(),
      staffId: staff.id,
      createdAt,
    });
    batch.update(this.store.ref(TENANT_COLLECTION.hairStaff, staff.id), { calendarFeedHash: hash, calendarFeedCreatedAt: createdAt });
    await batch.commit();
    return { staffId: staff.id, active: true, createdAt, url: feedUrl(token) };
  }

  async revoke(staffId?: string) {
    const staff = await this.target(staffId);
    const old = str(staff['calendarFeedHash']);
    if (old) {
      const batch = this.store.db.batch();
      batch.delete(this.store.db.collection(CALENDAR_FEEDS_COLLECTION).doc(old));
      batch.update(this.store.ref(TENANT_COLLECTION.hairStaff, staff.id), { calendarFeedHash: null, calendarFeedCreatedAt: null });
      await batch.commit();
    }
    return { staffId: staff.id, active: false, createdAt: null };
  }

  /** Public: the `.ics` body for a feed token. */
  async feed(token: string, now = new Date()): Promise<string> {
    const clean = token.replace(/\.ics$/i, '');
    if (!/^[A-Za-z0-9_-]{20,64}$/.test(clean)) throw hairNotFound('Takvim bulunamadı.');
    const hash = feedHash(clean);
    const index = await this.store.db.collection(CALENDAR_FEEDS_COLLECTION).doc(hash).get();
    const tenantId = index.exists ? str(index.data()?.['tenantId']) : '';
    const staffId = index.exists ? str(index.data()?.['staffId']) : '';
    if (!tenantId || !staffId) throw hairNotFound('Takvim bulunamadı.');
    return this.tenantContext.run({ tenantId, userId: FEED_USER, role: 'user', modules: ['hair'], email: '' }, async () => {
      const staff = await this.store.find(TENANT_COLLECTION.hairStaff, staffId);
      if (!staff || staff['calendarFeedHash'] !== hash || staff['active'] === false) throw hairNotFound('Takvim bulunamadı.');
      const [rows, branches] = await Promise.all([
        this.store.rows(TENANT_COLLECTION.hairAppointments, undefined, {
          field: 'startAt',
          from: new Date(now.getTime() - PAST_DAYS * 86_400_000).toISOString(),
          to: new Date(now.getTime() + FUTURE_DAYS * 86_400_000).toISOString(),
        }),
        this.store.rows(TENANT_COLLECTION.hairBranches),
      ]);
      const names = new Map(branches.map((b) => [b.id, str(b['name'])]));
      const person = [str(staff['firstName']), str(staff['lastName'])].filter(Boolean).join(' ') || 'Personel';
      const name = `${person} · Randevular`;
      return buildIcs(name, appointmentEvents(rows, staffId, names), now);
    });
  }
}
