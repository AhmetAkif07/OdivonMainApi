import { Injectable } from '@nestjs/common';
import { Query } from 'firebase-admin/firestore';
import { AuditService } from '../../../shared/audit/audit.service';
import { AuditAction } from '../../../shared/audit/audit.types';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import {
  createBaseFields,
  isDeleted,
  omitUndefined,
  touchBaseFields,
} from '../../../shared/firestore/base-document';
import { PaginatedResult } from '../../../shared/http/paginated.result';
import { resolveLimit } from '../../../shared/http/paging.dto';
import { paginateQuery } from '../../../shared/firestore/paginate';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { CreateCustomerDto } from './dto/create-customer.dto';
import { ListCustomersQueryDto } from './dto/list-customers.query.dto';
import { UpdateCustomerDto } from './dto/update-customer.dto';
import { Customer } from './entities/customer.entity';
import { liveSnapshot } from '../../../shared/firestore/live-docs';

@Injectable()
export class CustomersRepository {
  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
    private readonly audit: AuditService,
  ) {}

  private collection() {
    return this.firebase.db.collection(
      tenantCollectionPath(this.tenantContext.getTenantId(), TENANT_COLLECTION.customers),
    );
  }

  async create(dto: CreateCustomerDto): Promise<Customer> {
    const ref = this.collection().doc();
    const customer: Customer = {
      ...createBaseFields(ref.id, this.tenantContext.getUserId()),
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
    await ref.set(customer);
    await this.audit.record({
      action: AuditAction.CUSTOMER_CREATED,
      entity: 'customer',
      entityId: customer.id,
    });
    return customer;
  }

  async findById(id: string): Promise<Customer | null> {
    const snapshot = await this.collection().doc(id).get();
    if (!snapshot.exists) {
      return null;
    }
    const customer = toCustomer(snapshot.data());
    if (isDeleted(customer)) {
      return null;
    }
    return customer;
  }

  async getByIdOrThrow(id: string): Promise<Customer> {
    const customer = await this.findById(id);
    if (!customer) {
      throw new AppException(ErrorCode.CUSTOMER_NOT_FOUND, 'Customer not found');
    }
    return customer;
  }

  async findByIds(ids: string[]): Promise<Map<string, Customer>> {
    const unique = [...new Set(ids.filter(Boolean))];
    const found = new Map<string, Customer>();
    if (unique.length === 0) {
      return found;
    }
    const snapshots = await this.firebase.db.getAll(...unique.map((id) => this.collection().doc(id)));
    for (const snapshot of snapshots) {
      if (!snapshot.exists) {
        continue;
      }
      const customer = toCustomer(snapshot.data());
      if (isDeleted(customer)) {
        continue;
      }
      found.set(customer.id, customer);
    }
    return found;
  }

  async list(query: ListCustomersQueryDto) {
    if (query.q) {
      return this.search(query);
    }
    let firestoreQuery: Query = this.collection().where('deletedAt', '==', null);
    if (typeof query.isArchive === 'boolean') {
      firestoreQuery = firestoreQuery.where('isArchive', '==', query.isArchive);
    }
    const page = await paginateQuery<Customer>(firestoreQuery, query.limit, query.cursor);
    return new PaginatedResult(page.items.map(toCustomer), page.limit, page.nextCursor);
  }

  async collect(query: ListCustomersQueryDto): Promise<Customer[]> {
    const snapshot = await liveSnapshot(this.collection());
    const term = query.q ? normalizeSearch(query.q) : '';
    return snapshot.docs
      .map((doc) => toCustomer(doc.data()))
      .filter((customer) => !isDeleted(customer))
      .filter((customer) => (typeof query.isArchive === 'boolean' ? customer.isArchive === query.isArchive : true))
      .filter((customer) => customerMatches(customer, term))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id));
  }

  private async search(query: ListCustomersQueryDto): Promise<PaginatedResult<Customer>> {
    const items = await this.collect(query);
    const limit = resolveLimit(query.limit);
    return new PaginatedResult(items.slice(0, limit), limit, null);
  }

  async update(id: string, dto: UpdateCustomerDto): Promise<Customer> {
    const current = await this.getByIdOrThrow(id);
    // Sign-in fields never reach the document: the account lives in Firebase Auth.
    const { password: _password, sendPortalInvite: _invite, ...fields } = dto;
    const updated: Customer = {
      ...current,
      ...omitUndefined(fields),
      email: dto.email ?? current.email,
      address: dto.address ?? current.address,
      note: dto.note ?? current.note,
      isArchive: dto.isArchive ?? current.isArchive ?? false,
      ...touchBaseFields(this.tenantContext.getUserId()),
    };
    await this.collection().doc(id).set(updated);
    await this.audit.record({
      action: AuditAction.CUSTOMER_UPDATED,
      entity: 'customer',
      entityId: id,
    });
    return updated;
  }

  /** Portal state only; written by the account service and the owner's own app, without an audit record. */
  async updatePortal(
    id: string,
    patch: Partial<Pick<Customer, 'portalAccess' | 'portalStatus' | 'portalUid' | 'lastMobileLoginAt'>>,
  ): Promise<void> {
    await this.collection()
      .doc(id)
      .update({ ...patch, ...touchBaseFields(this.tenantContext.getUserId()) });
  }

  async softDelete(id: string): Promise<void> {
    await this.getByIdOrThrow(id);
    await this.collection()
      .doc(id)
      .update({
        deletedAt: new Date().toISOString(),
        ...touchBaseFields(this.tenantContext.getUserId()),
      });
    await this.audit.record({
      action: AuditAction.CUSTOMER_DELETED,
      entity: 'customer',
      entityId: id,
    });
  }
}

/** Older versions saved the portal password on the customer document; it must never be returned. */
function toCustomer(data: unknown): Customer {
  const { password: _password, sendPortalInvite: _invite, ...customer } = data as Customer & {
    password?: string;
    sendPortalInvite?: boolean;
  };
  return customer;
}

function normalizeSearch(value: string): string {
  return value.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]+/gu, '');
}

function customerMatches(customer: Customer, term: string): boolean {
  if (!term) {
    return true;
  }
  return normalizeSearch(
    `${customer.firstName} ${customer.lastName} ${customer.phone} ${customer.email ?? ''}`,
  ).includes(term);
}
