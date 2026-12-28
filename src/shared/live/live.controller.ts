import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  Module,
  Post,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsString } from 'class-validator';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { ProductModule } from '../authorization/constants';
import { TenantContext, TenantStore } from '../tenancy/tenant.context';
import { TenantGuard } from '../tenancy/tenant.guard';
import { issueLiveTicket, liveHubAvailable } from './live-hub';

export class LiveTicketDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @IsString({ each: true })
  topics!: string[];
}

/** The product module a topic belongs to; a staff user must have it to follow the topic. */
const TOPIC_MODULES: Array<[RegExp, ProductModule]> = [
  [/^gym\./, 'gym'],
  [/^vet\./, 'vet'],
  [/^diet\./, 'diet'],
  [/^parking\./, 'parking'],
];

/**
 * Which of the wanted topics this user may follow. Signals carry ids and counts only, and the client
 * refetches over the usual (permission-checked) REST routes, so the check here is the product module;
 * a diet portal member may follow only their own conversation, and gym members none.
 */
export function allowedLiveTopics(user: TenantStore, wanted: string[]): string[] {
  if (user.accountType === 'diet_member') {
    const own = user.dietClientId ? `diet.messages:${user.dietClientId}` : null;
    return wanted.filter((topic) => topic === own);
  }
  if (user.accountType === 'gym_member' || user.accountType === 'pet_owner') return [];
  return wanted.filter((topic) => {
    // Canlı destek: any staff user of any product; the REST routes check the conversation is theirs.
    // support.inbox is the management panel's topic (hub `__platform__`), never a tenant's.
    if (topic === 'support.chat' || topic.startsWith('support.chat:')) return true;
    // A turnstile agent's own topic: holding it marks the agent online, so only the agent gets a ticket.
    if (topic.startsWith('gym.agent:')) return false;
    const module = TOPIC_MODULES.find(([pattern]) => pattern.test(topic))?.[1];
    return module !== undefined && user.modules.includes(module);
  });
}

@ApiTags('live')
@ApiBearerAuth()
@UseGuards(FirebaseAuthGuard, TenantGuard)
@Controller('live')
export class LiveController {
  constructor(private readonly tenant: TenantContext) {}

  @Post('ticket')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Canlı kanal bileti (60 sn, tek kullanımlık): wss://…/api/v1/live/socket?ticket=… ile bağlanılır',
  })
  async ticket(@Body() dto: LiveTicketDto) {
    if (!liveHubAvailable()) throw new ServiceUnavailableException('Canlı kanal bu ortamda kapalı; yoklama ile devam edin.');
    const user = this.tenant.getStore();
    const topics = allowedLiveTopics(user, dto.topics);
    if (!topics.length) throw new ForbiddenException('İstenen canlı kanallardan hiçbirine erişiminiz yok.');
    const issued = await issueLiveTicket(user.tenantId, user.userId, topics);
    return { ...issued, path: `/api/v1/live/socket?ticket=${encodeURIComponent(issued.ticket)}` };
  }
}

@Module({ controllers: [LiveController] })
export class LiveModule {}
