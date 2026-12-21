import 'reflect-metadata';
import { Catch, Controller, ExceptionFilter, Get, HttpException, Module, Query, ServiceUnavailableException, ValidationPipe } from '@nestjs/common';
import type { ArgumentsHost, INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiQuery, ApiResponse, DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import type { Application, Request, Response, NextFunction } from 'express';
import type { Config } from '../../shared/config.js';
import { closeResources, readiness, resources, type Resources } from '../../shared/resources.js';
import { log } from '../../shared/log.js';
import { AuthService } from './auth/service.js';
import { makeAnalyticsController } from './operations/analytics.js';
import { makeMaintenanceGuard } from './operations/maintenance.js';
import { makeCampaignControllers } from './operations/campaigns.js';
import { makeCommunicationsController } from './operations/communications.js';
import { makeSystemControllers } from './operations/system.js';
import { makeSmsCampaignController } from './operations/sms-campaigns.js';
import { makeSmsContactsController } from './operations/sms-contacts.js';
import { makeNotificationsController } from './operations/notifications.js';
import { makeSmsRemindersController } from './operations/sms-reminders.js';
import { makeRemindersController } from './operations/reminders.js';
import { makeArbitrationController } from './bookings/arbitration.js';
import { makeSupportController } from './support/cases.js';
import { makeVerificationController } from './verification/cases.js';
import { makeRecommendationController } from './ai/recommendations.js';
import { makeListingEmbeddingsController } from './ai/listing-embeddings.js';
import { makeEquipmentSourcesController } from './ai/equipment-sources.js';
import { makeGenerationsController } from './ai/generations.js';
import { makePromptController } from './ai/prompts.js';
import { makeAiOperationsController } from './ai/operations.js';
import { makeAuthController } from './auth/controller.js';
import { makeProfileControllers } from './profiles/controller.js';
import { makeMediaControllers } from './media/controller.js';
import { DiscoveryIntentController } from './catalog/discovery-intent.js';
import { makeGigControllers } from './catalog/gigs.js';
import { makeRentalControllers } from './catalog/rentals.js';
import { makeInventoryController } from './catalog/inventory.js';
import { makeRentalGalleryControllers } from './catalog/rental-gallery.js';
import { makePublicFeedController } from './catalog/public-feed.js';
import { makeEventBriefController } from './events/briefs.js';
import { makeSavedItemsController } from './catalog/saved-items.js';
import { makeDraftsController } from './events/drafts.js';
import { makeInquiriesController } from './events/inquiries.js';
import { makeAvailabilityControllers } from './availability/calendars.js';
import { makeDamageClaimsController } from './bookings/damage-claims.js';
import { makeInspectionsController } from './bookings/inspections.js';
import { makeReviewsController } from './bookings/reviews.js';
import { makeRefundsController } from './bookings/refunds.js';
import { makeDocumentsController } from './bookings/documents.js';
import { makeCompletionController } from './bookings/completion.js';
import { makeBookingRequestsController } from './bookings/requests.js';
import { makeQuotationsController } from './bookings/quotations.js';
import { attachBookingChat } from './bookings/chat-socket.js';
import { makeBookingChat, makeBookingMessagesController } from './bookings/messages.js';
import { makePayoutsController } from './payments/payouts.js';
import { makePaymentReconciliationController } from './payments/reconciliation.js';
import { makePaymentCapabilitiesController } from './payments/capabilities.js';
import { makePaymentOrdersController } from './payments/orders.js';
import { makePayHereRefundExecutionController } from './payments/payhere-refunds.js';
import { makeManualPayHereRefundController } from './payments/manual-payhere-refunds.js';
import { makeManualArbitrationFeesController } from './payments/manual-arbitration-fees.js';
import { makePayHereController } from './payments/payhere.js';
import { makeStripeRefundExecutionController } from './payments/stripe-refunds.js';
import { makeRefundAuditController } from './payments/refund-audit.js';
import { makeStripePayoutTransfersController } from './payments/stripe-payouts.js';
import { makeStripeDestinationsController } from './payments/stripe-destinations.js';
import { makeStripeCapabilitiesController } from './payments/stripe-capabilities.js';
import { makeStripeArbitrationFeesController } from './payments/stripe-arbitration-fees.js';
import { makeStripeController } from './payments/stripe.js';
import { MediaStore } from '../../shared/media-store.js';
import { PublicError } from './auth/errors.js';

class LiveResponse {
  @ApiProperty({ type: String, enum: ['alive'] }) status!: string;
  @ApiProperty({ type: String, example: 'stagelink-api' }) service!: string;
  @ApiProperty({ type: String, example: '0.1.0' }) version!: string;
}
class Dependencies {
  @ApiProperty({ type: String, enum: ['up', 'down'] }) postgres!: string;
  @ApiProperty({ type: String, enum: ['up', 'down'] }) redis!: string;
  @ApiPropertyOptional({ type: String, enum: ['up', 'down'] }) storage?: string;
}
class ReadyResponse {
  @ApiProperty({ type: String, enum: ['ready', 'unavailable'] }) status!: string;
  @ApiProperty({ type: Dependencies }) dependencies!: Dependencies;
  @ApiProperty({ type: String, nullable: true }) schemaVersion!: string | null;
  @ApiProperty({ type: String, pattern: '^[a-f0-9]{64}$' }) buildFingerprint!: string;
}
class ErrorResponse {
  @ApiProperty({ type: Number }) statusCode!: number;
  @ApiProperty({ type: String }) code!: string;
  @ApiProperty({ type: String }) message!: string;
  @ApiProperty({ type: String }) requestId!: string;
}

@Catch()
class Errors implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const status = error instanceof HttpException ? error.getStatus() : 500;
    const code = error instanceof PublicError ? error.code : status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : status === 429 ? 'RATE_LIMITED' : status === 404 ? 'NOT_FOUND' : status === 400 ? 'BAD_REQUEST' :
      status === 503 ? 'DEPENDENCIES_UNAVAILABLE' : 'INTERNAL_ERROR';
    const message = error instanceof PublicError ? error.publicMessage : status === 401 ? 'Sign in again to continue.' : status === 403 ? 'Access denied.' : status === 429 ? 'Too many attempts.' : status === 404 ? 'Resource not found' : status === 400 ? 'Invalid request' :
      status === 503 ? 'Required services are unavailable' : 'An unexpected error occurred';
    res.status(status).json({ statusCode: status, code, message, requestId: res.locals.requestId });
  }
}

