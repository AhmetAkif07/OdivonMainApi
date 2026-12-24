import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { APPLICATION_STATUSES, PARTNER_PRODUCTS, PARTNER_TYPES } from './partner.types';

export class PartnerApplicationDto {
  @ApiProperty({ enum: PARTNER_TYPES }) @IsIn(PARTNER_TYPES) type!: (typeof PARTNER_TYPES)[number];
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(160) companyName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(/^[0-9]{10,11}$/) taxNumber?: string;
  @ApiProperty() @IsEmail() @MaxLength(254) email!: string;
  @ApiProperty() @IsString() @MinLength(7) @MaxLength(40) phone!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) city?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) website?: string;
  @ApiProperty({ enum: PARTNER_PRODUCTS, isArray: true })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(PARTNER_PRODUCTS.length) @IsIn(PARTNER_PRODUCTS, { each: true })
  products!: string[];
  @ApiPropertyOptional({ description: 'Müşterilere nasıl ulaşıyorsunuz?' }) @IsOptional() @IsString() @MaxLength(500) channel?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @ApiProperty({ description: 'KVKK aydınlatma metni okundu ve onaylandı' }) @IsBoolean() @Equals(true) kvkkAccepted!: boolean;
}

export class PartnerPasswordRequestDto {
  @ApiProperty() @IsEmail() @MaxLength(254) email!: string;
}

export class PartnerPasswordCheckDto {
  @ApiProperty({ description: 'E-postadaki bağlantının `kod` değeri' }) @IsString() @MaxLength(128) token!: string;
}

export class PartnerPasswordCompleteDto extends PartnerPasswordCheckDto {
  @ApiProperty({ minLength: 8, maxLength: 128 }) @IsString() @MinLength(8) @MaxLength(128) password!: string;
}

export class ClaimPartnerCodeDto {
  @ApiProperty({ example: 'PK7M2QXA' }) @IsString() @MinLength(4) @MaxLength(32) code!: string;
  @ApiPropertyOptional({ enum: ['link', 'code'], description: 'link: kod satış ortağı bağlantısından geldi' })
  @IsOptional() @IsIn(['link', 'code']) source?: 'link' | 'code';
}

export class ListApplicationsQueryDto {
  @ApiPropertyOptional({ enum: APPLICATION_STATUSES }) @IsOptional() @IsIn(APPLICATION_STATUSES) status?: (typeof APPLICATION_STATUSES)[number];
}

export class RejectApplicationDto {
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(500) reason!: string;
}

export class PartnerStatusDto {
  @ApiProperty({ enum: ['active', 'suspended', 'terminated'] }) @IsIn(['active', 'suspended', 'terminated']) status!: 'active' | 'suspended' | 'terminated';
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) reason!: string;
  @ApiPropertyOptional({ description: 'Fesih sözleşme ihlali nedeniyle mi? (komisyonlar durur, ödenmemişler iptal olur)' })
  @IsOptional() @IsBoolean() breach?: boolean;
}

export class CancelCommissionDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

export class CreatePayoutsDto {
  @ApiProperty({ example: '2026-12' }) @IsString() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) period!: string;
}

export class MarkPayoutPaidDto {
  @ApiProperty({ description: 'Dekont / fatura numarası' }) @IsString() @MinLength(2) @MaxLength(120) reference!: string;
}

export class ListCommissionsQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() partnerId?: string;
  @ApiPropertyOptional({ enum: ['pending', 'available', 'paid', 'cancelled'] }) @IsOptional() @IsIn(['pending', 'available', 'paid', 'cancelled']) status?: string;
}

export class ListPayoutsQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() partnerId?: string;
  @ApiPropertyOptional({ enum: ['open', 'paid'] }) @IsOptional() @IsIn(['open', 'paid']) status?: string;
}

export class UpdatePartnerSettingsDto {
  @ApiPropertyOptional({ example: 0.25 }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0.01) @Max(0.5) rate?: number;
  @ApiPropertyOptional({ example: 30 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(120) holdDays?: number;
  @ApiPropertyOptional({ example: 50000 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) minPayoutKurus?: number;
  @ApiPropertyOptional({ example: 0.2 }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(0.5) vatRate?: number;
  @ApiPropertyOptional({ example: 14 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(90) claimWindowDays?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
