import { Body, Controller, Get, HttpCode, Injectable, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import type { Request } from 'express';
import { EmailVerifiedGuard } from '../../shared/auth/email-verified.guard';
import { FirebaseAppCheckGuard } from '../../shared/auth/firebase-app-check.guard';
import { FirebaseAuthGuard } from '../../shared/auth/firebase-auth.guard';
import { RequireModule } from '../../shared/authorization/module.decorator';
import { ModuleGuard } from '../../shared/authorization/module.guard';
import { RoleGuard } from '../../shared/authorization/role.guard';
import { Roles } from '../../shared/authorization/roles.decorator';
import { ClientThrottlerGuard, clientAddress } from '../../shared/http/client-throttler.guard';
import { TenantGuard } from '../../shared/tenancy/tenant.guard';
import { DietStaffGuard } from './diet-access.guards';
import { DietReferralService } from './diet-referral.service';

export class ClaimDietReferralDto {
  @ApiProperty({ example: 'K7M2QX' })
  @IsString()
  @MinLength(4)
  @MaxLength(32)
  code!: string;
}

export class DietDemoRequestDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) clinic?: string;
  @ApiProperty() @IsString() @MinLength(7) @MaxLength(40) phone!: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(254) email?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

/**
 * Referral program. Not behind SubscriptionGuard: a clinic whose trial ended can still see its
 * link, and a brand-new clinic claims its code before anything else.
 */
@ApiTags('diet')
@ApiBearerAuth()
@RequireModule('diet')
@UseGuards(FirebaseAppCheckGuard, FirebaseAuthGuard, TenantGuard, ModuleGuard, DietStaffGuard, RoleGuard)
@Controller('diet/referral')
export class DietReferralController {
  constructor(private readonly referrals: DietReferralService) {}

  @Get()
  @Roles('owner', 'admin')
  @UseGuards(EmailVerifiedGuard)
  @ApiOperation({ summary: 'Tavsiye bağlantısı ve bu bağlantıyla gelen klinikler' })
  overview() {
    return this.referrals.overview();
  }

  @Post('claim')
  @HttpCode(200)
  @Roles('owner')
  @ApiOperation({ summary: 'Yeni klinik: kayıt olurken kullanılan tavsiye kodunu kaydet (30 gün deneme)' })
  claim(@Body() dto: ClaimDietReferralDto) {
    return this.referrals.claim(dto.code);
  }
}

@Injectable()
export class DietSalesThrottlerGuard extends ClientThrottlerGuard {}

/** OdivonDiet's own sales page: "Demo isteyin". */
@ApiTags('diet-public')
@UseGuards(DietSalesThrottlerGuard)
@Controller('diet/public/demo-request')
export class DietDemoRequestController {
  constructor(private readonly referrals: DietReferralService) {}

  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 3, ttl: 600_000 } })
  @ApiOperation({ summary: 'Satış sayfasından demo talebi' })
  request(@Body() dto: DietDemoRequestDto, @Req() request: Request) {
    return this.referrals.demoRequest(dto, clientAddress(request as unknown as Record<string, unknown>));
  }
}
