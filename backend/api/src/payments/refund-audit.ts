import { Controller, Get, Header, Param, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma } from '../../../generated/prisma/client.js';
import { databaseNow } from '../../../shared/database-clock.js';
import { makePayHereSandboxClient } from '../../../shared/payments/reconciliation.js';
import { processStripeRefund } from '../../../shared/payments/stripe-refunds.js';
import { PublicError } from '../auth/errors.js';
import type { AuthService } from '../auth/service.js';
import { ProfileService } from '../profiles/service.js';
import { captureGateways } from './capture.js';
import { parse, schema, uuid } from './orders.js';
import { payHereRefundCapture, refundReservationAccount, refundTarget } from './refund-reservations.js';

const gateways = z.enum(['stripe', 'payhere']);
type Gateway = z.infer<typeof gateways>;
const providerStates = z.enum(['confirmed', 'unconfirmed', 'unavailable', 'not_checked', 'changed']);
const view = z.object({
  executionId: uuid, gateway: gateways, environment: z.literal('sandbox'), currency: z.literal('LKR'),
  amountMinor: z.number().int().positive(), source: z.enum(['provider', 'audited_recovery']).nullable(),
  providerStatus: providerStates, passed: z.boolean(),
  checks: z.object({ approvedRefund: z.boolean(), originalReservation: z.boolean(), settlementPosted: z.boolean() }),
});

async function localEvidence(tx: Prisma.TransactionClient, gateway: Gateway, executionId: string) {
  const stripe = gateway === 'stripe' ? await tx.stripeRefundExecution.findUnique({ where: { id: executionId } }) : null;
  const payhere = gateway === 'payhere' ? await tx.payHereRefundExecution.findUnique({ where: { id: executionId } }) : null;
  const row = stripe ?? payhere;
  if (!row) throw new PublicError(404, 'REFUND_EXECUTION_NOT_FOUND', 'This refund execution is unavailable.');
  const target = await refundTarget(tx, row.arbitrationId ? { arbitrationId: row.arbitrationId, orderId: row.orderId }
    : row.damageClaimId ? { claimId: row.damageClaimId } : { requestId: row.requestId!, orderId: row.orderId });
  const order = target.order;
  const attempt = order?.stripeAttempt;
  const payHereCapture = payhere ? payHereRefundCapture(target) : null;
  const captureMatches = stripe
    ? Boolean(!order?.payhereAttempt && attempt?.sessionId && attempt.journal?.postedAt &&
      attempt.journal.source === captureGateways.stripe.journalSource && attempt.journal.reference === attempt.sessionId)
    : Boolean(payHereCapture && payHereCapture.paymentId === payhere?.paymentId && order?.amountMinor === row.amountMinor);
  const approvedRefund = Boolean(target.approved && order?.id === row.orderId && target.amountMinor === row.amountMinor &&
    captureMatches && (stripe ? target.stripeExecution?.id === row.id && !target.payHereExecution
      : target.payHereExecution?.id === row.id && !target.stripeExecution));

  const recovery = payhere && !payhere.providerRefundId ? await tx.payHereRefundRecovery.findUnique({ where: { executionId } }) : null;
  const recovered = Boolean(recovery && payHereCapture && recovery.attemptId === payHereCapture.attemptId &&
    recovery.paymentId === payHereCapture.paymentId && recovery.amountMinor === row.amountMinor && recovery.journalId === row.settlementId);
  const reference = row.providerRefundId ?? (recovered ? 'recovery:' + row.id : null);
  const [reserveAccount, journal] = await Promise.all([
    target.reservationId ? refundReservationAccount(tx, target.reservationId, target.reserve, target.reserveAmountMinor) : null,
    row.settlementId ? tx.journalTransaction.findUnique({ where: { id: row.settlementId },
      include: { entries: { include: { account: { select: { scope: true, kind: true } } } } } }) : null,
  ]);
  const amount = BigInt(row.amountMinor);
  const expectedSource = gateway === 'stripe' ? 'stripe.test.refund.settle' : 'payhere.sandbox.refund.settle';
  const settlementPosted = Boolean(row.status === 'succeeded' && reference && journal?.postedAt && journal.source === expectedSource &&
    journal.reference === reference && journal.currency === 'LKR' && journal.purpose === target.reserve.purpose &&
    journal.entries.length === 2 && journal.entries.some(entry => entry.accountId === reserveAccount && entry.amountMinor === -amount) &&
    journal.entries.some(entry => entry.account.scope === captureGateways[gateway].clearingScope &&
      entry.account.kind === 'clearing' && entry.amountMinor === amount));
  const source: z.infer<typeof view>['source'] = row.providerRefundId ? 'provider' : recovered ? 'audited_recovery' : null;
  return {
    amountMinor: row.amountMinor, updatedAt: row.updatedAt, settlementId: row.settlementId, reservationId: target.reservationId,
    source,
    checks: { approvedRefund, originalReservation: reserveAccount !== null, settlementPosted },
    stripe: stripe && { id: stripe.id, providerRefundId: stripe.providerRefundId, paymentIntentId: stripe.paymentIntentId,
      amountMinor: stripe.amountMinor, providerCurrency: stripe.providerCurrency, providerAmountMinor: stripe.providerAmountMinor,
      createdAt: stripe.createdAt, leaseUntil: stripe.leaseUntil },
    payhere: payHereCapture && { id: payHereCapture.attemptId, paymentId: payHereCapture.paymentId, amountMinor: payHereCapture.order.amountMinor },
  };
}

