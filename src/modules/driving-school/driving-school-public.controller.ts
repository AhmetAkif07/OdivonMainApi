import { Body, Controller, Get, Param, Post, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { PaymentsService } from '../payments/payments.service';
import { DrivingSchoolPortalService } from './driving-school-portal.service';
import { CreateDemoRequestDto, PublicPreRegisterDto } from './driving-school.dto';
import { DrivingSchoolService } from './driving-school.service';

@ApiTags('driving-school-public')
@Controller('driving-school/public')
export class DrivingSchoolPublicController {
  constructor(
    private readonly service: DrivingSchoolService,
    private readonly payments: PaymentsService,
    private readonly portal: DrivingSchoolPortalService,
  ) {}

  @Get('plans')
  plans() {
    return this.payments.publicSaasPlanCatalog(['drivingschool']);
  }

  @Post('demo-request')
  submitDemo(@Body() dto: CreateDemoRequestDto) {
    return this.service.submitDemoRequest(dto);
  }

  @Get('school/:code')
  resolveSchool(@Param('code') code: string) {
    return this.service.resolvePublicSchool(code);
  }

  @Post('pre-register')
  preRegister(@Body() dto: PublicPreRegisterDto) {
    return this.service.submitPublicPreRegister(dto);
  }

  /** PayTR server-to-server notification for student installment payments (must reply plain 'OK'). */
  @Post('paytr-installment-callback')
  async paytrInstallmentCallback(@Body() body: Record<string, string | undefined>, @Res() res: Response) {
    try {
      await this.portal.handleInstallmentPaytrCallback(body);
      return res.status(200).type('text/plain').send('OK');
    } catch {
      return res.status(400).type('text/plain').send('FAILED');
    }
  }
}
