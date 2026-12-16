import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class HairWaSettingsDto {
  @ApiProperty({ description: 'AI answers incoming WhatsApp messages 24/7' })
  @IsBoolean()
  enabled!: boolean;

  @ApiPropertyOptional({ description: 'Meta WhatsApp Business phone number id of the salon number' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{6,25}$/, { message: 'Telefon numarası kimliği (Phone number ID) yalnızca rakamlardan oluşur.' })
  phoneNumberId?: string;

  @ApiPropertyOptional({ description: 'The number customers write to, for display' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  displayPhone?: string;

  @ApiPropertyOptional({ description: 'Branch the assistant books for' })
  @IsOptional()
  @IsString()
  branchId?: string;

  @ApiPropertyOptional({ description: 'Extra instructions from the salon (policies, parking, campaigns …)' })
  @IsOptional()
  @IsString()
  @MaxLength(1500)
  instructions?: string;
}

export class HairWaReplyDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  text!: string;
}

export class HairWaModeDto {
  @ApiProperty({ enum: ['ai', 'human'], description: 'human = staff took over, AI stays quiet' })
  @IsIn(['ai', 'human'])
  mode!: 'ai' | 'human';
}

export class HairWaChatMessageDto {
  @ApiProperty({ enum: ['customer', 'ai'] })
  @IsIn(['customer', 'ai'])
  role!: 'customer' | 'ai';

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  text!: string;
}

/** Test chat in the panel: same assistant, nothing is booked or sent. */
export class HairWaSimulateDto {
  @ApiProperty({ type: [HairWaChatMessageDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => HairWaChatMessageDto)
  messages!: HairWaChatMessageDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;
}