export function makeRefundAuditController(auth: AuthService) {
  const db = auth.deps.db;
  const profiles = new ProfileService(auth);
  const config = auth.config;
  const payHere = makePayHereSandboxClient(config.PAYHERE_SANDBOX_RETRIEVAL_APP_ID, config.PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET);

  async function requireAdmin(req: Request) {
    const actor = await auth.authenticate(req.get('Authorization'));
    if (actor.session.activeRole !== 'admin') throw new PublicError(403, 'ROLE_FORBIDDEN', 'Administrator access is required.');
    profiles.verified(actor);
    return actor.user.id;
  }

  @ApiTags('Sandbox refund audit')
  @ApiBearerAuth()
  @Controller('admin/refund-executions')
  class RefundAuditController {
    @Get(':gateway/:id/audit')
    @Header('Cache-Control', 'private, no-store')
    @ApiParam({ name: 'gateway', enum: gateways.options })
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(view) })
    async audit(@Req() req: Request, @Param('gateway') rawGateway: string, @Param('id') rawId: string) {
      const actorId = await requireAdmin(req);
      const gateway = parse(gateways, rawGateway);
      const executionId = parse(uuid, rawId).toLowerCase();
      const read = () => db.$transaction(tx => localEvidence(tx, gateway, executionId), { isolationLevel: 'RepeatableRead' });
      const original = await read();
      let current = original;
      let providerStatus: z.infer<typeof providerStates> = 'not_checked';
      if (Object.values(original.checks).every(Boolean)) {
        await auth.limits.check('reconciliation-admin', actorId, 10, 60);
        await auth.limits.check('reconciliation-gateway', gateway, 4, 10);
        providerStatus = 'unavailable';
        if (original.stripe && config.STRIPE_TEST_SECRET_KEY) {
          // A posted execution must have a saved refund ID. This check never submits a refund.
          const result = await processStripeRefund(config.STRIPE_TEST_SECRET_KEY, original.stripe, false, false, () => databaseNow(db));
          providerStatus = result?.status === 'succeeded' ? 'confirmed' : 'unconfirmed';
        }
        if (original.payhere && config.PAYHERE_SANDBOX_RETRIEVAL_APP_ID) {
          const result = await payHere.observe(original.payhere);
          providerStatus = result.status === 'unavailable' ? 'unavailable' :
            result.status === 'refunded' && result.paymentReference === original.payhere.paymentId ? 'confirmed' : 'unconfirmed';
        }
        await requireAdmin(req);
        current = await read();
        if (!isDeepStrictEqual(current, original)) providerStatus = 'changed';
      }
      return { executionId, gateway, environment: 'sandbox', currency: 'LKR', amountMinor: current.amountMinor,
        source: current.source, providerStatus, checks: current.checks, passed: providerStatus === 'confirmed' };
    }
  }
  return RefundAuditController;
}
