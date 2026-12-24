import { Body, Controller, Get, HttpCode, Injectable, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { FirebaseAuthGuard } from '../../shared/auth/firebase-auth.guard';
import { RoleGuard } from '../../shared/authorization/role.guard';
import { Roles } from '../../shared/authorization/roles.decorator';
import { ClientThrottlerGuard, clientAddress } from '../../shared/http/client-throttler.guard';
import { TenantGuard } from '../../shared/tenancy/tenant.guard';
import {
  ClaimPartnerCodeDto,
  PartnerApplicationDto,
  PartnerPasswordCheckDto,
  PartnerPasswordCompleteDto,
  PartnerPasswordRequestDto,
} from './dto';
import { PartnerAccountService } from './partner-account.service';
import { PartnerApplicationsService } from './partner-applications.service';
import { PartnerAttributionService } from './partner-attribution.service';
import { PartnerCommissionService } from './partner-commission.service';
import { PartnerPasswordService } from './partner-password.service';
import { CurrentPartner, PartnerGuard } from './partner.guard';
import type { Partner } from './partner.types';

@Injectable()
export class PartnerPublicThrottlerGuard extends ClientThrottlerGuard {}

/** odivon.com/partnerlik, the product sign-up forms and the panel's password pages; no sign-in. */
@ApiTags('partners-public')
@UseGuards(PartnerPublicThrottlerGuard)
@Controller('public/partners')
export class PartnerPublicController {
  constructor(
    private readonly applications: PartnerApplicationsService,
    private readonly attribution: PartnerAttributionService,
    private readonly passwords: PartnerPasswordService,
  ) {}

  @Post('applications')
  @HttpCode(200)
  @Throttle({ default: { limit: 3, ttl: 600_000 } })
  @ApiOperation({ summary: 'Satış ortaklığı başvurusu (odivon.com/partnerlik formu)' })
  apply(@Body() dto: PartnerApplicationDto, @Req() request: Request) {
    return this.applications.submit(dto, clientAddress(request as unknown as Record<string, unknown>));
  }

  @Get('codes/:code')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Satış ortağı kodu geçerli mi? (yalnız evet/hayır)' })
  check(@Param('code') code: string) {
    return this.attribution.check(code);
  }

  @Post('password/request')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 900_000 } })
  @ApiOperation({ summary: 'Şifre yenileme e-postası iste (yanıt her adres için aynı)' })
  requestPassword(@Body() dto: PartnerPasswordRequestDto) {
    return this.passwords.request(dto.email);
  }

  @Post('password/check')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Şifre bağlantısı geçerli mi?' })
  checkPasswordLink(@Body() dto: PartnerPasswordCheckDto) {
    return this.passwords.check(dto.token);
  }

  @Post('password/complete')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 900_000 } })
  @ApiOperation({ summary: 'Bağlantıyla şifre belirle (bağlantı bir kez kullanılır)' })
  completePassword(@Body() dto: PartnerPasswordCompleteDto) {
    return this.passwords.complete(dto.token, dto.password);
  }
}

/** Any product's tenant: enter the partner code within the claim window, see who its partner is. */
@ApiTags('partners')
@ApiBearerAuth()
@UseGuards(FirebaseAuthGuard, TenantGuard, RoleGuard)
@Controller('partners/attribution')
export class PartnerAttributionController {
  constructor(private readonly attribution: PartnerAttributionService) {}

  @Get()
  @Roles('owner', 'admin')
  @ApiOperation({ summary: 'İşletmenin bağlı olduğu satış ortağı' })
  current() {
    return this.attribution.current();
  }

  @Post('claim')
  @HttpCode(200)
  @Roles('owner')
  @ApiOperation({ summary: 'Yeni işletme: satış ortağı kodunu kaydet (kayıttan sonraki 14 gün içinde, bir kez)' })
  claim(@Body() dto: ClaimPartnerCodeDto) {
    return this.attribution.claim(dto.code, dto.source ?? 'code');
  }
}

/** partner.odivon.com: the signed-in partner's own data. */
@ApiTags('partners')
@ApiBearerAuth()
@UseGuards(FirebaseAuthGuard, PartnerGuard)
@Controller('partners/me')
export class PartnerMeController {
  constructor(
    private readonly accounts: PartnerAccountService,
    private readonly attribution: PartnerAttributionService,
    private readonly commissions: PartnerCommissionService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Satış ortağı özeti: profil, bağlantı, program kuralları, bakiyeler' })
  overview(@CurrentPartner() partner: Partner) {
    return this.accounts.overview(partner);
  }

  @Get('customers')
  @ApiOperation({ summary: 'Satış ortağının getirdiği işletmeler' })
  customers(@CurrentPartner() partner: Partner) {
    return this.attribution.customersOf(partner.id);
  }

  @Get('commissions')
  @ApiOperation({ summary: 'Komisyon hareketleri' })
  commissionList(@CurrentPartner() partner: Partner) {
    return this.commissions.list({ partnerId: partner.id });
  }

  @Get('payouts')
  @ApiOperation({ summary: 'Hakedişler' })
  payouts(@CurrentPartner() partner: Partner) {
    return this.commissions.listPayouts({ partnerId: partner.id });
  }

  @Post('contract/accept')
  @HttpCode(200)
  @ApiOperation({ summary: 'Satış ortaklığı sözleşmesini onayla (kod bundan sonra kullanılabilir)' })
  acceptContract(@CurrentPartner() partner: Partner) {
    return this.accounts.acceptContract(partner);
  }
}
