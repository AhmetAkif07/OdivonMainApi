import { INestApplication, RequestMethod } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AiBackend } from './shared/ai-data/ai-backend';
import { setAiBackend } from './shared/ai-data/ai-store';
import { LiveHubNamespace, setLiveHub } from './shared/live/live-hub';
import { MediaBucket, setMediaBucket } from './shared/media/media-store';
import { runOpsRetention } from './shared/ops-db/retention';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { loadConfiguration } from './config/configuration';
import { allowedCorsOrigins, CorsDecision, corsFor } from './config/cors';
import { GymClassBookingService } from './modules/gym/ops/class-booking.service';
import { GymRemindersService } from './modules/gym/reminders/reminders.service';
import { BeautyAppointmentNotifierService } from './modules/beauty/sms/beauty-appointment-notifier.service';
import { HairJobsService } from './modules/hair/jobs/hair-jobs.service';
import { SaasBillingService } from './modules/payments/saas-billing.service';
import { PlatformDemosService } from './modules/platform/demos/demos.service';
import { CrmCampaignsService } from './modules/platform/crm/crm-campaigns.service';
import { SalesReportService } from './modules/platform/sales/sales-report.service';
import { SalesSequencesService } from './modules/platform/sales/sales-sequences.service';
import { ErrorLogService } from './shared/errors/error-log.service';
import { VetRemindersService } from './modules/vet/portal/vet-reminders.service';
import { setBackgroundRunner } from './shared/http/background';
import { installFastRouteRegistration } from './shared/http/fast-route-registration';
import { OpsDatabase, setOpsDatabase } from './shared/ops-db/ops-db';

/** Used by worker/index.mjs for the panel's Trafik Analizi (Workers Analytics Engine). */
export { recordCronRun, recordTraffic, recordTrafficFailure } from './shared/http/traffic-metrics';
export { newFirestoreUsage, withFirestoreUsage } from './shared/firestore/firestore-usage';

let application: INestApplication | null = null;


export async function bootstrap(
  options: {
    swaggerUi?: boolean;
    startupLogs?: boolean;
    waitUntil?: (promise: Promise<unknown>) => void;
    /** D1 binding OPS_DB in the Worker, local SQLite in Node (see shared/ops-db). */
    opsDb?: OpsDatabase | null;
    /** R2 bucket for uploaded files (Worker binding MEDIA); without it files stay in Firestore. */
    media?: MediaBucket | null;
    /** TenantLiveHub Durable Object namespace (Worker binding LIVE_HUB): live signals and agent presence. */
    liveHub?: LiveHubNamespace | null;
    /** OdivonAI / sales data in MongoDB Atlas (Faz 3.2); without it those collections stay in Firestore. */
    aiData?: AiBackend | null;
  } = {},
): Promise<void> {
  const config = loadConfiguration();
  setOpsDatabase(options.opsDb);
  setMediaBucket(options.media);
  setLiveHub(options.liveHub);
  setAiBackend(options.aiData);
  setBackgroundRunner(options.waitUntil ?? null);
  installFastRouteRegistration();
  // The Worker boots inside the isolate startup CPU budget: there, Nest's ~1000 "dependencies
  // initialized" / "Mapped route" lines are dropped instead of being serialized one by one.
  const startupLogs = options.startupLogs !== false;
  const app = await NestFactory.create(
    AppModule,
    startupLogs
      ? { bufferLogs: true, abortOnError: false, rawBody: true }
      : { logger: ['fatal', 'error', 'warn'], abortOnError: false, rawBody: true },
  );
  application = app;
  if (startupLogs) app.useLogger(app.get(Logger));
  app.use(helmet());
  const allowedOrigins = allowedCorsOrigins(config.corsOrigin);
  app.enableCors(
    (
      req: { url?: string; originalUrl?: string; headers?: Record<string, string | string[] | undefined> },
      callback: (err: Error | null, options?: CorsDecision) => void,
    ) => {
      const origin = req.headers?.['origin'];
      callback(null, corsFor(req.originalUrl ?? req.url, typeof origin === 'string' ? origin : undefined, allowedOrigins));
    },
  );
  app.setGlobalPrefix('api/v1', {
    exclude: [
      { path: 'health', method: RequestMethod.GET },
      { path: 'health/ready', method: RequestMethod.GET },
    ],
  });
  // ValidationPipe is registered once as APP_PIPE in AppModule; adding useGlobalPipes here ran
  // class-transformer + class-validator twice on every HTTP request.

  const enableSwagger = options.swaggerUi ?? process.env.NODE_ENV !== 'production';
  if (enableSwagger) {
    const { DocumentBuilder, SwaggerModule } = await import('@nestjs/swagger');
    const swagger = new DocumentBuilder()
      .setTitle('Odivon Main API')
      .setDescription('Modular monolith API for Odivon (vet / farm / gym / spa / hair / beauty / parking)')
      .setVersion('0.1.0')
      .addBearerAuth()
      .build();
    SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, swagger));
  }

  await app.listen(config.port);
  if (!startupLogs) app.useLogger(app.get(Logger));
}

