import { Module } from '@nestjs/common';
import { FirebaseAppCheckGuard } from '../../shared/auth/firebase-app-check.guard';
import { SubscriptionGuard } from '../../shared/authorization/subscription.guard';
import { KidsController } from './kids.controller';
import { KidsRepository } from './kids.repository';
import { KidsService } from './kids.service';

@Module({
  controllers: [KidsController],
  providers: [KidsService, KidsRepository, FirebaseAppCheckGuard, SubscriptionGuard],
  exports: [KidsService],
})
export class KidsModule {}
