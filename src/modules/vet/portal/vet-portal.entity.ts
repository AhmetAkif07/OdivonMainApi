import { BaseDocument } from '../../../shared/firestore/base-document';

export const APPOINTMENT_REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export type AppointmentRequestStatus = (typeof APPOINTMENT_REQUEST_STATUSES)[number];

/** A time an owner asked for in the app. It becomes an appointment when the clinic approves it. */
export interface VetAppointmentRequest extends BaseDocument {
  customerId: string;
  customerName: string;
  customerPhone: string;
  patientId: string;
  patientName: string;
  beginAt: string;
  endAt: string;
  note: string | null;
  status: AppointmentRequestStatus;
  /** Set on approval. */
  appointmentId: string | null;
  /** Shown to the owner when the clinic turns the request down. */
  rejectReason: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
}

export const OWNER_NOTIFICATION_TYPES = [
  'appointment_approved',
  'appointment_rejected',
  'appointment_reminder',
  'vaccine_reminder',
] as const;
export type OwnerNotificationType = (typeof OWNER_NOTIFICATION_TYPES)[number];

export interface VetOwnerNotification extends BaseDocument {
  customerId: string;
  type: OwnerNotificationType;
  title: string;
  body: string;
  /** Where a tap leads (`appointmentId`, `patientId`…); FCM carries only strings. */
  data: Record<string, string>;
  readAt: string | null;
}

export interface VetPushDevice extends BaseDocument {
  userId: string;
  audience: 'owner' | 'staff';
  token: string;
  platform: 'ios' | 'android';
  appVersion: string | null;
}
