import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Length, MaxLength } from 'class-validator';

export class BeautySendSmsDto {
  @ApiProperty({ example: '0532 123 45 67' })
  @IsString()
  @Length(7, 30)
  phone!: string;

  @ApiProperty()
  @IsString()
  @Length(1, 918)
  message!: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) customerId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) branchId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) templateKey?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) templateTitle?: string;
  @ApiPropertyOptional({ description: 'Send through this provider instead of the default (test SMS)' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  providerId?: string;
}

export class BeautyTestSmsProviderDto {
  @ApiProperty() @IsString() @Length(2, 40) providerId!: string;
}
