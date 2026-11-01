import { Body, Controller, Get, Optional, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { RequirePermission } from '../../../shared/authorization/require-permission.decorator';
import { HairGuards } from '../shared/hair-guards';
import { HairListQueryDto } from '../shared/hair-list.dto';
import { SmsCampaignDto } from './campaign.dto';
import { HairCampaignService } from './hair-campaign.service';
import { HairNotificationsService } from './hair-notifications.service';
import { SendHairNotificationDto } from './notification.dto';
import { HairEmailService } from './email/hair-email.service';
import { HairSmsService } from './sms/hair-sms.service';
import { HairWhatsAppService } from './whatsapp/hair-whatsapp.service';

/** Any hair staff member may read their own / their branch's notifications (no permission key). */
@ApiTags('hair-notifications')
@ApiBearerAuth()
@RequireModule('hair')
@UseGuards(...HairGuards)
@Controller('hair/notifications')
export class HairNotificationsController {
  constructor(
    private readonly notifications: HairNotificationsService,
    private readonly sms: HairSmsService,
    private readonly campaigns: HairCampaignService,
    @Optional() private readonly whatsapp?: HairWhatsAppService,
    @Optional() private readonly email?: HairEmailService,
  ) {}

  @Get()
  @ApiOperation({ summary: "Caller's notifications, newest first; status=unread|read, type" })
  list(@Query() query: HairListQueryDto) {
    return this.notifications.list(query);
  }

  @Patch(':id/read')
  markRead(@Param('id') id: string) {
    return this.notifications.markRead(id);
  }

  @Get('sms-log')
  @RequirePermission('hairSettings', 'view')
  @ApiOperation({ summary: 'SMS send log (newest first); type, status=sent|failed, customerId, from/to on createdAt' })
  smsLog(@Query() query: HairListQueryDto) {
    return this.notifications.smsLog(query);
  }

  @Get('sms-status')
  @RequirePermission('hairSettings', 'view')
  @ApiOperation({ summary: '{ configured, provider, whatsapp, email } of the SMS / WhatsApp gateways (credentials are server env only)' })
  smsStatus() {
    return {
      ...this.sms.status(),
      whatsapp: this.whatsapp?.status() ?? { configured: false, provider: 'none' },
      email: { configured: this.email?.isConfigured() ?? false },
    };
  }

  @Post('campaigns/sms')
  @RequirePermission('hairSettings', 'update')
  @ApiOperation({ summary: 'Bulk SMS (ticari ileti) to customers with İYS consent; dryRun=true only counts' })
  campaign(@Body() dto: SmsCampaignDto) {
    return this.campaigns.send(dto);
  }

  @Post('send')
  @RequirePermission('hairSettings', 'update')
  @ApiOperation({ summary: 'Queue a manual notification (external channels are delivered later)' })
  send(@Body() dto: SendHairNotificationDto) {
    return this.notifications.send(dto);
  }
}
