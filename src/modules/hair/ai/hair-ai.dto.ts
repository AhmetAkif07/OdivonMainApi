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

export const AI_CHANNELS = ['sms', 'whatsapp', 'instagram'] as const;
export type AiChannel = (typeof AI_CHANNELS)[number];

export const AI_TONES = ['samimi', 'resmi', 'enerjik'] as const;
export type AiTone = (typeof AI_TONES)[number];

export class HairAiCampaignTextDto {
  @ApiProperty({ description: 'What the campaign is about, in the salon owner\'s words' })
  @IsString()
  @MinLength(3)
  @MaxLength(600)
  goal!: string;

  @ApiProperty({ enum: AI_CHANNELS })
  @IsIn(AI_CHANNELS)
  channel!: AiChannel;

  @ApiPropertyOptional({ enum: AI_TONES })
  @IsOptional()
  @IsIn(AI_TONES)
  tone?: AiTone;

  @ApiPropertyOptional({ description: 'Salon name to sign the message with' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  salonName?: string;

  @ApiPropertyOptional({ description: 'Online booking link to include' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  bookingUrl?: string;
}

export class HairAiChatMessageDto {
  @ApiProperty({ enum: ['user', 'assistant'] })
  @IsIn(['user', 'assistant'])
  role!: 'user' | 'assistant';

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content!: string;
}

export class HairAiAssistantDto {
  @ApiProperty({ type: [HairAiChatMessageDto], description: 'Conversation so far; the last one is the question' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => HairAiChatMessageDto)
  messages!: HairAiChatMessageDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  branchId?: string;
}
