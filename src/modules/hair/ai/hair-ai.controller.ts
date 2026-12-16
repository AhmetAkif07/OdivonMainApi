import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { RequirePermission } from '../../../shared/authorization/require-permission.decorator';
import { HairGuards, HairOpenGuards } from '../shared/hair-guards';
import { HairAiAssistantDto, HairAiCampaignTextDto } from './hair-ai.dto';
import { HairAiService } from './hair-ai.service';

/** Whether AI is on; open guards so the panel can ask even after the subscription lapsed. */
@ApiTags('hair-ai')
@ApiBearerAuth()
@RequireModule('hair')
@UseGuards(...HairOpenGuards)
@Controller('hair/ai')
export class HairAiStatusController {
  constructor(private readonly ai: HairAiService) {}

  @Get('status')
  @ApiOperation({ summary: '{ enabled, plan, usage } — whether AI is on and this month\'s usage' })
  status() {
    return this.ai.status();
  }
}

/** Salon AI: drafts only, nothing is written or sent by the model. */
@ApiTags('hair-ai')
@ApiBearerAuth()
@RequireModule('hair')
@UseGuards(...HairGuards)
@Controller('hair/ai')
export class HairAiController {
  constructor(private readonly ai: HairAiService) {}

  @Post('campaign-text')
  @HttpCode(200)
  @RequirePermission('hairSettings', 'view')
  @ApiOperation({ summary: 'Three campaign message drafts for SMS / WhatsApp / Instagram' })
  campaignText(@Body() dto: HairAiCampaignTextDto) {
    return this.ai.campaignText(dto);
  }

  @Post('assistant')
  @HttpCode(200)
  @RequirePermission('hairReports', 'view')
  @ApiOperation({ summary: 'Panel assistant: answers questions from reports and the calendar (read-only)' })
  assistant(@Body() dto: HairAiAssistantDto) {
    return this.ai.assistant(dto);
  }
}
