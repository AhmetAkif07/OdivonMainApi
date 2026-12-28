import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module';
import { TenantModule } from '../tenant/tenant.module';
import {
  BeautyAppointmentsController,
  BeautyCoreController,
  BeautyMobileAccessController,
  BeautyPaymentsController,
  BeautyRecommendationsController,
  BeautyReportsController,
  BeautyResourcesController,
} from './beauty.controllers';
import {
  BeautyBookingLinkController,
  BeautyPublicBookingController,
} from './booking/beauty-booking.controller';
import { BeautyBookingService } from './booking/beauty-booking.service';
import {
  BeautyAiAssistantController,
  BeautyPublicAssistantController,
  BeautyWhatsappWebhookController,
} from './ai-assistant/beauty-ai-assistant.controller';
import { BeautyAiAssistantService } from './ai-assistant/beauty-ai-assistant.service';
import { BeautyWhatsappService } from './ai-assistant/beauty-whatsapp.service';
import { BeautyService } from './beauty.service';
import { BeautyMobileAccessService } from './beauty-mobile-access.service';
import { BeautyStore } from './shared/beauty-store';
import { BeautyAppointmentNotifierService } from './sms/beauty-appointment-notifier.service';
import { BeautySmsController } from './sms/beauty-sms.controller';
import { BeautySmsService } from './sms/beauty-sms.service';

@Module({
  imports: [IdentityModule, TenantModule],
  controllers: [
    BeautyBookingLinkController,
    BeautyPublicBookingController,
    BeautyPublicAssistantController,
    BeautyWhatsappWebhookController,
    BeautyAiAssistantController,
    BeautySmsController,
    BeautyCoreController,
    BeautyMobileAccessController,
    BeautyAppointmentsController,
    BeautyPaymentsController,
    BeautyReportsController,
    BeautyRecommendationsController,
    BeautyResourcesController,
  ],
  providers: [
    BeautyStore,
    BeautyService,
    BeautyMobileAccessService,
    BeautyBookingService,
    BeautyAiAssistantService,
    BeautyWhatsappService,
    BeautySmsService,
    BeautyAppointmentNotifierService,
  ],
  exports: [BeautyService, BeautyBookingService, BeautyAppointmentNotifierService],
})
export class BeautyModule {}
