import { escapeHtml } from './welcome-templates';

/** Sender name of every partner programme e-mail (address: `SMTP_FROM`, info@odivon.com). */
export const PARTNER_MAIL_BRAND = 'Odivon Satış Ortaklığı';

export interface PartnerMailInput {
  subject: string;
  /** Inbox preview line; hidden in the message itself. */
  preview?: string;
  heading: string;
  /** Paragraphs above the button, plain text. */
  body: readonly string[];
  rows?: ReadonlyArray<readonly [label: string, value: string]>;
  cta?: { url: string; label: string } | null;
  /** What happens next, in order; shown numbered below the button. */
  steps?: readonly string[];
  /** Small print under the content: validity of the link, why the message was sent. */
  note?: string;
}

const FONT = "Geist, Inter, 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif";

/**
 * Partner programme e-mail in the look of odivon.com. Tables and inline styles only (Outlook), light
 * colours in every client, and the button's address written out for clients that block buttons.
 */
export function buildPartnerEmail(input: PartnerMailInput): { brand: string; subject: string; html: string } {
  const subject = input.subject.replace(/[\r\n]+/g, ' ').trim();
  const url = input.cta && /^https?:\/\//i.test(input.cta.url) ? escapeHtml(input.cta.url) : null;

  const paragraphs = input.body
    .map((text) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.65;color:#3f4960;">${escapeHtml(text)}</p>`)
    .join('');

  const rows = (input.rows ?? [])
    .filter(([, value]) => value?.trim())
    .map(
      ([label, value], index) =>
        `<tr><td style="padding:12px 16px;${index ? 'border-top:1px solid #e3dcf5;' : ''}font-size:13px;color:#5f6a80;vertical-align:top;">${escapeHtml(label)}</td><td align="right" style="padding:12px 16px;${index ? 'border-top:1px solid #e3dcf5;' : ''}font-size:15px;font-weight:600;color:#182039;word-break:break-word;">${escapeHtml(value)}</td></tr>`,
    )
    .join('');

  const button = url
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:26px 0 14px;"><tr><td bgcolor="#6842c7" style="border-radius:10px;"><a href="${url}" target="_blank" style="display:inline-block;padding:15px 28px;font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(input.cta!.label)}</a></td></tr></table>
              <p style="margin:0;font-size:13px;line-height:1.6;color:#5f6a80;">Düğme açılmıyorsa bu adresi tarayıcınıza yapıştırın:<br><a href="${url}" target="_blank" style="color:#6842c7;word-break:break-all;">${url}</a></p>`
    : '';

  const steps = (input.steps ?? [])
    .map(
      (text, index) =>
        `<tr><td width="30" style="padding:7px 0;font-size:15px;font-weight:600;color:#6842c7;vertical-align:top;">${index + 1}.</td><td style="padding:7px 0;font-size:15px;line-height:1.55;color:#3f4960;">${escapeHtml(text)}</td></tr>`,
    )
    .join('');

  const html = `
<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f3f0fa;font-family:${FONT};color:#182039;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(input.preview ?? input.body[0] ?? '')}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#f3f0fa">
    <tr>
      <td align="center" style="padding:36px 16px;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;">
          <tr>
            <td style="padding:0 4px 20px;font-size:27px;font-weight:700;letter-spacing:-1.4px;"><a href="https://odivon.com" target="_blank" style="color:#182039;text-decoration:none;">odivon<span style="color:#6842c7;">.</span></a></td>
          </tr>
          <tr>
            <td bgcolor="#ffffff" style="padding:36px 32px;border:1px solid #dfd8ef;border-radius:18px;">
              <h1 style="margin:0 0 16px;font-size:27px;line-height:1.2;letter-spacing:-0.7px;font-weight:600;color:#182039;">${escapeHtml(input.heading)}</h1>
              ${paragraphs}
              ${rows ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#f8f6fd" style="margin:20px 0 0;border-radius:12px;">${rows}</table>` : ''}
              ${button}
              ${steps ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:26px 0 0;border-top:1px solid #e7e2f2;"><tr><td colspan="2" style="padding:20px 0 6px;font-size:15px;font-weight:600;color:#182039;">Sonraki adımlar</td></tr>${steps}</table>` : ''}
              ${input.note ? `<p style="margin:24px 0 0;font-size:13px;line-height:1.6;color:#5f6a80;">${escapeHtml(input.note)}</p>` : ''}
            </td>
          </tr>
          <tr>
            <td style="padding:20px 4px 0;font-size:13px;line-height:1.6;color:#5f6a80;">Sorunuz varsa bu e-postayı yanıtlayın veya <a href="mailto:info@odivon.com" style="color:#6842c7;">info@odivon.com</a> adresine yazın.</td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

  return { brand: PARTNER_MAIL_BRAND, subject, html };
}
