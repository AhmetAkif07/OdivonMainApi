import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FirebaseAuthGuard } from '../../../shared/auth/firebase-auth.guard';
import { RequireModule } from '../../../shared/authorization/module.decorator';
import { ModuleGuard } from '../../../shared/authorization/module.guard';
import { PermissionGuard } from '../../../shared/authorization/permission.guard';
import { RequirePermission } from '../../../shared/authorization/require-permission.decorator';
import { TenantGuard } from '../../../shared/tenancy/tenant.guard';
import { AppointmentRequestsService } from './appointment-requests.service';
import {
  ApproveAppointmentRequestDto,
  ListAppointmentRequestsQueryDto,
  RegisterVetDeviceDto,
  RejectAppointmentRequestDto,
  RemoveVetDeviceDto,
} from './vet-portal.dto';
import { VetNotificationsService } from './vet-notifications.service';

/** Clinic side: requests that owners send from the app, and staff phones that receive pushes. */
@ApiTags('vet-appointment-requests')
@ApiBearerAuth()
@RequireModule('vet')
@UseGuards(FirebaseAuthGuard, TenantGuard, ModuleGuard, PermissionGuard)
@Controller('vet')
export class VetMobileStaffController {
  constructor(
    private readonly requests: AppointmentRequestsService,
    private readonly notifications: VetNotificationsService,
  ) {}

  @Get('appointment-requests')
  @RequirePermission('appointments', 'view')
  @ApiOperation({ summary: 'Mobil uygulamadan gelen randevu talepleri (varsayılan: bekleyenler)' })
  list(@Query() query: ListAppointmentRequestsQueryDto) {
    return this.requests.list(query.status ?? 'pending');
  }

  @Post('appointment-requests/:id/approve')
  @HttpCode(200)
  @RequirePermission('appointments', 'create')
  @ApiOperation({ summary: 'Talebi onayla: seçilen hekime randevu açılır, müşteriye bildirilir' })
  approve(@Param('id') id: string, @Body() dto: ApproveAppointmentRequestDto) {
    return this.requests.approve(id, dto);
  }

  @Post('appointment-requests/:id/reject')
  @HttpCode(200)
  @RequirePermission('appointments', 'update')
  reject(@Param('id') id: string, @Body() dto: RejectAppointmentRequestDto) {
    return this.requests.reject(id, dto.reason);
  }

  @Post('devices')
  @HttpCode(200)
  @RequirePermission('appointments', 'view')
  @ApiOperation({ summary: 'Personel telefonunu randevu bildirimleri için kaydet' })
  registerDevice(@Body() dto: RegisterVetDeviceDto) {
    return this.notifications.registerDevice(dto);
  }

  @Post('devices/remove')
  @HttpCode(200)
  removeDevice(@Body() dto: RemoveVetDeviceDto) {
    return this.notifications.removeDevice(dto.token);
  }
}
