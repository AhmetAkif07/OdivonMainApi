import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { FirebaseAuthGuard } from '../../../shared/auth/firebase-auth.guard';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { ModuleGuard } from '../../../shared/authorization/module.guard';
import { PermissionGuard } from '../../../shared/authorization/permission.guard';
import { RequirePermission } from '../../../shared/authorization/require-permission.decorator';
import { RoleGuard } from '../../../shared/authorization/role.guard';
import { Roles } from '../../../shared/authorization/roles.decorator';
import { TenantGuard } from '../../../shared/tenancy/tenant.guard';
import { GymCommerceService } from './commerce.service';
import { GymSubscriptionGuard } from '../shared/gym-subscription.guard';

export class StaffPayoutDto {
  @IsOptional()
  @IsString()
  period?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  salaryAmount?: number;

  @IsOptional()
  @IsIn(['transfer', 'cash', 'card'])
  paymentMethod?: 'transfer' | 'cash' | 'card';

  @IsOptional()
  @IsString()
  bankId?: string | null;

  @IsOptional()
  @IsString()
  bankName?: string | null;

  @IsOptional()
  @IsString()
  notes?: string;
}

@ApiTags('gym-commissions')
@ApiBearerAuth()
@RequireModule('gym')
@UseGuards(FirebaseAuthGuard, TenantGuard, ModuleGuard, RoleGuard, PermissionGuard, GymSubscriptionGuard)
@Controller('gym/commissions')
export class GymCommissionsController {
  constructor(private readonly commerce: GymCommerceService) {}

  @Get()
  @RequirePermission('staff', 'view')
  @ApiOperation({ summary: 'Personel supplement hakediş kayıtları ve dönem özeti' })
  list(
    @Query('period') period?: string,
    @Query('staffId') staffId?: string,
    @Query('status') status?: string,
  ) {
    return this.commerce.listStaffCommissions({ period, staffId, status });
  }

  @Post(':staffId/payout')
  @Roles('owner', 'admin')
  @RequirePermission('accounting', 'create')
  @ApiOperation({ summary: 'Personel dönem maaş ve supplement hakediş ödemesini gerçekleştir' })
  payout(@Param('staffId') staffId: string, @Body() dto: StaffPayoutDto) {
    return this.commerce.payoutStaffCommissions(staffId, dto);
  }
}
