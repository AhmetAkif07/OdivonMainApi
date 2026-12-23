import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { liveData } from '../../../shared/firestore/live-docs';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { TenantService } from '../../tenant/tenant.service';
import { AppointmentsRepository } from '../appointments/appointments.repository';
import { Appointment } from '../appointments/entities/appointment.entity';
import { BranchesRepository } from '../branches/branches.repository';
import { CustomerPortalAccountsService } from '../customers/customer-portal-accounts.service';
import { CustomersRepository } from '../customers/customers.repository';
import { Customer } from '../customers/entities/customer.entity';
import { VaccineSchedule } from '../definitions/vaccine-schedules/vaccine-schedule.entity';
import { Examination } from '../examinations/entities/examination.entity';
import { Patient } from '../patients/entities/patient.entity';
import { PatientsRepository } from '../patients/patients.repository';
import { vaccineView } from '../patients/vaccine-view';
import { AppointmentRequestsService } from './appointment-requests.service';
import { clinicDateTimeText } from './booking-slots';
import { CreateAppointmentRequestDto } from './vet-portal.dto';
import { VetAppointmentRequest } from './vet-portal.entity';
import { VetNotificationsService } from './vet-notifications.service';

const DAY_MS = 86_400_000;

/**
 * What a pet owner sees and does in the mobile app. The customer comes from the signed-in profile,
 * never from the request, and every answer lists its fields one by one: clinic notes, discounts,
 * prices and staff ids are not part of it.
 */