export async function createApp(config: Config, dependencies: Resources = resources(config)) {
  const mediaStore = new MediaStore(config);
  @Controller('health')
  class HealthController {
    @Get('live')
    @ApiOkResponse({ type: LiveResponse })
    live() { return { status: 'alive', service: 'stagelink-api', version: '0.1.0' }; }

    @Get('ready')
    @ApiQuery({ name: 'verifyStorage', required: false, enum: ['true'] })
    @ApiOkResponse({ type: ReadyResponse })
    @ApiResponse({ status: 503, type: ErrorResponse })
    async ready(@Query('verifyStorage') verifyStorage?: string) {
      const health = await readiness(dependencies, verifyStorage === 'true' ? mediaStore : undefined);
      if (health.status !== 'ready') throw new ServiceUnavailableException();
      return health;
    }
  }
  const auth = new AuthService(config, dependencies);
  let realtime: ReturnType<typeof attachBookingChat> | undefined;
  const chat = makeBookingChat(auth, change => realtime?.notify(change));
  @Module({ controllers: [HealthController, makeAuthController(auth), makeAiOperationsController(auth), makePromptController(auth), makeGenerationsController(auth), makeEquipmentSourcesController(auth), makeListingEmbeddingsController(auth), makeRecommendationController(auth), makeVerificationController(auth), makeSupportController(auth, change => realtime?.notifySupport(change)), makeArbitrationController(auth), makeRemindersController(auth), makeCommunicationsController(auth), makeSmsRemindersController(auth), makeNotificationsController(auth), makeSmsContactsController(auth), makeSmsCampaignController(auth), ...makeSystemControllers(auth), ...makeCampaignControllers(auth), makeAnalyticsController(auth), ...makeProfileControllers(auth), ...makeMediaControllers(auth, mediaStore), ...makeGigControllers(auth), DiscoveryIntentController, ...makeRentalControllers(auth), makeInventoryController(auth), ...makeRentalGalleryControllers(auth), makePublicFeedController(dependencies.db), makeEventBriefController(auth), makeSavedItemsController(auth), makeDraftsController(auth), makeInquiriesController(auth), ...makeAvailabilityControllers(auth), makeBookingRequestsController(auth), makeQuotationsController(auth), makeBookingMessagesController(auth, chat), makeCompletionController(auth), makeRefundsController(auth), makeDocumentsController(auth, mediaStore), makeReviewsController(auth, mediaStore), makeInspectionsController(auth), makeDamageClaimsController(auth), makePaymentOrdersController(auth), makePaymentCapabilitiesController(auth), makePaymentReconciliationController(auth, mediaStore), makePayoutsController(auth), makePayHereController(auth), makePayHereRefundExecutionController(auth), makeManualPayHereRefundController(auth, mediaStore), makeStripeController(auth), makeStripeCapabilitiesController(auth), makeStripeDestinationsController(auth), makeStripePayoutTransfersController(auth), makeStripeRefundExecutionController(auth), makeRefundAuditController(auth, mediaStore), makeStripeArbitrationFeesController(auth), makeManualArbitrationFeesController(auth)] })
  class AppModule {
    beforeApplicationShutdown() { realtime?.close(); }
    async onApplicationShutdown() { mediaStore.close(); await closeResources(dependencies); }
  }
  const app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
  const http: Application = app.getHttpAdapter().getInstance();
  http.set('trust proxy', config.TRUSTED_PROXY_IPS.length ? config.TRUSTED_PROXY_IPS : false);
  http.disable('x-powered-by');
  app.setGlobalPrefix('api/v1');
  app.enableCors({
    origin: config.WEB_ADDITIONAL_ORIGIN ? [config.WEB_ORIGIN, config.WEB_ADDITIONAL_ORIGIN] : config.WEB_ORIGIN,
    credentials: true, exposedHeaders: ['Content-Disposition', 'X-Request-ID'],
  });
  app.use((req: Request, res: Response, next: NextFunction) => {
    // Server-owned ID; never echo arbitrary untrusted header data into logs.
    res.locals.requestId = randomUUID();
    res.setHeader('X-Request-ID', res.locals.requestId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    const started = performance.now();
    res.on('finish', () => log('http.request', {
      requestId: res.locals.requestId, method: req.method, status: res.statusCode,
      durationMs: Math.round(performance.now() - started),
    }));
    next();
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.useGlobalFilters(new Errors());
  app.useGlobalGuards(makeMaintenanceGuard(dependencies.db));
  const document = openApi(app);
  // Interactive documentation is local/development-only; committed JSON is the contract.
  if (config.NODE_ENV !== 'production') SwaggerModule.setup('api/docs', app, document);
  realtime = attachBookingChat(app.getHttpServer(), auth, chat);
  app.enableShutdownHooks();
  return { app, document };
}
export function openApi(app: INestApplication) {
  return SwaggerModule.createDocument(app, new DocumentBuilder()
    .setTitle('StageLink API').setDescription('Accounts, profiles, media, onboarding, artist gigs, equipment listings and infrastructure. Other business endpoints follow per phase.')
    .addBearerAuth().addCookieAuth('stagelink_refresh')
    .setVersion('0.1.0').build());
}
