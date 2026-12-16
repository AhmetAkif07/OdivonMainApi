import { Module } from '@nestjs/common';
import { MailModule } from '../../shared/mail/mail.module';
import { PasswordLinksModule } from '../../shared/password-links/password-links.module';
import { IdentityModule } from '../identity/identity.module';
import { PaymentsModule } from '../payments/payments.module';
import { TenantModule } from '../tenant/tenant.module';
import { HairAiController, HairAiStatusController } from './ai/hair-ai.controller';
import { HairAiService } from './ai/hair-ai.service';
import { HairWaAssistantController, HairWaWebhookController, HairWinbackController } from './ai/hair-ai-growth.controller';
import { HairWaAgentService } from './ai/whatsapp/hair-wa-agent.service';
import { HairWaInboxService } from './ai/whatsapp/hair-wa-inbox.service';
import { HairWinbackService } from './ai/winback/hair-winback.service';
import { HairAppointmentsController } from './appointments/hair-appointments.controller';
import { HairAppointmentsService } from './appointments/hair-appointments.service';
import { HairBookingController, HairBookingThrottlerGuard } from './booking/hair-booking.controller';
import { HairBookingService } from './booking/hair-booking.service';
import {
  HairProductsController,
  HairServiceCategoriesController,
  HairServicesController,
} from './catalog/hair-catalog.controller';
import { HairCatalogService } from './catalog/hair-catalog.service';
import { HairCoreController } from './core/hair-core.controller';
import { HairCoreService } from './core/hair-core.service';
import { HairOnboardingController, HairOnboardingService } from './core/hair-onboarding';
import { HairCustomersController } from './customers/hair-customers.controller';
import { HairCustomersService } from './customers/hair-customers.service';
import {
  HairAuditLogsController,
  HairCashRegisterController,
  HairCommissionsController,
  HairExpensesController,
  HairPaymentsController,
} from './finance/hair-finance.controller';
import { HairFinanceService } from './finance/hair-finance.service';
import { HairFormulasController } from './formulas/hair-formulas.controller';
import { HairFormulasService } from './formulas/hair-formulas.service';
import { HairLoyaltyController } from './loyalty/hair-loyalty.controller';
import { HairLoyaltyService } from './loyalty/hair-loyalty.service';
import { HairCalendarController, HairCalendarThrottlerGuard, HairPublicCalendarController } from './calendar/hair-calendar.controller';
import { HairCalendarService } from './calendar/hair-calendar.service';
import { HairReviewsController } from './reviews/hair-reviews.controller';
import { HairReviewsService } from './reviews/hair-reviews.service';
import { HairInventoryController } from './inventory/hair-inventory.controller';
import { HairInventoryService } from './inventory/hair-inventory.service';
import { HairNotificationsController } from './notifications/hair-notifications.controller';
import { HairCampaignService } from './notifications/hair-campaign.service';
import { HairNotificationsService } from './notifications/hair-notifications.service';
import { HairSmsService } from './notifications/sms/hair-sms.service';
import { HairEmailService } from './notifications/email/hair-email.service';
import { HairPushService } from './notifications/push/hair-push.service';
import { HairAppointmentSmsService } from './notifications/sms/hair-appointment-sms.service';
import { HairJobsController, HairJobSecretGuard } from './jobs/hair-jobs.controller';
import { HairJobsService } from './jobs/hair-jobs.service';
import {
  HairCustomerPackagesController,
  HairPackagesController,
} from './packages/hair-packages.controller';
import { HairPackagesService } from './packages/hair-packages.service';
import { HairPosService } from './pos/hair-pos.service';
import { HairPosController, HairSessionsController } from './pos/hair-sessions.controller';
import { HairDashboardController, HairReportsController } from './reports/hair-reports.controller';
import { HairReportsService } from './reports/hair-reports.service';
import { HairStore } from './shared/hair-store';
import {
  HairLeavesController,
  HairShiftsController,
  HairStaffController,
} from './staff/hair-staff.controller';
import { HairStaffService } from './staff/hair-staff.service';
import { HairWaitlistController } from './waitlist/hair-waitlist.controller';
import { HairWaitlistService } from './waitlist/hair-waitlist.service';
import { HairWhatsAppService } from './notifications/whatsapp/hair-whatsapp.service';
import { SubscriptionGuard } from '../../shared/authorization/subscription.guard';

/** Hair salon product module (plan docs/odivonprohair-master-plan.md). */
@Module({
  imports: [IdentityModule, TenantModule, MailModule, PasswordLinksModule, PaymentsModule],
  controllers: [
    HairCoreController,
    HairOnboardingController,
    HairDashboardController,
    HairCustomersController,
    HairFormulasController,
    HairServiceCategoriesController,
    HairServicesController,
    HairProductsController,
    HairStaffController,
    HairShiftsController,
    HairLeavesController,
    HairAppointmentsController,
    HairPosController,
    HairSessionsController,
    HairPaymentsController,
    HairExpensesController,
    HairCashRegisterController,
    HairCommissionsController,
    HairAuditLogsController,
    HairInventoryController,
    HairPackagesController,
    HairCustomerPackagesController,
    HairReportsController,
    HairNotificationsController,
    HairWaitlistController,
    HairLoyaltyController,
    HairReviewsController,
    HairCalendarController,
    HairPublicCalendarController,
    HairBookingController,
    HairJobsController,
    HairAiStatusController,
    HairAiController,
    HairWinbackController,
    HairWaAssistantController,
    HairWaWebhookController,
  ],
  providers: [
    HairStore,
    HairCoreService,
    HairOnboardingService,
    HairCustomersService,
    HairFormulasService,
    HairCatalogService,
    HairStaffService,
    HairAppointmentsService,
    HairPosService,
    HairFinanceService,
    HairInventoryService,
    HairPackagesService,
    HairReportsService,
    HairNotificationsService,
    HairCampaignService,
    HairSmsService,
    HairAppointmentSmsService,
    HairEmailService,
    HairPushService,
    HairWhatsAppService,
    HairJobsService,
    HairJobSecretGuard,
    HairWaitlistService,
    HairLoyaltyService,
    HairReviewsService,
    HairCalendarService,
    HairBookingService,
    HairBookingThrottlerGuard,
    HairCalendarThrottlerGuard,
    SubscriptionGuard,
    HairAiService,
    HairWinbackService,
    HairWaAgentService,
    HairWaInboxService,
  ],
})
export class HairModule {}
