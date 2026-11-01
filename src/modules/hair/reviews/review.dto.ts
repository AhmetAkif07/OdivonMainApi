import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class SubmitReviewDto {
  @ApiProperty({ minimum: 1, maximum: 5 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class RequestReviewDto {
  @ApiProperty()
  @IsString()
  appointmentId!: string;

  @ApiPropertyOptional({ description: 'Also text the link (default true)' })
  @IsOptional()
  @IsBoolean()
  sendSms?: boolean;
}

export class UpdateReviewDto {
  @ApiProperty({ description: 'Hidden reviews are not shown on the booking page' })
  @IsBoolean()
  hidden!: boolean;
}
