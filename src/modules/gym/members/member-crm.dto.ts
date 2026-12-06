import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class ResendWelcomeDto {
  @ApiPropertyOptional({ description: 'Yeni geçici şifre oluştur ve maile ekle (eski şifre geçersiz olur)' })
  @IsOptional()
  @IsBoolean()
  resetPassword?: boolean;
}

export class LogMemberContactDto {
  @ApiProperty({ enum: ['whatsapp', 'phone'] })
  @IsIn(['whatsapp', 'phone'])
  channel!: 'whatsapp' | 'phone';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
