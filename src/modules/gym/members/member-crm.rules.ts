import { BaseDocument } from '../../../shared/firestore/base-document';

export type MemberMessageChannel = 'email' | 'sms' | 'whatsapp' | 'phone' | 'in_app';
export type MemberMessageKind = 'welcome' | 'contact' | 'reminder';

/** A `gymMemberMessages` document: one thing staff or the system sent to a member. */
export interface MemberMessageDoc extends BaseDocument {
  memberId: string;
  channel: Exclude<MemberMessageChannel, 'in_app'>;
  kind: Exclude<MemberMessageKind, 'reminder'>;
  to: string | null;
  subject: string | null;
  body?: string | null;
  status: 'sent' | 'failed' | 'opened';
  error: string | null;
  trigger: 'signup' | 'manual';
  passwordReset?: boolean;
  withCredentials?: boolean;
  actorEmail: string | null;
}

/** The fields of a `gymReminders` document the CRM tab reads. */
export interface ReminderLogDoc extends BaseDocument {
  type: string;
  userId: string;
  phone: string | null;
  title: string;
  body: string;
  inApp: boolean;
  sms: 'disabled' | 'no_phone' | 'sent' | 'failed';
}

export type MemberCrmStatus = 'sent' | 'failed' | 'opened' | 'skipped';

export interface MemberCrmEntry {
  id: string;
  at: string;
  channel: MemberMessageChannel;
  kind: MemberMessageKind;
  /** Reminder type (membership_expiring, debt_overdue, inactive_member, birthday…); null otherwise. */
  type: string | null;
  to: string | null;
  subject: string | null;
  body: string | null;
  status: MemberCrmStatus;
  error: string | null;
  trigger: 'signup' | 'manual' | 'system';
  passwordReset: boolean;
  withCredentials: boolean;
  actorEmail: string | null;
  /** Only a welcome e-mail can be sent again. */
  resendable: boolean;
}

/**
 * One member's messages, newest first: logged messages as they are, and each automatic reminder
 * as an in-app notice plus (when SMS was on for that run) an SMS row with its delivery status.
 */
export function crmTimeline(messages: MemberMessageDoc[], reminders: ReminderLogDoc[]): MemberCrmEntry[] {
  const rows: MemberCrmEntry[] = messages.map((m) => ({
    id: m.id,
    at: m.createdAt,
    channel: m.channel,
    kind: m.kind,
    type: null,
    to: m.to ?? null,
    subject: m.subject ?? null,
    body: m.body ?? null,
    status: m.status,
    error: m.error ?? null,
    trigger: m.trigger,
    passwordReset: m.passwordReset === true,
    withCredentials: m.withCredentials === true,
    actorEmail: m.actorEmail ?? null,
    resendable: m.channel === 'email' && m.kind === 'welcome',
  }));
  for (const r of reminders) {
    const base = {
      at: r.createdAt,
      kind: 'reminder' as const,
      type: r.type,
      subject: r.title ?? null,
      body: r.body ?? null,
      trigger: 'system' as const,
      passwordReset: false,
      withCredentials: false,
      actorEmail: null,
      resendable: false,
    };
    if (r.inApp !== false) {
      rows.push({ ...base, id: `${r.id}:in_app`, channel: 'in_app', to: null, status: 'sent', error: null });
    }
    if (r.sms && r.sms !== 'disabled') {
      rows.push({
        ...base,
        id: `${r.id}:sms`,
        channel: 'sms',
        to: r.phone ?? null,
        status: r.sms === 'sent' ? 'sent' : r.sms === 'failed' ? 'failed' : 'skipped',
        error: r.sms === 'no_phone' ? 'no_phone' : null,
      });
    }
  }
  return rows.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '') || b.id.localeCompare(a.id));
}

const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

/** A 10-character temporary password without look-alike characters (0/O, 1/l/I). */
export function generateTemporaryPassword(length = 10): string {
  const bytes = new Uint32Array(length);
  globalThis.crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => PASSWORD_ALPHABET[b % PASSWORD_ALPHABET.length]);
  // Firebase accepts any 6+ chars; keep at least one digit so it reads as a password.
  if (!chars.some((c) => /\d/.test(c))) chars[length - 1] = String(bytes[0] % 8 + 2);
  return chars.join('');
}
