import { isWebOrigin } from '../../../shared/config.js';
import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiParam, ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import { z } from 'zod';
import type { StripeRefundExecution } from '../../../generated/prisma/client.js';
import { databaseNow } from '../../../shared/database-clock.js';
import { observeStripe } from '../../../shared/payments/reconciliation.js';
import { stripeCharge } from '../../../shared/payments/stripe.js';
import { stripeRefundShare } from '../../../shared/payments/stripe-currencies.js';
import { processStripeRefund } from '../../../shared/payments/stripe-refunds.js';
import { readStripeCapturedCharge } from '../../../shared/payments/stripe-transfers.js';
import { PublicError } from '../auth/errors.js';
import type { AuthService } from '../auth/service.js';
import { lockBooking, paymentBlocked } from '../bookings/lifecycle.js';
import { ProfileService } from '../profiles/service.js';
import { lockPaymentOrder } from './capture.js';
import { parse, schema, uuid } from './orders.js';
import { findReservedFunds, refundTarget, requireRecentIndependentAdmin, settledStripeRefundTotals, settleRefund, type RefundKey, type RefundTarget } from './refund-reservations.js';

const empty = z.object({}).strict();
const execution = z.object({
  id: uuid, orderId: uuid, amountMinor: z.number().int().positive(),
  state: z.enum(['processing', 'pending', 'uncertain', 'failed', 'succeeded']),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
});
const view = execution.extend({ requestId: uuid });
const depositView = execution.extend({ claimId: uuid });
const arbitrationView = execution.extend({ arbitrationId: uuid });
function present(row: StripeRefundExecution, now: Date) {
  const { id, orderId, requestId, damageClaimId, arbitrationId, status, amountMinor, createdAt, updatedAt } = row;
  const target = arbitrationId ? { arbitrationId } : damageClaimId ? { claimId: damageClaimId } : { requestId };
  return { id, orderId, ...target, amountMinor,
    state: row.leaseUntil && row.leaseUntil > now ? 'processing' : status,
    createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString() };
}

function notEligible() {
  return new PublicError(409, 'STRIPE_REFUND_NOT_ELIGIBLE', 'The approved Stripe refund reservation needs review.');
}

function hasValidCapture(target: RefundTarget) {
  const stripe = target.order?.stripeAttempt;
  return target.approved && !target.order?.payhereAttempt && Boolean(stripe?.sessionId && stripe.journal?.postedAt &&
    stripe.journal.source === 'stripe.test.capture' && stripe.journal.reference === stripe.sessionId);
}

function matchesRefundBalance(
  charge: Awaited<ReturnType<typeof readStripeCapturedCharge>>, settledMinor: number, requestedMinor: number,
) {
  return charge !== null && !charge.disputed && charge.amount_refunded === settledMinor &&
    requestedMinor <= charge.amount_captured - settledMinor;
}

