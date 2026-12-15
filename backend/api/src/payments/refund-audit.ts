import { Controller, Get, Header, Param, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Prisma } from '../../../generated/prisma/client.js';
import { bookingPdfIntegrity, bookingPdfIntegrityStatus, documentSnapshot } from '../../../shared/booking-documents.js';
import { databaseNow } from '../../../shared/database-clock.js';
import type { MediaStore } from '../../../shared/media-store.js';
import { makePayHereSandboxClient, observeStripe } from '../../../shared/payments/reconciliation.js';
import { processStripeRefund } from '../../../shared/payments/stripe-refunds.js';
import { stripeCharge } from '../../../shared/payments/stripe.js';
import { readStripeCapturedCharge } from '../../../shared/payments/stripe-transfers.js';
import { PublicError } from '../auth/errors.js';
import type { AuthService } from '../auth/service.js';
import { ProfileService } from '../profiles/service.js';
import { captureGateways, capturePostingSelect, matchesCapturePosting } from './capture.js';
import { parse, schema, uuid } from './orders.js';
import { matchesRefundReceiptDetails } from './refund-receipt.js';
import { payHereRefundCapture, refundReservationAccount, refundTarget, settledStripeRefundTotals } from './refund-reservations.js';

const gateways = z.enum(['stripe', 'payhere']);
type Gateway = z.infer<typeof gateways>;
const providerStates = z.enum(['confirmed', 'unconfirmed', 'unavailable', 'not_checked', 'changed']);
const view = z.object({
  executionId: uuid, gateway: gateways, environment: z.literal('sandbox'), currency: z.literal('LKR'),
  amountMinor: z.number().int().positive(), source: z.enum(['provider', 'audited_recovery']).nullable(),
  providerStatus: providerStates, passed: z.boolean(),
  receiptPdfIntegrity: bookingPdfIntegrityStatus,
  checks: z.object({ approvedRefund: z.boolean(), originalReservation: z.boolean(), settlementPosted: z.boolean(), receiptLinked: z.boolean() }),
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
  const captureId = stripe ? attempt?.journalId : order?.payhereAttempt?.events[0]?.journalId;

  const recovery = payhere && !payhere.providerRefundId ? await tx.payHereRefundRecovery.findUnique({ where: { executionId } }) : null;
  const recovered = Boolean(recovery && payHereCapture && recovery.attemptId === payHereCapture.attemptId &&
    recovery.paymentId === payHereCapture.paymentId && recovery.amountMinor === row.amountMinor && recovery.journalId === row.settlementId);
  const reference = row.providerRefundId ?? (recovered ? 'recovery:' + row.id : null);
  const [reserveAccount, journal, capture, receipt, stripeTotals] = await Promise.all([
    target.reservationId ? refundReservationAccount(tx, target.reservationId, target.reserve, target.reserveAmountMinor) : null,
    row.settlementId ? tx.journalTransaction.findUnique({ where: { id: row.settlementId },
      include: { entries: { include: { account: { select: { scope: true, kind: true } } } } } }) : null,
    captureId ? tx.journalTransaction.findUnique({ where: { id: captureId }, select: capturePostingSelect }) : null,
    row.settlementId ? tx.bookingDocument.findUnique({
      where: { bookingId_kind_sourceId: { bookingId: target.booking.id, kind: 'receipt', sourceId: row.settlementId } },
      select: { id: true, snapshot: true, status: true, renderId: true, pdfSha256: true, pdfByteLength: true },
    }) : null,
    stripe ? settledStripeRefundTotals(tx, row.orderId, stripe.paymentIntentId, stripe.providerCurrency) : null,
  ]);
  const captureReference = stripe ? attempt?.sessionId : payHereCapture?.attemptId;
  const captureMatches = Boolean(order && matchesCapturePosting(order, gateway, captureReference ?? null, capture) &&
    (stripe ? !order.payhereAttempt && attempt &&
      stripe.providerCurrency === stripeCharge({ amountMinor: order.amountMinor, ...attempt }).currency
      : payHereCapture?.paymentId === payhere?.paymentId && order.amountMinor === row.amountMinor));
  const approvedRefund = Boolean(target.approved && order?.id === row.orderId && target.amountMinor === row.amountMinor &&
    captureMatches && (stripe ? target.stripeExecution?.id === row.id && !target.payHereExecution
      : target.payHereExecution?.id === row.id && !target.stripeExecution));
  const amount = BigInt(row.amountMinor);
  const expectedSource = gateway === 'stripe' ? 'stripe.test.refund.settle' : 'payhere.sandbox.refund.settle';
  const settlementPosted = Boolean(row.status === 'succeeded' && reference && journal?.postedAt && journal.source === expectedSource &&
    journal.reference === reference && journal.currency === 'LKR' && journal.purpose === target.reserve.purpose &&
    journal.entries.length === 2 && journal.entries.some(entry => entry.accountId === reserveAccount && entry.amountMinor === -amount) &&
    journal.entries.some(entry => entry.account.scope === captureGateways[gateway].clearingScope &&
      entry.account.kind === 'clearing' && entry.amountMinor === amount));
  const snapshot = documentSnapshot.safeParse(receipt?.snapshot).data;
  const context = row.arbitrationId ? 'arbitration' : row.damageClaimId ? 'deposit_claim' : 'cancellation';
  const receiptLinked = Boolean(snapshot?.kind === 'receipt' && snapshot.version === 2 && snapshot.refundMethod === undefined &&
    snapshot.gateway === captureGateways[gateway].label && snapshot.orderId === row.orderId && snapshot.purpose === order?.purpose &&
    snapshot.refundContext === context && snapshot.refundExecutionId === row.id && snapshot.journalId === row.settlementId &&
    snapshot.issuedAt === journal?.postedAt?.toISOString() && snapshot.amountMinor === row.amountMinor &&
    await matchesRefundReceiptDetails(tx, order, captureId, gateway, snapshot,
      stripe && stripe.providerCurrency !== 'LKR'
        ? { currency: stripe.providerCurrency, amountMinor: stripe.providerAmountMinor }
        : undefined));
  const source: z.infer<typeof view>['source'] = row.providerRefundId ? 'provider' : recovered ? 'audited_recovery' : null;
  return {
    amountMinor: row.amountMinor, updatedAt: row.updatedAt, settlementId: row.settlementId, reservationId: target.reservationId, captureId,
    source, receipt,
    checks: { approvedRefund, originalReservation: reserveAccount !== null, settlementPosted, receiptLinked },
    stripe: stripe && { id: stripe.id, providerRefundId: stripe.providerRefundId, paymentIntentId: stripe.paymentIntentId,
      amountMinor: stripe.amountMinor, providerCurrency: stripe.providerCurrency, providerAmountMinor: stripe.providerAmountMinor,
      createdAt: stripe.createdAt, leaseUntil: stripe.leaseUntil },
    stripeCapture: stripe && attempt && order && { id: attempt.id, sessionId: attempt.sessionId, expiresAt: attempt.expiresAt,
      amountMinor: order.amountMinor, chargeCurrency: attempt.chargeCurrency, chargeAmountMinor: attempt.chargeAmountMinor },
    stripeRefundedMinor: stripeTotals?.providerMinor ?? null,
    payhere: payHereCapture && { id: payHereCapture.attemptId, paymentId: payHereCapture.paymentId, amountMinor: payHereCapture.order.amountMinor },
  };
}

export function makeRefundAuditController(auth: AuthService, store: MediaStore) {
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
      const { receipt: originalReceipt, ...original } = await read();
      let current = original;
      let receipt = originalReceipt;
      let providerStatus: z.infer<typeof providerStates> = 'not_checked';
      if (Object.values(original.checks).every(Boolean)) {
        await auth.limits.check('reconciliation-admin', actorId, 10, 60);
        await auth.limits.check('reconciliation-gateway', gateway, 4, 10);
        providerStatus = 'unavailable';
        if (original.stripe && original.stripeCapture && config.STRIPE_TEST_SECRET_KEY) {
          const key = config.STRIPE_TEST_SECRET_KEY;
          const capture = await observeStripe(key, original.stripeCapture);
          const intentId = original.stripe.paymentIntentId;
          if (capture.status === 'captured' && capture.paymentIntentId === intentId) {
            const charge = await readStripeCapturedCharge(key, original.stripeCapture, intentId);
            if (charge) {
              if (charge.disputed || charge.amount_refunded !== original.stripeRefundedMinor) providerStatus = 'unconfirmed';
              else {
                // A posted execution has a saved refund ID. This check only retrieves it.
                const result = await processStripeRefund(key, original.stripe, false, false, () => databaseNow(db));
                providerStatus = result?.status === 'succeeded' ? 'confirmed' : 'unconfirmed';
              }
            }
          } else if (capture.status !== 'unavailable') providerStatus = 'unconfirmed';
        }
        if (original.payhere && config.PAYHERE_SANDBOX_RETRIEVAL_APP_ID) {
          const result = await payHere.observe(original.payhere);
          providerStatus = result.status === 'unavailable' ? 'unavailable' :
            result.status === 'refunded' && result.paymentReference === original.payhere.paymentId ? 'confirmed' : 'unconfirmed';
        }
        await requireAdmin(req);
        ({ receipt, ...current } = await read());
        if (receipt?.id !== originalReceipt?.id || !isDeepStrictEqual(receipt?.snapshot, originalReceipt?.snapshot) ||
          !isDeepStrictEqual(current, original)) providerStatus = 'changed';
      }
      const receiptPdfIntegrity = receipt && current.checks.receiptLinked ? await bookingPdfIntegrity(store, receipt) : 'not_ready';
      return { executionId, gateway, environment: 'sandbox', currency: 'LKR', amountMinor: current.amountMinor,
        source: current.source, providerStatus, checks: current.checks, receiptPdfIntegrity, passed: providerStatus === 'confirmed' };
    }
  }
  return RefundAuditController;
}
