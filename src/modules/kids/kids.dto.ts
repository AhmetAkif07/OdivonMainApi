import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { PartialType } from '@nestjs/swagger';
import { KIDS_RECORD_KINDS } from './kids.constants';
import { KidsRecordKind, KidsRecordPriority, KidsRecordStatus } from './kids.types';

const STATUSES: readonly KidsRecordStatus[] = ['draft', 'active', 'pending', 'approved', 'blocked'];
const PRIORITIES: readonly KidsRecordPriority[] = ['normal', 'high', 'critical'];

export class CreateKidsRecordDto {
  @IsIn(KIDS_RECORD_KINDS) kind!: KidsRecordKind;
  @IsString() @Length(2, 160) name!: string;
  @IsString() @Length(2, 80) code!: string;
  @IsOptional() @IsString() @Length(1, 80) category?: string;
  @IsString() @Length(2, 120) location!: string;
  @IsOptional() @IsString() @Length(0, 120) department?: string;
  @IsOptional() @IsString() @Length(0, 240) primaryValue?: string;
  @IsOptional() @IsString() @Length(0, 240) secondaryValue?: string;
  @IsOptional() @IsString() @Length(0, 160) manufacturer?: string;
  @IsOptional() @IsString() @Length(0, 120) serialNumber?: string;
  @IsOptional() @IsString() @Length(0, 120) owner?: string;
  @IsOptional() @IsString() @Length(0, 40) dueDate?: string;
  @IsOptional() @IsIn(PRIORITIES) priority?: KidsRecordPriority;
  @IsOptional() @IsString() @Length(0, 160) reference?: string;
  @IsOptional() @IsString() @Length(0, 4000) notes?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) documentRefs?: string[];
  @IsOptional() @IsIn(STATUSES) status?: KidsRecordStatus;
}

export class UpdateKidsRecordDto extends PartialType(CreateKidsRecordDto) {
  @IsInt() @Min(1) expectedVersion!: number;
}

export class KidsListQueryDto {
  @IsOptional() @IsString() search?: string;
  @IsOptional() @IsIn(KIDS_RECORD_KINDS) kind?: KidsRecordKind;
  @IsOptional() @IsIn(STATUSES) status?: KidsRecordStatus;
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  archived = false;
  @IsOptional() @Transform(({ value }) => Number(value)) @IsInt() @Min(1) @Max(100) limit = 50;
  @IsOptional() @IsString() cursor?: string;
}

export class KidsNotificationSettingsDto {
  @IsBoolean() criticalAlerts!: boolean;
  @IsBoolean() weeklyDigest!: boolean;
  @IsBoolean() productUpdates!: boolean;
}

export class UpdateKidsSettingsDto {
  @IsString() @Length(2, 160) companyName!: string;
  @IsString() @Length(2, 80) region!: string;
  @ValidateNested()
  @Type(() => KidsNotificationSettingsDto)
  notifications!: KidsNotificationSettingsDto;
}

export class CompleteKidsOnboardingDto {
  @IsString() @Length(2, 160) legalName!: string;
  @IsString() @Length(2, 80) country!: string;
  @IsString() @Length(2, 120) complianceContactName!: string;
  @IsEmail() complianceContactEmail!: string;
  @IsArray() @IsString({ each: true }) targetMarkets!: string[];
}
