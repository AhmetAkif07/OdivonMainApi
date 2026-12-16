import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { RequirePermission } from '../../../shared/authorization/require-permission.decorator';
import { runInBackground } from '../../../shared/http/background';
import { HairGuards } from '../shared/hair-guards';
import { HairWaInboxService } from './whatsapp/hair-wa-inbox.service';
import { HairWaModeDto, HairWaReplyDto, HairWaSettingsDto, HairWaSimulateDto } from './whatsapp/wa-ai.dto';
import { HairWinbackService } from './winback/hair-winback.service';
import { HairWinbackDraftDto, HairWinbackMarkDto, HairWinbackSendDto } from './winback/winback.dto';

/** Lost-customer win-back: list, message drafts, SMS send and results. */
@ApiTags('hair-ai')
@ApiBearerAuth()
@RequireModule('hair')
@UseGuards(...HairGuards)
@Controller('hair/ai/winback')
export class HairWinbackController {
  constructor(private readonly winback: HairWinbackService) {}

  @Get()
  @RequirePermission('hairCustomers', 'view')
  @ApiOperation({ summary: 'Customers late for their own visit rhythm, with summary and results' })
  list() {
    return this.winback.list();
  }

  @Post('drafts')
  @HttpCode(200)
  @RequirePermission('hairCustomers', 'view')
  @ApiOperation({ summary: 'Personal message per customer (AI, or template without AI); nothing is sent' })
  drafts(@Body() dto: HairWinbackDraftDto) {
    return this.winback.drafts(dto);
  }

  @Post('send')
  @HttpCode(200)
  @RequirePermission('hairCustomers', 'update')
  @ApiOperation({ summary: 'SMS to customers with İYS commercial consent; others are skipped' })
  send(@Body() dto: HairWinbackSendDto) {
    return this.winback.send(dto);
  }

  @Post('contacted')
  @HttpCode(200)
  @RequirePermission('hairCustomers', 'update')
  @ApiOperation({ summary: 'Mark customers as contacted (message sent by the salon itself, e.g. WhatsApp)' })
  contacted(@Body() dto: HairWinbackMarkDto) {
    return this.winback.markContacted(dto.customerIds);
  }
}

/** WhatsApp AI booking assistant: settings, inbox, staff replies and the test chat. */
@ApiTags('hair-ai')
@ApiBearerAuth()
@RequireModule('hair')
@UseGuards(...HairGuards)
@Controller('hair/ai/whatsapp')
export class HairWaAssistantController {
  constructor(private readonly inbox: HairWaInboxService) {}

  @Get()
  @RequirePermission('hairCustomers', 'view')
  @ApiOperation({ summary: 'Settings, setup status (webhook URL) and this month\'s results' })
  status() {
    return this.inbox.status();
  }

  @Patch('settings')
  @RequirePermission('hairSettings', 'update')
  @ApiOperation({ summary: 'Turn the assistant on/off, salon number id, branch and extra instructions' })
  save(@Body() dto: HairWaSettingsDto) {
    return this.inbox.saveSettings(dto);
  }

  @Get('conversations')
  @RequirePermission('hairCustomers', 'view')
  conversations() {
    return this.inbox.conversations();
  }

  @Get('conversations/:id')
  @RequirePermission('hairCustomers', 'view')
  conversation(@Param('id') id: string) {
    return this.inbox.conversation(id);
  }

  @Post('conversations/:id/reply')
  @HttpCode(200)
  @RequirePermission('hairCustomers', 'update')
  @ApiOperation({ summary: 'Staff reply (24-hour window); the AI stops answering this conversation' })
  reply(@Param('id') id: string, @Body() dto: HairWaReplyDto) {
    return this.inbox.reply(id, dto.text);
  }

  @Patch('conversations/:id/mode')
  @RequirePermission('hairCustomers', 'update')
  @ApiOperation({ summary: 'ai = assistant answers, human = staff took over' })
  mode(@Param('id') id: string, @Body() dto: HairWaModeDto) {
    return this.inbox.setMode(id, dto.mode);
  }

  @Post('simulate')
  @HttpCode(200)
  @RequirePermission('hairCustomers', 'view')
  @ApiOperation({ summary: 'Test chat with the assistant; nothing is booked or sent' })
  simulate(@Body() dto: HairWaSimulateDto) {
    return this.inbox.simulate(dto);
  }
}

/**
 * Meta WhatsApp Cloud API webhook (no auth): GET verifies the subscription, POST receives
 * messages. The answer goes out at once; the AI runs in the background (Worker waitUntil).
 */
@ApiTags('hair-public-whatsapp')
@Controller('hair/public/whatsapp/webhook')
export class HairWaWebhookController {
  constructor(private readonly inbox: HairWaInboxService) {}

  @Get()
  verify(@Query() query: Record<string, string>, @Res() res: Response) {
    if (query['hub.mode'] === 'subscribe' && this.inbox.verifyToken(query['hub.verify_token'])) {
      res.status(200).type('text/plain').send(String(query['hub.challenge'] ?? ''));
      return;
    }
    res.status(403).type('text/plain').send('forbidden');
  }

  @Post()
  receive(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Body() body: Record<string, unknown>,
    @Res() res: Response,
  ) {
    if (!this.inbox.verifySignature(req.rawBody, signature)) {
      res.status(401).type('text/plain').send('invalid signature');
      return;
    }
    void runInBackground(this.inbox.handleWebhook(body));
    res.status(200).type('text/plain').send('OK');
  }
}
