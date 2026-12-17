import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlatformAuditService } from '../platform/audit/platform-audit.service';
import { CurrentPlatformAdmin, RequirePlatformAdmin } from '../platform/platform-admin.decorator';
import { PlatformAdminUser } from '../platform/platform-admin.guard';
import {
  CancelCommissionDto,
  CreatePayoutsDto,
  ListApplicationsQueryDto,
  ListCommissionsQueryDto,
  ListPayoutsQueryDto,
  MarkPayoutPaidDto,
  PartnerStatusDto,
  RejectApplicationDto,
  UpdatePartnerSettingsDto,
} from './dto';
import { PartnerAccountService } from './partner-account.service';
import { PartnerApplicationsService } from './partner-applications.service';
import { PartnerCommissionService } from './partner-commission.service';
import { PartnerProgramService } from './partner-program.service';

const who = (admin: PlatformAdminUser) => admin.email || admin.uid;

/** OdivonManagement > Partnerler: applications, partners, commissions, payouts, program settings. */
@ApiTags('platform-partners')
@RequirePlatformAdmin()
@Controller('platform/partners')
export class PlatformPartnersController {
  constructor(
    private readonly applications: PartnerApplicationsService,
    private readonly accounts: PartnerAccountService,
    private readonly commissions: PartnerCommissionService,
    private readonly program: PartnerProgramService,
    private readonly audit: PlatformAuditService,
  ) {}

  @Get('applications')
  @ApiOperation({ summary: 'Satış ortaklığı başvuruları' })
  listApplications(@Query() query: ListApplicationsQueryDto) {
    return this.applications.list(query.status);
  }

