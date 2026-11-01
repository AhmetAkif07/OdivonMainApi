import { Body, Controller, Delete, Get, Optional, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { RequirePermission } from '../../../shared/authorization/require-permission.decorator';
import { HairGuards } from '../shared/hair-guards';
import { HairListQueryDto } from '../shared/hair-list.dto';
import { SmsCampaignDto } from './campaign.dto';
import { HairCampaignService } from './hair-campaign.service';
import { HairNotificationsService } from './hair-notifications.service';
import { PushSubscriptionDto, PushUnsubscribeDto, SendHairNotificationDto } from './notification.dto';
import { HairPushService } from './push/hair-push.service';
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
    @Optional() private readonly push?: HairPushService,
  ) {}

  @Get()
  @ApiOperation({ summary: "Caller's notifications, newest first; status=unread|read, type" })
  list(@Query() query: HairListQueryDto) {
    return this.notifications.list(query);
  }

  @Get('push')
  @ApiOperation({ summary: '{ configured, publicKey } for browser push (VAPID)' })
  pushStatus() {
    return this.push?.status() ?? { configured: false, publicKey: null };
  }

  @Post('push/subscriptions')
  @ApiOperation({ summary: "Register this browser for the caller's push notifications" })
  pushSubscribe(@Body() dto: PushSubscriptionDto) {
    return this.push!.subscribe(dto);
  }

  @Delete('push/subscriptions')
  @ApiOperation({ summary: 'Stop push notifications on this browser (?endpoint=)' })
  pushUnsubscribe(@Query() dto: PushUnsubscribeDto) {
    return this.push!.unsubscribe(dto.endpoint);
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
