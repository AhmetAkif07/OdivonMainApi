import { Module } from '@nestjs/common';
import { TenantModule } from '../../tenant/tenant.module';
import { AppointmentsModule } from '../appointments/appointments.module';
import { BranchesModule } from '../branches/branches.module';
import { ClinicModule } from '../clinic/clinic.module';
import { CustomersModule } from '../customers/customers.module';
import { PatientsModule } from '../patients/patients.module';
import { AppointmentRequestsService } from './appointment-requests.service';
import { PetOwnerGuard } from './pet-owner.guard';
import { VetMobileStaffController } from './vet-mobile-staff.controller';
import { VetNotificationsService } from './vet-notifications.service';
import { VetPortalController } from './vet-portal.controller';
import { VetPortalService } from './vet-portal.service';
import { VetRemindersService } from './vet-reminders.service';

@Module({
  imports: [TenantModule, CustomersModule, PatientsModule, AppointmentsModule, ClinicModule, BranchesModule],
  controllers: [VetPortalController, VetMobileStaffController],
  providers: [
    VetPortalService,
    AppointmentRequestsService,
    VetNotificationsService,
    VetRemindersService,
    PetOwnerGuard,
  ],
})
export class VetPortalModule {}
