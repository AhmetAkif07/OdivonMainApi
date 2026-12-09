import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Max, MaxLength, Min } from 'class-validator';
import { DIET_WAITLIST_STATUSES } from './diet-desk.types';
import { DIET_CHANNELS } from './diet.types';

export class CreateDietWaitlistDto {
  @IsOptional() @IsString() @MaxLength(80) clientId?: string | null;
  @IsString() @Length(2, 120) name!: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(7) @Type(() => Number) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true })
  preferredDays?: number[];
  @IsOptional() @IsString() @MaxLength(120) preferredTimes?: string;
  @IsOptional() @IsIn(DIET_CHANNELS) channel?: (typeof DIET_CHANNELS)[number];
  @IsOptional() @IsString() @MaxLength(600) note?: string;
  @IsOptional() @IsIn(DIET_WAITLIST_STATUSES) status?: (typeof DIET_WAITLIST_STATUSES)[number];
}

export class UpdateDietWaitlistDto extends PartialType(CreateDietWaitlistDto) {}

export class SaveDietBranchDto {
  @IsString() @Length(2, 120) name!: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @IsString() @MaxLength(30) phone?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class UpdateDietBranchDto extends PartialType(SaveDietBranchDto) {}

export class SetDietCashIgnoredDto {
  @IsBoolean() ignored!: boolean;
}