/**
 * Daily jobs run by the Worker cron trigger (wrangler.jsonc). Each job is idempotent, so an extra
 * or repeated trigger cannot send the same reminder twice.
 */
export async function runScheduledJobs(): Promise<void> {
  if (!application) {
    throw new Error('Application is not bootstrapped');
  }
  const reminders = application.get(GymRemindersService);
  const classBookings = application.get(GymClassBookingService);
  // Unmarked bookings of past class sessions become no-shows, then the day's reminders go out.
  await reminders.forEachGymTenant('class-sessions', () => classBookings.closePastSessions());
  await reminders.runAllTenants();
  // Owners: "your Odivon subscription ends in 7/3/1 days" and the start of the grace period.
  const billing = application.get(SaasBillingService);
  const created = await reminders.forEachGymTenant('saas-reminders', () => billing.runReminders());
  billing.logRun(created.reduce((sum, n) => sum + n, 0), created.length);

  // Platform: Demos expiry and auto-suspension (after 7 days)
  const demos = application.get(PlatformDemosService);
  await demos.runExpiryJob();

  // Platform: Purge error logs older than 30 days
  const errorLogs = application.get(ErrorLogService);
  await errorLogs.purgeOlderThan(30);

  // D1 retention: expired notifications / pager calls / booking codes, year-old turnstile events.
  try {
    const removed = await runOpsRetention();
    if (removed) console.log('D1 retention', JSON.stringify(removed));
  } catch (error) {
    console.error('D1 retention job failed', error);
  }

  // Hair: packages past their end date become expired. Daily is enough: package lists and checkout
  // already treat a past endDate as expired, this only brings the stored status in line.
  try {
    await application.get(HairJobsService).runPackageExpiry();
  } catch (error) {
    console.error('Hair package expiry job failed', error);
  }
}

/**
 * Hourly jobs (wrangler.jsonc hourly cron): hair and beauty SMS reminders `reminderHoursBefore` ahead (package
 * expiry runs in the daily jobs). Idempotent; also reachable as POST /api/v1/hair/jobs/reminders.
 */
export async function runHairJobs(): Promise<void> {
  if (!application) {
    throw new Error('Application is not bootstrapped');
  }
  await application.get(HairJobsService).runReminders();
  // Beauty: appointment reminders from the salon's SMS templates (/sms-settings, `timingHours`).
  try {
    await application.get(BeautyAppointmentNotifierService).runAllTenants();
  } catch (error) {
    console.error('Beauty reminder job failed', error);
  }
  // Vet: appointment and vaccine reminders to pet owners' phones.
  try {
    await application.get(VetRemindersService).runAllTenants();
  } catch (error) {
    console.error('Vet reminder job failed', error);
  }
  // CRM: start due scheduled campaigns and continue ones the panel left unfinished.
  try {
    await application.get(CrmCampaignsService).runJobs();
  } catch (error) {
    console.error('CRM campaign job failed', error);
  }
  // Satış: otomatik takip dizilerinin zamanı gelen adımları.
  try {
    await application.get(SalesSequencesService).runDue();
  } catch (error) {
    console.error('Sales sequence job failed', error);
  }
  // Satış: pazartesi sabahı geçen haftanın raporu (SALES_REPORT_EMAIL varsa e-postayla).
  try {
    await application.get(SalesReportService).runWeekly();
  } catch (error) {
    console.error('Sales weekly report job failed', error);
  }
}