  @Post('applications/:id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Başvuruyu onayla: satış ortağı, kod ve giriş hesabı oluşur; e-posta gider' })
  async approve(@Param('id') id: string, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    const result = await this.applications.approve(id, who(admin));
    await this.audit.record({
      adminUid: admin.uid, adminEmail: admin.email, action: 'PARTNER_APPLICATION_APPROVED', targetType: 'partner',
      targetId: result.partner.id, before: { applicationId: id, status: 'new' }, after: { status: 'approved', code: result.partner.code },
    });
    return result;
  }

  @Post('applications/:id/resend-approval')
  @HttpCode(200)
  @ApiOperation({ summary: 'Onaylanmış başvurunun onay e-postasını (kod, panel adresi, şifre bağlantısı) tekrar gönder' })
  async resendApproval(@Param('id') id: string, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    const result = await this.applications.resendApprovalMail(id);
    await this.audit.record({
      adminUid: admin.uid, adminEmail: admin.email, action: 'PARTNER_APPROVAL_MAIL_RESENT', targetType: 'partner',
      targetId: id, before: null, after: { email: result.email, approvalMailCount: result.approvalMailCount },
    });
    return result;
  }

  @Post('applications/:id/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Başvuruyu gerekçesiyle reddet; e-posta gider' })
  async reject(@Param('id') id: string, @Body() dto: RejectApplicationDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    const result = await this.applications.reject(id, dto.reason, who(admin));
    await this.audit.record({
      adminUid: admin.uid, adminEmail: admin.email, action: 'PARTNER_APPLICATION_REJECTED', targetType: 'partner',
      targetId: id, before: { status: 'new' }, after: { status: 'rejected' }, reason: dto.reason,
    });
    return result;
  }

  @Get()
  @ApiOperation({ summary: 'Partnerler: müşteri sayısı ve komisyon toplamlarıyla (kuruş)' })
  list() {
    return this.accounts.list();
  }

  @Get('settings')
  @ApiOperation({ summary: 'Program ayarları: oran, bekleme, alt limit, KDV, kod giriş süresi' })
  settings() {
    return this.program.settings();
  }

  @Patch('settings')
  @ApiOperation({ summary: 'Program ayarlarını güncelle (yeni ödemelerden itibaren geçerli)' })
  async updateSettings(@Body() dto: UpdatePartnerSettingsDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    const { reason, ...patch } = dto;
    const { before, after } = await this.program.update(patch, who(admin));
    await this.audit.record({
      adminUid: admin.uid, adminEmail: admin.email, action: 'PARTNER_SETTINGS_UPDATED', targetType: 'partner',
      targetId: 'settings', before: { ...before }, after: { ...after }, reason: reason ?? null,
    });
    return after;
  }

  @Get('commissions')
  @ApiOperation({ summary: 'Komisyonlar (satış ortağı ve durum filtresiyle)' })
  listCommissions(@Query() query: ListCommissionsQueryDto) {
    return this.commissions.list({ partnerId: query.partnerId, status: query.status });
  }

  @Post('commissions/:id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'İade: ödenmemiş komisyonu iptal et, ödenmişi sonraki hakedişten düş' })
  async cancelCommission(@Param('id') id: string, @Body() dto: CancelCommissionDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    const result = await this.commissions.cancel(id, dto.reason, who(admin));
    await this.audit.record({
      adminUid: admin.uid, adminEmail: admin.email, action: result.cancelled ? 'PARTNER_COMMISSION_CANCELLED' : 'PARTNER_COMMISSION_REVERSED',
      targetType: 'partner', targetId: id, after: { cancelled: result.cancelled, reversalId: result.reversal?.id ?? null }, reason: dto.reason,
    });
    return result;
  }

  @Get('payouts')
  @ApiOperation({ summary: 'Hakedişler' })
  listPayouts(@Query() query: ListPayoutsQueryDto) {
    return this.commissions.listPayouts({ partnerId: query.partnerId, status: query.status });
  }

  @Post('payouts')
  @HttpCode(200)
  @ApiOperation({ summary: 'Bir ay için hakedişleri oluştur (alt limitin altındakiler devreder; tekrar çalıştırmak güvenli)' })
  async createPayouts(@Body() dto: CreatePayoutsDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    const result = await this.commissions.createPayouts(dto.period, who(admin));
    await this.audit.record({
      adminUid: admin.uid, adminEmail: admin.email, action: 'PARTNER_PAYOUTS_CREATED', targetType: 'partner',
      targetId: dto.period, after: { count: result.created.length, totalKurus: result.created.reduce((t, p) => t + p.totalKurus, 0) },
    });
    return result;
  }

  @Post('payouts/:id/paid')
  @HttpCode(200)
  @ApiOperation({ summary: 'Hakedişi ödendi olarak işaretle (ödeme finans tarafından sistem dışında yapılır)' })
  async markPaid(@Param('id') id: string, @Body() dto: MarkPayoutPaidDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    const result = await this.commissions.markPayoutPaid(id, dto.reference, who(admin));
    await this.audit.record({
      adminUid: admin.uid, adminEmail: admin.email, action: 'PARTNER_PAYOUT_PAID', targetType: 'partner',
      targetId: id, before: { status: 'open' }, after: { status: 'paid', totalKurus: result.totalKurus, reference: result.reference },
    });
    return result;
  }

  @Get(':id')
  @ApiOperation({ summary: 'Satış ortağı detayı: müşteriler, komisyonlar, hakedişler' })
  detail(@Param('id') id: string) {
    return this.accounts.detail(id);
  }

  @Patch(':id/status')
  @ApiOperation({ summary: 'Askıya al, yeniden aç veya feshet' })
  async setStatus(@Param('id') id: string, @Body() dto: PartnerStatusDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    const result = await this.accounts.setStatus(id, dto.status, dto.reason, dto.breach ?? false);
    await this.audit.record({
      adminUid: admin.uid, adminEmail: admin.email, action: 'PARTNER_STATUS_CHANGED', targetType: 'partner', targetId: id,
      before: { status: result.before.status }, after: { status: result.after.status, commissionUntil: result.after.commissionUntil, cancelled: result.cancelled },
      reason: dto.reason,
    });
    return result.after;
  }
}
