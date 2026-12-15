/** Placeholders an admin can use in campaign subjects and bodies. */
export interface TemplateVars {
  tenantName?: string | null;
  name?: string | null;
  email?: string | null;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Replaces {{isletme}}, {{ad}} and {{email}} (English aliases too). Values are HTML-escaped when `html`. */
export function renderPlaceholders(template: string, vars: TemplateVars, html: boolean): string {
  const values: Record<string, string> = {
    isletme: vars.tenantName || '',
    tenant: vars.tenantName || '',
    ad: vars.name || vars.tenantName || '',
    name: vars.name || vars.tenantName || '',
    email: vars.email || '',
  };
  return template.replace(/\{\{\s*([a-zA-ZçğıöşüÇĞİÖŞÜ]+)\s*\}\}/g, (match, key: string) => {
    const normalized = key.toLocaleLowerCase('tr-TR').replace(/ş/g, 's').replace(/ı/g, 'i');
    const value = values[normalized];
    if (value === undefined) return match;
    return html ? escapeHtml(value) : value;
  });
}

/** Plain text typed in the panel becomes paragraphs; links stay clickable. */
export function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((para) => {
      const escaped = escapeHtml(para.trim()).replace(/\n/g, '<br>');
      const linked = escaped.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:#4f46e5">$1</a>');
      return linked ? `<p style="margin:0 0 14px">${linked}</p>` : '';
    })
    .join('');
}

/** Branded wrapper used for campaign and notification mails. */
export function wrapEmailLayout(input: { bodyHtml: string; preheader?: string; ctaUrl?: string | null; ctaLabel?: string | null }): string {
  const cta =
    input.ctaUrl && /^https?:\/\//i.test(input.ctaUrl)
      ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:26px 0 4px"><tr><td style="border-radius:10px;background:#0f172a"><a href="${escapeHtml(input.ctaUrl)}" style="display:inline-block;padding:13px 26px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;letter-spacing:.1px">${escapeHtml(input.ctaLabel || 'Detayları Gör')} &rarr;</a></td></tr></table>`
      : '';
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;-webkit-font-smoothing:antialiased">
<span style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(input.preheader || '')}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:28px 14px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border:1px solid #e2e8f0;border-radius:18px;overflow:hidden">
<tr><td style="padding:18px 28px;border-bottom:1px solid #f1f5f9;background:#ffffff">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="font-size:15px;font-weight:900;letter-spacing:1.6px;color:#0f172a">ODIVON</td>
<td align="right" style="font-size:11px;font-weight:600;letter-spacing:.4px;color:#64748b">İşletme Yönetim Platformu</td>
</tr></table>
</td></tr>
<tr><td style="padding:28px 28px 24px;font-size:14px;line-height:1.65;color:#334155">${input.bodyHtml}${cta}</td></tr>
<tr><td style="padding:18px 28px;background:#f8fafc;border-top:1px solid #f1f5f9;color:#64748b;font-size:12px;line-height:1.55">
<div style="font-weight:600;color:#475569;margin-bottom:2px">Odivon Teknoloji · <a href="https://odivon.com" style="color:#475569;text-decoration:none">odivon.com</a></div>
Bu e-posta işletmenize yönelik tanıtım amacıyla gönderilmiştir. Sorularınız veya demo talebiniz için doğrudan yanıtlayabilirsiniz.
</td></tr>
</table></td></tr></table></body></html>`;
}
