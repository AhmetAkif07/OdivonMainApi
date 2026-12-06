import { Module } from '@nestjs/common';
import { SubscriptionGuard } from '../../shared/authorization/subscription.guard';
import { MailModule } from '../../shared/mail/mail.module';
import { IdentityModule } from '../identity/identity.module';
import { TenantModule } from '../tenant/tenant.module';
import { DrivingSchoolPublicController } from './driving-school-public.controller';
import { DrivingSchoolStaffService } from './driving-school-staff.service';
import { DrivingSchoolController } from './driving-school.controller';
import { DrivingSchoolService } from './driving-school.service';

@Module({
  imports: [IdentityModule, TenantModule, MailModule],
  controllers: [DrivingSchoolPublicController, DrivingSchoolController],
  providers: [DrivingSchoolService, DrivingSchoolStaffService, SubscriptionGuard],
  exports: [DrivingSchoolService],
})
export class DrivingSchoolModule {}
