import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePlatformAdmin } from '../platform-admin.decorator';
import { WhatsappMonitorService } from './whatsapp-monitor.service';

/** Panel "WhatsApp Monitör" page (/whatsapp). Read-only except the number refresh from Meta. */
@ApiTags('platform-whatsapp')
@RequirePlatformAdmin()
@Controller('platform/whatsapp')
export class PlatformWhatsappMonitorController {
  constructor(private readonly monitor: WhatsappMonitorService) {}

  @Get('health')
  @ApiOperation({ summary: 'WhatsApp ayarları ve D1 tabloları' })
  health() {
    return this.monitor.health();
  }

  @Get('overview')
  @ApiOperation({ summary: 'Gönderim, teslim, hata, numara kalitesi ve webhook özeti' })
  overview(@Query('hours') hours?: string) {
    return this.monitor.overview(hours);
  }

  @Get('accounts')
  @ApiOperation({ summary: 'Bağlı WhatsApp hesapları (WABA) ve numaraları' })
  accounts() {
    return this.monitor.accounts();
  }

  @Get('messages')
  @ApiOperation({ summary: 'Giden mesajlar ve teslim durumları (sayfalı)' })
  messages(
    @Query('status') status?: string,
    @Query('product') product?: string,
    @Query('tenantId') tenantId?: string,
    @Query('phoneNumberId') phoneNumberId?: string,
    @Query('kind') kind?: string,
    @Query('errorCode') errorCode?: string,
    @Query('q') q?: string,
    @Query('hours') hours?: string,
    @Query('before') before?: string,
    @Query('limit') limit?: string,
  ) {
    return this.monitor.messages({
      status,
      product,
      tenantId,
      phoneNumberId,
      kind,
      errorCode: errorCode ? Number(errorCode) : undefined,
      q,
      hours: hours ? Number(hours) : undefined,
      before,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('templates')
  @ApiOperation({ summary: 'Mesaj şablonları ve Meta onay/kalite durumları' })
  templates(@Query('status') status?: string) {
    return this.monitor.templates(status);
  }

  @Post('numbers/:phoneNumberId/refresh')
  @HttpCode(200)
  @ApiOperation({ summary: "Numaranın kalite, limit ve durumunu Meta'dan yenile" })
  refresh(@Param('phoneNumberId') phoneNumberId: string) {
    return this.monitor.refreshNumber(phoneNumberId);
  }
}
