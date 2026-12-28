/** Template keys the panel seeds into `beautySmsTemplates` (OdivonProBeauty core/sms/sms-demo-data.ts). */
export const CONFIRMATION_TEMPLATE_KEY = 'appointment_created';
export const REMINDER_TEMPLATE_PREFIX = 'appointment_reminder';

/** Used when a salon has the template switched on but left its text empty. */
export const DEFAULT_TEMPLATE_TEXT: Record<string, string> = {
  appointment_created:
    'Sayın {{musteri_adi}}, {{randevu_tarihi}} saat {{randevu_saati}} için {{hizmet_adi}} randevunuz oluşturulmuştur. {{sube_adi}} {{sube_telefon}}',
  appointment_reminder_24h:
    'Sayın {{musteri_adi}}, {{randevu_tarihi}} saat {{randevu_saati}} randevunuzu hatırlatırız. Gelemeyecekseniz lütfen {{sube_telefon}} numarasından bilgi veriniz. {{sube_adi}}',
  appointment_reminder_2h:
    'Sayın {{musteri_adi}}, {{hizmet_adi}} randevunuz bugün saat {{randevu_saati}}. Sizi bekliyoruz. {{sube_adi}}',
};

/** Replaces `{{name}}` (and `{name}`) placeholders; unknown ones become empty. */
export function renderTemplate(text: string, vars: Record<string, string>): string {
  return text
    .replace(/\{\{\s*(\w+)\s*\}\}|\{(\w+)\}/g, (_, a?: string, b?: string) => vars[(a ?? b) as string] ?? '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([.,!?])/g, '$1')
    .trim();
}

/** GSM-7 messages hold 160 characters (153 per part); Turkish characters force UCS-2 (70 / 67). */
export function smsParts(text: string): number {
  const unicode = /[^\x20-\x7E\n\r]/.test(text);
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  if (text.length <= single) return 1;
  return Math.ceil(text.length / multi);
}

/** `{{randevu_tarihi}}` / `{{randevu_saati}}` in the branch's time zone. */
export function formatInZone(iso: string, timeZone: string): { date: string; time: string } {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return { date: '', time: '' };
  const zone = timeZone || 'Europe/Istanbul';
  try {
    return {
      date: new Intl.DateTimeFormat('tr-TR', { timeZone: zone, day: '2-digit', month: '2-digit', year: 'numeric' }).format(at),
      time: new Intl.DateTimeFormat('tr-TR', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false }).format(at),
    };
  } catch {
    return formatInZone(iso, 'Europe/Istanbul');
  }
}
