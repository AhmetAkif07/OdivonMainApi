import { MailModule } from '../../../shared/mail/mail.module';
import { GymDailyCloseController } from './daily-close/daily-close.controller';
import { GymDailyCloseService } from './daily-close/daily-close.service';
import { GymBankController } from './banks/gym-bank.controller';
import { GymBankService } from './banks/gym-bank.service';
import { GymCommissionsController } from './commissions.controller';
import { Module } from '@nestjs/common';
import { GymAccessModule } from '../access/access.module';
import { GymMembersModule } from '../members/members.module';
import { GymPackagesModule } from '../packages/packages.module';
import { GymStore } from '../shared/gym-store';
import {
  GymAccountingController,
  GymDocumentsController,
  GymEinvoiceController,
  GymShopController,
  GymSuppliersController,
  GymWalletController,
} from './commerce.controllers';
import { GymClassBookingService } from './class-booking.service';
import { GymCommerceService } from './commerce.service';
import {
  GymAccessController,
  GymCampaignsController,
  GymSaasController,
  GymSmsController,
} from './ops.controllers';
import { GymOpsService } from './ops.service';
import { GymReceivablesController } from './receivables.controller';
import { GymReceivablesService } from './receivables.service';
import {
  GymAppointmentsController,
  GymCatalogController,
  GymClassesController,
  GymGuestsController,
  GymMeasurementsController,
  GymWaterController,
  GymProgramRequestsController,
  GymWorkoutTemplatesController,
  GymWorkoutsController,
} from './sport.controllers';
import { GymSportService } from './sport.service';
import { GymSignalsModule } from '../signals/signals.module';
import { GymStockController } from './stock/stock.controller';
import { GymStockService } from './stock/stock.service';

@Module({
  imports: [GymMembersModule, GymPackagesModule, GymAccessModule, GymSignalsModule, MailModule],
  controllers: [
    GymClassesController,
    GymAppointmentsController,
    GymWorkoutsController,
    GymProgramRequestsController,
    GymWorkoutTemplatesController,
    GymMeasurementsController,
    GymWaterController,
    GymGuestsController,
    GymCatalogController,
    GymDocumentsController,
    GymWalletController,
    GymShopController,
    GymSuppliersController,
    GymAccountingController,
    GymDailyCloseController,
    GymBankController,
    GymCommissionsController,
    GymEinvoiceController,
    GymAccessController,
    GymCampaignsController,
    GymSmsController,
    GymSaasController,
    GymReceivablesController,
    GymStockController,
  ],
  providers: [GymStore, GymDailyCloseService, GymBankService, GymSportService, GymCommerceService, GymOpsService, GymReceivablesService, GymClassBookingService, GymStockService],
  exports: [GymStore, GymDailyCloseService, GymBankService, GymSportService, GymCommerceService, GymOpsService, GymReceivablesService, GymClassBookingService],
})
export class GymOpsModule {}
