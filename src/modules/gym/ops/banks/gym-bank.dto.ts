import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { BaseDocument } from '../../../../shared/firestore/base-document';

export interface GymBank extends BaseDocument {
  tenantId?: string;
  bankName: string;
  code?: string;
  branchCode?: string;
  branchName?: string;
  accountNumber?: string;
  iban?: string;
  currency?: string;
  hasPos: boolean;
  posTerminalNo?: string;
  posModel?: string;
  posCommissionRate?: number;
  isDefaultPos?: boolean;
  status: 'active' | 'inactive';
  colorTag?: string;
  icon?: string;
  notes?: string;
}

/** Fields shared by create and update. */
class GymBankExtraFieldsDto {
  @ApiPropertyOptional({ example: '0062', description: 'Banka kodu' })
  @IsOptional()
  @IsString()
  code?: string;

  @ApiPropertyOptional({ example: '123', description: 'Şube kodu' })
  @IsOptional()
  @IsString()
  branchCode?: string;

  @ApiPropertyOptional({ example: 'TRY' })
  @IsOptional()
  @IsString()
  currency?: string;

  @ApiPropertyOptional({ example: 'account_balance' })
  @IsOptional()
  @IsString()
  icon?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;

  // Older panel versions send these next to the real fields (bankName, hasPos, posCommissionRate,
  // status). They are accepted so the request is not rejected, and never stored.
  @ApiPropertyOptional({ deprecated: true, description: 'bankName kullanın' })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ deprecated: true, description: 'hasPos kullanın' })
  @IsOptional()
  @IsBoolean()
  hasPosDevice?: boolean;

  @ApiPropertyOptional({ deprecated: true, description: 'posCommissionRate kullanın' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  commissionRate?: number;

  @ApiPropertyOptional({ deprecated: true, description: 'status kullanın' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateGymBankDto extends GymBankExtraFieldsDto {
  @ApiProperty({ example: 'Garanti BBVA', description: 'Banka adı' })
  @IsString()
  bankName!: string;

  @ApiPropertyOptional({ example: 'Kadıköy Şubesi' })
  @IsOptional()
  @IsString()
  branchName?: string;

  @ApiPropertyOptional({ example: '1234567' })
  @IsOptional()
  @IsString()
  accountNumber?: string;

  @ApiPropertyOptional({ example: 'TR12 0006 2000 0001 2345 6789 01' })
  @IsOptional()
  @IsString()
  iban?: string;

  @ApiPropertyOptional({ example: true, description: 'Bu bankaya ait fiziki POS cihazı var mı?' })
  @IsOptional()
  @IsBoolean()
  hasPos?: boolean;

  @ApiPropertyOptional({ example: 'GAR-0091823', description: 'POS Terminal Numarası' })
  @IsOptional()
  @IsString()
  posTerminalNo?: string;

  @ApiPropertyOptional({ example: 'Beko 300TR Android POS' })
  @IsOptional()
  @IsString()
  posModel?: string;

  @ApiPropertyOptional({ example: 1.85, description: 'POS komisyon oranı (%)' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  posCommissionRate?: number;

  @ApiPropertyOptional({ example: true, description: 'Varsayılan POS mu?' })
  @IsOptional()
  @IsBoolean()
  isDefaultPos?: boolean;

  @ApiPropertyOptional({ example: 'active', enum: ['active', 'inactive'] })
  @IsOptional()
  @IsString()
  status?: 'active' | 'inactive';

  @ApiPropertyOptional({ example: 'emerald' })
  @IsOptional()
  @IsString()
  colorTag?: string;
}

export class UpdateGymBankDto extends GymBankExtraFieldsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  bankName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  accountNumber?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  iban?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  hasPos?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  posTerminalNo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  posModel?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  posCommissionRate?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isDefaultPos?: boolean;

  @ApiPropertyOptional({ enum: ['active', 'inactive'] })
  @IsOptional()
  @IsString()
  status?: 'active' | 'inactive';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  colorTag?: string;
}

