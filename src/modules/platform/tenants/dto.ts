import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsPositive,
  IsString,
  Max,
} from 'class-validator';
import { PRODUCT_MODULES, ProductModule } from '../../../shared/authorization/constants';

export class ListTenantsQueryDto {
  @IsOptional()
  module?: string;

  @IsOptional()
  status?: 'active' | 'inactive';

  @IsOptional()
  membership?: 'trial' | 'active' | 'expired' | 'cancelled';

  @IsOptional()
  isDemo?: string; // 'true' | 'false'

  @IsOptional()
  emailVerified?: string; // owner e-mail verified: 'true' | 'false'

  @IsOptional()
  @IsString()
  q?: string;

  @IsOptional()
  page?: string;

  @IsOptional()
  pageSize?: string;
}

export class UpdateTenantDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  /** Business categories (product modules). At least one, no duplicates, only known modules. */
  @IsOptional()
  @IsArray()
  @ArrayNotEmpty({ message: 'En az bir kategori seçilmeli' })
  @ArrayMaxSize(PRODUCT_MODULES.length)
  @ArrayUnique()
  @IsIn(PRODUCT_MODULES, { each: true, message: 'Geçersiz kategori' })
  modules?: ProductModule[];
}

export class ExtendTenantDurationDto {
  @IsEnum(['trial', 'subscription'])
  target!: 'trial' | 'subscription';

  @IsInt()
  @IsPositive()
  @Max(3650) // Max 10 years
  days!: number;

  @IsOptional()
  @IsString()
  reason?: string;
}

export class SetTenantExpiryDto {
  @IsEnum(['trial', 'subscription'])
  target!: 'trial' | 'subscription';

  @IsISO8601()
  endsAt!: string;

  @IsOptional()
  @IsString()
  reason?: string;
}

export class SuspendTenantDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

export class PurgeTenantStepDto {
  /** The tenant's name typed by the admin; must match before anything is deleted. */
  @IsString()
  confirmName!: string;

  @IsOptional()
  @IsString()
  reason?: string;
}
