import { Module, forwardRef } from '@nestjs/common';
import { PatientsModule } from '../patients/patients.module';
import { MailModule } from '../../../shared/mail/mail.module';
import { IdentityModule } from '../../identity/identity.module';
import { TenantModule } from '../../tenant/tenant.module';
import { CustomerPortalAccountsService } from './customer-portal-accounts.service';
import { CustomersController } from './customers.controller';
import { CustomersRepository } from './customers.repository';
import { CustomersService } from './customers.service';

@Module({
  imports: [forwardRef(() => PatientsModule), IdentityModule, TenantModule, MailModule],
  controllers: [CustomersController],
  providers: [CustomersRepository, CustomersService, CustomerPortalAccountsService],
  exports: [CustomersRepository, CustomersService, CustomerPortalAccountsService],
})
export class CustomersModule {}
