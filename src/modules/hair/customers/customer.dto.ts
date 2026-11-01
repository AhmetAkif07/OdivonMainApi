import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { DATE_ID } from '../shared/hair-dto';

export const CUSTOMER_SOURCES = ['walk-in', 'online', 'referral', 'phone'] as const;
export const GENDERS = ['male', 'female', 'other'] as const;
/** Where a consent was given or withdrawn (KVKK proof). `anonymization` is set by the server. */
export const CONSENT_CHANNELS = ['panel', 'in-person', 'phone', 'online', 'whatsapp', 'paper', 'anonymization'] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];
export const CONSENT_FIELDS = ['consentSms', 'consentEmail', 'consentWhatsapp', 'consentCommercialIys', 'consentPhotos'] as const;

export class CreateHairCustomerDto {
  @ApiProperty()
  @IsString()
  @Length(1, 80)
  firstName!: string;

  @ApiProperty()
  @IsString()
  @Length(0, 80)
  lastName!: string;

  @ApiProperty({ example: '+905321234567', description: 'Unique per salon; normalised to E.164' })
  @IsString()
  @MaxLength(32)
  phone!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @MaxLength(120)
  email?: string;

  @ApiPropertyOptional({ enum: GENDERS })
  @IsOptional()
  @IsIn(GENDERS)
  gender?: (typeof GENDERS)[number];

  @ApiPropertyOptional({ example: '1990-05-15' })
  @IsOptional()
  @Matches(DATE_ID)
  birthDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;

  @ApiPropertyOptional({ description: 'Allergy / sensitivity note (dye, chemicals)' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  allergies?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(DATE_ID)
  lastPatchTestDate?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  tags?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  preferredStaffId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  preferredBranchId?: string;

  @ApiPropertyOptional({ enum: CUSTOMER_SOURCES })
  @IsOptional()
  @IsIn(CUSTOMER_SOURCES)
  source?: (typeof CUSTOMER_SOURCES)[number];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  consentSms?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  consentEmail?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  consentWhatsapp?: boolean;

  @ApiPropertyOptional({ description: 'İYS commercial message consent (birthday, re-engagement)' })
  @IsOptional()
  @IsBoolean()
  consentCommercialIys?: boolean;

  @ApiPropertyOptional({ description: 'KVKK consent for taking / storing photos' })
  @IsOptional()
  @IsBoolean()
  consentPhotos?: boolean;

  @ApiPropertyOptional({
    enum: CONSENT_CHANNELS.filter((c) => c !== 'anonymization'),
    description: 'How consent changes in this request were collected; default panel',
  })
  @IsOptional()
  @IsIn(CONSENT_CHANNELS.filter((c) => c !== 'anonymization'))
  consentChannel?: ConsentChannel;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  photoUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateHairCustomerDto extends PartialType(CreateHairCustomerDto) {}

export class MergeHairCustomerDto {
  @ApiProperty({ description: 'Duplicate customer merged INTO the path customer, then removed' })
  @IsString()
  sourceId!: string;
}

/** One spreadsheet row; each row is checked on its own so one bad row does not stop the import. */
export class ImportHairCustomerRowDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) firstName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) lastName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) phone?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) email?: string;
  @ApiPropertyOptional({ enum: GENDERS }) @IsOptional() @IsString() @MaxLength(10) gender?: string;
  @ApiPropertyOptional({ example: '1990-05-15' }) @IsOptional() @IsString() @MaxLength(10) birthDate?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) notes?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) allergies?: string;
  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(40, { each: true })
  tags?: string[];
}

export class ImportHairCustomersDto {
  @ApiProperty({ type: [ImportHairCustomerRowDto], description: 'At most 100 rows per call' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ImportHairCustomerRowDto)
  rows!: ImportHairCustomerRowDto[];
}
