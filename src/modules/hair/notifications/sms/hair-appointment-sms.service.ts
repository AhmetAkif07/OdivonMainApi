import { Injectable, Logger, Optional } from '@nestjs/common';
import { TENANT_COLLECTION } from '../../../../shared/firebase/firestore-path';
import { TenantService } from '../../../tenant/tenant.service';
import { normalizePhone } from '../../shared/hair-phone';
import { HairDoc, HairStore } from '../../shared/hair-store';
import { str } from '../../shared/hair-tx';
import { buildAppointmentEmail } from '../email/appointment-email';
import { HairEmailService, validEmail } from '../email/hair-email.service';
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
    @Optional() private readonly email?: HairEmailService,
  ) {}

  /** At least one channel can send. */
  isConfigured(): boolean {
    return (
      this.sms.isConfigured() ||
      (this.whatsapp?.isConfigured() ?? false) ||
      (this.email?.isConfigured() ?? false)
    );
  }

  /**
   * Sends the appointment message by WhatsApp (falling back to SMS) and, when the salon turned
   * e-mail on and the customer has an address, also by e-mail. True when any channel delivered it.
   */
  async notify(appointment: HairDoc, kind: SmsTemplateKind): Promise<boolean> {
    try {
      if (!this.isConfigured()) return false;
      const settings = await this.store.settings();
      const template = settings.smsTemplates[kind];
      if (!template?.enabled) return false;
      const vars = await this.vars(appointment);
      const text = renderSms(template.text, vars);
      const [phoneSent, emailSent] = await Promise.all([
        this.notifyPhone(appointment, kind, text, vars, settings.whatsappEnabled),
        settings.emailNotificationsEnabled
          ? this.notifyEmail(appointment, kind, text, vars)
          : Promise.resolve(false),
      ]);
      return phoneSent || emailSent;
    } catch (error) {
      this.logger.error(`Appointment message ${kind} failed for ${appointment.id}`, error as Error);
      return false;
    }
  }

  private async notifyEmail(
    appointment: HairDoc,
    kind: SmsTemplateKind,
    text: string,
    vars: Record<string, string>,
  ): Promise<boolean> {
    if (!this.email?.isConfigured()) return false;
    const customerId = str(appointment['customerId']);
    const customer = customerId
      ? await this.store.find(TENANT_COLLECTION.hairCustomers, customerId)
      : null;
    if (customer?.['consentEmail'] === false) return false;
    const to = (str(customer?.['email']) || str(appointment['customerEmail'])).trim().toLowerCase();
    if (!to || !validEmail(to)) return false;
    const { subject, html } = buildAppointmentEmail(kind, text, vars);
    return this.email.send({
      to,
      fromName: vars['salonName'] || 'Odivon',
      subject,
      html,
      preview: text,
      type: SMS_TYPE[kind],
      customerId: customerId || null,
      branchId: str(appointment['branchId']) || null,
      appointmentId: appointment.id,
    });
  }

  private async notifyPhone(
    appointment: HairDoc,
    kind: SmsTemplateKind,
    text: string,
    vars: Record<string, string>,
    whatsappEnabled: boolean,
  ): Promise<boolean> {
    const phone = normalizePhone(str(appointment['customerPhone']));
    if (!phone) return false;

    if (whatsappEnabled && this.whatsapp?.isConfigured()) {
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
  }

  private async vars(appointment: HairDoc): Promise<Record<string, string>> {
    const [tenant, branch] = await Promise.all([
      this.tenants.getById(this.store.tenantId()).catch(() => null),
      this.store.find(TENANT_COLLECTION.hairBranches, str(appointment['branchId'])),
    ]);
    const services = Array.isArray(appointment['services'])
      ? (appointment['services'] as HairDoc[])
      : [];
    const [y, m, d] = str(appointment['date']).split('-');
    return {
      customerName: str(appointment['customerName']),
      salonName: tenant?.name ?? '',
      branchName: str(branch?.['name']),
      date: d ? `${d}.${m}.${y}` : '',
      time: str(appointment['startTime']),
      staffName: str(appointment['staffName']),
      branchAddress: str(branch?.['address']),
      branchPhone: str(branch?.['phone']),
      services: services
        .map((s) => str(s['serviceName']))
        .filter(Boolean)
        .join(', '),
    };
  }
}
