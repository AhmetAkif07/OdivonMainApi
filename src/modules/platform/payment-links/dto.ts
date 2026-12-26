import { IsEmail, IsIn, IsInt, IsISO8601, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export const PAYMENT_LINK_CURRENCIES = ['TL', 'USD', 'EUR', 'GBP'] as const;
export const PAYMENT_LINK_TYPES = ['collection', 'product'] as const;

export class CreatePaymentLinkDto {
  /** Shown to the customer on the PayTR page (4–200 characters). */
  @IsString()
  @MinLength(4)
  @MaxLength(200)
  name!: string;

  /** Amount in TL (or the chosen currency), e.g. 1499.90. */
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(1_000_000)
  amount!: number;

  @IsOptional()
  @IsIn(PAYMENT_LINK_CURRENCIES)
  currency?: (typeof PAYMENT_LINK_CURRENCIES)[number];

  /** `collection` (tahsilat: one payer, one payment, e-mail required) or `product` (satış: many buyers). */
  @IsOptional()
  @IsIn(PAYMENT_LINK_TYPES)
  linkType?: (typeof PAYMENT_LINK_TYPES)[number];

  /** 1 = tek çekim; 2–12 = en fazla taksit. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  maxInstallment?: number;

  @IsOptional()
  @IsIn(['tr', 'en'])
  lang?: 'tr' | 'en';

  /** Payer e-mail; required for `collection` links. */
  @IsOptional()
  @IsEmail()
  @MaxLength(100)
  email?: string;

  /** Stock limit for `product` links. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  maxCount?: number;

  /** ISO date-time; the link stops accepting payments after it. */
  @IsOptional()
  @IsISO8601()
  expiresAt?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  tenantId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  customerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  customerPhone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class SendPaymentLinkDto {
  @IsIn(['sms', 'email'])
  channel!: 'sms' | 'email';

  /** Phone (05XXXXXXXXX) for sms, address for email. */
  @IsString()
  @MaxLength(100)
  to!: string;
}

export class DeletePaymentLinkDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export interface PaymentLinksQuery {
  status?: string;
  tenantId?: string;
  q?: string;
  limit?: string;
}