@Injectable()
export class VetPortalService {
  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
    private readonly tenants: TenantService,
    private readonly branches: BranchesRepository,
    private readonly customers: CustomersRepository,
    private readonly accounts: CustomerPortalAccountsService,
    private readonly patients: PatientsRepository,
    private readonly appointments: AppointmentsRepository,
    private readonly requests: AppointmentRequestsService,
    private readonly notifications: VetNotificationsService,
  ) {}

  /** The signed-in owner's customer record; closed, archived and replaced accounts are turned away. */
  async owner(): Promise<Customer> {
    const { vetCustomerId, userId } = this.tenantContext.getStore();
    const customer = vetCustomerId ? await this.customers.findById(vetCustomerId) : null;
    if (!customer || customer.isArchive || !customer.portalAccess || customer.portalUid !== userId) {
      throw new AppException(
        ErrorCode.VET_PORTAL_FORBIDDEN,
        'Mobil uygulama erişiminiz kapalı. Kliniğinizle iletişime geçin.',
      );
    }
    return customer;
  }

  async me() {
    const customer = await this.owner();
    await this.touchLogin(customer);
    const [tenant, branch, pets, vaccines, appointments, requests, inbox] = await Promise.all([
      this.tenants.getById(this.tenantContext.getTenantId()),
      this.branch(customer),
      this.pets(customer),
      this.byCustomer<VaccineSchedule>(TENANT_COLLECTION.vaccineSchedules, customer.id),
      this.byCustomer<Appointment>(TENANT_COLLECTION.appointments, customer.id),
      this.requests.listForCustomer(customer.id),
      this.notifications.inbox(customer.id),
    ]);
    const now = new Date().toISOString();
    const names = petNames(pets);
    const next = appointments
      .filter((item) => item.status === 'scheduled' && item.endAt >= now)
      .sort((left, right) => left.beginAt.localeCompare(right.beginAt))[0];
    return {
      customer: {
        id: customer.id,
        firstName: customer.firstName,
        lastName: customer.lastName,
        phone: customer.phone,
        email: customer.email,
      },
      clinic: {
        name: tenant.name,
        logoUrl: tenant.logoUrl ?? null,
        phone: branch?.phone ?? null,
        address: branch ? [branch.address, branch.district, branch.city].filter(Boolean).join(', ') : null,
      },
      petCount: pets.length,
      nextAppointment: next ? appointmentView(next, names) : null,
      // Vaccines still to be done, the most urgent first (overdue ones included).
      dueVaccines: vaccines
        .filter((item) => !item.done && names.has(item.patientId))
        .sort((left, right) => left.dueAt.localeCompare(right.dueAt))
        .slice(0, 5)
        .map((item) => ({ ...vaccineView(item), patientId: item.patientId, patientName: names.get(item.patientId) })),
      pendingRequests: requests.filter((item) => item.status === 'pending').length,
      unreadNotifications: inbox.unread,
    };
  }

  async listPets() {
    return (await this.pets(await this.owner())).map(petView);
  }

  async pet(id: string) {
    const patient = await this.ownPet(await this.owner(), id);
    const [vaccines, examinations] = await Promise.all([
      this.byPatient<VaccineSchedule>(TENANT_COLLECTION.vaccineSchedules, patient.id),
      this.byPatient<Examination>(TENANT_COLLECTION.examinations, patient.id),
    ]);
    return {
      ...petView(patient),
      vaccines: vaccines
        .sort((left, right) => right.dueAt.localeCompare(left.dueAt))
        .map((item) => vaccineView(item)),
      // Drafts are the vet's working copy; a pet that changed owners keeps the old owner's visits private.
      examinations: examinations
        .filter((item) => item.status === 'completed' && item.customerId === patient.customerId)
        .sort((left, right) => right.date.localeCompare(left.date))
        .map((item) => ({
          id: item.id,
          date: item.date,
          complaint: item.complaint,
          diagnosis: item.diagnosis ?? null,
          treatment: item.treatment,
          weight: item.vitals?.weight ?? null,
          temperature: item.vitals?.temp ?? null,
        })),
    };
  }

  async listAppointments() {
    const customer = await this.owner();
    const [pets, appointments, requests] = await Promise.all([
      this.pets(customer),
      this.byCustomer<Appointment>(TENANT_COLLECTION.appointments, customer.id),
      this.requests.listForCustomer(customer.id),
    ]);
    const names = petNames(pets);
    return {
      appointments: appointments
        .sort((left, right) => right.beginAt.localeCompare(left.beginAt))
        .map((item) => appointmentView(item, names)),
      // Approved requests already show up as appointments.
      requests: requests
        .filter((item) => item.status !== 'approved')
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .map(requestView),
    };
  }

  async slots(date: string) {
    await this.owner();
    return { date, slots: await this.requests.slots(date) };
  }

  async requestAppointment(dto: CreateAppointmentRequestDto) {
    const customer = await this.owner();
    const patient = await this.ownPet(customer, dto.patientId);
    return requestView(await this.requests.create(customer, patient, dto));
  }

  async cancelRequest(id: string) {
    const customer = await this.owner();
    return requestView(await this.requests.cancelByOwner(customer.id, id));
  }

  async cancelAppointment(id: string) {
    const customer = await this.owner();
    const appointment = await this.appointments.findById(id);
    if (!appointment || appointment.customerId !== customer.id) {
      throw new AppException(ErrorCode.APPOINTMENT_NOT_FOUND, 'Randevu bulunamadı.');
    }
    if (appointment.status !== 'scheduled' || appointment.beginAt <= new Date().toISOString()) {
      throw new AppException(ErrorCode.INVALID_STATUS, 'Bu randevu artık iptal edilemez.');
    }
    const updated = await this.appointments.updateStatus(id, 'cancelled');
    const names = petNames(await this.pets(customer));
    this.notifications.notifyStaff({
      type: 'appointment_cancelled',
      title: 'Müşteri randevusunu iptal etti',
      body: `${customer.firstName} ${customer.lastName}, ${names.get(updated.patientId) ?? ''} ${clinicDateTimeText(updated.beginAt)}`,
      data: { appointmentId: updated.id },
    });
    return appointmentView(updated, names);
  }

  async deleteAccount() {
    await this.accounts.remove(await this.owner());
    return { deleted: true };
  }

  // ---------- helpers ----------

  private collection(name: string) {
    return this.firebase.db.collection(tenantCollectionPath(this.tenantContext.getTenantId(), name));
  }

  private byCustomer<T>(collection: string, customerId: string): Promise<T[]> {
    return liveData<T>(this.collection(collection), (query) => query.where('customerId', '==', customerId));
  }

  private byPatient<T>(collection: string, patientId: string): Promise<T[]> {
    return liveData<T>(this.collection(collection), (query) => query.where('patientId', '==', patientId));
  }

  private async pets(customer: Customer): Promise<Patient[]> {
    return (await this.patients.findByCustomerIds([customer.id])).get(customer.id) ?? [];
  }

  private async ownPet(customer: Customer, id: string): Promise<Patient> {
    const patient = await this.patients.findById(id);
    if (!patient || patient.customerId !== customer.id) {
      throw new AppException(ErrorCode.PATIENT_NOT_FOUND, 'Kayıt bulunamadı.');
    }
    return patient;
  }

  private async branch(customer: Customer) {
    const branches = await this.branches.list();
    return branches.find((item) => item.id === customer.branchId) ?? branches[0] ?? null;
  }

  /** Shows the clinic that the customer uses the app; at most one write a day. */
  private async touchLogin(customer: Customer): Promise<void> {
    const last = customer.lastMobileLoginAt ? Date.parse(customer.lastMobileLoginAt) : 0;
    if (customer.portalStatus === 'active' && Date.now() - last < DAY_MS) return;
    await this.customers.updatePortal(customer.id, {
      portalStatus: 'active',
      lastMobileLoginAt: new Date().toISOString(),
    });
  }
}

function petNames(pets: Patient[]): Map<string, string> {
  return new Map(pets.map((pet) => [pet.id, pet.name]));
}

function petView(patient: Patient) {
  return {
    id: patient.id,
    name: patient.name,
    animalType: patient.animalType,
    breed: patient.breed,
    birthDate: patient.birthDate,
    sex: patient.sex,
    color: patient.color,
    chipNumber: patient.chipNumber,
    sterilization: patient.sterilization,
    active: patient.active,
  };
}

function appointmentView(item: Appointment, names: Map<string, string>) {
  return {
    id: item.id,
    patientId: item.patientId,
    patientName: names.get(item.patientId) ?? '',
    beginAt: item.beginAt,
    endAt: item.endAt,
    type: item.type,
    status: item.status,
  };
}

function requestView(item: VetAppointmentRequest) {
  return {
    id: item.id,
    patientId: item.patientId,
    patientName: item.patientName,
    beginAt: item.beginAt,
    endAt: item.endAt,
    note: item.note,
    status: item.status,
    rejectReason: item.rejectReason,
    createdAt: item.createdAt,
  };
}
