import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  Equals,
  IsArray,
  IsBoolean,
  IsEmail,
  IsHexColor,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  DIET_BOOKING_STATUSES,
  DIET_MEAL_RATINGS,
  DIET_MEAL_SLOTS,
  DIET_ORDER_KINDS,
  DIET_ORDER_STATUSES,
  DIET_POST_TYPES,
  MAX_PHOTO_DATA_URL,
  MAX_SIGNATURE_DATA_URL,
} from './diet-engage.types';
import { DIET_CHANNELS, DIET_PROGRAMS, DIET_SEXES } from './diet.types';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const IMAGE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
/** A new image, or the link MainAPI gave for a stored one (sent back unchanged when editing). */
const IMAGE_OR_LINK = /^(data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+|https?:\/\/[^\s]+\/api\/v1\/diet\/media\?[^\s]+)$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/;
const PHONE = /^[+0-9 ()-]{7,20}$/;

// ---------- meal diary ----------

export class CreateDietMealLogDto {
  @Matches(DATE) date!: string;
  @IsIn(DIET_MEAL_SLOTS) slot!: (typeof DIET_MEAL_SLOTS)[number];
  @IsOptional() @Matches(TIME) time?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsString() @MaxLength(MAX_PHOTO_DATA_URL) @Matches(IMAGE, { message: 'Fotoğraf PNG, JPEG veya WEBP olmalı.' })
  photo?: string;
}

export class ReviewDietMealLogDto {
  @IsIn(DIET_MEAL_RATINGS) rating!: (typeof DIET_MEAL_RATINGS)[number];
  @IsOptional() @IsString() @MaxLength(500) comment?: string;
}

export class ListDietMealLogsQueryDto {
  @IsOptional() @IsString() @Length(1, 120) clientId?: string;
  @IsOptional() @Matches(DATE) since?: string;
  @IsOptional() @IsIn(['true', 'false']) pending?: 'true' | 'false';
}

// ---------- surveys / consent ----------

export class SubmitDietSurveyDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(5) score!: number;
  @IsOptional() @IsString() @MaxLength(1000) comment?: string;
  @IsOptional() @IsString() @Length(1, 120) consultationId?: string;
}

export class SignDietConsentDto {
  @IsString() @Length(3, 120) fullName!: string;
  @IsString() @MaxLength(MAX_SIGNATURE_DATA_URL) @Matches(IMAGE, { message: 'İmza görüntüsü geçersiz.' }) signature!: string;
  @IsString() @Length(1, 40) formVersion!: string;
  @Equals(true, { message: 'Formu okuyup onaylamanız gerekir.' }) accepted!: boolean;
}

// ---------- loyalty ----------

export class AdjustDietLoyaltyDto {
  @Type(() => Number) @IsInt() @Min(-1000) @Max(1000) points!: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(-50) @Max(50) stamps?: number;
  @IsString() @Length(2, 160) reason!: string;
}

// ---------- site ----------

export class DietSiteServiceDto {
  @IsString() @Length(1, 60) id!: string;
  @IsString() @Length(2, 120) title!: string;
  @IsOptional() @IsString() @MaxLength(600) description?: string;
  @Type(() => Number) @IsInt() @Min(10) @Max(240) durationMin!: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(1_000_000) priceTl?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) sessions?: number | null;
  @IsOptional() @IsBoolean() sellOnline?: boolean;
}

export class DietLoyaltyRulesDto {
  @IsBoolean() enabled!: boolean;
  @Type(() => Number) @IsInt() @Min(2) @Max(50) stampsForReward!: number;
  @IsString() @Length(2, 160) rewardText!: string;
  @Type(() => Number) @IsInt() @Min(0) @Max(1000) pointsPerConsultation!: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(1000) pointsPerSurvey!: number;
}

export class UpdateDietSiteDto {
  @IsOptional() @Matches(SLUG, { message: 'Adres 3-48 karakter; küçük harf, rakam ve tire olmalı.' }) slug?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
  /** Hostname, e.g. www.klinikadi.com ('' removes it); normalized and checked in the service. */
  @IsOptional() @IsString() @MaxLength(253) customDomain?: string;
  @IsOptional() @IsString() @MaxLength(120) title?: string;
  @IsOptional() @IsString() @MaxLength(200) tagline?: string;
  @IsOptional() @IsString() @MaxLength(4000) about?: string;
  @IsOptional() @IsString() @MaxLength(120) dietitianName?: string;
  @IsOptional() @IsString() @MaxLength(200) credentials?: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsString() @MaxLength(30) whatsapp?: string;
  @IsOptional() @IsString() @MaxLength(160) email?: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @IsString() @MaxLength(500) mapsUrl?: string;
  @IsOptional() @IsString() @MaxLength(200) instagram?: string;
  @IsOptional() @IsString() @MaxLength(500) googleReviewUrl?: string;
  @IsOptional() @IsHexColor() primaryColor?: string;
  @IsOptional() @IsBoolean() bookingEnabled?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true })
  workDays?: number[];
  @IsOptional() @Matches(TIME) workStart?: string;
  @IsOptional() @Matches(TIME) workEnd?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(15) @Max(180) slotMinutes?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(4) @IsIn(DIET_CHANNELS, { each: true }) channels?: (typeof DIET_CHANNELS)[number][];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => DietSiteServiceDto)
  services?: DietSiteServiceDto[];
  @IsOptional() @IsBoolean() salesEnabled?: boolean;
  @IsOptional() @IsString() @MaxLength(40) iban?: string;
  @IsOptional() @IsString() @MaxLength(80) bankName?: string;
  @IsOptional() @IsString() @MaxLength(120) accountHolder?: string;
  @IsOptional() @IsString() @MaxLength(160) consentTitle?: string;
  @IsOptional() @IsString() @MaxLength(8000) consentText?: string;
  @IsOptional() @ValidateNested() @Type(() => DietLoyaltyRulesDto) loyalty?: DietLoyaltyRulesDto;
}

