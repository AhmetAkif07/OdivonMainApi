import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import type { Request } from 'express';
import { ErrorLogService } from '../../shared/errors/error-log.service';
import { DietSalesThrottlerGuard } from './diet-referral.controller';

export class DietClientErrorDto {
  @ApiProperty() @IsString() @MaxLength(1000) message!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) stack?: string;
  /** App route where it happened, e.g. /clients/abc. */
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) path?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(60) version?: string;
  /** web | mobile */
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) app?: string;
}

/**
 * Uncaught errors from the OdivonDiet web panel (and mobile), so they show up in the platform
 * panel's error logs next to server errors. No auth: errors on the login page count too.
 */
@ApiTags('diet-public')
@UseGuards(DietSalesThrottlerGuard)
@Controller('diet/public/client-error')
export class DietClientErrorController {
  constructor(private readonly errorLogs: ErrorLogService) {}

  @Post()
  @HttpCode(204)
  @Throttle({ default: { limit: 30, ttl: 600_000 } })
  @ApiOperation({ summary: 'İstemci (web/mobil) hatasını kaydet' })
  async report(@Body() dto: DietClientErrorDto, @Req() request: Request): Promise<void> {
    await this.errorLogs.record({
      requestId: (request as Request & { id?: string }).id,
      method: 'CLIENT',
      path: dto.path || '/',
      status: 0,
      code: dto.app === 'mobile' ? 'DIET_MOBILE_ERROR' : 'DIET_WEB_ERROR',
      message: dto.message,
      stack: dto.stack,
      module: 'diet',
      clientVersion: dto.version,
      userAgent: request.header('user-agent'),
    });
  }
}
