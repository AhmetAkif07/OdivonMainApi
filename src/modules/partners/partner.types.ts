import * as crypto from 'crypto';

/**
 * Odivon Satış Ortaklığı Programı. Root collections (outside tenants, like the diet referral program):
 * applications from the public form, approved partners, their codes, the tenants each partner
 * brought, one commission per paid SaaS payment and monthly payouts.
 */
export const PARTNER_COLLECTION = {
  applications: 'partnerApplications',
  partners: 'partners',
  codes: 'partnerCodes',
  referrals: 'partnerReferrals',
  commissions: 'partnerCommissions',
  payouts: 'partnerPayouts',
  /** Single-use password links of the panel; document id = SHA-256 of the token. */
  passwordLinks: 'partnerPasswordLinks',
} as const;

/** platformSettings/{PARTNER_SETTINGS_DOC}: values the management panel can change. */
export const PARTNER_SETTINGS_DOC = 'partnerProgram';

export interface PartnerProgramSettings {
  /** Share of the net payment, 0..1. */
  rate: number;
  /** Days between the payment and the commission becoming payable (refund window). */
  holdDays: number;
  /** Smallest payout; smaller balances carry over to the next month. */
  minPayoutKurus: number;
  /** VAT included in SaaS prices, 0..1 (net = amount / (1 + vatRate)). */
  vatRate: number;
  /** Days after sign-up during which a tenant can still enter a partner code. */
  claimWindowDays: number;
  updatedAt?: string | null;
  updatedBy?: string | null;
}

export const DEFAULT_PARTNER_SETTINGS: PartnerProgramSettings = {
  rate: 0.25,
  holdDays: 30,
  minPayoutKurus: 50_000,
  vatRate: 0.2,
  claimWindowDays: 14,
};

/**
 * Products partners can sell, by their Odivon.Web catalogue id (lib/products.ts): wave 1 sells
 * online today, wave 2 joins when the product goes live.
 */
export const PARTNER_PRODUCTS = [
  'odivon-gym', 'odivon-vet', 'odivon-farm', 'odivon-spa', 'odivon-pro-beauty', 'odivon-pro-hair',
  'odivon-rent-a-car', 'odivon-driving-school', 'odivon-park', 'odivon-apm', 'odivon-diet', 'odivon-fgas',
  'odivon-fire-safe', 'odivon-food-label', 'odivon-kids', 'odivon-fatura-pro', 'odivon-erp',
  'odivon-machine-ce', 'odivon-product-safe', 'odivon-pay-fair', 'odivon-cargo-docs', 'odivon-cyber-ready',
] as const;

export const PARTNER_TYPES = ['individual', 'company'] as const;
export type PartnerType = (typeof PARTNER_TYPES)[number];

