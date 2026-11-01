import { SmsTemplateKind } from '../sms/sms-templates';

const SUBJECT: Record<SmsTemplateKind, string> = {
  confirmation: 'Randevunuz onaylandı',
  reminder: 'Randevu hatırlatması',
  cancellation: 'Randevunuz iptal edildi',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Subject and HTML of an appointment e-mail; `text` is the salon's rendered SMS template. */
export function buildAppointmentEmail(kind: SmsTemplateKind, text: string, vars: Record<string, string>) {
  const salon = vars['salonName'] || 'Salon';
  const rows: [string, string][] = [
    ['Tarih', `${vars['date'] ?? ''} ${vars['time'] ?? ''}`.trim()],
    ['Şube', vars['branchName'] ?? ''],
    ['Hizmet', vars['services'] ?? ''],
    ['Uzman', vars['staffName'] ?? ''],
    ['Adres', vars['branchAddress'] ?? ''],
    ['Telefon', vars['branchPhone'] ?? ''],
  ];
  const details = rows
    .filter(([, v]) => v)
    .map(
      ([k, v]) =>
        `<tr><td style="padding:6px 0;color:#64748b;font-size:13px;width:90px">${k}</td><td style="padding:6px 0;color:#0f172a;font-size:14px;font-weight:600">${escapeHtml(v)}</td></tr>`,
    )
    .join('');
  const accent = kind === 'cancellation' ? '#e11d48' : '#4f46e5';
  const html = `<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:28px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#fff;border:1px solid #e2e8f0;border-radius:18px;overflow:hidden">
<tr><td style="background:${accent};padding:22px 26px;color:#fff"><div style="font-size:12px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;opacity:.85">${escapeHtml(salon)}</div><div style="font-size:20px;font-weight:800;margin-top:6px">${SUBJECT[kind]}</div></td></tr>
<tr><td style="padding:22px 26px"><p style="margin:0 0 16px;color:#334155;font-size:15px;line-height:1.55">${escapeHtml(text)}</p>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-top:1px solid #e2e8f0;padding-top:8px">${details}</table></td></tr>
<tr><td style="padding:14px 26px;background:#f8fafc;color:#94a3b8;font-size:11px">Bu e-posta ${escapeHtml(salon)} tarafından randevunuzla ilgili gönderilmiştir.</td></tr>
</table></td></tr></table></body></html>`;
  return { subject: `${salon}: ${SUBJECT[kind]}`, html };
}
