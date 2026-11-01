import { Injectable, Logger, Optional } from '@nestjs/common';
import { TENANT_COLLECTION } from '../../../../shared/firebase/firestore-path';
import { TenantService } from '../../../tenant/tenant.service';
import { normalizePhone } from '../../shared/hair-phone';
import { HairDoc, HairStore } from '../../shared/hair-store';
import { str } from '../../shared/hair-tx';
import { HairWhatsAppService } from '../whatsapp/hair-whatsapp.service';
import { whatsAppTemplateNames } from '../whatsapp/whatsapp-provider';
import { HairSmsService } from './hair-sms.service';
import { renderSms, SmsTemplateKind } from './sms-templates';

const SMS_TYPE: Record<SmsTemplateKind, string> = {
  confirmation: 'appointmentConfirmation',
  reminder: 'appointmentReminder',
  cancellation: 'appointmentCancellation',
};

/**
 * Appointment messages from the tenant's templates. When the salon turned WhatsApp on and a
 * WhatsApp gateway is configured, the message goes there first and falls back to SMS if it fails.
 * Best effort: never throws, returns whether one channel delivered it.
 */
@Injectable()
export class HairAppointmentSmsService {
  private readonly logger = new Logger(HairAppointmentSmsService.name);

  constructor(
    private readonly store: HairStore,
    private readonly sms: HairSmsService,
    private readonly tenants: TenantService,
    @Optional() private readonly whatsapp?: HairWhatsAppService,
  ) {}

  /** At least one channel can send. */
  isConfigured(): boolean {
    return this.sms.isConfigured() || (this.whatsapp?.isConfigured() ?? false);
  }

  async notify(appointment: HairDoc, kind: SmsTemplateKind): Promise<boolean> {
    try {
      if (!this.isConfigured()) return false;
      const settings = await this.store.settings();
      const template = settings.smsTemplates[kind];
      const phone = normalizePhone(str(appointment['customerPhone']));
      if (!template?.enabled || !phone) return false;
      const vars = await this.vars(appointment);
      const text = renderSms(template.text, vars);

      if (settings.whatsappEnabled && this.whatsapp?.isConfigured()) {
        const sent = await this.whatsapp.send({
          to: phone,
          template: whatsAppTemplateNames()[kind],
          params: [vars['customerName'], vars['salonName'], vars['date'], vars['time']],
          preview: text,
          type: SMS_TYPE[kind],
          customerId: str(appointment['customerId']) || null,
          branchId: str(appointment['branchId']) || null,
          appointmentId: appointment.id,
        });
        if (sent.ok) return true;
      }

      if (!this.sms.isConfigured()) return false;
      const result = await this.sms.send({
        to: phone,
        text,
        type: SMS_TYPE[kind],
        customerId: str(appointment['customerId']) || null,
        branchId: str(appointment['branchId']) || null,
        appointmentId: appointment.id,
      });
      return result.ok;
    } catch (error) {
      this.logger.error(`Appointment SMS ${kind} failed for ${appointment.id}`, error as Error);
      return false;
    }
  }

  private async vars(appointment: HairDoc): Promise<Record<string, string>> {
    const [tenant, branch] = await Promise.all([
      this.tenants.getById(this.store.tenantId()).catch(() => null),
      this.store.find(TENANT_COLLECTION.hairBranches, str(appointment['branchId'])),
    ]);
    const services = Array.isArray(appointment['services']) ? (appointment['services'] as HairDoc[]) : [];
    const [y, m, d] = str(appointment['date']).split('-');
    return {
      customerName: str(appointment['customerName']),
      salonName: tenant?.name ?? '',
      branchName: str(branch?.['name']),
      date: d ? `${d}.${m}.${y}` : '',
      time: str(appointment['startTime']),
      staffName: str(appointment['staffName']),
      services: services.map((s) => str(s['serviceName'])).filter(Boolean).join(', '),
    };
  }
}
