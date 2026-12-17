import { Body, Controller, Get, Header, HttpCode, Param, Post, Req, type RawBodyRequest } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOkResponse, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import type { Config } from '../../../shared/config.js';
import { databaseNow } from '../../../shared/database-clock.js';
import {
  createStripeCheckout, matchesStripeSession, retrieveStripeCheckout, stripeCharge, stripeEvent, stripeSession, stripeSessionReference, validStripeSignature,
} from '../../../shared/payments/stripe.js';
import { makeStripeCurrencyRates, stripeCurrencyOption, stripeCurrencyOptions } from '../../../shared/payments/stripe-currencies.js';
import { checkoutExpiry, lockBooking, paidAdvance, paymentBlocked } from '../bookings/lifecycle.js';
import { PublicError } from '../auth/errors.js';
import type { AuthService } from '../auth/service.js';
import { ProfileService } from '../profiles/service.js';
import { lockPaymentOrder, recordCapture, updatePaymentStatus } from './capture.js';
import { stripeCheckoutDeadline, stripeCheckoutLifetimeMs } from './checkout-timing.js';
import { parse, paymentAccess, readOrder, schema, uuid } from './orders.js';
import { reconcileStripeTransferEvent } from './stripe-transfer-events.js';

const embeddedChoice = { embedded: z.literal(true).optional() };
const checkoutRequest = z.union([stripeCurrencyOption.extend(embeddedChoice).strict(), z.object(embeddedChoice).strict()]);
const currencyOptions = z.object({ options: z.array(stripeCurrencyOption), rateUpdatedAt: z.iso.datetime().nullable() });
const checkout = z.union([
  z.object({ url: z.url(), expiresAt: z.iso.datetime() }),
  z.object({ clientSecret: z.string(), expiresAt: z.iso.datetime() }),
]);
const acknowledged = z.object({ received: z.literal(true) });
const eventTypes = new Set([
  'checkout.session.completed', 'checkout.session.expired',
  'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed',
]);

function settings(config: Config) {
  const { STRIPE_TEST_SECRET_KEY: key, STRIPE_TEST_WEBHOOK_SECRET: signingSecret } = config;
  if (!key || !signingSecret) throw new PublicError(503, 'STRIPE_UNAVAILABLE', 'Stripe test checkout is unavailable.');
  return { key, signingSecret };
}

function checkoutUnavailable(): never {
  throw new PublicError(409, 'CHECKOUT_NOT_ELIGIBLE', 'This order is unavailable for Stripe checkout.');
}

function currencyQuoteChanged(): never {
  throw new PublicError(409, 'STRIPE_CURRENCY_QUOTE_CHANGED', 'Refresh the checkout currencies and confirm the updated amount.');
}

