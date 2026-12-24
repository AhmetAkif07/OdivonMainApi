import { Module } from '@nestjs/common';
import { IdentityModule } from '../../identity/identity.module';
import { MailModule } from '../../../shared/mail/mail.module';
import { PasswordLinksModule } from '../../../shared/password-links/password-links.module';
import { GymInfoModule } from '../info/gym-info.module';
import { GymRolesController } from '../roles/gym-roles.controller';
import { GymRolesService } from '../roles/gym-roles.service';
import { StaffController } from './staff.controller';
import { StaffRepository } from './staff.repository';
import { StaffService } from './staff.service';

@Module({
  imports: [IdentityModule, MailModule, PasswordLinksModule, GymInfoModule],
  controllers: [StaffController, GymRolesController],
  providers: [StaffRepository, StaffService, GymRolesService],
  exports: [StaffRepository, StaffService],
})
export class GymStaffModule {}
