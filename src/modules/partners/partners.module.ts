import { Module } from '@nestjs/common';
import { MailModule } from '../../shared/mail/mail.module';
import { PaymentsModule } from '../payments/payments.module';
import { PlatformAuditService } from '../platform/audit/platform-audit.service';
import { PlatformAdminGuard } from '../platform/platform-admin.guard';
import { PartnerAccountService } from './partner-account.service';
import { PartnerApplicationsService } from './partner-applications.service';
import { PartnerAttributionService } from './partner-attribution.service';
import { PartnerCommissionService } from './partner-commission.service';
import { PartnerPasswordService } from './partner-password.service';
import { PartnerProgramService } from './partner-program.service';
import { PartnerGuard } from './partner.guard';
import {
  PartnerAttributionController,
  PartnerMeController,
  PartnerPublicController,
  PartnerPublicThrottlerGuard,
} from './partners.controller';
import { PlatformPartnersController } from './platform-partners.controller';

/** Odivon Satış Ortaklığı Programı: public applications, attribution, commissions, payouts. */
@Module({
  imports: [MailModule, PaymentsModule],
  controllers: [PartnerPublicController, PartnerAttributionController, PartnerMeController, PlatformPartnersController],
  providers: [
    PartnerProgramService,
    PartnerPasswordService,
    PartnerApplicationsService,
    PartnerAttributionService,
    PartnerCommissionService,
    PartnerAccountService,
    PartnerGuard,
    PartnerPublicThrottlerGuard,
    PlatformAdminGuard,
    PlatformAuditService,
  ],
})
export class PartnersModule {}