export function makeStripeRefundExecutionController(auth: AuthService) {
  const db = auth.deps.db;
  const profiles = new ProfileService(auth);
  const config = auth.config;

  async function admin(req: Request) {
    const actor = await auth.authenticate(req.get('Authorization'));
    if (actor.session.activeRole !== 'admin') throw new PublicError(403, 'ROLE_FORBIDDEN', 'Administrator access is required.');
    profiles.verified(actor);
    return actor;
  }

  async function runRefund(req: Request, body: unknown, locate: () => RefundKey) {
    if (!isWebOrigin(config, req.get('Origin')) || req.get('Sec-Fetch-Site') === 'cross-site' || !req.is('application/json')) {
      throw new PublicError(403, 'ORIGIN_REJECTED', 'Open StageLink in its own browser tab and try again.');
    }
    const actor = await admin(req);
    profiles.checkCsrf(actor, req.get('X-CSRF-Token'));
    parse(empty, body);
    const key = config.STRIPE_TEST_SECRET_KEY;
    if (config.STRIPE_TEST_REFUND_EXECUTION !== 'true' || !key) {
      throw new PublicError(503, 'STRIPE_REFUNDS_DISABLED', 'Stripe test refund execution is unavailable.');
    }
    const targetKey = locate();
    const source = await refundTarget(db, targetKey);
    requireRecentIndependentAdmin(actor, source.booking);
    const order = source.order;
    if (!order || !hasValidCapture(source)) throw notEligible();
    const orderId = order.id;
    if (source.stripeExecution && ['succeeded', 'failed'].includes(source.stripeExecution.status)) {
      return present(source.stripeExecution, await databaseNow(db));
    }

    await auth.limits.check('stripe-refund-admin', actor.user.id, 12, 60);
    await auth.limits.check('stripe-refund-shared', 'shared', 30, 60);

    const attempt = { ...order.stripeAttempt!, amountMinor: order.amountMinor };
    let intentId = source.stripeExecution?.paymentIntentId;
    let initialCharge: Awaited<ReturnType<typeof readStripeCapturedCharge>> = null;
    if (!intentId) {
      if (order.status !== 'paid' || !source.reservationId) throw notEligible();
      const probe = await observeStripe(key, attempt);
      if (probe.status !== 'captured' || !probe.paymentIntentId) throw notEligible();
      intentId = probe.paymentIntentId;
      initialCharge = await readStripeCapturedCharge(key, attempt, intentId);
      if (!initialCharge || initialCharge.disputed) throw notEligible();
    }
    const paymentIntentId = intentId;

    const claim = await db.$transaction(async tx => {
      const currentAdmin = await profiles.actor(tx, actor, undefined, true);
      profiles.verified(currentAdmin);
      await lockBooking(tx, source.booking.id);
      await lockPaymentOrder(tx, orderId);
      const current = await refundTarget(tx, targetKey);
      requireRecentIndependentAdmin(currentAdmin, current.booking);
      if (!current.reservationId || current.order?.id !== orderId || !hasValidCapture(current) ||
        current.reservationId !== source.reservationId || current.amountMinor !== source.amountMinor || current.reserveAmountMinor !== source.reserveAmountMinor ||
        current.order.amountMinor !== attempt.amountMinor || current.order.stripeAttempt?.chargeCurrency !== attempt.chargeCurrency ||
        current.order.stripeAttempt?.chargeAmountMinor !== attempt.chargeAmountMinor ||
        current.order.stripeAttempt?.sessionId !== attempt.sessionId || current.order.stripeAttempt.journalId !== attempt.journalId) {
        throw notEligible();
      }
      const prior = current.stripeExecution;
      if (prior) {
        const now = await databaseNow(tx);
        if (['succeeded', 'failed'].includes(prior.status) || (prior.leaseUntil && prior.leaseUntil > now)) {
          return { response: present(prior, now) };
        }
      }
      const reserved = await findReservedFunds(tx, current.reservationId, current.reserve, current.amountMinor, current.reserveAmountMinor);
      if (!reserved || (prior && (prior.amountMinor !== current.amountMinor || prior.paymentIntentId !== paymentIntentId))) throw notEligible();
      const canSend = !prior?.providerRefundId && current.order.status === 'paid' &&
        (current.requestId !== null || !await paymentBlocked(tx, current.booking.id, false));
      // A concurrent or ambiguous execution may already have refunded part of this order.
      const otherPending = canSend && await tx.stripeRefundExecution.findFirst({
        where: { orderId, status: { in: ['pending', 'uncertain'] }, ...(prior ? { id: { not: prior.id } } : {}) },
        select: { id: true },
      });
      const charge = stripeCharge({ amountMinor: current.order.amountMinor, ...current.order.stripeAttempt });
      const settled = canSend && !otherPending ? await settledStripeRefundTotals(tx, orderId, paymentIntentId, charge.currency) : null;
      let providerAmountMinor: number | null = null;
      if (!prior) {
        if (!settled) throw notEligible();
        if (charge.currency !== 'LKR') {
          // Allocate in the charge currency cumulatively under the order lock.
          providerAmountMinor = stripeRefundShare(current.order.amountMinor, charge.amountMinor, settled.ledgerMinor, current.amountMinor);
          if (!providerAmountMinor) throw notEligible();
        }
        if (!matchesRefundBalance(initialCharge, settled.providerMinor, providerAmountMinor ?? current.amountMinor)) throw notEligible();
      }
      const now = await databaseNow(tx);
      const lease = { leaseId: randomUUID(), leaseUntil: new Date(now.getTime() + 30_000), updatedAt: now };
      const row = prior
        ? await tx.stripeRefundExecution.update({ where: { id: prior.id }, data: lease })
        : await tx.stripeRefundExecution.create({ data: {
          requestId: current.requestId, damageClaimId: current.damageClaimId, arbitrationId: current.arbitrationId, orderId,
          actorId: currentAdmin.user.id, paymentIntentId,
          amountMinor: current.amountMinor, providerCurrency: charge.currency, providerAmountMinor, createdAt: now, ...lease,
        } });
      return { row, leaseId: lease.leaseId, reserved, settledProviderMinor: settled?.providerMinor ?? null, firstAttempt: !prior };
    });
    if (claim.response) return claim.response;

    const { row, settledProviderMinor, firstAttempt } = claim;
    const authorizeSubmission = settledProviderMinor === null ? false : async () => {
      if (firstAttempt) return true;
      const currentCharge = await readStripeCapturedCharge(key, attempt, paymentIntentId);
      return matchesRefundBalance(currentCharge, settledProviderMinor, row.providerAmountMinor ?? row.amountMinor);
    };
    const observation = await processStripeRefund(key, row, authorizeSubmission, firstAttempt, () => databaseNow(db));
    return db.$transaction(async tx => {
      await lockBooking(tx, source.booking.id);
      await lockPaymentOrder(tx, orderId);
      const current = await tx.stripeRefundExecution.findUniqueOrThrow({ where: { id: claim.row.id } });
      if (current.leaseId !== claim.leaseId) return present(current, await databaseNow(tx));

      let settlementId: string | undefined;
      if (observation?.status === 'succeeded') {
        settlementId = await settleRefund(tx, source.booking, claim.reserved, 'stripe', observation.id, current.id, current.amountMinor);
      }
      const status = !observation ? 'uncertain' : settlementId ? 'succeeded'
        : observation.status === 'failed' || observation.status === 'canceled' ? 'failed' : 'pending';
      const now = await databaseNow(tx);
      return present(await tx.stripeRefundExecution.update({
        where: { id: current.id },
        data: {
          status, ...(observation ? { providerRefundId: observation.id } : {}), settlementId,
          updatedAt: now, leaseId: null, leaseUntil: null,
        },
      }), now);
    });
  }

  @ApiTags('Stripe test refund execution')
  @ApiBearerAuth()
  @Controller()
  class StripeRefundExecutionController {
    @Get('admin/refund-requests/:id/items/:orderId/stripe-execution')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiParam({ name: 'orderId', format: 'uuid' })
    @ApiOkResponse({ schema: schema(z.object({ execution: view.nullable() })) })
    async status(@Req() req: Request, @Param('id') id: string, @Param('orderId') orderId: string) {
      await admin(req);
      const item = await refundTarget(db, { requestId: parse(uuid, id), orderId: parse(uuid, orderId) });
      return { execution: item.stripeExecution ? present(item.stripeExecution, await databaseNow(db)) : null };
    }

    @Post('admin/refund-requests/:id/items/:orderId/stripe-execution')
    @HttpCode(200)
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiParam({ name: 'orderId', format: 'uuid' })
    @ApiBody({ schema: schema(empty) })
    @ApiOkResponse({ schema: schema(view) })
    execute(@Req() req: Request, @Param('id') id: string, @Param('orderId') orderId: string, @Body() body: unknown) {
      return runRefund(req, body, () => ({ requestId: parse(uuid, id), orderId: parse(uuid, orderId) }));
    }

    @Get('admin/damage-claims/:id/stripe-refund')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(z.object({ execution: depositView.nullable() })) })
    async depositStatus(@Req() req: Request, @Param('id') id: string) {
      await admin(req);
      const target = await refundTarget(db, { claimId: parse(uuid, id) });
      return { execution: target.stripeExecution ? present(target.stripeExecution, await databaseNow(db)) : null };
    }

    @Post('admin/damage-claims/:id/stripe-refund')
    @HttpCode(200)
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiBody({ schema: schema(empty) })
    @ApiOkResponse({ schema: schema(depositView) })
    executeDeposit(@Req() req: Request, @Param('id') id: string, @Body() body: unknown) {
      return runRefund(req, body, () => ({ claimId: parse(uuid, id) }));
    }

    @Get('admin/arbitrations/:id/items/:orderId/stripe-refund')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiParam({ name: 'orderId', format: 'uuid' })
    @ApiOkResponse({ schema: schema(z.object({ execution: arbitrationView.nullable() })) })
    async arbitrationStatus(@Req() req: Request, @Param('id') id: string, @Param('orderId') orderId: string) {
      await admin(req);
      const target = await refundTarget(db, { arbitrationId: parse(uuid, id), orderId: parse(uuid, orderId) });
      return { execution: target.stripeExecution ? present(target.stripeExecution, await databaseNow(db)) : null };
    }

    @Post('admin/arbitrations/:id/items/:orderId/stripe-refund')
    @HttpCode(200)
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiParam({ name: 'orderId', format: 'uuid' })
    @ApiBody({ schema: schema(empty) })
    @ApiOkResponse({ schema: schema(arbitrationView) })
    executeArbitration(@Req() req: Request, @Param('id') id: string, @Param('orderId') orderId: string, @Body() body: unknown) {
      return runRefund(req, body, () => ({ arbitrationId: parse(uuid, id), orderId: parse(uuid, orderId) }));
    }
  }
  return StripeRefundExecutionController;
}
