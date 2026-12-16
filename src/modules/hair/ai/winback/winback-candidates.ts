import { HairDoc } from '../../shared/hair-store';
import { num, str } from '../../shared/hair-tx';

/** Customers are suggested once they are this much later than their own visit rhythm. */
export const WINBACK_DUE_RATIO = 1.2;
/** Never earlier than this many days after the last visit. */
export const WINBACK_MIN_DAYS = 14;
/** Older than this the customer is most likely gone for good; they are not listed. */
export const WINBACK_MAX_DAYS = 540;
/** A personal rhythm needs at least this many visits (two gaps); fewer → the salon default. */
const MIN_VISITS_FOR_RHYTHM = 3;
const MIN_INTERVAL = 7;
const MAX_INTERVAL = 180;
/** A customer messaged this recently is shown as "sent" and left out of bulk selection. */
export const WINBACK_COOLDOWN_DAYS = 21;

export type WinbackLevel = 'due' | 'risk' | 'lost';

export interface WinbackCandidate {
  customerId: string;
  name: string;
  firstName: string;
  phone: string;
  lastVisitDate: string;
  daysSince: number;
  /** Usual days between visits (personal median, or the salon's reengagementDays). */
  intervalDays: number;
  intervalBasis: 'personal' | 'salon';
  /** Days later than usual. */
  overdueDays: number;
  level: WinbackLevel;
  visits: number;
  totalSpent: number;
  avgTicket: number;
  topService?: string;
  favouriteStaff?: string;
  consentSms: boolean;
  consentCommercialIys: boolean;
  consentWhatsapp: boolean;
  lastWinbackAt?: string;
  recentlyMessaged: boolean;
}

export interface WinbackInput {
  today: string;
  /** settings.reengagementDays: used when a customer has too few visits for a rhythm. */
  defaultIntervalDays: number;
  customers: HairDoc[];
  /** Completed appointments (any age). */
  completed: HairDoc[];
  /** Customer ids that already have an open appointment today or later. */
  upcomingCustomerIds: Set<string>;
}

/**
 * "Kayıp müşteri" detection: each customer's own visit rhythm (median gap between completed
 * visits) against the days since their last visit. Customers with a future appointment, without a
 * phone, anonymised or passive are skipped. Most recoverable first: due/risk before lost, then value.
 */
export function winbackCandidates(input: WinbackInput): WinbackCandidate[] {
  const byCustomer = new Map<string, HairDoc[]>();
  for (const appointment of input.completed) {
    const id = str(appointment['customerId']);
    if (!id) continue;
    const list = byCustomer.get(id) ?? [];
    list.push(appointment);
    byCustomer.set(id, list);
  }

  const out: WinbackCandidate[] = [];
  for (const customer of input.customers) {
    if (customer['active'] === false || customer['anonymizedAt']) continue;
    const phone = str(customer['phone']);
    if (!phone || input.upcomingCustomerIds.has(customer.id)) continue;
    const history = byCustomer.get(customer.id) ?? [];
    const dates = [...new Set([...history.map((a) => str(a['date'])), str(customer['lastVisitDate'])].filter(Boolean))].sort();
    if (!dates.length) continue;
    const lastVisitDate = dates[dates.length - 1]!;
    const daysSince = daysBetween(lastVisitDate, input.today);

    const gaps = dates.slice(1).map((date, i) => daysBetween(dates[i]!, date)).filter((gap) => gap > 0);
    const personal = dates.length >= MIN_VISITS_FOR_RHYTHM && gaps.length >= 2;
    const intervalDays = personal
      ? clamp(Math.round(median(gaps)), MIN_INTERVAL, MAX_INTERVAL)
      : clamp(input.defaultIntervalDays || 30, MIN_INTERVAL, 365);

    if (daysSince < WINBACK_MIN_DAYS || daysSince > WINBACK_MAX_DAYS) continue;
    const ratio = daysSince / intervalDays;
    if (ratio < WINBACK_DUE_RATIO) continue;

    const visits = Math.max(num(customer['totalVisits']), dates.length);
    const totalSpent = num(customer['totalSpent']) || history.reduce((sum, a) => sum + num(a['totalPrice']), 0);
    const lastWinbackAt = str(customer['winbackSentAt']) || undefined;
    out.push({
      customerId: customer.id,
      name: `${str(customer['firstName'])} ${str(customer['lastName'])}`.trim(),
      firstName: str(customer['firstName']),
      phone,
      lastVisitDate,
      daysSince,
      intervalDays,
      intervalBasis: personal ? 'personal' : 'salon',
      overdueDays: daysSince - intervalDays,
      level: ratio < 2 ? 'due' : ratio < 4 ? 'risk' : 'lost',
      visits,
      totalSpent: Math.round(totalSpent * 100) / 100,
      avgTicket: visits ? Math.round((totalSpent / visits) * 100) / 100 : 0,
      topService: mostCommon(history.flatMap(serviceNames)),
      favouriteStaff: mostCommon(history.map((a) => str(a['staffName'])).filter(Boolean)),
      consentSms: customer['consentSms'] === true,
      consentCommercialIys: customer['consentCommercialIys'] === true,
      consentWhatsapp: customer['consentWhatsapp'] === true,
      lastWinbackAt,
      recentlyMessaged: Boolean(lastWinbackAt && daysBetween(lastWinbackAt.slice(0, 10), input.today) < WINBACK_COOLDOWN_DAYS),
    });
  }
  const rank: Record<WinbackLevel, number> = { due: 0, risk: 1, lost: 2 };
  return out.sort(
    (a, b) => rank[a.level] - rank[b.level] || b.avgTicket * b.visits - a.avgTicket * a.visits || a.daysSince - b.daysSince,
  );
}

/**
 * A ready message without AI: first name, usual service and booking link. Commercial SMS must
 * carry the business name and the İYS opt-out line, so both are appended.
 */
export function templateWinbackMessage(input: {
  firstName: string;
  salonName: string;
  topService?: string;
  offer?: string;
  bookingUrl?: string;
  channel: 'sms' | 'whatsapp';
}): string {
  const hello = input.firstName ? `Merhaba ${input.firstName},` : 'Merhaba,';
  const miss = input.topService
    ? `sizi bir süredir göremedik, ${input.topService.toLocaleLowerCase('tr-TR')} zamanınız gelmiş olabilir.`
    : 'sizi bir süredir göremedik, sizi yeniden ağırlamak isteriz.';
  const offer = input.offer ? ` ${input.offer.trim().replace(/\.?$/, '.')}` : '';
  const link = input.bookingUrl ? ` Randevu: ${input.bookingUrl}` : '';
  const body = `${hello} ${miss}${offer}${link} ${input.salonName}`.replace(/\s+/g, ' ').trim();
  return input.channel === 'sms' ? `${body} ${IYS_OPT_OUT}` : body;
}

/** Opt-out line for commercial SMS (İYS). */
export const IYS_OPT_OUT = 'SMS almamak için RET yazıp gönderin.';

function serviceNames(appointment: HairDoc): string[] {
  const lines = Array.isArray(appointment['services']) ? (appointment['services'] as HairDoc[]) : [];
  return lines.map((line) => str(line['serviceName'])).filter(Boolean);
}

function mostCommon(values: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | undefined;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
