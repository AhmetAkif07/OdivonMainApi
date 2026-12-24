import { Module } from '@nestjs/common';
import { FirebaseAppCheckGuard } from '../../shared/auth/firebase-app-check.guard';
import { SubscriptionGuard } from '../../shared/authorization/subscription.guard';
import { MailModule } from '../../shared/mail/mail.module';
import { PasswordLinksModule } from '../../shared/password-links/password-links.module';
import { IdentityModule } from '../identity/identity.module';
import { PaymentsModule } from '../payments/payments.module';
import { TenantModule } from '../tenant/tenant.module';
import { DietMemberGuard, DietStaffGuard } from './diet-access.guards';
import {
  DietEngageController,
  DietPaymentSettingsController,
  DietPortalEngageController,
  DietPublicController,
  DietPublicDomainController,
  DietPublicThrottlerGuard,
} from './diet-engage.controller';
import { DietDeskController } from './diet-desk.controller';
import { DietDeskService } from './diet-desk.service';
import { DietDomainService } from './diet-domain.service';
import { DietMediaController } from './diet-media.controller';
import { DietMediaService } from './diet-media.service';
import { DietEngageService } from './diet-engage.service';
import { DietNotifyService } from './diet-notify.service';
import { DietNotificationsService } from './diet-notifications.service';
import { DietPortalController } from './diet-portal.controller';
import { DietPublicService } from './diet-public.service';
import { DietDemoRequestController, DietReferralController, DietSalesThrottlerGuard } from './diet-referral.controller';
import { DietReferralService } from './diet-referral.service';
import { DietClientErrorController } from './diet-client-error.controller';
import { DietPortalService } from './diet-portal.service';
import { DietStaffService } from './diet-staff.service';
import { DietController } from './diet.controller';
import { DietWorkspaceController } from './diet-workspace.controller';
import { DietWorkspaceService } from './diet-workspace.service';
import { DietRepository } from './diet.repository';
import { DietService } from './diet.service';

@Module({
  imports: [IdentityModule, TenantModule, MailModule, PasswordLinksModule, PaymentsModule],
  controllers: [DietClientErrorController, DietDemoRequestController, DietReferralController, DietPublicController, DietPublicDomainController, DietMediaController, DietPortalEngageController, DietPortalController, DietPaymentSettingsController, DietDeskController, DietEngageController, DietWorkspaceController, DietController],
  providers: [
    DietService,
    DietPortalService,
    DietStaffService,
    DietEngageService,
    DietDeskService,
    DietDomainService,
    DietMediaService,
    DietPublicService,
    DietNotifyService,
    DietNotificationsService,
    DietReferralService,
    DietWorkspaceService,
    DietSalesThrottlerGuard,
    DietPublicThrottlerGuard,
    DietRepository,
    FirebaseAppCheckGuard,
    SubscriptionGuard,
    DietStaffGuard,
    DietMemberGuard,
  ],
  exports: [DietService],
})
export class DietModule {}
