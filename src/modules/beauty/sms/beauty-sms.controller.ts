import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { BeautyGuards } from '../shared/beauty-guards';
import { BeautyStore } from '../shared/beauty-store';
import { BeautySendSmsDto, BeautyTestSmsProviderDto } from './beauty-sms.dto';
import { BeautySmsService } from './beauty-sms.service';

/** Real SMS for /sms-settings. Registered before the generic `beauty/:resource` controller. */
@ApiTags('beauty-sms')
@ApiBearerAuth()
@RequireModule('beauty')
@UseGuards(...BeautyGuards)
@Controller('beauty/sms')
export class BeautySmsController {
  constructor(
    private readonly sms: BeautySmsService,
    private readonly store: BeautyStore,
  ) {}

  @Get('status')
  @ApiOperation({ summary: '{ configured, providerId, providerName, problem } of the default SMS provider' })
  status() {
    this.store.assertPermission('sms-providers', 'view');
    return this.sms.status();
  }

  @Post('send')
  @ApiOperation({ summary: 'Send one SMS now through the default (or given) provider; logged in sms-logs' })
  async send(@Body() dto: BeautySendSmsDto) {
    this.store.assertPermission('sms-logs', 'create');
    const result = await this.sms.send(
      {
        phone: dto.phone,
        text: dto.message,
        recipientName: dto.name,
        customerId: dto.customerId ?? null,
        branchId: dto.branchId ?? null,
        templateKey: dto.templateKey,
        templateTitle: dto.templateTitle ?? 'Doğrudan Gönderim',
      },
      dto.providerId,
    );
    return { ok: result.ok, error: result.error ?? null, log: result.log };
  }

  @Post('test-provider')
  @ApiOperation({ summary: 'Check provider credentials (balance query) and store lastTestStatus' })
  test(@Body() dto: BeautyTestSmsProviderDto) {
    this.store.assertPermission('sms-providers', 'update');
    return this.sms.testProvider(dto.providerId);
  }
}
