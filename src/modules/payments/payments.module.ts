import { Module } from '@nestjs/common';
import { GymAccessModule } from '../gym/access/access.module';
import { GymPaymentCredentialsService } from './gym-payment-credentials.service';
import { GymPaymentSettingsController } from './gym-payment-settings.controller';
import { HairPaymentSettingsController } from './hair-payment-settings.controller';
import { IyzicoProvider } from './iyzico.provider';
import { PaytrProvider } from './paytr.provider';
import { SaasBillingController } from './saas-billing.controller';
import { SaasBillingService } from './saas-billing.service';
import { PaymentCallbackController, PaymentWebhookController, PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { RentacarPaymentsController } from './rentacar-payments.controller';
import { SchoolPaymentsController, SchoolPaytrService } from './school-paytr';

@Module({
  imports: [GymAccessModule],
  controllers: [PaymentsController, PaymentCallbackController, PaymentWebhookController, GymPaymentSettingsController, HairPaymentSettingsController, RentacarPaymentsController, SaasBillingController, SchoolPaymentsController],
  providers: [IyzicoProvider, PaytrProvider, PaymentsService, GymPaymentCredentialsService, SaasBillingService, SchoolPaytrService],
  exports: [PaymentsService, SaasBillingService, GymPaymentCredentialsService],
})
export class PaymentsModule {}
