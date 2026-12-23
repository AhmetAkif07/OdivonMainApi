import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FirebaseAuthGuard } from '../../../shared/auth/firebase-auth.guard';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { ModuleGuard } from '../../../shared/authorization/module.guard';
import { PermissionGuard } from '../../../shared/authorization/permission.guard';
import { RoleGuard } from '../../../shared/authorization/role.guard';
import { Roles } from '../../../shared/authorization/roles.decorator';
import { RequirePermission } from '../../../shared/authorization/require-permission.decorator';
import { TenantGuard } from '../../../shared/tenancy/tenant.guard';
import { UpdateGymRoleDto } from './gym-roles.dto';
import { GymRolesService } from './gym-roles.service';
import { GymSubscriptionGuard } from '../shared/gym-subscription.guard';

/**
 * Salonun personel rolleri (Genel Müdür, Resepsiyon, Antrenör) ve izin matrisi.
 * Görmek yönetime açık; değiştirmek yalnızca salon sahibinin işi, böylece bir yönetici
 * kendi rolünün (gym-manager) yetkilerini artıramaz.
 */
@ApiTags('gym-roles')
@ApiBearerAuth()
@RequireModule('gym')
@UseGuards(FirebaseAuthGuard, TenantGuard, ModuleGuard, RoleGuard, PermissionGuard, GymSubscriptionGuard)
@Controller('gym/roles')
export class GymRolesController {
  constructor(private readonly roles: GymRolesService) {}

  @Get()
  @Roles('owner', 'admin')
  @RequirePermission('staff', 'view')
  list() {
    return this.roles.list();
  }

  @Patch(':key')
  @Roles('owner')
  @ApiOperation({ summary: 'Owner only: set the permission matrix of a gym staff role' })
  update(@Param('key') key: string, @Body() dto: UpdateGymRoleDto) {
    return this.roles.update(key, dto.permissions);
  }
}
