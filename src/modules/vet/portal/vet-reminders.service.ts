import { Injectable, Logger } from '@nestjs/common';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { ROOT_COLLECTION, TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { isDeleted } from '../../../shared/firestore/base-document';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { Appointment } from '../appointments/entities/appointment.entity';
import { ClinicParametersRepository } from '../clinic/parameters/clinic-parameters.repository';
import { CustomersRepository } from '../customers/customers.repository';
import { VaccineSchedule } from '../definitions/vaccine-schedules/vaccine-schedule.entity';
import { PatientsRepository } from '../patients/patients.repository';
import { clinicDateTimeText, clinicDay, clinicInstant } from './booking-slots';
import { VetNotificationsService } from './vet-notifications.service';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The job runs hourly; looking back further covers a missed run. */
const LOOKBACK_MS = 3 * HOUR_MS;
/** Vaccine reminders go out in the clinic's morning, this many days before the due date. */
const VACCINE_HOUR = 10;
const VACCINE_DAYS_BEFORE = [3, 0];

/** Hourly job: appointment and vaccine reminders to pet owners who use the mobile app. */
@Injectable()
export class VetRemindersService {
  private readonly logger = new Logger(VetRemindersService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
    private readonly parameters: ClinicParametersRepository,
    private readonly customers: CustomersRepository,
    private readonly patients: PatientsRepository,
    private readonly notifications: VetNotificationsService,
  ) {}

  async runAllTenants(now = new Date()): Promise<number> {
    const tenants = await this.firebase.db
      .collection(ROOT_COLLECTION.tenants)
      .where('modules', 'array-contains', 'vet')
      .get();
    let sent = 0;
    for (const doc of tenants.docs) {
      const { status } = doc.data() as { status?: string };
      if (status && status !== 'active') continue;
      try {
        sent += await this.tenantContext.run(
          { tenantId: doc.id, userId: 'system', role: 'owner', modules: ['vet'], email: '' },
          () => this.runForTenant(now),
        );
      } catch (error) {
        this.logger.error(`Vet reminders failed for tenant ${doc.id}`, error as Error);
      }
    }
    if (sent) this.logger.log(`Vet reminders: ${sent} sent`);
    return sent;
  }

  async runForTenant(now = new Date()): Promise<number> {
    // One read for the clinics that do not use the app yet.
    const anyOwner = await this.collection(TENANT_COLLECTION.customers).where('portalAccess', '==', true).limit(1).get();
    if (anyOwner.empty) return 0;
    const appointments = await this.appointmentReminders(now);
    return appointments + (clinicHour(now) === VACCINE_HOUR ? await this.vaccineReminders(now) : 0);
  }

  private async appointmentReminders(now: Date): Promise<number> {
    const { appointmentReminderHours: hours } = await this.parameters.getOrCreate();
    if (!(hours > 0)) return 0;
    const to = now.getTime() + hours * HOUR_MS;
    const from = Math.max(now.getTime(), to - LOOKBACK_MS);
    const due = (await this.between<Appointment>(TENANT_COLLECTION.appointments, 'beginAt', from, to)).filter(
      (item) => item.status === 'scheduled',
    );
    return this.send(due, (item, petName) => ({
      // The time is part of the id: a moved appointment is announced again.
      id: `appointment-${item.id}-${Date.parse(item.beginAt)}`,
      type: 'appointment_reminder' as const,
      title: 'Randevu hatırlatması',
      body: `${petName} için ${clinicDateTimeText(item.beginAt)}`,
      data: { appointmentId: item.id },
    }));
  }

  private async vaccineReminders(now: Date): Promise<number> {
    let sent = 0;
    for (const days of VACCINE_DAYS_BEFORE) {
      const day = clinicDay(new Date(now.getTime() + days * DAY_MS));
      const from = clinicInstant(day, '00:00').getTime();
      const due = (
        await this.between<VaccineSchedule>(TENANT_COLLECTION.vaccineSchedules, 'dueAt', from, from + DAY_MS)
      ).filter((item) => !item.done);
      sent += await this.send(due, (item, petName) => ({
        id: `vaccine-${item.id}-${day}-${days}`,
        type: 'vaccine_reminder' as const,
        title: 'Aşı hatırlatması',
        body: days === 0 ? `${petName}: ${item.vaccineName} aşısının günü bugün.` : `${petName}: ${item.vaccineName} aşısına ${days} gün kaldı.`,
        data: { patientId: item.patientId },
      }));
    }
    return sent;
  }

  private async send<T extends { customerId: string; patientId: string }>(
    items: T[],
    message: (item: T, petName: string) => Parameters<VetNotificationsService['notifyOwner']>[1],
  ): Promise<number> {
    if (!items.length) return 0;
    const [customers, pets] = await Promise.all([
      this.customers.findByIds(items.map((item) => item.customerId)),
      this.patients.findByIds(items.map((item) => item.patientId)),
    ]);
    let sent = 0;
    for (const item of items) {
      const pet = pets.get(item.patientId);
      // Inactive pets (usually deceased) must not produce reminders.
      if (!pet || pet.active === false) continue;
      if (await this.notifications.notifyOwner(customers.get(item.customerId), message(item, pet.name))) sent += 1;
    }
    return sent;
  }

  private async between<T extends { deletedAt: string | null }>(
    collection: string,
    field: string,
    from: number,
    to: number,
  ): Promise<T[]> {
    const snapshot = await this.collection(collection)
      .where(field, '>=', new Date(from).toISOString())
      .where(field, '<', new Date(to).toISOString())
      .get();
    return snapshot.docs.map((doc) => doc.data() as T).filter((item) => !isDeleted(item));
  }

  private collection(name: string) {
    return this.firebase.db.collection(tenantCollectionPath(this.tenantContext.getTenantId(), name));
  }
}

function clinicHour(now: Date): number {
  return Number(now.toLocaleString('en-GB', { timeZone: 'Europe/Istanbul', hour: '2-digit', hour12: false }));
}
