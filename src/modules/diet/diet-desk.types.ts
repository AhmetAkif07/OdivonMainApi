import { BaseDocument } from '../../shared/firestore/base-document';
import { DietChannel } from './diet.types';

export const DIET_WAITLIST_STATUSES = ['waiting', 'booked', 'cancelled'] as const;
export type DietWaitlistStatus = (typeof DIET_WAITLIST_STATUSES)[number];

/** Someone who wants an earlier appointment if a slot frees up. */
export interface DietWaitlistEntry extends BaseDocument {
  clientId: string | null;
  name: string;
  phone: string;
  /** 0 = Sunday … 6 = Saturday; empty = any day. */
  preferredDays: number[];
  preferredTimes: string;
  channel: DietChannel;
  note: string;
  status: DietWaitlistStatus;
}

export interface DietBranch extends BaseDocument {
  name: string;
  address: string;
  phone: string;
  active: boolean;
}

/** Cash check: consultations the dietitian marked as "no payment expected". */
export interface DietCashCheck {
  ignored: string[];
  updatedAt: string;
}