export const APPLICATION_STATUSES = ['new', 'approved', 'rejected'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export interface PartnerApplication {
  id: string;
  type: PartnerType;
  name: string;
  companyName: string | null;
  taxNumber: string | null;
  email: string;
  phone: string;
  city: string | null;
  website: string | null;
  /** Product ids from the Odivon catalogue the applicant wants to sell (e.g. odivon-gym). */
  products: string[];
  channel: string | null;
  note: string | null;
  kvkkAcceptedAt: string;
  ip: string | null;
  status: ApplicationStatus;
  reviewedAt: string | null;
  reviewedBy: string | null;
  rejectReason: string | null;
  partnerId: string | null;
  /** Last time the approval e-mail (code, panel address, password link) was delivered; null if it failed. */
  approvalMailSentAt?: string | null;
  /** How many times the approval e-mail was delivered (first send and resends). */
  approvalMailCount?: number;
  createdAt: string;
}

export const PARTNER_STATUSES = ['active', 'suspended', 'terminated'] as const;
export type PartnerStatus = (typeof PARTNER_STATUSES)[number];

export interface Partner {
  id: string;
  /** Firebase Auth uid of the partner's sign-in. */
  uid: string;
  applicationId: string;
  type: PartnerType;
  name: string;
  companyName: string | null;
  taxNumber: string | null;
  email: string;
  phone: string;
  code: string;
  status: PartnerStatus;
  statusReason: string | null;
  /**
   * After termination: payments up to this instant still earn commission (6 months after an
   * ordinary termination, none after a breach). Null while the partner is active.
   */
  commissionUntil: string | null;
  contractAcceptedAt: string | null;
  contractVersion: string | null;
  /** Every contract version the partner accepted, oldest first (evidence for each version). */
  contractAcceptances?: { version: string; acceptedAt: string }[];
  createdAt: string;
  updatedAt: string;
}

export interface PartnerReferral {
  /** Document id = tenantId. */
  tenantId: string;
  tenantName: string;
  partnerId: string;
  code: string;
  /** Product modules of the tenant when it was attributed. */
  modules: string[];
  source: 'link' | 'code';
  /**
   * Commission rate fixed when the tenant was attributed (contract: a later rate change never
   * lowers it). Older referrals without it get the rate of their first payment.
   */
  rate?: number;
  claimedAt: string;
  firstPaidAt: string | null;
  lastPaidAt: string | null;
}

export const COMMISSION_STATUSES = ['pending', 'available', 'paid', 'cancelled'] as const;
export type CommissionStatus = (typeof COMMISSION_STATUSES)[number];

/** Stored states; `available` is derived from `pending` + `availableAt` when read. */
export type StoredCommissionStatus = Exclude<CommissionStatus, 'available'>;

export interface PartnerCommission {
  /** Document id = payment session id: one commission per payment. */
  id: string;
  partnerId: string;
  tenantId: string;
  tenantName: string;
  product: string | null;
  planId: string | null;
  billingCycle: string | null;
  amountKurus: number;
  netKurus: number;
  rate: number;
  commissionKurus: number;
  paidAt: string;
  availableAt: string;
  status: StoredCommissionStatus;
  payoutId: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  /** Set on a negative entry that takes back an already paid commission (refund after payout). */
  reversalOf: string | null;
  createdAt: string;
}

export const PAYOUT_STATUSES = ['open', 'paid'] as const;
export type PayoutStatus = (typeof PAYOUT_STATUSES)[number];

export interface PartnerPayout {
  id: string;
  partnerId: string;
  /** YYYY-MM the payout covers (commissions payable by the end of that month). */
  period: string;
  commissionIds: string[];
  totalKurus: number;
  status: PayoutStatus;
  createdAt: string;
  createdBy: string;
  paidAt: string | null;
  paidBy: string | null;
  reference: string | null;
}

/** Payment data the SaaS activation hook hands over (see PaymentsService.onSaasActivated). */
export type { SaasActivatedPayment } from '../payments/payment-provider';

export const PARTNER_CONTRACT_VERSION = '2027-01';
const DAY_MS = 86_400_000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** `od-k7m2 qx` → `ODK7M2QX`; same rules as the diet referral codes. */
export function normalizePartnerCode(code: string | undefined | null): string {
  return (code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
}

/** `P` + 7 characters without 0/O, 1/I/L: easy to read aloud and to type. */
export function newPartnerCode(): string {
  const bytes = crypto.randomBytes(7);
  return `P${Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')}`;
}

/** Net (VAT excluded) amount and the partner's share, in kuruş. */
export function computeCommission(amountKurus: number, settings: Pick<PartnerProgramSettings, 'rate' | 'vatRate'>) {
  const netKurus = Math.round(amountKurus / (1 + settings.vatRate));
  return { netKurus, commissionKurus: Math.round(netKurus * settings.rate) };
}

/** Months after an ordinary termination during which existing customers still earn commission. */
export const POST_TERMINATION_MONTHS = 6;

/**
 * Whether a payment made at `paidAt` earns the partner a commission. A suspended partner keeps
 * earning (payouts wait until the suspension ends; a breach termination cancels them).
 */
export function earnsCommission(partner: Pick<Partner, 'status' | 'commissionUntil'>, paidAt: string): boolean {
  if (partner.status === 'active' || partner.status === 'suspended') return true;
  if (partner.status === 'terminated' && partner.commissionUntil) return paidAt <= partner.commissionUntil;
  return false;
}

export function addMonths(iso: string, months: number): string {
  const date = new Date(iso);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString();
}

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * DAY_MS).toISOString();
}

/** A pending commission whose hold period is over can be paid out. */
export function effectiveStatus(commission: Pick<PartnerCommission, 'status' | 'availableAt'>, now = new Date()): CommissionStatus {
  if (commission.status === 'pending' && Date.parse(commission.availableAt) <= now.getTime()) return 'available';
  return commission.status;
}

export function withinDays(fromIso: string | null | undefined, days: number, now = new Date()): boolean {
  const from = Date.parse(fromIso ?? '');
  return Number.isFinite(from) && now.getTime() - from <= days * DAY_MS;
}

/** `2026-12` for a date; payouts are grouped by calendar month (UTC). */
export function monthOf(iso: string): string {
  return iso.slice(0, 7);
}

/** Last instant of a YYYY-MM month. */
export function endOfMonth(period: string): string {
  const [year, month] = period.split('-').map(Number);
  return new Date(Date.UTC(year!, month!, 1) - 1).toISOString();
}

export function partnerAppUrl(): string {
  return (process.env.PARTNER_APP_URL?.trim() || 'https://partner.odivon.com').replace(/\/+$/, '');
}

/** The link a partner shares: the product catalogue, which keeps the code for the sign-up. */
export function partnerLink(code: string): string {
  const site = (process.env.ODIVON_SITE_URL?.trim() || 'https://odivon.com').replace(/\/+$/, '');
  return `${site}/urunler?ref=${encodeURIComponent(code)}`;
}
