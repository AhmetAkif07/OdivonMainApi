import { Module } from '@nestjs/common';
import { SubscriptionGuard } from '../../shared/authorization/subscription.guard';
import { DrivingSchoolController } from './driving-school.controller';
import { DrivingSchoolService } from './driving-school.service';
@Module({controllers:[DrivingSchoolController],providers:[DrivingSchoolService,SubscriptionGuard],exports:[DrivingSchoolService]})
export class DrivingSchoolModule {}
