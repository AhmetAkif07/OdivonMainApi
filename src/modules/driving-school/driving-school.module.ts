import { Module } from '@nestjs/common';
import { SubscriptionGuard } from '../../shared/authorization/subscription.guard';
import { MailModule } from '../../shared/mail/mail.module';
import { PasswordLinksModule } from '../../shared/password-links/password-links.module';
import { IdentityModule } from '../identity/identity.module';
import { PaymentsModule } from '../payments/payments.module';
import { TenantModule } from '../tenant/tenant.module';
import { DrivingSchoolJobGuard, DrivingSchoolJobsController } from './driving-school-jobs.controller';
import { DrivingSchoolMediaController, DrivingSchoolMediaService } from './driving-school-media.service';
import { DrivingSchoolPortalController, DrivingSchoolPortalService } from './driving-school-portal.service';
import { DrivingSchoolPublicController } from './driving-school-public.controller';
import { DrivingSchoolReferralController, DrivingSchoolReferralService } from './driving-school-referral.service';
import { DrivingSchoolSmsService } from './driving-school-sms.service';
import { DrivingSchoolStaffService } from './driving-school-staff.service';
import { DrivingSchoolController } from './driving-school.controller';
import { DrivingSchoolService } from './driving-school.service';

@Module({
  imports: [IdentityModule, TenantModule, MailModule, PasswordLinksModule, PaymentsModule],
  controllers: [
    DrivingSchoolPublicController,
    DrivingSchoolMediaController,
    DrivingSchoolPortalController,
    DrivingSchoolReferralController,
    DrivingSchoolJobsController,
    DrivingSchoolController,
  ],
  providers: [
    DrivingSchoolService,
    DrivingSchoolStaffService,
    DrivingSchoolMediaService,
    DrivingSchoolReferralService,
    DrivingSchoolPortalService,
    DrivingSchoolSmsService,
    DrivingSchoolJobGuard,
    SubscriptionGuard,
  ],
  exports: [DrivingSchoolService],
})
export class DrivingSchoolModule {}