// ---------- posts (blog, recipes, before/after gallery) ----------

export class CreateDietPostDto {
  @IsIn(DIET_POST_TYPES) type!: (typeof DIET_POST_TYPES)[number];
  @IsString() @Length(2, 160) title!: string;
  @IsOptional() @IsString() @MaxLength(400) summary?: string;
  @IsOptional() @IsString() @MaxLength(20000) body?: string;
  @IsOptional() @IsString() @MaxLength(MAX_PHOTO_DATA_URL) @Matches(IMAGE_OR_LINK) image?: string | null;
  @IsOptional() @IsString() @MaxLength(MAX_PHOTO_DATA_URL / 2) @Matches(IMAGE_OR_LINK) beforeImage?: string | null;
  @IsOptional() @IsString() @MaxLength(MAX_PHOTO_DATA_URL / 2) @Matches(IMAGE_OR_LINK) afterImage?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(5000) kcal?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1440) prepMinutes?: number | null;
  @IsOptional() @IsBoolean() published?: boolean;
}

export class UpdateDietPostDto extends PartialType(CreateDietPostDto) {}

// ---------- bookings, orders, vouchers (staff) ----------

/** Opens a client record for a confirmed booking from someone who is not a client yet. */
export class DietBookingNewClientDto {
  @IsIn(DIET_SEXES) sex!: (typeof DIET_SEXES)[number];
  @Type(() => Number) @IsNumber() @Min(50) @Max(250) heightCm!: number;
  @Type(() => Number) @IsNumber() @Min(10) @Max(400) startWeightKg!: number;
  @Type(() => Number) @IsNumber() @Min(10) @Max(400) targetWeightKg!: number;
  @IsOptional() @IsIn(DIET_PROGRAMS) program?: (typeof DIET_PROGRAMS)[number];
}

export class UpdateDietBookingDto {
  @IsIn(DIET_BOOKING_STATUSES) status!: (typeof DIET_BOOKING_STATUSES)[number];
  @IsOptional() @IsString() @Length(1, 120) clientId?: string;
  @IsOptional() @ValidateNested() @Type(() => DietBookingNewClientDto) newClient?: DietBookingNewClientDto;
}

export class UpdateDietOrderDto {
  @IsIn(DIET_ORDER_STATUSES) status!: (typeof DIET_ORDER_STATUSES)[number];
}

export class CreateDietVoucherDto {
  @Type(() => Number) @IsNumber() @Min(1) @Max(1_000_000) amountTl!: number;
  @IsOptional() @IsString() @MaxLength(120) title?: string;
  @IsOptional() @IsString() @MaxLength(120) recipientName?: string;
}

export class RedeemDietVoucherDto {
  @IsOptional() @IsString() @Length(1, 120) clientId?: string;
}

// ---------- public site ----------

export class PublicDietSlotsQueryDto {
  @Matches(DATE) date!: string;
}

export class PublicDietBookingDto {
  @IsString() @Length(2, 120) name!: string;
  @Matches(PHONE, { message: 'Geçerli bir telefon numarası girin.' }) phone!: string;
  @IsOptional() @IsEmail() email?: string;
  @Matches(DATE) date!: string;
  @Matches(TIME) time!: string;
  @IsIn(DIET_CHANNELS) channel!: (typeof DIET_CHANNELS)[number];
  @IsOptional() @IsString() @Length(1, 60) serviceId?: string;
  @IsOptional() @IsString() @MaxLength(600) note?: string;
  @Equals(true, { message: 'KVKK aydınlatma metnini onaylamanız gerekir.' }) kvkk!: boolean;
}

export class PublicDietOrderDto {
  @IsIn(DIET_ORDER_KINDS) kind!: (typeof DIET_ORDER_KINDS)[number];
  @IsOptional() @IsString() @Length(1, 60) serviceId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(100) @Max(50_000) amountTl?: number;
  @IsString() @Length(2, 120) buyerName!: string;
  @Matches(PHONE, { message: 'Geçerli bir telefon numarası girin.' }) phone!: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @MaxLength(120) recipientName?: string;
  @IsOptional() @IsString() @MaxLength(300) message?: string;
  @Equals(true, { message: 'Satış koşullarını onaylamanız gerekir.' }) terms!: boolean;
  /** `card`: start an iyzico payment page (the clinic's own keys); default bank transfer. */
  @IsOptional() @IsIn(['transfer', 'card']) payWith?: 'transfer' | 'card';
}

