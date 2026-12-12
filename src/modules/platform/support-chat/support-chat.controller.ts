import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Injectable,
  Param,
  Patch,
  Post,
  Query,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ClientThrottlerGuard } from '../../../shared/http/client-throttler.guard';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FirebaseAuthGuard } from '../../../shared/auth/firebase-auth.guard';
import { issueLiveTicket, liveHubAvailable } from '../../../shared/live/live-hub';
import { TenantContext } from '../../../shared/tenancy/tenant.context';
import { TenantGuard } from '../../../shared/tenancy/tenant.guard';
import { CurrentPlatformAdmin, RequirePlatformAdmin } from '../platform-admin.decorator';
import { PlatformAdminUser } from '../platform-admin.guard';
import {
  StartSupportChatDto,
  StartVisitorChatDto,
  SupportChatMessageDto,
  UpdateSupportChatDto,
  VisitorChatMessageDto,
  VisitorContactDto,
} from './dto';
import { PLATFORM_LIVE_HUB, SUPPORT_INBOX_TOPIC, SupportChatService } from './support-chat.service';

/**
 * Canlı destek for the products' own users (staff of a GYM, Vet, Diet… tenant). New agent replies
 * arrive as live signals on topic `support.chat:{id}` (POST /live/ticket), then the app refetches.
 */
@ApiTags('Support Chat')
@ApiBearerAuth()
@UseGuards(FirebaseAuthGuard, TenantGuard)
@Controller('support/chat')
export class SupportChatController {
  constructor(
    private readonly chat: SupportChatService,
    private readonly tenant: TenantContext,
  ) {}

  @Get('conversations')
  @ApiOperation({ summary: 'Canlı destek: kullanıcının kendi görüşmeleri (son 50)' })
  list() {
    return this.chat.listMine(this.tenant.getStore());
  }

  @Post('conversations')
  @ApiOperation({ summary: 'Canlı destek başlat (aynı ürün için açık görüşme varsa ona yazar)' })
  start(@Body() dto: StartSupportChatDto) {
    return this.chat.start(this.tenant.getStore(), dto);
  }

  @Get('conversations/:id/messages')
  @ApiOperation({ summary: 'Görüşmenin mesajları; ?after=<mesajId> ile yalnızca yeniler' })
  messages(@Param('id') id: string, @Query('after') after?: string) {
    return this.chat.userMessages(this.tenant.getStore(), id, after);
  }

  @Post('conversations/:id/messages')
  @ApiOperation({ summary: 'Görüşmeye mesaj yaz (kapalıysa yeniden açılır)' })
  send(@Param('id') id: string, @Body() dto: SupportChatMessageDto) {
    return this.chat.userMessage(this.tenant.getStore(), id, dto.body);
  }

  @Post('conversations/:id/read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Destek yanıtlarını okundu say' })
  read(@Param('id') id: string) {
    return this.chat.userRead(this.tenant.getStore(), id);
  }
}

/** The management panel's shared inbox, grouped by product and tenant. */
@ApiTags('Platform Support Chat (Super Admin)')
@Controller('platform/support-chat')
@RequirePlatformAdmin()
export class PlatformSupportChatController {
  constructor(private readonly chat: SupportChatService) {}

  @Get()
  @ApiOperation({ summary: 'Görüşmeler; product/tenantId ("unknown" = yok), status open|closed, search filtreleri ve ürün/tenant grupları' })
  list(
    @Query('product') product?: string,
    @Query('tenantId') tenantId?: string,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    return this.chat.list({ product, tenantId, status, search });
  }

