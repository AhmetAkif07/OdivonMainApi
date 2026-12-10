/**
 * OdivonDiet engagement & growth records: photo meal diary, satisfaction surveys, signed consent
 * forms, loyalty and the clinic's public website (posts, online booking, online sales, gift
 * vouchers). Every document lives under `tenants/{tenantId}/diet*`.
 */
import { BaseDocument } from '../../shared/firestore/base-document';
import { DietChannel } from './diet.types';

export const DIET_MEAL_SLOTS = ['breakfast', 'snack_am', 'lunch', 'snack_pm', 'dinner', 'night'] as const;
export const DIET_MEAL_RATINGS = ['great', 'ok', 'attention'] as const;
export const DIET_POST_TYPES = ['blog', 'recipe', 'gallery'] as const;
export const DIET_BOOKING_STATUSES = ['pending', 'confirmed', 'rejected', 'cancelled'] as const;
export const DIET_ORDER_KINDS = ['package', 'voucher'] as const;
export const DIET_ORDER_STATUSES = ['awaiting_payment', 'paid', 'cancelled'] as const;
export const DIET_VOUCHER_STATUSES = ['active', 'redeemed', 'cancelled'] as const;

export type DietMealSlot = (typeof DIET_MEAL_SLOTS)[number];
export type DietMealRating = (typeof DIET_MEAL_RATINGS)[number];
export type DietPostType = (typeof DIET_POST_TYPES)[number];
export type DietBookingStatus = (typeof DIET_BOOKING_STATUSES)[number];
export type DietOrderKind = (typeof DIET_ORDER_KINDS)[number];
export type DietOrderStatus = (typeof DIET_ORDER_STATUSES)[number];
export type DietVoucherStatus = (typeof DIET_VOUCHER_STATUSES)[number];

/** Image data URLs are kept inside the Firestore document (max ~1 MiB), so they are capped. */
export const MAX_PHOTO_DATA_URL = 700_000;
export const MAX_SIGNATURE_DATA_URL = 250_000;

/** A photo the member posts of a meal; the dietitian marks it and may comment. */
export interface DietMealLog extends BaseDocument {
  clientId: string;
  date: string;
  slot: DietMealSlot;
  time: string | null;
  note: string;
  photo: string | null;
  rating: DietMealRating | null;
  comment: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
}

/** Satisfaction survey after a consultation (1–5). */
export interface DietSurvey extends BaseDocument {
  clientId: string;
  clientName: string;
  consultationId: string | null;
  score: number;
  comment: string;
  /** True when the member was offered the clinic's Google review link. */
  reviewOffered: boolean;
}

/** Signed digital consent ("onam") form; immutable once signed. */
export interface DietConsentForm extends BaseDocument {
  clientId: string;
  fullName: string;
  formTitle: string;
  formText: string;
  formVersion: string;
  signature: string;
  signedAt: string;
  userAgent: string | null;
}

export interface DietLoyaltyEvent {
  at: string;
  points: number;
  stamps: number;
  reason: string;
}

/** Loyalty card of a client; document id = client id. */
export interface DietLoyalty extends BaseDocument {
  clientId: string;
  points: number;
  stamps: number;
  rewardsEarned: number;
  history: DietLoyaltyEvent[];
}

export interface DietSiteService {
  id: string;
  title: string;
  description: string;
  durationMin: number;
  priceTl: number | null;
  sessions: number | null;
  sellOnline: boolean;
}

export interface DietLoyaltyRules {
  enabled: boolean;
  stampsForReward: number;
  rewardText: string;
  pointsPerConsultation: number;
  pointsPerSurvey: number;
}

/** The clinic's public website and booking settings; one document, id `site`. */
export interface DietSite extends BaseDocument {
  slug: string;
  enabled: boolean;
  /** The clinic's own domain (e.g. www.klinik.com), '' if none. */
  customDomain: string;
  title: string;
  tagline: string;
  about: string;
  dietitianName: string;
  credentials: string;
  phone: string;
  whatsapp: string;
  email: string;
  address: string;
  city: string;
  mapsUrl: string;
  instagram: string;
  googleReviewUrl: string;
  primaryColor: string;
  bookingEnabled: boolean;
  workDays: number[];
  workStart: string;
  workEnd: string;
  slotMinutes: number;
  channels: DietChannel[];
  services: DietSiteService[];
  salesEnabled: boolean;
  iban: string;
  bankName: string;
  accountHolder: string;
  consentTitle: string;
  consentText: string;
  consentVersion: string;
  loyalty: DietLoyaltyRules;
}

export interface DietPost extends BaseDocument {
  type: DietPostType;
  title: string;
  summary: string;
  body: string;
  image: string | null;
  beforeImage: string | null;
  afterImage: string | null;
  /** Recipe extras. */
  kcal: number | null;
  prepMinutes: number | null;
  published: boolean;
  publishedAt: string | null;
}

/** Online appointment request from the public site. */
export interface DietBooking extends BaseDocument {
  name: string;
  phone: string;
  email: string;
  date: string;
  time: string;
  durationMin: number;
  channel: DietChannel;
  serviceId: string | null;
  serviceTitle: string;
  note: string;
  status: DietBookingStatus;
  clientId: string | null;
  consultationId: string | null;
  ipHash: string;
}

export interface DietOrder extends BaseDocument {
  code: string;
  kind: DietOrderKind;
  serviceId: string | null;
  title: string;
  amountTl: number;
  buyerName: string;
  phone: string;
  email: string;
  recipientName: string;
  message: string;
  status: DietOrderStatus;
  voucherCode: string | null;
  paidAt: string | null;
  /** Visitor IP + day, hashed; only for rate limiting public orders. */
  ipHash?: string;
}

export interface DietVoucher extends BaseDocument {
  code: string;
  amountTl: number;
  title: string;
  recipientName: string;
  orderId: string | null;
  status: DietVoucherStatus;
  redeemedAt: string | null;
  redeemedClientId: string | null;
}

export const DEFAULT_CONSENT_TEXT = [
  'Beslenme danışmanlığı hizmeti kapsamında; kişisel ve sağlık verilerimin (ölçüm, tahlil, beslenme alışkanlıkları, fotoğraflar) 6698 sayılı KVKK uyarınca yalnızca danışmanlık amacıyla işlenmesine,',
  'önerilen beslenme programının tıbbi tedavinin yerini tutmadığını, kronik hastalık ve ilaç kullanımımı diyetisyenime bildirmekle yükümlü olduğumu,',
  'program sırasında yaşadığım olağan dışı belirtileri diyetisyenime ve hekimime bildireceğimi',
  'okudum, anladım ve kabul ediyorum.',
].join(' ');

export const DEFAULT_LOYALTY_RULES: DietLoyaltyRules = {
  enabled: true,
  stampsForReward: 10,
  rewardText: '1 ücretsiz kontrol seansı',
  pointsPerConsultation: 10,
  pointsPerSurvey: 5,
};
