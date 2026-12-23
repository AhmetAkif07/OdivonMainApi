import { createHash } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { AppException } from '../../../shared/errors/app.exception';
import { ErrorCode } from '../../../shared/errors/error-codes';
import { FirebaseService } from '../../../shared/firebase/firebase.service';
import { TENANT_COLLECTION, tenantCollectionPath } from '../../../shared/firebase/firestore-path';
import { createBaseFields, isDeleted } from '../../../shared/firestore/base-document';
import { runInBackground } from '../../../shared/http/background';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { isAlreadyExistsError } from '../appointments/reservation-slots';
import { Customer } from '../customers/entities/customer.entity';
import { RegisterVetDeviceDto } from './vet-portal.dto';
import { OwnerNotificationType, VetOwnerNotification, VetPushDevice } from './vet-portal.entity';

/** Android notification channel; the app creates it under the same id. */
export const VET_PUSH_CHANNEL = 'vet-updates';
const INBOX_LIMIT = 100;
const MAX_TOKENS = 500;
const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);

interface PushMessage {
  type: string;
  title: string;
  body: string;
  data: Record<string, string>;
}

export interface OwnerNotificationInput {
  type: OwnerNotificationType;
  title: string;
  body: string;
  data?: Record<string, string>;
  /** Reminders pass a stable id, so a repeated run never notifies twice. */
  id?: string;
}

/**
 * Notifications of the OdivonVet mobile app. Owners get an inbox entry and a push; clinic staff get
 * a push. Texts name the pet and the time only: diagnoses and results never leave the app.
 */
@Injectable()
export class VetNotificationsService {
  private readonly logger = new Logger(VetNotificationsService.name);

  constructor(
    private readonly firebase: FirebaseService,
    private readonly tenantContext: TenantContext,
  ) {}

  private collection(name: string) {
    return this.firebase.db.collection(tenantCollectionPath(this.tenantContext.getTenantId(), name));
  }

  // ---------- devices ----------

  /** One document per token: signing in as someone else on the same phone moves it. */
  async registerDevice(dto: RegisterVetDeviceDto) {
    const { userId, accountType } = this.tenantContext.getStore();
    const id = tokenId(dto.token);
    const device: VetPushDevice = {
      ...createBaseFields(id, userId),
      userId,
      audience: accountType === 'pet_owner' ? 'owner' : 'staff',
      token: dto.token,
      platform: dto.platform,
      appVersion: dto.appVersion ?? null,
    };
    await this.collection(TENANT_COLLECTION.vetPushDevices).doc(id).set(device);
    return { registered: true };
  }

  async removeDevice(token: string) {
    const ref = this.collection(TENANT_COLLECTION.vetPushDevices).doc(tokenId(token));
    const snapshot = await ref.get();
    if (snapshot.exists && (snapshot.data() as VetPushDevice).userId === this.tenantContext.getUserId()) {
      await ref.delete();
    }
    return { registered: false };
  }

  // ---------- owner inbox ----------

  async inbox(customerId: string) {
    const snapshot = await this.collection(TENANT_COLLECTION.vetOwnerNotifications)
      .where('customerId', '==', customerId)
      .get();
    const items = snapshot.docs
      .map((doc) => doc.data() as VetOwnerNotification)
      .filter((item) => !isDeleted(item))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    return {
      unread: items.filter((item) => !item.readAt).length,
      items: items.slice(0, INBOX_LIMIT).map(({ id, type, title, body, data, readAt, createdAt }) => ({
        id,
        type,
        title,
        body,
        data,
        readAt,
        createdAt,
      })),
    };
  }

  async markRead(customerId: string, id: string) {
    const ref = this.collection(TENANT_COLLECTION.vetOwnerNotifications).doc(id);
    const snapshot = await ref.get();
    const item = snapshot.exists ? (snapshot.data() as VetOwnerNotification) : null;
    if (!item || item.customerId !== customerId) {
      throw new AppException(ErrorCode.VET_PORTAL_INVALID, 'Bildirim bulunamadı.');
    }
    if (!item.readAt) await ref.update({ readAt: new Date().toISOString() });
    return { id, read: true };
  }

  async markAllRead(customerId: string) {
    const snapshot = await this.collection(TENANT_COLLECTION.vetOwnerNotifications)
      .where('customerId', '==', customerId)
      .get();
    const unread = snapshot.docs.filter((doc) => !(doc.data() as VetOwnerNotification).readAt);
    const readAt = new Date().toISOString();
    for (let index = 0; index < unread.length; index += 400) {
      const batch = this.firebase.db.batch();
      unread.slice(index, index + 400).forEach((doc) => batch.update(doc.ref, { readAt }));
      await batch.commit();
    }
    return { updated: unread.length };
  }

  // ---------- sending ----------

  /**
   * Tells an owner something. Returns false when there was nothing to do: the customer has no open
   * account, or this reminder was already sent. Never throws, so it cannot undo the clinic's action.
   */
  async notifyOwner(
    customer: Pick<Customer, 'id' | 'portalAccess' | 'portalUid'> | null | undefined,
    input: OwnerNotificationInput,
  ): Promise<boolean> {
    if (!customer?.portalAccess || !customer.portalUid) return false;
    const collection = this.collection(TENANT_COLLECTION.vetOwnerNotifications);
    const ref = input.id ? collection.doc(input.id) : collection.doc();
    const item: VetOwnerNotification = {
      ...createBaseFields(ref.id, this.tenantContext.getUserId()),
      customerId: customer.id,
      type: input.type,
      title: input.title,
      body: input.body,
      data: input.data ?? {},
      readAt: null,
    };
    try {
      await ref.create(item);
    } catch (error) {
      if (!isAlreadyExistsError(error)) this.logger.warn(`Owner notification was not stored: ${describe(error)}`);
      return false;
    }
    void runInBackground(this.push('userId', customer.portalUid, item));
    return true;
  }

  /** Pushes to every clinic phone that registered. */
  notifyStaff(message: PushMessage): void {
    void runInBackground(this.push('audience', 'staff', message));
  }

  private async push(field: 'userId' | 'audience', value: string, message: PushMessage): Promise<void> {
    try {
      const snapshot = await this.collection(TENANT_COLLECTION.vetPushDevices).where(field, '==', value).get();
      const targets = snapshot.docs.slice(0, MAX_TOKENS) as QueryDocumentSnapshot[];
      if (!targets.length) return;
      const response = await this.firebase.messaging.sendEachForMulticast({
        tokens: targets.map((doc) => (doc.data() as VetPushDevice).token),
        notification: { title: message.title, body: message.body },
        data: { ...message.data, type: message.type },
        android: { priority: 'high', notification: { channelId: VET_PUSH_CHANNEL } },
        apns: { payload: { aps: { sound: 'default' } } },
      });
      await Promise.all(
        response.responses.map((result, index) =>
          !result.success && DEAD_TOKEN_CODES.has(result.error?.code ?? '') ? targets[index].ref.delete() : undefined,
        ),
      );
    } catch (error) {
      this.logger.warn(`Vet push (${message.type}) failed: ${describe(error)}`);
    }
  }
}

function tokenId(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
