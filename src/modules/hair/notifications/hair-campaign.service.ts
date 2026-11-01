import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { TENANT_COLLECTION } from '../../../shared/firebase/firestore-path';
import { addDays } from '../shared/appointment-plan';
import { hairInvalid, hairPrecondition } from '../shared/hair-errors';
import { normalizePhone } from '../shared/hair-phone';
import { HairDoc, HairStore } from '../shared/hair-store';
import { dateIdInTz } from '../shared/hair-time';
import { str } from '../shared/hair-tx';
import { CampaignAudience, SmsCampaignDto } from './campaign.dto';
import { HairSmsService } from './sms/hair-sms.service';

/** At most this many recipients per campaign request. */
export const MAX_CAMPAIGN_RECIPIENTS = 2000;

/**
 * Bulk SMS (ticari ileti). Only customers with İYS commercial consent are included; the gateway
 * also checks İYS (Netgsm `iysfilter`), so numbers that refused there are not messaged either.
 */
@Injectable()
export class HairCampaignService {
  constructor(
    private readonly store: HairStore,
    private readonly sms: HairSmsService,
  ) {}

  async send(dto: SmsCampaignDto) {
    await this.store.actorOrThrow();
    const settings = await this.store.settings();
    const customers = (await this.store.rows(TENANT_COLLECTION.hairCustomers)).filter((c) => c['active'] !== false);
    const today = dateIdInTz(settings.timezone);
    const target = pickAudience(customers, dto.audience, {
      customerIds: dto.customerIds,
      lapseDate: addDays(today, -settings.reengagementDays),
    });
    const recipients = campaignRecipients(target);
    const summary = {
      audienceCount: target.length,
      recipients: recipients.length,
      withoutConsent: target.length - recipients.length,
    };
    if (dto.dryRun) return { ...summary, sent: 0, failed: 0 };
    const text = dto.text?.trim();
    if (!text) throw hairInvalid('Mesaj metni boş olamaz.');
    if (!this.sms.isConfigured()) throw hairPrecondition('SMS sağlayıcısı bağlı değil.');
    if (!recipients.length) throw hairPrecondition('İYS izni olan alıcı yok.');
    if (recipients.length > MAX_CAMPAIGN_RECIPIENTS) {
      throw hairPrecondition(`Tek seferde en fazla ${MAX_CAMPAIGN_RECIPIENTS} kişiye gönderilebilir.`);
    }
    const campaignId = randomUUID();
    const result = await this.sms.sendCampaign({ campaignId, text, recipients });
    await this.store.audit('hairCampaigns', 'create', campaignId, null, {
      audience: dto.audience,
      recipients: recipients.length,
      sent: result.sent,
      failed: result.failed,
      text,
    });
    return { ...summary, campaignId, sent: result.sent, failed: result.failed, error: result.error };
  }
}

export function pickAudience(
  customers: HairDoc[],
  audience: CampaignAudience,
  options: { customerIds?: string[]; lapseDate: string },
): HairDoc[] {
  if (audience === 'selected') {
    const ids = new Set(options.customerIds ?? []);
    return customers.filter((c) => ids.has(c.id));
  }
  if (audience === 'lapsed') {
    return customers.filter((c) => str(c['lastVisitDate']) && str(c['lastVisitDate']) < options.lapseDate);
  }
  return customers;
}

/** Customers with İYS commercial consent and a valid phone, one entry per phone. */
export function campaignRecipients(customers: HairDoc[]): { to: string; customerId: string }[] {
  const seen = new Set<string>();
  const out: { to: string; customerId: string }[] = [];
  for (const c of customers) {
    if (c['consentCommercialIys'] !== true) continue;
    const to = normalizePhone(str(c['phone']));
    if (!to || seen.has(to)) continue;
    seen.add(to);
    out.push({ to, customerId: c.id });
  }
  return out;
}
