import { Body, Controller, Get, Headers, HttpCode, Module, Post, Query, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { WhatsappGraphClient } from './whatsapp-graph.client';
import { WhatsappMessagingService } from './whatsapp-messaging.service';
import { WhatsappRepository } from './whatsapp.repository';
import { WaWebhookBody, WhatsappWebhookService } from './whatsapp-webhook.service';

/** The Meta app's single callback URL: App Dashboard > WhatsApp > Configuration. */
@ApiTags('whatsapp')
@Controller('whatsapp/webhook')
export class WhatsappWebhookController {
  constructor(private readonly webhook: WhatsappWebhookService) {}

  @Get()
  @ApiOperation({ summary: 'Meta webhook doğrulaması (hub.challenge)' })
  verify(@Query() query: Record<string, string>, @Res() res: Response) {
    const challenge = this.webhook.verify(query['hub.mode'], query['hub.verify_token'], query['hub.challenge']);
    res.status(200).type('text/plain').send(challenge);
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({ summary: 'Bütün bağlı WhatsApp hesaplarının olayları' })
  receive(
    @Req() req: Request & { rawBody?: Buffer },
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Body() body: WaWebhookBody,
  ) {
    this.webhook.checkSignature(req.rawBody, signature);
    this.webhook.accept(body);
    return { received: true };
  }
}

@Module({
  controllers: [WhatsappWebhookController],
  providers: [WhatsappRepository, WhatsappGraphClient, WhatsappWebhookService, WhatsappMessagingService],
  exports: [WhatsappRepository, WhatsappGraphClient, WhatsappWebhookService, WhatsappMessagingService],
})
export class WhatsappModule {}
