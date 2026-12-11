import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { PRODUCT_MODULES, ProductModule } from '../../../shared/authorization/constants';

export const SUPPORT_CHAT_STATUSES = ['open', 'closed'] as const;
export type SupportChatStatus = (typeof SUPPORT_CHAT_STATUSES)[number];
export const MAX_MESSAGE_LENGTH = 4000;

export class StartSupportChatDto {
  @ApiProperty({ example: 'Turnike kartı okumuyor, yardımcı olur musunuz?' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_MESSAGE_LENGTH)
  message!: string;

  @ApiPropertyOptional({ enum: PRODUCT_MODULES, description: 'Uygulamanın ürünü; gönderilmezse kullanıcının tek ürünü kullanılır' })
  @IsOptional()
  @IsIn(PRODUCT_MODULES as unknown as string[])
  product?: ProductModule;

  @ApiPropertyOptional({ example: 'Turnike' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  subject?: string;
}

export class SupportChatMessageDto {
  @ApiProperty({ example: 'Teşekkürler, şimdi çalıştı.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_MESSAGE_LENGTH)
  body!: string;
}

export class UpdateSupportChatDto {
  @ApiPropertyOptional({ enum: SUPPORT_CHAT_STATUSES })
  @IsOptional()
  @IsIn(SUPPORT_CHAT_STATUSES as unknown as string[])
  status?: SupportChatStatus;

  @ApiPropertyOptional({ enum: PRODUCT_MODULES })
  @IsOptional()
  @IsIn(PRODUCT_MODULES as unknown as string[])
  product?: ProductModule;
}
