import { Body, Controller, Delete, Get, Headers, HttpCode, Injectable, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { EmailVerifiedGuard } from '../../shared/auth/email-verified.guard';
import { FirebaseAppCheckGuard } from '../../shared/auth/firebase-app-check.guard';
import { FirebaseAuthGuard } from '../../shared/auth/firebase-auth.guard';
import { RequireModule } from '../../shared/authorization/module.decorator';
import { ModuleGuard } from '../../shared/authorization/module.guard';
import { PermissionGuard } from '../../shared/authorization/permission.guard';
import { RoleGuard } from '../../shared/authorization/role.guard';
import { Roles } from '../../shared/authorization/roles.decorator';
import { RequirePermission } from '../../shared/authorization/require-permission.decorator';
import { SubscriptionGuard } from '../../shared/authorization/subscription.guard';
import { ClientThrottlerGuard, clientAddress } from '../../shared/http/client-throttler.guard';
import { TenantGuard } from '../../shared/tenancy/tenant.guard';
import { GymPaymentCredentialsService } from '../payments/gym-payment-credentials.service';
import { SaveGymPaymentCredentialsDto, TestGymPaymentCredentialsDto } from '../payments/payments.dto';
import { DietMemberGuard, DietStaffGuard } from './diet-access.guards';
import {
  AdjustDietLoyaltyDto,
  CreateDietMealLogDto,
  CreateDietPostDto,
  CreateDietVoucherDto,
  ListDietMealLogsQueryDto,
  PublicDietBookingDto,
  PublicDietOrderDto,
  PublicDietSlotsQueryDto,
  RedeemDietVoucherDto,
  ReviewDietMealLogDto,
  SignDietConsentDto,
  SubmitDietSurveyDto,
  UpdateDietBookingDto,
  UpdateDietOrderDto,
  UpdateDietPostDto,
  UpdateDietSiteDto,
} from './diet-engage.dto';
import { DietEngageService } from './diet-engage.service';
import { DietPublicService } from './diet-public.service';

/** Member side: photo meal diary, surveys, consent form, loyalty card. */
@ApiTags('diet-portal')
@ApiBearerAuth()
@RequireModule('diet')
@UseGuards(
  FirebaseAppCheckGuard,
  FirebaseAuthGuard,
  TenantGuard,
  EmailVerifiedGuard,
  SubscriptionGuard,
  ModuleGuard,
  DietMemberGuard,
)
@Controller('diet/portal')
export class DietPortalEngageController {
  constructor(private readonly engage: DietEngageService) {}

  @Get('meal-logs')
  mealLogs() {
    return this.engage.memberMealLogs();
  }

  @Post('meal-logs')
  @ApiOperation({ summary: 'Öğün fotoğrafı / notu (fotoğraf data URL, en çok ~500 KB)' })
  addMealLog(@Body() dto: CreateDietMealLogDto) {
    return this.engage.addMealLog(dto);
  }

  @Get('survey')
  @ApiOperation({ summary: 'Değerlendirilmemiş son görüşme (yoksa null)' })
  pendingSurvey() {
    return this.engage.pendingSurvey();
  }

  @Post('survey')
  submitSurvey(@Body() dto: SubmitDietSurveyDto) {
    return this.engage.submitSurvey(dto);
  }

  @Get('consent-form')
  consentForm() {
    return this.engage.memberConsentForm();
  }

  @Post('consent-form')
  @ApiOperation({ summary: 'Dijital onam formunu imzala' })
  signConsent(@Body() dto: SignDietConsentDto, @Headers('user-agent') userAgent?: string) {
    return this.engage.signConsent(dto, userAgent ?? null);
  }

  @Get('loyalty')
  loyalty() {
    return this.engage.memberLoyalty();
  }
}

/** Staff side of the engagement features and the clinic website. */
@ApiTags('diet')
@ApiBearerAuth()
@RequireModule('diet')
@UseGuards(
  FirebaseAppCheckGuard,
  FirebaseAuthGuard,
  TenantGuard,
  EmailVerifiedGuard,
  SubscriptionGuard,
  ModuleGuard,
  DietStaffGuard,
  PermissionGuard,
)
@Controller('diet')
export class DietEngageController {
  constructor(private readonly engage: DietEngageService) {}

  @Get('meal-logs')
  @RequirePermission('dietClinical', 'view')
  mealLogs(@Query() query: ListDietMealLogsQueryDto) {
    return this.engage.staffMealLogs(query);
  }

  @Patch('meal-logs/:id/review')
  @RequirePermission('dietClinical', 'update')
  @ApiOperation({ summary: 'Öğünü Harika / İdare eder / Dikkat olarak işaretle ve yorum yaz' })
  reviewMealLog(@Param('id') id: string, @Body() dto: ReviewDietMealLogDto) {
    return this.engage.reviewMealLog(id, dto);
  }

  @Get('surveys')
  @RequirePermission('dietClients', 'view')
  surveys() {
    return this.engage.surveys();
  }

  @Get('consent-forms')
  @RequirePermission('dietClients', 'view')
  consentForms(@Query('clientId') clientId?: string) {
    return this.engage.consentForms(clientId);
  }

  @Get('loyalty')
  @RequirePermission('dietClients', 'view')
  loyalty() {
    return this.engage.loyaltyCards();
  }

  @Post('loyalty/:clientId') @HttpCode(200)
  @RequirePermission('dietClients', 'update')
  @ApiOperation({ summary: 'Puan / damga ekle ya da düş' })
  adjustLoyalty(@Param('clientId') clientId: string, @Body() dto: AdjustDietLoyaltyDto) {
    return this.engage.adjustLoyalty(clientId, dto);
  }

  @Get('site')
  @RequirePermission('dietClients', 'view')
  site() {
    return this.engage.site();
  }

  @Get('site/domain')
  @RequirePermission('dietClients', 'view')
  @ApiOperation({ summary: 'Kliniğe özel alan adının DNS / sertifika durumu' })
  domainStatus() {
    return this.engage.domainStatus();
  }

  @Put('site')
  @RequirePermission('dietClients', 'update')
  @ApiOperation({ summary: 'Klinik web sitesi, online randevu, satış ve onam metni ayarları' })
  updateSite(@Body() dto: UpdateDietSiteDto) {
    return this.engage.updateSite(dto);
  }

  @Get('posts')
  @RequirePermission('dietClients', 'view')
  posts() {
    return this.engage.posts();
  }

  @Post('posts')
  @RequirePermission('dietClients', 'update')
  createPost(@Body() dto: CreateDietPostDto) {
    return this.engage.createPost(dto);
  }

  @Patch('posts/:id')
  @RequirePermission('dietClients', 'update')
  updatePost(@Param('id') id: string, @Body() dto: UpdateDietPostDto) {
    return this.engage.updatePost(id, dto);
  }

  @Delete('posts/:id')
  @RequirePermission('dietClients', 'update')
  deletePost(@Param('id') id: string) {
    return this.engage.deletePost(id);
  }

  @Get('bookings')
  @RequirePermission('dietSchedule', 'view')
  bookings() {
    return this.engage.bookings();
  }

  @Patch('bookings/:id')
  @RequirePermission('dietSchedule', 'update')
  @ApiOperation({ summary: 'Online randevu talebini onayla / reddet (clientId verilirse görüşme açılır)' })
  updateBooking(@Param('id') id: string, @Body() dto: UpdateDietBookingDto) {
    return this.engage.updateBooking(id, dto);
  }

  @Get('orders')
  @RequirePermission('dietClients', 'view')
  orders() {
    return this.engage.orders();
  }

  @Patch('orders/:id')
  @RequirePermission('dietClients', 'update')
  @ApiOperation({ summary: 'Siparişi ödendi / iptal olarak işaretle (hediye çeki ödenince kod üretilir)' })
  updateOrder(@Param('id') id: string, @Body() dto: UpdateDietOrderDto) {
    return this.engage.updateOrder(id, dto);
  }

  @Get('vouchers')
  @RequirePermission('dietClients', 'view')
  vouchers() {
    return this.engage.vouchers();
  }

  @Post('vouchers')
  @RequirePermission('dietClients', 'update')
  createVoucher(@Body() dto: CreateDietVoucherDto) {
    return this.engage.createVoucher(dto);
  }

  @Post('vouchers/:code/redeem') @HttpCode(200)
  @RequirePermission('dietClients', 'update')
  redeemVoucher(@Param('code') code: string, @Body() dto: RedeemDietVoucherDto) {
    return this.engage.redeemVoucher(code, dto);
  }
}

/** Rate-limits the public site API per client IP. */
@Injectable()
export class DietPublicThrottlerGuard extends ClientThrottlerGuard {}

/** The clinic's public website: no auth, addressed by its slug. */
@ApiTags('diet-public')
@UseGuards(DietPublicThrottlerGuard)
@Throttle({ default: { limit: 120, ttl: 60_000 } })
@Controller('diet/public/site/:slug')
export class DietPublicController {
  constructor(private readonly site: DietPublicService) {}

  @Get()
  @ApiOperation({ summary: 'Klinik sitesi: bilgiler, hizmetler, yayınlanmış yazılar (gövdesiz)' })
  info(@Param('slug') slug: string) {
    return this.site.site(slug);
  }

  @Get('posts/:id')
  post(@Param('slug') slug: string, @Param('id') id: string) {
    return this.site.post(slug, id);
  }

  @Get('slots')
  @ApiOperation({ summary: "?date için boş saatler ('HH:mm', Türkiye saati)" })
  slots(@Param('slug') slug: string, @Query() query: PublicDietSlotsQueryDto) {
    return this.site.slots(slug, query.date);
  }

  @Post('bookings')
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  book(@Param('slug') slug: string, @Body() dto: PublicDietBookingDto, @Req() request: Request) {
    return this.site.book(slug, dto, clientAddress(request as unknown as Record<string, unknown>));
  }

  @Post('orders')
  @Throttle({ default: { limit: 5, ttl: 600_000 } })
  order(@Param('slug') slug: string, @Body() dto: PublicDietOrderDto, @Req() request: Request) {
    const origin = (request as unknown as { headers?: Record<string, string | undefined> }).headers?.['origin'];
    return this.site.order(slug, dto, clientAddress(request as unknown as Record<string, unknown>), origin);
  }

  @Get('payments/:id')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Kartla ödemenin sonucu (dönüş sayfası için)' })
  payment(@Param('slug') slug: string, @Param('id') id: string) {
    return this.site.payment(slug, id);
  }

  @Get('vouchers/:code')
  @Throttle({ default: { limit: 20, ttl: 600_000 } })
  voucher(@Param('slug') slug: string, @Param('code') code: string) {
    return this.site.voucher(slug, code);
  }
}

/** Clinic's own domain → its site (the web app on that domain asks which clinic it is). */
@ApiTags('diet-public')
@UseGuards(DietPublicThrottlerGuard)
@Throttle({ default: { limit: 60, ttl: 60_000 } })
@Controller('diet/public/domains')
export class DietPublicDomainController {
  constructor(private readonly site: DietPublicService) {}

  @Get(':host')
  @ApiOperation({ summary: 'Alan adına bağlı klinik sitesinin adresi (slug)' })
  domain(@Param('host') host: string) {
    return this.site.domain(host);
  }
}

/**
 * The clinic's own iyzico keys for card payments on its website (money goes to the clinic's
 * merchant account). Owner/admin only; keys are stored encrypted and only shown masked.
 */
@ApiTags('diet')
@ApiBearerAuth()
@RequireModule('diet')
@Roles('owner', 'admin')
@UseGuards(FirebaseAppCheckGuard, FirebaseAuthGuard, TenantGuard, EmailVerifiedGuard, ModuleGuard, DietStaffGuard, RoleGuard)
@Controller('diet/payment-settings')
export class DietPaymentSettingsController {
  constructor(private readonly credentials: GymPaymentCredentialsService) {}

  @Get()
  @ApiOperation({ summary: 'iyzico ayarı (anahtarlar yalnızca maskeli)' })
  get() {
    return this.credentials.view();
  }

  @Put()
  @ApiOperation({ summary: 'iyzico API/secret key, test/canlı, açık/kapalı' })
  save(@Body() dto: SaveGymPaymentCredentialsDto) {
    return this.credentials.save(dto);
  }

  @Post('test')
  @HttpCode(200)
  @ApiOperation({ summary: 'Anahtarları ödeme yapmadan iyzico ile doğrula' })
  test(@Body() dto: TestGymPaymentCredentialsDto) {
    return this.credentials.test(dto);
  }

  @Delete()
  @ApiOperation({ summary: 'Anahtarları sil (sitede kartla ödeme kapanır)' })
  remove() {
    return this.credentials.remove();
  }
}
