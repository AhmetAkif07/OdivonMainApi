import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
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
import { KIDS_ROLE_TEMPLATES } from './kids.constants';
import {
  CompleteKidsOnboardingDto,
  CreateKidsRecordDto,
  KidsListQueryDto,
  UpdateKidsRecordDto,
  UpdateKidsSettingsDto,
} from './kids.dto';
import { KidsService } from './kids.service';

@ApiTags('kids')
@ApiBearerAuth()
@RequireModule('kids')
@UseGuards(
  FirebaseAppCheckGuard,
  FirebaseAuthGuard,
  TenantGuard,
  EmailVerifiedGuard,
  SubscriptionGuard,
  ModuleGuard,
  PermissionGuard,
)
@Controller('kids')
export class KidsController {
  constructor(private readonly service: KidsService) {}

  @Get('roles/templates')
  @RequirePermission('kidsRecords', 'view')
  roleTemplates() {
    return KIDS_ROLE_TEMPLATES;
  }

  @Get('dashboard')
  @RequirePermission('kidsRecords', 'view')
  dashboard() {
    return this.service.dashboard();
  }

  @Get('audit')
  @RequirePermission('kidsRecords', 'view')
  allAudit(@Query('limit') limit?: string) {
    return this.service.allAudit(Number(limit) || 100);
  }

  @Get('entitlements')
  @RequirePermission('kidsRecords', 'view')
  entitlements() {
    return this.service.entitlements();
  }

  @Get('settings')
  @RequirePermission('kidsRecords', 'view')
  getSettings() {
    return this.service.getSettings();
  }

  @Patch('settings')
  @RequirePermission('kidsRecords', 'update')
  updateSettings(@Body() dto: UpdateKidsSettingsDto) {
    return this.service.updateSettings(dto);
  }

  @Get('reports/compliance')
  @RequirePermission('kidsRecords', 'export')
  report() {
    return this.service.complianceReport();
  }

  @Post('onboarding/complete')
  @RequirePermission('kidsRecords', 'update')
  onboarding(@Body() dto: CompleteKidsOnboardingDto) {
    return this.service.completeOnboarding(dto);
  }

  @Get('records')
  @RequirePermission('kidsRecords', 'view')
  @ApiOperation({ summary: 'List tenant OdivonKids compliance records' })
  list(@Query() query: KidsListQueryDto) {
    return this.service.list(query);
  }

  @Get('records/:id')
  @RequirePermission('kidsRecords', 'view')
  get(@Param('id') id: string) {
    return this.service.get(id);
  }

  @Get('records/:id/audit')
  @RequirePermission('kidsRecords', 'view')
  audit(@Param('id') id: string) {
    return this.service.audit(id);
  }

  @Post('records')
  @RequirePermission('kidsRecords', 'create')
  create(@Body() dto: CreateKidsRecordDto) {
    return this.service.create(dto);
  }

  @Patch('records/:id')
  @RequirePermission('kidsRecords', 'update')
  update(@Param('id') id: string, @Body() dto: UpdateKidsRecordDto) {
    return this.service.update(id, dto);
  }

  @Delete('records/:id')
  @RequirePermission('kidsRecords', 'delete')
  archive(@Param('id') id: string) {
    return this.service.archive(id);
  }

  @Post('records/:id/restore')
  @RequirePermission('kidsRecords', 'delete')
  restore(@Param('id') id: string) {
    return this.service.restore(id);
  }
}
