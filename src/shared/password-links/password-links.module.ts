import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { PasswordLinkService } from './password-link.service';
import { PasswordLinksController, PasswordLinkThrottlerGuard } from './password-links.controller';

@Module({
  imports: [MailModule],
  controllers: [PasswordLinksController],
  providers: [PasswordLinkService, PasswordLinkThrottlerGuard],
  exports: [PasswordLinkService],
})
export class PasswordLinksModule {}