  @Post('live-ticket')
  @HttpCode(200)
  @ApiOperation({ summary: 'Panel canlı kanal bileti (topic support.inbox): wss://…/api/v1/live/socket?ticket=…' })
  async liveTicket(@CurrentPlatformAdmin() admin: PlatformAdminUser) {
    if (!liveHubAvailable()) throw new ServiceUnavailableException('Canlı kanal bu ortamda kapalı; yoklama ile devam edin.');
    const issued = await issueLiveTicket(PLATFORM_LIVE_HUB, admin.uid, [SUPPORT_INBOX_TOPIC]);
    return { ...issued, path: `/api/v1/live/socket?ticket=${encodeURIComponent(issued.ticket)}` };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Görüşme ve son mesajları' })
  get(@Param('id') id: string) {
    return this.chat.get(id);
  }

  @Get(':id/messages')
  @ApiOperation({ summary: 'Mesajlar; ?after=<mesajId> ile yalnızca yeniler' })
  messages(@Param('id') id: string, @Query('after') after?: string) {
    return this.chat.agentMessages(id, after);
  }

  @Post(':id/messages')
  @ApiOperation({ summary: 'Destek ekibi olarak yanıtla' })
  reply(@Param('id') id: string, @Body() dto: SupportChatMessageDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    return this.chat.agentReply(id, admin, dto.body);
  }

  @Post(':id/read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Kullanıcı mesajlarını okundu say' })
  read(@Param('id') id: string) {
    return this.chat.agentRead(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Görüşmeyi kapat / yeniden aç, ürününü düzelt' })
  update(@Param('id') id: string, @Body() dto: UpdateSupportChatDto, @CurrentPlatformAdmin() admin: PlatformAdminUser) {
    return this.chat.update(id, admin, dto);
  }
}

/** Rate-limits the landing-page chat per visitor IP. */
@Injectable()
export class SupportVisitorThrottlerGuard extends ClientThrottlerGuard {}

/**
 * Canlı destek on every Odivon product's landing page (static/widget/odivon-chat.js). No sign-in:
 * the start call returns a secret token, sent back as X-Visitor-Token. Any origin may call these
 * (config/cors.ts), without credentials.
 */
@ApiTags('Support Chat (Landing pages)')
@UseGuards(SupportVisitorThrottlerGuard)
@Throttle({ default: { limit: 40, ttl: 60_000 } })
@Controller('support/chat/public')
export class SupportVisitorChatController {
  constructor(private readonly chat: SupportChatService) {}

  @Post('conversations')
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  @ApiOperation({ summary: 'Ziyaretçi sohbeti başlat; dönen token sonraki isteklerde X-Visitor-Token olarak gönderilir' })
  start(@Body() dto: StartVisitorChatDto) {
    if (dto.website) throw new BadRequestException('Gönderilemedi.');
    return this.chat.startVisitor(dto);
  }

  @Get('conversations/:id')
  @ApiOperation({ summary: 'Ziyaretçinin görüşmesi ve son mesajları' })
  get(@Param('id') id: string, @Headers('x-visitor-token') token?: string) {
    return this.chat.visitorConversation(id, token ?? '');
  }

  @Get('conversations/:id/messages')
  @ApiOperation({ summary: 'Mesajlar; ?after=<mesajId> ile yalnızca yeniler' })
  messages(@Param('id') id: string, @Headers('x-visitor-token') token?: string, @Query('after') after?: string) {
    return this.chat.visitorMessages(id, token ?? '', after);
  }

  @Post('conversations/:id/messages')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Ziyaretçi mesajı (kapalı görüşme yeniden açılır)' })
  send(@Param('id') id: string, @Body() dto: VisitorChatMessageDto, @Headers('x-visitor-token') token?: string) {
    return this.chat.visitorMessage(id, token ?? '', dto.body);
  }

  @Patch('conversations/:id/contact')
  @ApiOperation({ summary: 'Ziyaretçi adı / e-postası' })
  contact(@Param('id') id: string, @Body() dto: VisitorContactDto, @Headers('x-visitor-token') token?: string) {
    return this.chat.visitorContact(id, token ?? '', dto);
  }

  @Post('conversations/:id/read')
  @HttpCode(200)
  read(@Param('id') id: string, @Headers('x-visitor-token') token?: string) {
    return this.chat.visitorRead(id, token ?? '');
  }

  @Post('conversations/:id/live-ticket')
  @HttpCode(200)
  @ApiOperation({ summary: 'Canlı kanal bileti (topic support.visitor:{id}): wss://…/api/v1/live/socket?ticket=…' })
  liveTicket(@Param('id') id: string, @Headers('x-visitor-token') token?: string) {
    return this.chat.visitorLiveTicket(id, token ?? '');
  }
}
