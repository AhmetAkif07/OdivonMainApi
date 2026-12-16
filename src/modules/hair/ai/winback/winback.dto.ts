import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class HairWinbackDraftDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @IsString({ each: true })
  customerIds!: string[];

  @ApiProperty({ enum: ['sms', 'whatsapp'] })
  @IsIn(['sms', 'whatsapp'])
  channel!: 'sms' | 'whatsapp';

  @ApiPropertyOptional({ description: 'Optional offer in the owner\'s words, e.g. "Bu hafta boyada %15 indirim"' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  offer?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(200)
  bookingUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  salonName?: string;
}

export class HairWinbackMessageDto {
  @ApiProperty()
  @IsString()
  customerId!: string;

  @ApiProperty()
  @IsString()
  @MinLength(5)
  @MaxLength(600)
  text!: string;
}

export class HairWinbackSendDto {
  @ApiProperty({ type: [HairWinbackMessageDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => HairWinbackMessageDto)
  items!: HairWinbackMessageDto[];
}

export class HairWinbackMarkDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsString({ each: true })
  customerIds!: string[];
}
