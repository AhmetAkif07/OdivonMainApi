import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { DATE_ID, IdempotentDto, PaymentLineDto } from '../shared/hair-dto';

export class SellGiftCardDto extends IdempotentDto {
  @ApiProperty({ example: 500 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1)
  @Max(100_000)
  amount!: number;

  @ApiProperty()
  @IsString()
  branchId!: string;

  @ApiPropertyOptional({ description: 'Buyer (optional)' })
  @IsOptional()
  @IsString()
  customerId?: string;

  @ApiPropertyOptional({ description: 'Who the card is for (printed on it)' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  recipientName?: string;

  @ApiPropertyOptional({ description: 'Last valid day, YYYY-MM-DD' })
  @IsOptional()
  @Matches(DATE_ID)
  expiresAt?: string;

  @ApiProperty({ type: [PaymentLineDto], description: 'Must add up to the amount' })
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => PaymentLineDto)
  payments!: PaymentLineDto[];
}

export class AdjustPointsDto {
  @ApiProperty({ description: 'Positive adds, negative removes points' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(-100_000)
  @Max(100_000)
  amount!: number;

  @ApiProperty()
  @IsString()
  @Length(1, 200)
  reason!: string;
}
