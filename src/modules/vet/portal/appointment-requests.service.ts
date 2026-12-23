import { Injectable } from '@nestjs/common';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { createBaseFields, isDeleted, touchBaseFields } from '../../../shared/firestore/base-document';
import { liveData } from '../../../shared/firestore/live-docs';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { AppointmentsService } from '../appointments/appointments.service';
import { Appointment } from '../appointments/entities/appointment.entity';
import { MAX_APPOINTMENT_MINUTES } from '../appointments/reservation-slots';
import { ClinicParametersRepository } from '../clinic/parameters/clinic-parameters.repository';
import { CustomersRepository } from '../customers/customers.repository';
import { Customer } from '../customers/entities/customer.entity';
import { Patient } from '../patients/entities/patient.entity';
import { BookingSlot, BusyRange, clinicDateTimeText, clinicDay, clinicInstant, freeSlots } from './booking-slots';
import { ApproveAppointmentRequestDto, CreateAppointmentRequestDto } from './vet-portal.dto';
import { AppointmentRequestStatus, VetAppointmentRequest } from './vet-portal.entity';
import { VetNotificationsService } from './vet-notifications.service';

const MAX_OPEN_REQUESTS = 5;

/** Appointment requests: owners ask for a free time, the clinic approves it with a doctor or declines. */
@Injectable()
export class AppointmentRequestsService {
  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
    private readonly appointments: AppointmentsService,
    private readonly customers: CustomersRepository,
    private readonly parameters: ClinicParametersRepository,
    private readonly notifications: VetNotificationsService,
  ) {}

  private requests() {
    return this.firebase.db.collection(
      tenantCollectionPath(this.tenantContext.getTenantId(), TENANT_COLLECTION.vetAppointmentRequests),
    );
  }

  // ---------- owner side ----------

  async slots(date: string): Promise<BookingSlot[]> {
    const [parameters, busy] = await Promise.all([this.parameters.getOrCreate(), this.busy(date)]);
    return freeSlots(date, parameters, busy);
  }

  listForCustomer(customerId: string): Promise<VetAppointmentRequest[]> {
    return liveData<VetAppointmentRequest>(this.requests(), (query) => query.where('customerId', '==', customerId));
  }

  async create(customer: Customer, patient: Patient, dto: CreateAppointmentRequestDto): Promise<VetAppointmentRequest> {
    const open = (await this.listForCustomer(customer.id)).filter((item) => item.status === 'pending');
    if (open.length >= MAX_OPEN_REQUESTS) {
      throw new AppException(
        ErrorCode.VET_PORTAL_INVALID,
        'Yanıt bekleyen çok sayıda randevu talebiniz var. Kliniğinizin yanıtını bekleyin.',
      );
    }
    const beginAt = new Date(dto.beginAt).toISOString();
    const slot = (await this.slots(clinicDay(beginAt))).find((item) => item.beginAt === beginAt);
    if (!slot) {
      throw new AppException(ErrorCode.VET_PORTAL_CONFLICT, 'Seçtiğiniz saat artık uygun değil. Başka bir saat seçin.');
    }

    const ref = this.requests().doc();
    const request: VetAppointmentRequest = {
      ...createBaseFields(ref.id, this.tenantContext.getUserId()),
      customerId: customer.id,
      customerName: `${customer.firstName} ${customer.lastName}`.trim(),
      customerPhone: customer.phone,
      patientId: patient.id,
      patientName: patient.name,
      beginAt: slot.beginAt,
      endAt: slot.endAt,
      note: dto.note?.trim() || null,
      status: 'pending',
      appointmentId: null,
      rejectReason: null,
      decidedAt: null,
      decidedBy: null,
    };
    await ref.set(request);
    this.notifications.notifyStaff({
      type: 'appointment_request',
      title: 'Yeni randevu talebi',
      body: `${request.customerName}, ${request.patientName} için ${clinicDateTimeText(request.beginAt)}`,
      data: { requestId: request.id },
    });
    return request;
  }

  async cancelByOwner(customerId: string, id: string): Promise<VetAppointmentRequest> {
    return this.decide(id, 'cancelled', {}, customerId);
  }

  // ---------- clinic side ----------

  async list(status: AppointmentRequestStatus): Promise<VetAppointmentRequest[]> {
    const items = await liveData<VetAppointmentRequest>(this.requests(), (query) => query.where('status', '==', status));
    return items.sort((left, right) => left.beginAt.localeCompare(right.beginAt));
  }

  async approve(id: string, dto: ApproveAppointmentRequestDto): Promise<VetAppointmentRequest> {
    if (Boolean(dto.beginAt) !== Boolean(dto.endAt)) {
      throw new AppException(ErrorCode.VET_PORTAL_INVALID, 'Saati değiştirmek için başlangıç ve bitişi birlikte gönderin.');
    }
    // Claimed first, so two people approving at once cannot create two appointments.
    const request = await this.decide(id, 'approved');
    let appointment: Appointment;
    try {
      appointment = await this.appointments.create({
        customerId: request.customerId,
        patientId: request.patientId,
        doctorId: dto.doctorId,
        type: dto.type,
        beginAt: dto.beginAt ?? request.beginAt,
        endAt: dto.endAt ?? request.endAt,
        note: request.note ?? undefined,
      });
    } catch (error) {
      // The doctor is busy then, or the pet is gone: the request stays open for another try.
      await this.requests().doc(id).update({ status: 'pending', decidedAt: null, decidedBy: null });
      throw error;
    }
    const link = { appointmentId: appointment.id, beginAt: appointment.beginAt, endAt: appointment.endAt };
    await this.requests().doc(id).update(link);
    await this.notifications.notifyOwner(await this.customers.findById(request.customerId), {
      type: 'appointment_approved',
      title: 'Randevunuz onaylandı',
      body: `${request.patientName} için ${clinicDateTimeText(appointment.beginAt)}`,
      data: { appointmentId: appointment.id },
    });
    return { ...request, ...link };
  }

  async reject(id: string, reason?: string): Promise<VetAppointmentRequest> {
    const request = await this.decide(id, 'rejected', { rejectReason: reason?.trim() || null });
    await this.notifications.notifyOwner(await this.customers.findById(request.customerId), {
      type: 'appointment_rejected',
      title: 'Randevu talebiniz onaylanamadı',
      body: `${request.patientName} için başka bir saat seçebilirsiniz.`,
      data: { requestId: request.id },
    });
    return request;
  }

  /** Moves a pending request to its next state; a request is decided only once. */
  private decide(
    id: string,
    status: AppointmentRequestStatus,
    extra: Partial<VetAppointmentRequest> = {},
    customerId?: string,
  ): Promise<VetAppointmentRequest> {
    const ref = this.requests().doc(id);
    const userId = this.tenantContext.getUserId();
    return this.firebase.db.runTransaction(async (tx) => {
      const snapshot = await tx.get(ref);
      const current = snapshot.exists ? (snapshot.data() as VetAppointmentRequest) : null;
      if (!current || isDeleted(current) || (customerId && current.customerId !== customerId)) {
        throw new AppException(ErrorCode.VET_APPOINTMENT_REQUEST_NOT_FOUND, 'Randevu talebi bulunamadı.');
      }
      if (current.status !== 'pending') {
        throw new AppException(ErrorCode.INVALID_STATUS, 'Bu randevu talebi daha önce sonuçlandırılmış.');
      }
      const updated: VetAppointmentRequest = {
        ...current,
        ...extra,
        status,
        decidedAt: new Date().toISOString(),
        decidedBy: userId,
        ...touchBaseFields(userId),
      };
      tx.set(ref, updated);
      return updated;
    });
  }

  /** Appointments and open requests that touch the day. */
  private async busy(date: string): Promise<BusyRange[]> {
    const start = clinicInstant(date, '00:00').getTime();
    // An appointment that began before the day can still run into it.
    const from = new Date(start - MAX_APPOINTMENT_MINUTES * 60_000).toISOString();
    const to = new Date(start + 24 * 60 * 60_000).toISOString();
    const inDay = async <T extends { deletedAt: string | null }>(collection: string) => {
      const snapshot = await this.firebase.db
        .collection(tenantCollectionPath(this.tenantContext.getTenantId(), collection))
        .where('beginAt', '>=', from)
        .where('beginAt', '<', to)
        .get();
      return snapshot.docs.map((doc) => doc.data() as T).filter((item) => !isDeleted(item));
    };
    const [appointments, requests] = await Promise.all([
      inDay<Appointment>(TENANT_COLLECTION.appointments),
      inDay<VetAppointmentRequest>(TENANT_COLLECTION.vetAppointmentRequests),
    ]);
    return [
      ...appointments.filter((item) => item.status === 'scheduled'),
      ...requests.filter((item) => item.status === 'pending'),
    ];
  }
}
