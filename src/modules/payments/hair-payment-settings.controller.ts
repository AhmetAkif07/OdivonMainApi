import { Body, Controller, Delete, Get, HttpCode, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FirebaseAuthGuard } from '../../shared/auth/firebase-auth.guard';
import { ModuleGuard } from '../../shared/authorization/module.guard';
import { RequireModule } from '../../shared/authorization/module.decorator';
import { PermissionGuard } from '../../shared/authorization/permission.guard';
import { RequirePermission } from '../../shared/authorization/require-permission.decorator';
import { TenantGuard } from '../../shared/tenancy/tenant.guard';
import { GymPaymentCredentialsService } from './gym-payment-credentials.service';
import { SaveGymPaymentCredentialsDto, TestGymPaymentCredentialsDto } from './payments.dto';

/**
 * The salon's own iyzico keys, used for online booking deposits. Secrets are encrypted and never
 * returned; the view only says whether keys are saved.
 */
@ApiTags('hair-payment-settings')
@ApiBearerAuth()
@RequireModule('hair')
@UseGuards(FirebaseAuthGuard, TenantGuard, ModuleGuard, PermissionGuard)
@Controller('hair/payment-settings')
export class HairPaymentSettingsController {
  constructor(private readonly credentials: GymPaymentCredentialsService) {}

  @Get() @RequirePermission('hairSettings', 'view') @ApiOperation({ summary: 'iyzico settings (no secrets)' })
  view() { return this.credentials.view(); }

  @Put() @RequirePermission('hairSettings', 'update') @ApiOperation({ summary: 'Save iyzico keys / mode / enabled' })
  save(@Body() dto: SaveGymPaymentCredentialsDto) { return this.credentials.save(dto); }

  @Post('test') @HttpCode(200) @RequirePermission('hairSettings', 'update') @ApiOperation({ summary: 'Check the keys with iyzico' })
  test(@Body() dto: TestGymPaymentCredentialsDto) { return this.credentials.test(dto); }

  @Delete() @RequirePermission('hairSettings', 'update') @ApiOperation({ summary: 'Remove the saved keys' })
  remove() { return this.credentials.remove(); }
}
