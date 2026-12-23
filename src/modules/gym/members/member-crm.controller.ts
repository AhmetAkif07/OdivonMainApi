import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FirebaseAuthGuard } from '../../../shared/auth/firebase-auth.guard';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { ModuleGuard } from '../../../shared/authorization/module.guard';
import { PermissionGuard } from '../../../shared/authorization/permission.guard';
import { RequirePermission } from '../../../shared/authorization/require-permission.decorator';
import { TenantGuard } from '../../../shared/tenancy/tenant.guard';
import { LogMemberContactDto, ResendWelcomeDto } from './member-crm.dto';
import { MemberCrmService } from './member-crm.service';
import { GymSubscriptionGuard } from '../shared/gym-subscription.guard';

/** Member detail → "CRM" tab: messages sent to the member and the welcome e-mail resend. */
@ApiTags('gym-members')
@ApiBearerAuth()
@RequireModule('gym')
@UseGuards(FirebaseAuthGuard, TenantGuard, ModuleGuard, PermissionGuard, GymSubscriptionGuard)
@Controller('gym/members')
export class MemberCrmController {
  constructor(private readonly crm: MemberCrmService) {}

  @Get(':id/crm')
  @RequirePermission('members', 'view')
  @ApiOperation({ summary: 'Üyeye gönderilen e-posta, SMS, WhatsApp ve bildirim geçmişi' })
  timeline(@Param('id') id: string) {
    return this.crm.timeline(id);
  }

  @Post(':id/welcome-email')
  @RequirePermission('members', 'update')
  @ApiOperation({ summary: 'Hoş geldin e-postasını tekrar gönder' })
  resendWelcome(@Param('id') id: string, @Body() dto: ResendWelcomeDto) {
    return this.crm.resendWelcome(id, dto.resetPassword === true);
  }

  @Post(':id/contacts')
  @RequirePermission('members', 'view')
  @ApiOperation({ summary: 'WhatsApp / telefon ile iletişimi kaydet' })
  logContact(@Param('id') id: string, @Body() dto: LogMemberContactDto) {
    return this.crm.logContact(id, dto.channel, dto.note);
  }
}
