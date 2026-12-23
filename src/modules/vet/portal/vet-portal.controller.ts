import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FirebaseAuthGuard } from '../../../shared/auth/firebase-auth.guard';
import { TenantGuard } from '../../../shared/tenancy/tenant.guard';
import { PetOwnerGuard } from './pet-owner.guard';
import {
  CreateAppointmentRequestDto,
  DeleteOwnerAccountDto,
  ListSlotsQueryDto,
  RegisterVetDeviceDto,
  RemoveVetDeviceDto,
} from './vet-portal.dto';
import { VetNotificationsService } from './vet-notifications.service';
import { VetPortalService } from './vet-portal.service';

/** Pet owner side of the OdivonVet mobile app; every route is scoped to the signed-in customer. */
@ApiTags('vet-portal')
@ApiBearerAuth()
@UseGuards(FirebaseAuthGuard, TenantGuard, PetOwnerGuard)
@Controller('vet/portal')
export class VetPortalController {
  constructor(
    private readonly portal: VetPortalService,
    private readonly notifications: VetNotificationsService,
  ) {}

  @Get('me')
  @ApiOperation({ summary: 'Müşteri ana ekranı: profil, klinik, sıradaki randevu, yaklaşan aşılar' })
  me() {
    return this.portal.me();
  }

  @Get('pets')
  pets() {
    return this.portal.listPets();
  }

  @Get('pets/:id')
  @ApiOperation({ summary: 'Hayvan profili, aşıları ve tamamlanan muayene özetleri' })
  pet(@Param('id') id: string) {
    return this.portal.pet(id);
  }

  @Get('slots')
  @ApiOperation({ summary: 'Bir günün randevu talep edilebilir saatleri' })
  slots(@Query() query: ListSlotsQueryDto) {
    return this.portal.slots(query.date);
  }

  @Get('appointments')
  @ApiOperation({ summary: 'Randevular ve onay bekleyen ya da reddedilen talepler' })
  appointments() {
    return this.portal.listAppointments();
  }

  @Post('appointments')
  @ApiOperation({ summary: 'Randevu talebi; klinik onaylayınca randevuya dönüşür' })
  requestAppointment(@Body() dto: CreateAppointmentRequestDto) {
    return this.portal.requestAppointment(dto);
  }

  @Post('appointments/:id/cancel')
  @HttpCode(200)
  cancelAppointment(@Param('id') id: string) {
    return this.portal.cancelAppointment(id);
  }

  @Post('appointment-requests/:id/cancel')
  @HttpCode(200)
  cancelRequest(@Param('id') id: string) {
    return this.portal.cancelRequest(id);
  }

  @Get('notifications')
  async inbox() {
    return this.notifications.inbox((await this.portal.owner()).id);
  }

  @Post('notifications/read-all')
  @HttpCode(200)
  async readAll() {
    return this.notifications.markAllRead((await this.portal.owner()).id);
  }

  @Post('notifications/:id/read')
  @HttpCode(200)
  async read(@Param('id') id: string) {
    return this.notifications.markRead((await this.portal.owner()).id, id);
  }

  @Post('devices')
  @HttpCode(200)
  async registerDevice(@Body() dto: RegisterVetDeviceDto) {
    await this.portal.owner();
    return this.notifications.registerDevice(dto);
  }

  @Post('devices/remove')
  @HttpCode(200)
  removeDevice(@Body() dto: RemoveVetDeviceDto) {
    return this.notifications.removeDevice(dto.token);
  }

  @Post('account/delete')
  @HttpCode(200)
  @ApiOperation({ summary: 'Müşterinin mobil hesabını kalıcı siler; klinik kayıtları klinikte kalır' })
  deleteAccount(@Body() _dto: DeleteOwnerAccountDto) {
    return this.portal.deleteAccount();
  }
}
