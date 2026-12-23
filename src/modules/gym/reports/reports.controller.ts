import { Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FirebaseAuthGuard } from '../../../shared/auth/firebase-auth.guard';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { ModuleGuard } from '../../../shared/authorization/module.guard';
import { PermissionGuard } from '../../../shared/authorization/permission.guard';
import { RequirePermission } from '../../../shared/authorization/require-permission.decorator';
import { CurrentUser } from '../../../shared/auth/current-user.decorator';
import { TenantStore } from '../../../shared/tenancy/tenant.context';
import { TenantGuard } from '../../../shared/tenancy/tenant.guard';
import { BranchReportQueryDto, ChurnQueryDto, HourlyOccupancyQueryDto } from './reports.dto';
import { GymReportsService } from './reports.service';
import { GymSubscriptionGuard } from '../shared/gym-subscription.guard';

@ApiTags('gym-reports')
@ApiBearerAuth()
@RequireModule('gym')
@UseGuards(FirebaseAuthGuard, TenantGuard, ModuleGuard, PermissionGuard, GymSubscriptionGuard)
@Controller('gym/reports')
export class GymReportsController {
  constructor(private readonly reports: GymReportsService) {}

  @Get('occupancy/now')
  @RequirePermission('accessControl', 'view')
  @ApiOperation({ summary: 'Salondaki anlık kişi sayısı (bugünün turnike kayıtlarından)' })
  occupancyNow() {
    return this.reports.occupancyNow();
  }

  @Get('occupancy/hourly')
  @RequirePermission('reports', 'view')
  @ApiOperation({ summary: 'Gün × saat ortalama giriş (varsayılan son 28 gün)' })
  hourly(@Query() query: HourlyOccupancyQueryDto) {
    return this.reports.hourly(query.from, query.to);
  }

  /** Staff home charts; every section follows its own view permission (null when not allowed). */
  @Get('dashboard')
  @RequirePermission('members', 'view')
  @ApiOperation({ summary: 'Ana sayfa grafikleri: son 7 gün giriş/satış, üye durumu, 6 ay gelir-gider' })
  dashboard(@CurrentUser() user: TenantStore) {
    return this.reports.dashboard(user);
  }

  @Get('branches')
  @RequirePermission('reports', 'view')
  @ApiOperation({ summary: 'Çok şubeli konsolide rapor: şube başına üye, gelir/gider, giriş ve aylık gelir' })
  branches(@Query() query: BranchReportQueryDto) {
    return this.reports.branchReport(query.from, query.to);
  }

  /** Recomputes the report counters from the raw records (backfill / repair after drift). */
  @Post('stats/rebuild')
  @RequirePermission('reports', 'update')
  @ApiOperation({ summary: 'Rapor özet sayaçlarını (gymStats) ham kayıtlardan yeniden hesapla' })
  rebuildStats() {
    return this.reports.rebuildStats();
  }

  @Get('churn')
  @RequirePermission('reports', 'view')
  @ApiOperation({ summary: 'Aylık churn: süresi biten ve yenilemeyen üye oranı' })
  churn(@Query() query: ChurnQueryDto) {
    return this.reports.churn(query.months ?? 6);
  }
}
