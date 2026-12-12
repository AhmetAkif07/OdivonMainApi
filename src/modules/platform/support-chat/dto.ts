import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { PRODUCT_MODULES, ProductModule } from '../../../shared/authorization/constants';

export const SUPPORT_CHAT_STATUSES = ['open', 'closed'] as const;
export type SupportChatStatus = (typeof SUPPORT_CHAT_STATUSES)[number];
export const MAX_MESSAGE_LENGTH = 4000;
export const VISITOR_MESSAGE_LENGTH = 2000;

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

export class StartVisitorChatDto {
  @ApiProperty({ example: 'gym', description: 'Tanıtım sayfasının ürün kodu (data-product)' })
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{1,31}$/)
  product!: string;

  @ApiProperty({ example: 'Merhaba, fiyatlar hakkında bilgi alabilir miyim?' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(VISITOR_MESSAGE_LENGTH)
  message!: string;

  @ApiPropertyOptional({ example: 'Ayşe' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({ example: 'ayse@ornek.com' })
  @IsOptional()
  @IsEmail()
  @MaxLength(160)
  email?: string;

  @ApiPropertyOptional({ example: 'https://gym.odivon.com/fiyatlar' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  pageUrl?: string;

  /** Görünmez tuzak alanı: dolu gelirse bot sayılır. */
  @ApiPropertyOptional({ description: 'Boş bırakılmalı (bot tuzağı)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;
}

export class VisitorChatMessageDto {
  @ApiProperty({ example: 'Teşekkürler!' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(VISITOR_MESSAGE_LENGTH)
  body!: string;
}

export class VisitorContactDto {
  @ApiPropertyOptional({ example: 'Ayşe' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({ example: 'ayse@ornek.com' })
  @IsOptional()
  @IsEmail()
  @MaxLength(160)
  email?: string;
}
