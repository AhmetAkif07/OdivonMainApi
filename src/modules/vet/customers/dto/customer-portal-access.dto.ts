import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MinLength } from 'class-validator';

export class CustomerPortalAccessDto {
  @ApiProperty()
  @IsBoolean()
  portalAccess!: boolean;

  @ApiPropertyOptional({ description: 'Boş bırakılırsa müşteri parolasını davet bağlantısından kendisi belirler' })
  @IsOptional()
  @IsString()
  @MinLength(6)
  password?: string;

  @ApiPropertyOptional({ description: 'Parola belirleme bağlantısını müşterinin e-postasına gönderir' })
  @IsOptional()
  @IsBoolean()
  sendPortalInvite?: boolean;
}
