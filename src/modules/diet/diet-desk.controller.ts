import { Body, Controller, Delete, Get, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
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
import {
  CreateDietWaitlistDto,
  SaveDietBranchDto,
  SetDietCashIgnoredDto,
  UpdateDietBranchDto,
  UpdateDietWaitlistDto,
} from './diet-desk.dto';
import { DietDeskService } from './diet-desk.service';

/** Front desk: wait list, branches, cash check (staff only). */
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
@Controller('diet')
export class DietDeskController {
  constructor(private readonly desk: DietDeskService) {}

  @Get('waitlist')
  @RequirePermission('dietSchedule', 'view')
  waitlist() {
    return this.desk.waitlist();
  }

  @Post('waitlist')
  @RequirePermission('dietSchedule', 'update')
  @ApiOperation({ summary: 'Bekleme listesine ekle (boşalan saat için)' })
  addWaitlist(@Body() dto: CreateDietWaitlistDto) {
    return this.desk.addWaitlist(dto);
  }

  @Patch('waitlist/:id')
  @RequirePermission('dietSchedule', 'update')
  updateWaitlist(@Param('id') id: string, @Body() dto: UpdateDietWaitlistDto) {
    return this.desk.updateWaitlist(id, dto);
  }

  @Delete('waitlist/:id')
  @RequirePermission('dietSchedule', 'update')
  removeWaitlist(@Param('id') id: string) {
    return this.desk.removeWaitlist(id);
  }

  @Get('branches')
  @RequirePermission('dietClients', 'view')
  branches() {
    return this.desk.branches();
  }

  @Post('branches')
  @RequirePermission('dietClients', 'update')
  createBranch(@Body() dto: SaveDietBranchDto) {
    return this.desk.createBranch(dto);
  }

  @Patch('branches/:id')
  @RequirePermission('dietClients', 'update')
  updateBranch(@Param('id') id: string, @Body() dto: UpdateDietBranchDto) {
    return this.desk.updateBranch(id, dto);
  }

  @Delete('branches/:id')
  @RequirePermission('dietClients', 'update')
  removeBranch(@Param('id') id: string) {
    return this.desk.removeBranch(id);
  }

  @Get('cash-check')
  @RequirePermission('dietClients', 'view')
  @ApiOperation({ summary: 'Kasa kontrolü: "ödeme beklenmiyor" işaretli görüşmeler' })
  cashCheck() {
    return this.desk.cashCheck();
  }

  @Put('cash-check/:consultationId')
  @RequirePermission('dietClients', 'update')
  setCashIgnored(@Param('consultationId') consultationId: string, @Body() dto: SetDietCashIgnoredDto) {
    return this.desk.setCashIgnored(consultationId, dto.ignored);
  }
}