export function makeStripeController(auth: AuthService) {
  const db = auth.deps.db;
  const access = paymentAccess(auth);
  const profiles = new ProfileService(auth);
  const loadRates = makeStripeCurrencyRates();
  const foreignEnabled = auth.config.STRIPE_TEST_FOREIGN_CURRENCIES === 'true';

  async function currencyOrder(req: Request, id: string) {
    const actor = await access.identity(req);
    profiles.verified(actor);
    if (!actor.user.roles.includes('customer')) throw new PublicError(403, 'ROLE_FORBIDDEN', 'A customer membership is required.');
    settings(auth.config);
    const order = await db.paymentOrder.findFirst({
      where: { id, booking: { customerId: actor.user.id } },
      include: {
        booking: { select: { id: true, agreedAt: true, startsAt: true } },
        stripeAttempt: true, payhereAttempt: { select: { id: true } },
      },
    });
    if (!order) throw new PublicError(404, 'PAYMENT_ORDER_NOT_FOUND', 'This payment order is unavailable.');
    return order;
  }

  @ApiTags('Stripe test checkout')
  @Controller()
  class StripeController {
    @Get('payment-orders/:id/stripe-currency-options')
    @Header('Cache-Control', 'private, no-store')
    @ApiBearerAuth()
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(currencyOptions) })
    async getCurrencyOptions(@Req() req: Request, @Param('id') id: string) {
      const order = await currencyOrder(req, parse(uuid, id));
      if (order.payhereAttempt || !['open', 'pending'].includes(order.status)) checkoutUnavailable();
      const now = await databaseNow(db);
      const deadline = await checkoutExpiry(db, order.booking, order.purpose, now, stripeCheckoutLifetimeMs);
      if (!deadline) checkoutUnavailable();
      if (order.stripeAttempt) {
        if (order.stripeAttempt.expiresAt <= now) checkoutUnavailable();
        return {
          options: [stripeCharge({ amountMinor: order.amountMinor, ...order.stripeAttempt })],
          rateUpdatedAt: order.stripeAttempt.currencyRateUpdatedAt?.toISOString() ?? null,
        };
      }
      if (!stripeCheckoutDeadline(deadline, now)) checkoutUnavailable();
      return stripeCurrencyOptions(order.amountMinor, foreignEnabled ? await loadRates() : null);
    }

    @Post('payment-orders/:id/sessions/stripe')
    @HttpCode(200)
    @Header('Cache-Control', 'private, no-store')
    @ApiBearerAuth()
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiBody({ schema: schema(checkoutRequest) })
    @ApiOkResponse({ schema: schema(checkout) })
    async createSession(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
      const orderId = parse(uuid, id);
      const input = parse(checkoutRequest, body);
      const selection = 'currency' in input ? input : null;
      const embedded = input.embedded === true;
      const config = settings(auth.config);
      let rates: Awaited<ReturnType<typeof loadRates>> = null;
      if (selection && selection.currency !== 'LKR') {
        const order = await currencyOrder(req, orderId);
        if (!order.stripeAttempt && foreignEnabled && !order.payhereAttempt && order.status === 'open') rates = await loadRates();
      }
      const { attempt, amountMinor, bookingId } = await access.write(req, async (tx, actor, webOrigin) => {
        const { booking } = await readOrder(tx, orderId, actor.user.id);
        if (booking.customerId !== actor.user.id) {
          throw new PublicError(403, 'PAYMENT_CUSTOMER_REQUIRED', 'Only the booking customer can start checkout.');
        }
        await lockBooking(tx, booking.id);
        await lockPaymentOrder(tx, orderId);
        const order = await tx.paymentOrder.findUniqueOrThrow({
          where: { id: orderId }, include: {
            booking: { select: { id: true, agreedAt: true, startsAt: true } },
            stripeAttempt: true, payhereAttempt: { select: { id: true } },
          },
        });
        if (order.payhereAttempt) throw new PublicError(409, 'CHECKOUT_GATEWAY_SELECTED', 'This order already has a PayHere checkout.');
        const now = await databaseNow(tx);
        const deadline = await checkoutExpiry(tx, order.booking, order.purpose, now, stripeCheckoutLifetimeMs);
        if (!deadline || !['open', 'pending'].includes(order.status)) checkoutUnavailable();
        if (order.stripeAttempt) {
          if (order.stripeAttempt.embedded !== embedded) {
            throw new PublicError(409, 'STRIPE_CHECKOUT_MODE_LOCKED', 'This order already has a Stripe checkout in a different mode.');
          }
          if (order.stripeAttempt.expiresAt <= now) checkoutUnavailable();
          const charge = stripeCharge({ amountMinor: order.amountMinor, ...order.stripeAttempt });
          if (selection && (selection.currency !== charge.currency || selection.amountMinor !== charge.amountMinor)) currencyQuoteChanged();
          return { attempt: order.stripeAttempt, amountMinor: order.amountMinor, bookingId: booking.id };
        }

        const expiresAt = stripeCheckoutDeadline(deadline, now);
        if (!expiresAt) checkoutUnavailable();
        const quote = stripeCurrencyOptions(order.amountMinor, rates);
        const charge = quote.options.find(option => option.currency === (selection?.currency ?? 'LKR'));
        if (!charge || (selection && charge.amountMinor !== selection.amountMinor)) currencyQuoteChanged();
        const redirect = new URL(webOrigin);
        redirect.searchParams.set('paymentOrder', orderId);
        const attempt = await tx.stripeAttempt.create({
          data: {
            orderId, embedded, createdAt: now, expiresAt, returnUrl: redirect.href,
            ...(charge.currency !== 'LKR' && rates ? {
              chargeCurrency: charge.currency, chargeAmountMinor: charge.amountMinor, currencyRateUpdatedAt: rates.updatedAt,
            } : {}),
          },
        });
        await tx.paymentOrder.update({ where: { id: orderId }, data: { status: 'pending' } });
        return { attempt, amountMinor: order.amountMinor, bookingId: booking.id };
      });
      if (attempt.checkoutUrl) return { url: attempt.checkoutUrl, expiresAt: attempt.expiresAt.toISOString() };

      // Retry the exact request with the same Stripe idempotency key after an ambiguous network response.
      let session;
      try {
        const expected = { ...attempt, amountMinor };
        session = attempt.embedded && attempt.sessionId
          ? await retrieveStripeCheckout(config.key, attempt.sessionId, expected)
          : await createStripeCheckout(config.key, expected);
      }
      catch { throw new PublicError(503, 'STRIPE_CHECKOUT_UNAVAILABLE', 'Stripe checkout could not be opened. Retry this order.'); }

      const checkoutSession = await db.$transaction(async tx => {
        await lockBooking(tx, bookingId);
        await lockPaymentOrder(tx, orderId);
        const current = await tx.stripeAttempt.findUniqueOrThrow({
          where: { id: attempt.id }, include: { order: { include: { booking: { select: { id: true, agreedAt: true, startsAt: true } } } } },
        });
        if (current.sessionId && current.sessionId !== session.id) {
          throw new PublicError(409, 'STRIPE_SESSION_MISMATCH', 'This checkout needs reconciliation.');
        }
        const now = await databaseNow(tx);
        const available = current.order.status === 'pending' && session.status === 'open' &&
          current.expiresAt > now && await checkoutExpiry(tx, current.order.booking, current.order.purpose, now, stripeCheckoutLifetimeMs);
        const url = available ? session.url : null;
        if (current.sessionId !== session.id || current.checkoutUrl !== url) {
          await tx.stripeAttempt.update({
            where: { id: attempt.id }, data: { sessionId: session.id, checkoutUrl: url },
          });
        }
        if (!available) return null;
        const expiresAt = current.expiresAt.toISOString();
        if (current.embedded && session.client_secret) return { clientSecret: session.client_secret, expiresAt };
        return url ? { url, expiresAt } : null;
      });
      if (!checkoutSession) checkoutUnavailable();
      return checkoutSession;
    }

    @Post('payments/webhooks/stripe')
    @HttpCode(200)
    @ApiConsumes('application/json')
    @ApiOkResponse({ schema: schema(acknowledged) })
    async notify(@Req() req: RawBodyRequest<Request>, @Body() body: unknown) {
      if (!req.is('application/json')) throw new PublicError(415, 'UNSUPPORTED_PAYMENT_EVENT', 'Use JSON for Stripe events.');
      const config = settings(auth.config);
      if (!req.rawBody || !validStripeSignature(req.rawBody, req.get('Stripe-Signature') ?? '', config.signingSecret, Math.floor(Date.now() / 1000))) {
        throw new PublicError(401, 'INVALID_PAYMENT_SIGNATURE', 'The payment notification could not be verified.');
      }
      const event = parse(stripeEvent, body);
      if (event.type === 'transfer.created' || event.type === 'transfer.reversed') {
        await reconcileStripeTransferEvent(db, config.key, body);
        return { received: true };
      }
      if (!eventTypes.has(event.type)) return { received: true };
      const reference = stripeSessionReference.safeParse(event.data.object);
      if (!reference.success) return { received: true };
      return db.$transaction(async tx => {
        // A Stripe account can also emit Checkout events for other integrations.
        const attempt = await tx.stripeAttempt.findUnique({ where: { id: reference.data.client_reference_id }, include: { order: { select: { bookingId: true } } } });
        if (!attempt) return { received: true };
        const session = parse(stripeSession, event.data.object);
        const captured = (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') &&
          session.status === 'complete' && session.payment_status === 'paid';
        await lockBooking(tx, attempt.order.bookingId);
        await lockPaymentOrder(tx, attempt.orderId);
        const current = await tx.stripeAttempt.findUniqueOrThrow({ where: { id: attempt.id }, include: { order: true } });
        const { order } = current;
        if ((current.sessionId && current.sessionId !== session.id) ||
          order.currency !== 'LKR' || !matchesStripeSession(session, { amountMinor: order.amountMinor, ...current })) {
          throw new PublicError(409, 'STRIPE_SESSION_MISMATCH', 'The provider session differs from this payment order.');
        }
        const seen = await tx.stripeEvent.createMany({
          data: { id: event.id, attemptId: attempt.id, eventType: event.type, createdAt: new Date(event.created * 1000) },
          skipDuplicates: true,
        });
        if (!seen.count) return { received: true };

        let status = order.status;
        let journalId = current.journalId;
        if (captured && !journalId) {
          const captureNeedsReview = await paymentBlocked(tx, order.bookingId) ||
            (order.purpose === 'balance' && !await paidAdvance(tx, order.bookingId));
          status = event.created * 1000 >= current.expiresAt.getTime() || order.status !== 'pending' || captureNeedsReview ? 'review' : 'paid';
          journalId = await recordCapture(tx, order, 'stripe', session.id, status, new Date(event.created * 1000),
            auth.config.BOOKING_DOCUMENT_ISSUER, current);
          await tx.stripeEvent.update({ where: { id: event.id }, data: { captureJournalId: journalId } });
        } else if (!journalId && status === 'pending' && event.type === 'checkout.session.expired' && session.status === 'expired') {
          status = 'cancelled';
        } else if (!journalId && status === 'pending' && event.type === 'checkout.session.async_payment_failed') {
          status = 'failed';
        }
        await tx.stripeAttempt.update({ where: { id: attempt.id }, data: { sessionId: session.id, journalId } });
        await updatePaymentStatus(tx, order, status);
        return { received: true };
      });
    }
  }
  return StripeController;
}
