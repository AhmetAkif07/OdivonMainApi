import { Injectable } from '@nestjs/common';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { createBaseFields, omitUndefined } from '../../../shared/firestore/base-document';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { AuditService } from '../../../shared/audit/audit.service';
import { AuditAction } from '../../../shared/audit/audit.types';
import { PatientsRepository } from '../patients/patients.repository';
import { AppException } from '../../../shared/errors/app.exception';
import { CustomerPortalAccountsService } from './customer-portal-accounts.service';
import { CustomerPortalAccessDto } from './dto/customer-portal-access.dto';
import { CreateCustomerDto } from './dto/create-customer.dto';
import { ListCustomersQueryDto } from './dto/list-customers.query.dto';
import { UpdateCustomerDto } from './dto/update-customer.dto';
import { Customer, CustomerListItem } from './entities/customer.entity';
import { CustomersRepository } from './customers.repository';
import { Patient } from '../patients/entities/patient.entity';
import { hasColumnFilters, matchesColumnFilters } from '../../../shared/http/column-filters';
import { paginateInMemory } from '../../../shared/http/paginate-memory';
import { PaginatedResult } from '../../../shared/http/paginated.result';

@Injectable()
export class CustomersService {
  constructor(
    private readonly customers: CustomersRepository,
    private readonly patients: PatientsRepository,
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
    private readonly audit: AuditService,
    private readonly accounts: CustomerPortalAccountsService,
  ) {}

  async create(dto: CreateCustomerDto): Promise<{ customer: Customer; patient?: Patient; portalError?: string }> {
    if (!dto.initialPatient) {
      return this.openPortal(await this.customers.create(dto), dto);
    }

    const tenantId = this.tenantContext.getTenantId();
    const userId = this.tenantContext.getUserId();
    const customerRef = this.firebase.db
      .collection(tenantCollectionPath(tenantId, TENANT_COLLECTION.customers))
      .doc();
    const patientRef = this.firebase.db
      .collection(tenantCollectionPath(tenantId, TENANT_COLLECTION.patients))
      .doc();

    const customer: Customer = {
      ...createBaseFields(customerRef.id, userId),
      firstName: dto.firstName,
      lastName: dto.lastName,
      phone: dto.phone,
      email: dto.email ?? null,
      address: dto.address ?? null,
      note: dto.note ?? null,
      discountRate: dto.discountRate ?? 0,
      isArchive: false,
      branchId: dto.branchId ?? null,
      portalAccess: false,
      portalStatus: 'disabled',
      portalUid: null,
      lastMobileLoginAt: null,
    };
    const patient = this.patients.toPatient(patientRef.id, {
      ...dto.initialPatient,
      customerId: customer.id,
    });

    const batch = this.firebase.db.batch();
    batch.set(customerRef, customer);
    batch.set(patientRef, patient);
    await batch.commit();

    await this.audit.record({
      action: AuditAction.CUSTOMER_CREATED,
      entity: 'customer',
      entityId: customer.id,
    });
    await this.audit.record({
      action: AuditAction.PATIENT_CREATED,
      entity: 'patient',
      entityId: patient.id,
    });

    return { ...(await this.openPortal(customer, dto)), patient };
  }

  /**
   * Opens the mobile account of a customer that was just created. The customer stays when that
   * fails (say, the e-mail belongs to another Odivon account); `portalError` tells the panel why.
   */
  private async openPortal(
    customer: Customer,
    dto: CreateCustomerDto,
  ): Promise<{ customer: Customer; portalError?: string }> {
    if (!dto.portalAccess) return { customer };
    try {
      const { portal } = await this.accounts.open(customer, dto);
      return { customer: { ...customer, ...portal } };
    } catch (error) {
      if (error instanceof AppException) return { customer, portalError: error.message };
      throw error;
    }
  }

  getById(id: string) {
    return this.customers.getByIdOrThrow(id);
  }

  async list(query: ListCustomersQueryDto): Promise<PaginatedResult<CustomerListItem>> {
    if (!hasColumnFilters(query.filters)) {
      const page = await this.customers.list(query);
      return new PaginatedResult(
        await this.withPatients(page.items),
        page.limit,
        page.nextCursor,
      );
    }
    const filtered = (await this.withPatients(await this.customers.collect(query))).filter((item) =>
      matchesColumnFilters(item, query.filters, customerColumnValue),
    );
    return paginateInMemory(filtered, query.limit, query.cursor);
  }

  private async withPatients(customers: Customer[]): Promise<CustomerListItem[]> {
    const patientsByCustomer = await this.patients.findByCustomerIds(customers.map((item) => item.id));
    return customers.map((customer) => ({
      ...customer,
      patients: (patientsByCustomer.get(customer.id) ?? []).map((patient) => ({
        id: patient.id,
        name: patient.name,
        animalType: patient.animalType,
      })),
    }));
  }

  async update(id: string, dto: UpdateCustomerDto) {
    // Portal state is decided here, not copied from the form.
    const { portalAccess, portalStatus: _status, password, sendPortalInvite, ...fields } = dto;
    if (portalAccess !== undefined || password) {
      const current = await this.customers.getByIdOrThrow(id);
      const wanted = portalAccess ?? current.portalAccess ?? false;
      // The panel sends the whole form on every save: touch the account only when something changes.
      const changed =
        wanted !== Boolean(current.portalAccess) ||
        Boolean(password) ||
        Boolean(sendPortalInvite) ||
        (wanted && (!current.portalUid || (fields.email !== undefined && fields.email !== current.email)));
      if (changed) {
        // The account first: if it cannot be opened, nothing is saved and the panel shows the reason.
        if (wanted) {
          await this.accounts.open({ ...current, ...omitUndefined(fields) }, { password, sendPortalInvite });
        } else {
          await this.accounts.close(current);
        }
      }
    }
    return this.customers.update(id, fields);
  }

  async softDelete(id: string) {
    const customer = await this.customers.findById(id);
    await this.customers.softDelete(id);
    if (customer?.portalUid) await this.accounts.close(customer);
  }

  async setPortalAccess(id: string, dto: CustomerPortalAccessDto) {
    const customer = await this.customers.getByIdOrThrow(id);
    if (!dto.portalAccess) {
      return { ...customer, ...(await this.accounts.close(customer)) };
    }
    const { portal, setPasswordLink, emailSent } = await this.accounts.open(customer, dto);
    return { ...customer, ...portal, setPasswordLink, emailSent };
  }
}

function customerColumnValue(item: CustomerListItem, key: string): unknown {
  if (key === 'patients') {
    return (item.patients ?? [])
      .map((patient) => `${patient.name} ${patient.animalType}`)
      .join(' ');
  }
  return (item as unknown as Record<string, unknown>)[key];
}
