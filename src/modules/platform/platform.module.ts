import { PlatformTicketsService } from './tickets/tickets.service';
import {
  PlatformSupportChatController,
  SupportChatController,
  SupportVisitorChatController,
  SupportVisitorThrottlerGuard,
} from './support-chat/support-chat.controller';
import { SupportChatService } from './support-chat/support-chat.service';
import {
  PlatformTicketsController,
  SupportTicketsController,
} from './tickets/tickets.controller';
import { Module } from '@nestjs/common';
import { PlatformBackendsService } from './backends/backends.service';
import { PlatformBackendsController } from './backends/backends.controller';
import { MailModule } from '../../shared/mail/mail.module';
import { PasswordLinksModule } from '../../shared/password-links/password-links.module';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PlatformReleasesService } from './releases/releases.service';
import { PlatformReleasesController } from './releases/releases.controller';
import { ClientVersionTracker } from './releases/client-version-tracker.service';
import { ClientVersionTrackingInterceptor } from './releases/client-version-tracking.interceptor';
import { PlatformTrafficController } from './traffic/traffic.controller';
import { PlatformTrafficService } from './traffic/traffic.service';
import { PlatformCloudflareUsageService } from './traffic/cloudflare-usage.service';
import { TrafficTagInterceptor } from './traffic/traffic-tag.interceptor';
import { PlatformAdminGuard } from './platform-admin.guard';
import { PlatformAuditService } from './audit/platform-audit.service';
import { PlatformAuditController } from './audit/platform-audit.controller';
import { PlatformMeController } from './me/platform-me.controller';
import { PlatformDashboardService } from './dashboard/dashboard.service';
import { PlatformDashboardController } from './dashboard/dashboard.controller';
import { PlatformTenantsService } from './tenants/tenants.service';
import { PlatformTenantsController } from './tenants/tenants.controller';
import { PlatformTenantPurgeService } from './tenants/tenant-purge.service';
import { PlatformUsersService } from './users/users.service';
import { PlatformUsersController } from './users/users.controller';
import { PlatformRevenueService } from './revenue/revenue.service';
import { PlatformRevenueController } from './revenue/revenue.controller';
import { PlatformDemosService } from './demos/demos.service';
import { PlatformDemosController } from './demos/demos.controller';
import { PlatformErrorLogsService } from './logs/error-logs.service';
import { PlatformErrorLogsController } from './logs/error-logs.controller';
import { PlatformOrphanTenantsService } from './orphans/orphan-tenants.service';
import { PlatformOrphanTenantsController } from './orphans/orphan-tenants.controller';
import { PlatformSaasPricingController } from './pricing/saas-pricing.controller';
import { PlatformPaymentsController } from './payments/platform-payments.controller';
import { PlatformPaymentsService } from './payments/platform-payments.service';
import { PaytrLinkCallbackController, PlatformPaymentLinksController } from './payment-links/payment-links.controller';
import { PlatformPaymentLinksService } from './payment-links/payment-links.service';
import { HostingerMailClient } from './crm/hostinger-mail.client';
import { CrmDirectoryService } from './crm/crm-directory.service';
import { CrmMailService } from './crm/crm-mail.service';
import { CrmNotificationsService } from './crm/crm-notifications.service';
import { CrmCampaignsService } from './crm/crm-campaigns.service';
import {
  PlatformCrmCampaignsController,
  PlatformCrmMailController,
  PlatformCrmNotificationsController,
} from './crm/crm.controller';
import { TenantPlatformNotificationsController } from './crm/tenant-notifications.controller';
import { PlatformAiResearchController } from './ai-research/ai-research.controller';
import { PlatformAiResearchService } from './ai-research/ai-research.service';
import { PlatformSalesController } from './sales/sales.controller';
import { PlatformSalesService } from './sales/sales.service';
import { SalesChannelsService } from './sales/sales-channels.service';
import { SalesAiService } from './sales/sales-ai.service';
import { SalesAssistantService } from './sales/sales-assistant.service';
import { SalesConsentService } from './sales/sales-consent.service';
import { SalesReportService } from './sales/sales-report.service';
import { SalesSequencesService } from './sales/sales-sequences.service';
import { PlatformSalesAutomationController } from './sales/sales-automation.controller';
import { PublicSalesController } from './sales/sales-public.controller';
import { PlatformContractsService } from './contracts/contracts.service';
import { PlatformContractsController, PublicContractsController } from './contracts/contracts.controller';
import { WhatsappModule } from './whatsapp/whatsapp.module';
import { PlatformWhatsappMonitorController } from './whatsapp/whatsapp-monitor.controller';
import { WhatsappMonitorService } from './whatsapp/whatsapp-monitor.service';

@Module({
  imports: [MailModule, PasswordLinksModule, WhatsappModule],
  controllers: [
    SupportTicketsController,
    PlatformTicketsController,
    SupportChatController,
    PlatformSupportChatController,
    SupportVisitorChatController,
    PlatformMeController,
    PlatformDashboardController,
    PlatformTenantsController,
    PlatformUsersController,
    PlatformRevenueController,
    PlatformDemosController,
    PlatformErrorLogsController,
    PlatformAuditController,
    PlatformOrphanTenantsController,
    PlatformSaasPricingController,
    PlatformPaymentsController,
    PlatformPaymentLinksController,
    PaytrLinkCallbackController,
    PlatformCrmMailController,
    PlatformCrmCampaignsController,
    PlatformCrmNotificationsController,
    TenantPlatformNotificationsController,
    PlatformReleasesController,
    PlatformBackendsController,
    PlatformAiResearchController,
    PlatformSalesController,
    PlatformSalesAutomationController,
    PublicSalesController,
    PlatformContractsController,
    PublicContractsController,
    PlatformTrafficController,
    PlatformWhatsappMonitorController,
  ],
  providers: [
    PlatformBackendsService,
    PlatformTicketsService,
    SupportChatService,
    SupportVisitorThrottlerGuard,
    PlatformAdminGuard,
    PlatformAuditService,
    PlatformDashboardService,
    PlatformTenantsService,
    PlatformUsersService,
    PlatformRevenueService,
    PlatformDemosService,
    PlatformErrorLogsService,
    PlatformOrphanTenantsService,
    PlatformTenantPurgeService,
    PlatformPaymentsService,
    PlatformPaymentLinksService,
    HostingerMailClient,
    CrmDirectoryService,
    CrmMailService,
    CrmNotificationsService,
    CrmCampaignsService,
    PlatformReleasesService,
    PlatformAiResearchService,
    PlatformSalesService,
    SalesChannelsService,
    SalesAiService,
    SalesAssistantService,
    SalesConsentService,
    SalesSequencesService,
    SalesReportService,
    PlatformContractsService,
    ClientVersionTracker,
    { provide: APP_INTERCEPTOR, useClass: ClientVersionTrackingInterceptor },
    PlatformTrafficService,
    WhatsappMonitorService,
    PlatformCloudflareUsageService,
    { provide: APP_INTERCEPTOR, useClass: TrafficTagInterceptor },
  ],
  exports: [
    PlatformTicketsService,
    PlatformAdminGuard,
    PlatformAuditService,
    PlatformTenantsService,
    PlatformUsersService,
    PlatformRevenueService,
    PlatformDemosService,
    PlatformErrorLogsService,
    CrmCampaignsService,
    CrmNotificationsService,
    SalesSequencesService,
    SalesReportService,
  ],
})
export class PlatformModule {}
