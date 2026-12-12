import { Body, Controller, Get, HttpCode, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { EmailVerifiedGuard } from '../../shared/auth/email-verified.guard';
import { FirebaseAppCheckGuard } from '../../shared/auth/firebase-app-check.guard';
import { FirebaseAuthGuard } from '../../shared/auth/firebase-auth.guard';
import { RequireModule } from '../../shared/authorization/module.decorator';
import { ModuleGuard } from '../../shared/authorization/module.guard';
import { PermissionGuard } from '../../shared/authorization/permission.guard';
import { RequirePermission } from '../../shared/authorization/require-permission.decorator';
import { SubscriptionGuard } from '../../shared/authorization/subscription.guard';
import { TenantGuard } from '../../shared/tenancy/tenant.guard';
import { DietStaffGuard } from './diet-access.guards';
import { DietWorkspaceService } from './diet-workspace.service';

/**
 * Web panel sync: the whole clinic workspace in one read, and the records changed since the last
 * sync in one write. Same collections as the record-by-record routes the mobile app uses.
 */
@ApiTags('diet')
@ApiBearerAuth()
@RequireModule('diet')
@UseGuards(
  FirebaseAppCheckGuard,
  FirebaseAuthGuard,
  TenantGuard,
  EmailVerifiedGuard,
  SubscriptionGuard,
  ModuleGuard,
  DietStaffGuard,
  PermissionGuard,
)
@Controller('diet/workspace')
export class DietWorkspaceController {
  constructor(private readonly service: DietWorkspaceService) {}

  @Get() @RequirePermission('dietClients', 'view')
  @ApiOperation({ summary: 'Web paneli: danışanlar, ölçümler, planlar, görüşmeler ve klinik ekleri' })
  workspace() {
    return this.service.workspace();
  }

  @Post('changes') @HttpCode(200) @RequirePermission('dietClients', 'view')
  @ApiOperation({ summary: 'Web paneli: son eşitlemeden beri değişen kayıtlar (upsert / delete, en çok 500)' })
  applyChanges(@Body() body: Record<string, unknown>) {
    return this.service.applyChanges(body);
  }

  @Get('portal') @RequirePermission('dietMessages', 'view')
  @ApiOperation({ summary: 'Web paneli: mesajlar, görevler, talepler ve okundu bilgileri (since ile yalnız yeni sohbetler)' })
  portal(@Query('since') since?: string) {
    return this.service.portalWorkspace(since);
  }

  @Post('portal/changes') @HttpCode(200) @RequirePermission('dietMessages', 'view')
  @ApiOperation({ summary: 'Web paneli: yeni mesajlar, görev ve talep değişiklikleri' })
  applyPortalChanges(@Body() body: Record<string, unknown>) {
    return this.service.applyPortalChanges(body);
  }

  @Get('finance') @RequirePermission('dietClients', 'view')
  @ApiOperation({ summary: 'Web paneli: kasa / finans çalışma alanı' })
  finance() {
    return this.service.finance();
  }

  @Put('finance') @RequirePermission('dietClients', 'update')
  @ApiOperation({ summary: 'Web paneli: kasa / finans çalışma alanını kaydet' })
  saveFinance(@Body() body: Record<string, unknown>) {
    return this.service.saveFinance(body);
  }
}
