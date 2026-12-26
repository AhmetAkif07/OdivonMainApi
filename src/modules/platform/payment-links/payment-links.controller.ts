import { Body, Controller, Get, Logger, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { CurrentPlatformAdmin, RequirePlatformAdmin } from '../platform-admin.decorator';
import { PlatformAdminUser } from '../platform-admin.guard';
import { CreatePaymentLinkDto, DeletePaymentLinkDto, PaymentLinksQuery, SendPaymentLinkDto } from './dto';
import { PlatformPaymentLinksService } from './payment-links.service';

@ApiTags('platform-payment-links')
@RequirePlatformAdmin()
@Controller('platform/payment-links')
export class PlatformPaymentLinksController {
  constructor(private readonly links: PlatformPaymentLinksService) {}

  @Get()
  @ApiOperation({ summary: 'PayTR ödeme linkleri (status: active | paid | expired | cancelled | all), özet ve ayar durumu' })
  list(@Query() query: PaymentLinksQuery) {
    return this.links.list(query);
  }

  @Post()
  @ApiOperation({ summary: 'PayTR Link API ile yeni ödeme linki oluştur' })
  create(@Body() dto: CreatePaymentLinkDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    return this.links.create(dto, admin);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Ödeme linki detayı: QR, ödemeler, gönderimler' })
  detail(@Param('id') id: string) {
    return this.links.detail(id);
  }

  @Post(':id/send')
  @ApiOperation({ summary: 'Linki PayTR üzerinden SMS ya da e-posta ile gönder' })
  send(@Param('id') id: string, @Body() dto: SendPaymentLinkDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    return this.links.send(id, dto, admin);
  }

  @Post(':id/cancel')
  @ApiOperation({ summary: 'Linki PayTR\'da sil ve iptal et' })
  cancel(@Param('id') id: string, @Body() dto: DeletePaymentLinkDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    return this.links.cancel(id, dto.reason, admin);
  }
}

@ApiTags('payments')
@Controller('payments/callback')
export class PaytrLinkCallbackController {
  private readonly logger = new Logger(PaytrLinkCallbackController.name);

  constructor(private readonly links: PlatformPaymentLinksService) {}

  /** PayTR Link API notification (form-encoded). Must answer plain `OK`; anything else makes PayTR retry. */
  @Post('paytr-link')
  @ApiOperation({ summary: 'PayTR ödeme linki bildirimi; callback_id ile imzalı' })
  async notification(@Body() body: Record<string, string | undefined>, @Res() response: Response) {
    try {
      await this.links.handleCallback(body ?? {});
      return response.status(200).type('text/plain').send('OK');
    } catch (error) {
      this.logger.warn(`PayTR link notification failed: ${(error as Error).message}`);
      return response.status(400).type('text/plain').send('FAILED');
    }
  }
}
