import { isWebOrigin } from '../../../shared/config.js';
import { Body, Controller, Get, Header, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { PaymentRecoveryAction, Prisma, StripeReviewedCaptureRefund } from '../../../generated/prisma/client.js';
import type { AuthService } from '../auth/service.js';
import { PublicError } from '../auth/errors.js';
import { lockBooking } from '../bookings/lifecycle.js';
import { ProfileService } from '../profiles/service.js';
import { bookingPdfIntegrity, bookingPdfIntegrityStatus, documentSnapshot, issueDocument } from '../../../shared/booking-documents.js';
import { databaseNow } from '../../../shared/database-clock.js';
import type { MediaStore } from '../../../shared/media-store.js';
import { notifyUsers } from '../../../shared/notifications.js';
import { openAccount, postJournal, postedBalance } from '../../../shared/payments/journal.js';
import { assessPayment, makePayHereSandboxClient, observeStripe, providerStatus } from '../../../shared/payments/reconciliation.js';
import { stripeCurrency, stripeCurrencyOption } from '../../../shared/payments/stripe-currencies.js';
import { readConfirmedStripeRefund, stripeRefundId } from '../../../shared/payments/stripe-refunds.js';
import { readStripeCapturedCharge } from '../../../shared/payments/stripe-transfers.js';
import { captureGateways, capturePostingSelect, lockPaymentOrder, matchesCapturePosting, recordCapture, stripeReviewedRefundSource, updatePaymentStatus } from './capture.js';
import { parse, schema, uuid } from './orders.js';
import { matchesRefundReceiptDetails } from './refund-receipt.js';
import { requireRecentIndependentAdmin, settledStripeRefundTotals } from './refund-reservations.js';

const gateway = z.enum(['stripe', 'payhere']);
const captureEvidence = z.enum(['signed_callback', 'audited_recovery', 'unverified']);
const status = z.enum(['open', 'pending', 'failed', 'cancelled', 'paid', 'review']);
const outcome = z.enum(['captured', 'expired']);
const reason = z.string().trim().min(10).max(500);
const result = z.object({
  orderId: uuid, gateway: gateway.nullable(), localStatus: status, localCaptureRecorded: z.boolean(),
  captureEvidence: captureEvidence.nullable(), recoveryCaptureVerified: z.boolean(), stripeChargeCurrency: stripeCurrency.optional(),
  providerStatus, assessment: z.enum(['consistent', 'needs_review', 'inconclusive']), checkedAt: z.iso.datetime(),
  reviewRefund: z.object({ id: uuid, settlementVerified: z.boolean() }).optional(),
});
const captureReceiptAudit = z.object({
  orderId: uuid, receiptId: uuid.nullable(), gateway: gateway.nullable(), environment: z.literal('sandbox'),
  captureEvidence: captureEvidence.nullable(), passed: z.boolean(),
  checks: z.object({
    captureVerified: z.boolean(), receiptMatchesCapture: z.boolean(), issuerRecorded: z.boolean(),
    pdfIntegrity: bookingPdfIntegrityStatus,
  }),
});
const recoveryCommand = z.object({ requestKey: uuid, expectedOutcome: outcome, reason }).strict();
const recoveryResult = z.object({
  id: uuid, orderId: uuid, actorId: uuid, gateway, reason, previousStatus: status, outcome,
  journalId: uuid.nullable(), observedAt: z.iso.datetime(), createdAt: z.iso.datetime(),
});
const reviewedRefundCommand = z.object({ refundId: stripeRefundId, reason }).strict();
const reviewedRefund = z.object({
  id: uuid, orderId: uuid, actorId: uuid, journalId: uuid, captureId: uuid,
  amountMinor: z.number().int().positive(), currency: z.literal('LKR'),
  chargeCurrency: z.string().regex(/^[A-Z]{3}$/), chargeAmountMinor: z.number().int().positive(),
  reason, observedAt: z.iso.datetime(),
});
const reviewedRefundReceiptAudit = z.object({
  orderId: uuid, environment: z.literal('sandbox'),
  refund: reviewedRefund.pick({ id: true, amountMinor: true, currency: true, chargeCurrency: true, chargeAmountMinor: true }).extend({
    receiptId: uuid.nullable(), receiptLinked: z.boolean(), pdfIntegrity: bookingPdfIntegrityStatus,
  }).nullable(),
});
const unavailableReviewedRefund = () => new PublicError(409, 'REVIEWED_CAPTURE_REFUND_NOT_ELIGIBLE',
  'A confirmed full Stripe test refund of the payment held for review is required.');

function presentReviewedRefund(row: StripeReviewedCaptureRefund) {
  const { id, orderId, actorId, journalId, captureId, amountMinor, chargeCurrency, chargeAmountMinor, reason, observedAt } = row;
  return { id, orderId, actorId, journalId, captureId, amountMinor, currency: 'LKR' as const,
    chargeCurrency, chargeAmountMinor, reason, observedAt: observedAt.toISOString() };
}

function reviewedStripeAttempt(order: Order) {
  const stripe = order.stripeAttempt;
  const { evidence, disposition } = recordedCapture(order);
  if (order.status !== 'review' || order.currency !== 'LKR' || order.payhereAttempt || !stripe?.sessionId || !stripe.journalId ||
    disposition !== 'review' || (evidence !== 'signed_callback' && evidence !== 'audited_recovery')) return null;
  return { ...stripe, journalId: stripe.journalId };
}

function verifyRefundRetry(row: StripeReviewedCaptureRefund, command: z.infer<typeof reviewedRefundCommand>) {
  if (row.providerRefundId !== command.refundId || row.reason !== command.reason) {
    throw new PublicError(409, 'REVIEWED_CAPTURE_REFUND_RECORDED', 'A refund has already been reconciled for this payment.');
  }
  return presentReviewedRefund(row);
}

const journal = { select: {
  ...capturePostingSelect,
  stripeCaptureEvent: { select: { attemptId: true, eventType: true, createdAt: true } },
  paymentRecovery: { select: { orderId: true, attemptId: true, gateway: true, outcome: true, providerReference: true, observedAt: true } },
} } as const;
const relations = {
  stripeAttempt: { select: { id: true, sessionId: true, expiresAt: true, chargeCurrency: true, chargeAmountMinor: true, journalId: true, journal } },
  payhereAttempt: { select: {
    id: true, events: { where: { statusCode: '2' }, select: { journalId: true, reportedPaymentId: true, source: true, receivedAt: true, journal } },
  } },
} satisfies Prisma.PaymentOrderInclude;
type Order = Prisma.PaymentOrderGetPayload<{ include: typeof relations }>;

type ReviewRefundPosting = Prisma.StripeReviewedCaptureRefundGetPayload<{ include: { journal: { select: typeof capturePostingSelect } } }>;

function matchesReviewedRefundPosting(order: Order, refund: ReviewRefundPosting) {
  const capture = reviewedStripeAttempt(order);
  const { journal: posting } = refund;
  const amount = BigInt(order.amountMinor);
  return capture?.journalId === refund.captureId && order.id === refund.orderId && refund.amountMinor === order.amountMinor &&
    posting.source === stripeReviewedRefundSource && posting.reference === refund.providerRefundId && posting.postedAt !== null &&
    posting.currency === order.currency && posting.purpose === (order.purpose === 'deposit' ? 'deposit' : 'service') &&
    posting.entries.length === 2 && posting.entries.some(({ account, amountMinor }) =>
      account.scope === 'sandbox:review:' + order.id && account.kind === 'available' && amountMinor === -amount) &&
    posting.entries.some(({ account, amountMinor }) => account.scope === captureGateways.stripe.clearingScope &&
      account.kind === 'clearing' && amountMinor === amount);
}

function present(row: PaymentRecoveryAction) {
  const { id, orderId, actorId, gateway, reason, previousStatus, outcome, journalId, observedAt, createdAt } = row;
  return {
    id, orderId, actorId, gateway, reason, previousStatus, outcome, journalId,
    observedAt: observedAt.toISOString(), createdAt: createdAt.toISOString(),
  };
}

function gatewayFor(order: Order) {
  return order.stripeAttempt ? 'stripe' : order.payhereAttempt ? 'payhere' : null;
}

function recordedCapture(order: Order): {
  evidence: z.infer<typeof captureEvidence> | null;
  disposition: 'paid' | 'review' | null;
} {
  const gateway = gatewayFor(order);
  const stripe = order.stripeAttempt;
  const payhere = order.payhereAttempt;
  const callback = payhere?.events[0];
  const attemptId = stripe?.id ?? payhere?.id;
  const reference = stripe?.sessionId ?? payhere?.id ?? null;
  const posting = stripe?.journal ?? callback?.journal;
  if (!gateway || !posting) return { evidence: null, disposition: null };

  let disposition: 'paid' | 'review';
  if (matchesCapturePosting(order, gateway, reference, posting)) disposition = 'paid';
  else if (matchesCapturePosting(order, gateway, reference, posting, true)) disposition = 'review';
  else return { evidence: 'unverified', disposition: null };

  const recovery = posting.paymentRecovery;
  if (recovery) {
    const providerReference = stripe?.sessionId ?? callback?.reportedPaymentId;
    const recoveryMatches = recovery.outcome === 'captured' && recovery.orderId === order.id && recovery.gateway === gateway &&
      recovery.attemptId === attemptId && recovery.providerReference === providerReference;
    return { evidence: recoveryMatches ? 'audited_recovery' : 'unverified', disposition };
  }

  const event = posting.stripeCaptureEvent;
  const stripeCallback = stripe && event?.attemptId === stripe.id &&
    ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.eventType);
  return { evidence: callback?.source === 'webhook' || stripeCallback ? 'signed_callback' : 'unverified', disposition };
}

function sameProviderReference(before: Order, current: Order) {
  return before.bookingId === current.bookingId && before.currency === current.currency &&
    before.amountMinor === current.amountMinor && before.purpose === current.purpose &&
    before.stripeAttempt?.id === current.stripeAttempt?.id &&
    before.stripeAttempt?.sessionId === current.stripeAttempt?.sessionId &&
    before.stripeAttempt?.chargeCurrency === current.stripeAttempt?.chargeCurrency &&
    before.stripeAttempt?.chargeAmountMinor === current.stripeAttempt?.chargeAmountMinor &&
    before.stripeAttempt?.expiresAt.getTime() === current.stripeAttempt?.expiresAt.getTime() &&
    before.payhereAttempt?.id === current.payhereAttempt?.id;
}

async function checkout(tx: Prisma.TransactionClient, id: string) {
  const order = await tx.paymentOrder.findUnique({ where: { id }, include: relations });
  if (!order) throw new PublicError(404, 'PAYMENT_ORDER_NOT_FOUND', 'This payment order is unavailable.');
  if (order.stripeAttempt && order.payhereAttempt) {
    throw new PublicError(409, 'PAYMENT_GATEWAY_CONFLICT', 'This order needs manual review for conflicting checkout attempts.');
  }
  return order;
}

function unavailableRecovery() {
  return new PublicError(409, 'PAYMENT_RECOVERY_NOT_ELIGIBLE', 'This outcome requires manual review or has already been recorded.');
}

function unmatchedStripeRefund(refundedMinor: number, capturedMinor: number) {
  return { status: refundedMinor === capturedMinor ? 'refunded' as const : 'mismatch' as const };
}

export function makePaymentReconciliationController(auth: AuthService, store: MediaStore) {
  const db = auth.deps.db;
  const profiles = new ProfileService(auth);
  const config = auth.config;
  const payHere = makePayHereSandboxClient(config.PAYHERE_SANDBOX_RETRIEVAL_APP_ID, config.PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET);

  async function assertAdmin(req: Request) {
    const actor = await auth.authenticate(req.get('Authorization'));
    if (actor.session.activeRole !== 'admin') {
      throw new PublicError(403, 'ROLE_FORBIDDEN', 'Administrator access is required.');
    }
    profiles.verified(actor);
    return actor;
  }

  async function observe(order: Order, adminId: string) {
    const provider = gatewayFor(order);
    if (!provider) return { status: 'not_started' as const };
    await auth.limits.check('reconciliation-admin', adminId, 10, 60);
    await auth.limits.check('reconciliation-gateway', provider, 4, 10);
    if (order.currency !== 'LKR') return { status: 'mismatch' as const };
    if (order.stripeAttempt) {
      const key = config.STRIPE_TEST_SECRET_KEY;
      const attempt = { ...order.stripeAttempt, amountMinor: order.amountMinor };
      const observed = await observeStripe(key, attempt);
      if (observed.status !== 'captured') return observed;
      const { paymentIntentId } = observed;
      if (!key || !paymentIntentId) return { status: 'unavailable' as const };
      const charge = await readStripeCapturedCharge(key, attempt, paymentIntentId);
      if (!charge) return { status: 'unavailable' as const };
      if (charge.disputed) return { status: 'chargeback' as const };
      if (!attempt.journalId && charge.amount_refunded > 0) {
        return unmatchedStripeRefund(charge.amount_refunded, charge.amount_captured);
      }
      return { ...observed, paymentIntentId, charge };
    }
    return payHere.observe({ id: order.payhereAttempt!.id, amountMinor: order.amountMinor });
  }

  async function prior(
    tx: Prisma.TransactionClient, orderId: string, actorId: string, command: z.infer<typeof recoveryCommand>,
  ) {
    const row = await tx.paymentRecoveryAction.findUnique({
      where: { orderId_requestKey: { orderId, requestKey: command.requestKey } },
    });
    if (!row) return null;
    if (row.actorId !== actorId || row.outcome !== command.expectedOutcome || row.reason !== command.reason) {
      throw new PublicError(409, 'REQUEST_KEY_REUSED', 'Use a new request key for a different recovery.');
    }
    return present(row);
  }

  @ApiTags('Payment reconciliation')
  @ApiBearerAuth()
  @Controller('admin/payment-orders')
  class PaymentReconciliationController {
    @Get(':id/reconciliation')
    @Header('Cache-Control', 'private, no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(result) })
    async check(@Req() req: Request, @Param('id') rawId: string) {
      const actor = await assertAdmin(req);
      const orderId = parse(uuid, rawId);
      const order = await checkout(db, orderId);
      const observed = await observe(order, actor.user.id);
      await assertAdmin(req);
      const { current, reviewedRefundRecord } = await db.$transaction(async tx => {
        const current = await checkout(tx, orderId);
        const reviewedRefundRecord = current.status === 'review' && current.stripeAttempt ? await tx.stripeReviewedCaptureRefund.findUnique({
          where: { orderId }, include: { journal: { select: capturePostingSelect } },
        }) : null;
        return { current, reviewedRefundRecord };
      }, { isolationLevel: 'RepeatableRead' });
      const localPayHere = current.payhereAttempt?.events[0];
      const localCaptureRecorded = Boolean(current.stripeAttempt?.journalId || localPayHere?.journalId);
      let evidence = sameProviderReference(order, current) ? observed : { status: 'unavailable' as const };
      let reviewRefundVerified = false;
      if (current.stripeAttempt?.journalId && evidence.status === 'captured' && 'charge' in observed) {
        const { charge, paymentIntentId } = observed;
        const currency = charge.currency.toUpperCase();
        if (reviewedRefundRecord) {
          const key = config.STRIPE_TEST_SECRET_KEY;
          reviewRefundVerified = Boolean(key && charge.id && charge.amount_refunded === charge.amount_captured &&
            reviewedRefundRecord.providerPaymentIntentId === paymentIntentId && reviewedRefundRecord.providerChargeId === charge.id &&
            reviewedRefundRecord.chargeCurrency === currency && reviewedRefundRecord.chargeAmountMinor === charge.amount_captured &&
            matchesReviewedRefundPosting(current, reviewedRefundRecord) && await readConfirmedStripeRefund(key, {
              id: reviewedRefundRecord.providerRefundId, paymentIntentId, chargeId: charge.id, currency, amountMinor: charge.amount_captured,
            }));
          await assertAdmin(req);
          evidence = unmatchedStripeRefund(charge.amount_refunded, charge.amount_captured);
        } else if (charge.amount_refunded !== (await settledStripeRefundTotals(db, orderId, paymentIntentId, currency)).providerMinor) {
          evidence = unmatchedStripeRefund(charge.amount_refunded, charge.amount_captured);
        }
      }
      const capture = recordedCapture(current);
      const bookedCaptureRecorded = capture.disposition === 'paid';
      const recoveryCaptureVerified = capture.disposition === 'review' && capture.evidence === 'audited_recovery' &&
        current.status === 'review' &&
        evidence.status === 'captured' && (current.stripeAttempt
          ? 'charge' in observed && observed.charge.amount_refunded === 0
          : localPayHere?.reportedPaymentId != null && evidence.paymentReference === localPayHere.reportedPaymentId);
      const stripeChargeCurrency = evidence.status === 'captured' && 'charge' in observed
        ? stripeCurrency.safeParse(observed.charge.currency.toUpperCase()).data : undefined;
      return {
        orderId, gateway: gatewayFor(current), localStatus: current.status, localCaptureRecorded,
        stripeChargeCurrency,
        captureEvidence: capture.evidence, recoveryCaptureVerified,
        providerStatus: evidence.status,
        assessment: reviewRefundVerified ? 'consistent' as const
          : assessPayment(current.status, evidence.status === 'captured' ? bookedCaptureRecorded : localCaptureRecorded,
            localPayHere?.reportedPaymentId ?? null, evidence),
        ...(reviewedRefundRecord ? { reviewRefund: { id: reviewedRefundRecord.id, settlementVerified: reviewRefundVerified } } : {}),
        checkedAt: (await databaseNow(db)).toISOString(),
      };
    }

    @Get(':id/reconciliation/recoveries')
    @Header('Cache-Control', 'private, no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(z.object({ items: z.array(recoveryResult) })) })
    async history(@Req() req: Request, @Param('id') rawId: string) {
      await assertAdmin(req);
      const orderId = parse(uuid, rawId);
      await checkout(db, orderId);
      const actions = await db.paymentRecoveryAction.findMany({ where: { orderId }, orderBy: { createdAt: 'desc' }, take: 20 });
      return { items: actions.map(present) };
    }

    @Get(':id/capture-receipt-audit')
    @Header('Cache-Control', 'private, no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(captureReceiptAudit) })
    async auditReceipt(@Req() req: Request, @Param('id') rawId: string) {
      const actor = await assertAdmin(req);
      const orderId = parse(uuid, rawId);
      await auth.limits.check('capture-receipt-audit-admin', actor.user.id, 30, 60);
      const audit = await db.$transaction(async tx => {
        const order = await checkout(tx, orderId);
        const gateway = gatewayFor(order);
        const { evidence, disposition } = recordedCapture(order);
        const stripe = order.stripeAttempt;
        const payHereEvent = order.payhereAttempt?.events[0];
        const posting = stripe?.journal ?? payHereEvent?.journal;
        const journalId = stripe?.journalId ?? payHereEvent?.journalId;
        const callbackAt = stripe ? posting?.stripeCaptureEvent?.createdAt : payHereEvent?.receivedAt;
        const capturedAt = evidence === 'audited_recovery' ? posting?.paymentRecovery?.observedAt
          : evidence === 'signed_callback' ? callbackAt : undefined;
        const receipt = journalId ? await tx.bookingDocument.findUnique({
          where: { bookingId_kind_sourceId: { bookingId: order.bookingId, kind: 'receipt', sourceId: journalId } },
        }) : null;
        const snapshot = documentSnapshot.safeParse(receipt?.snapshot).data;
        const verifiedCaptureAt = disposition === order.status ? capturedAt : undefined;
        const foreignCharge = stripe && stripe.chargeCurrency !== 'LKR' ? stripeCurrencyOption.safeParse({
          currency: stripe.chargeCurrency, amountMinor: stripe.chargeAmountMinor,
        }) : null;
        const receiptMatchesCapture = Boolean(gateway && verifiedCaptureAt && snapshot?.kind === 'receipt' && snapshot.version === 1 &&
          snapshot.gateway === captureGateways[gateway].label && snapshot.orderId === order.id && snapshot.purpose === order.purpose &&
          snapshot.amountMinor === order.amountMinor && snapshot.issuedAt === verifiedCaptureAt.toISOString() &&
          snapshot.disposition === (disposition === 'paid' ? 'captured' : 'review') &&
          foreignCharge?.success !== false && isDeepStrictEqual(snapshot.stripeAmount, foreignCharge?.data));
        return { receipt, gateway, evidence, checks: {
          captureVerified: Boolean(verifiedCaptureAt), receiptMatchesCapture,
          issuerRecorded: Boolean(snapshot?.kind === 'receipt' && snapshot.version === 1 && snapshot.issuer),
        } };
      }, { isolationLevel: 'RepeatableRead' });
      const pdfIntegrity = audit.receipt ? await bookingPdfIntegrity(store, audit.receipt) : 'not_ready';
      return {
        orderId, receiptId: audit.receipt?.id ?? null, gateway: audit.gateway, environment: 'sandbox' as const,
        captureEvidence: audit.evidence, passed: Object.values(audit.checks).every(Boolean) && pdfIntegrity === 'verified',
        checks: { ...audit.checks, pdfIntegrity },
      };
    }

    @Post(':id/reconciliation/recover')
    @HttpCode(200)
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiBody({ schema: schema(recoveryCommand) })
    @ApiOkResponse({ schema: schema(recoveryResult) })
    async recover(@Req() req: Request, @Param('id') rawId: string, @Body() raw: unknown) {
      if (!isWebOrigin(config, req.get('Origin')) || req.get('Sec-Fetch-Site') === 'cross-site' || !req.is('application/json')) {
        throw new PublicError(403, 'ORIGIN_REJECTED', 'Open StageLink in its own browser tab and try again.');
      }
      const actor = await assertAdmin(req);
      profiles.checkCsrf(actor, req.get('X-CSRF-Token'));
      const orderId = parse(uuid, rawId);
      const command = parse(recoveryCommand, raw);
      const previous = await prior(db, orderId, actor.user.id, command);
      if (previous) return previous;

      const order = await checkout(db, orderId);
      const observed = await observe(order, actor.user.id);
      if (observed.status !== command.expectedOutcome) throw unavailableRecovery();
      const observedAt = await databaseNow(db);

      return db.$transaction(async tx => {
        const admin = await profiles.actor(tx, actor, undefined, true);
        profiles.verified(admin);
        await lockBooking(tx, order.bookingId);
        await lockPaymentOrder(tx, order.id);
        const duplicate = await prior(tx, orderId, admin.user.id, command);
        if (duplicate) return duplicate;
        const current = await checkout(tx, orderId);
        const stripe = current.stripeAttempt;
        const payhere = current.payhereAttempt;
        const provider = gatewayFor(current);
        const attemptId = stripe?.id ?? payhere?.id;
        const reference = stripe?.sessionId ?? ('paymentReference' in observed ? observed.paymentReference : undefined);
        if (!provider || !attemptId || !reference || !sameProviderReference(order, current) ||
          stripe?.journalId || payhere?.events.length || current.status === 'paid' || current.status === 'open') {
          throw unavailableRecovery();
        }

        let journalId: string | null = null;
        if (observed.status === 'captured') {
          journalId = await recordCapture(tx, current, provider, stripe?.sessionId ?? attemptId, 'review', observedAt,
            config.BOOKING_DOCUMENT_ISSUER, stripe ?? undefined);
          if (stripe) {
            await tx.stripeAttempt.update({ where: { id: attemptId }, data: { journalId, checkoutUrl: null } });
          } else {
            await tx.payHereEvent.create({
              data: { attemptId, statusCode: '2', reportedPaymentId: reference, journalId, source: 'retrieval' },
            });
          }
          await updatePaymentStatus(tx, current, 'review');
        } else {
          if (!stripe || current.status !== 'pending') throw unavailableRecovery();
          await tx.stripeAttempt.update({ where: { id: attemptId }, data: { checkoutUrl: null } });
          await updatePaymentStatus(tx, current, 'cancelled');
        }

        return present(await tx.paymentRecoveryAction.create({
          data: {
            orderId, actorId: admin.user.id, requestKey: command.requestKey, gateway: provider, attemptId,
            providerReference: reference, reason: command.reason, previousStatus: current.status,
            outcome: command.expectedOutcome, journalId, observedAt, createdAt: await databaseNow(tx),
          },
        }));
      });
    }

    @Get(':id/reconciliation/stripe-review-refund')
    @Header('Cache-Control', 'private, no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(z.object({ refund: reviewedRefund.nullable() })) })
    async reviewedCaptureRefund(@Req() req: Request, @Param('id') rawId: string) {
      await assertAdmin(req);
      const orderId = parse(uuid, rawId);
      await checkout(db, orderId);
      const row = await db.stripeReviewedCaptureRefund.findUnique({ where: { orderId } });
      return { refund: row && presentReviewedRefund(row) };
    }

    @Get(':id/reconciliation/stripe-review-refund/receipt-audit')
    @Header('Cache-Control', 'private, no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(reviewedRefundReceiptAudit) })
    async auditReviewedRefundReceipt(@Req() req: Request, @Param('id') rawId: string) {
      const actor = await assertAdmin(req);
      const orderId = parse(uuid, rawId);
      await auth.limits.check('capture-receipt-audit-admin', actor.user.id, 30, 60);
      const audit = await db.$transaction(async tx => {
        const order = await checkout(tx, orderId);
        const row = await tx.stripeReviewedCaptureRefund.findUnique({
          where: { orderId }, include: { journal: { select: capturePostingSelect } },
        });
        if (!row) return null;
        const receipt = await tx.bookingDocument.findUnique({
          where: { bookingId_kind_sourceId: { bookingId: order.bookingId, kind: 'receipt', sourceId: row.journalId } },
        });
        const snapshot = documentSnapshot.safeParse(receipt?.snapshot).data;
        const stripeAmount = row.chargeCurrency === 'LKR' ? undefined : { currency: row.chargeCurrency, amountMinor: row.chargeAmountMinor };
        const receiptLinked = Boolean(matchesReviewedRefundPosting(order, row) && snapshot?.kind === 'receipt' &&
          snapshot.version === 2 && snapshot.gateway === 'Stripe' && snapshot.orderId === orderId &&
          snapshot.purpose === order.purpose && snapshot.amountMinor === row.amountMinor && snapshot.refundContext === 'capture_review' &&
          snapshot.refundExecutionId === row.id && snapshot.journalId === row.journalId && snapshot.refundMethod === undefined &&
          snapshot.issuedAt === row.journal.postedAt?.toISOString() &&
          await matchesRefundReceiptDetails(tx, order, row.captureId, 'stripe', snapshot, stripeAmount, 'review'));
        return { row, receipt, receiptLinked };
      }, { isolationLevel: 'RepeatableRead' });
      if (!audit) return { orderId, environment: 'sandbox' as const, refund: null };
      const { row, receipt, receiptLinked } = audit;
      const pdfIntegrity = receipt && receiptLinked ? await bookingPdfIntegrity(store, receipt) : 'not_ready';
      return { orderId, environment: 'sandbox' as const, refund: {
        id: row.id, currency: 'LKR' as const, amountMinor: row.amountMinor,
        chargeCurrency: row.chargeCurrency, chargeAmountMinor: row.chargeAmountMinor,
        receiptId: receipt?.id ?? null, receiptLinked, pdfIntegrity,
      } };
    }

    @Post(':id/reconciliation/stripe-review-refund')
    @HttpCode(200)
    @Header('Cache-Control', 'private, no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiBody({ schema: schema(reviewedRefundCommand) })
    @ApiOkResponse({ schema: schema(reviewedRefund) })
    async reconcileReviewedCaptureRefund(@Req() req: Request, @Param('id') rawId: string, @Body() raw: unknown) {
      if (!isWebOrigin(config, req.get('Origin')) || req.get('Sec-Fetch-Site') === 'cross-site' || !req.is('application/json')) {
        throw new PublicError(403, 'ORIGIN_REJECTED', 'Open StageLink in its own browser tab and try again.');
      }
      const actor = await assertAdmin(req);
      profiles.checkCsrf(actor, req.get('X-CSRF-Token'));
      const orderId = parse(uuid, rawId);
      const command = parse(reviewedRefundCommand, raw);
      const order = await checkout(db, orderId);
      const booking = await db.booking.findUniqueOrThrow({ where: { id: order.bookingId },
        select: { id: true, customerId: true, providerId: true } });
      requireRecentIndependentAdmin(actor, booking);
      const existing = await db.stripeReviewedCaptureRefund.findUnique({ where: { orderId } });
      if (existing) return verifyRefundRetry(existing, command);
      const capture = reviewedStripeAttempt(order);
      if (!capture) throw unavailableReviewedRefund();
      const key = config.STRIPE_TEST_SECRET_KEY;
      const observed = await observe(order, actor.user.id);
      if (!key || observed.status !== 'captured' || !('charge' in observed) || !observed.charge.id ||
        observed.charge.amount_refunded !== observed.charge.amount_captured || !await readConfirmedStripeRefund(key, {
          id: command.refundId, paymentIntentId: observed.paymentIntentId, chargeId: observed.charge.id,
          currency: observed.charge.currency, amountMinor: observed.charge.amount_captured,
        })) throw unavailableReviewedRefund();
      const { charge, paymentIntentId } = observed;
      const chargeId = charge.id!;
      const chargeCurrency = charge.currency.toUpperCase();
      const chargeAmountMinor = charge.amount_captured;

      return db.$transaction(async tx => {
        const admin = await profiles.actor(tx, actor, undefined, true);
        profiles.verified(admin);
        await lockBooking(tx, booking.id);
        await lockPaymentOrder(tx, orderId);
        requireRecentIndependentAdmin(admin, booking);
        const duplicate = await tx.stripeReviewedCaptureRefund.findUnique({ where: { orderId } });
        if (duplicate) return verifyRefundRetry(duplicate, command);
        const current = await checkout(tx, orderId);
        if (!sameProviderReference(order, current) || reviewedStripeAttempt(current)?.journalId !== capture.journalId) {
          throw unavailableReviewedRefund();
        }
        const fund = { currency: 'LKR', purpose: current.purpose === 'deposit' ? 'deposit' as const : 'service' as const };
        const held = await openAccount(tx, { ...fund, scope: 'sandbox:review:' + orderId, kind: 'available' });
        const amount = BigInt(current.amountMinor);
        if (await postedBalance(tx, held.id) !== amount) throw unavailableReviewedRefund();
        const clearing = await openAccount(tx, { ...fund, scope: captureGateways.stripe.clearingScope, kind: 'clearing' });
        const journalId = await postJournal(tx, { ...fund, source: stripeReviewedRefundSource, reference: command.refundId }, [
          { accountId: held.id, amountMinor: -amount }, { accountId: clearing.id, amountMinor: amount },
        ]);
        const row = await tx.stripeReviewedCaptureRefund.create({ data: {
          orderId, actorId: admin.user.id, captureId: capture.journalId, journalId, providerRefundId: command.refundId,
          providerPaymentIntentId: paymentIntentId, providerChargeId: chargeId, amountMinor: current.amountMinor,
          chargeCurrency, chargeAmountMinor, reason: command.reason, observedAt: await databaseNow(tx),
        } });
        const original = await tx.bookingDocument.findUnique({ where: {
          bookingId_kind_sourceId: { bookingId: booking.id, kind: 'receipt', sourceId: capture.journalId },
        }, select: { snapshot: true } });
        const snapshot = documentSnapshot.safeParse(original?.snapshot).data;
        const issuer = snapshot?.kind === 'receipt' && snapshot.version === 1 && snapshot.disposition === 'review' &&
          snapshot.orderId === orderId && snapshot.gateway === 'Stripe' && snapshot.purpose === current.purpose &&
          snapshot.amountMinor === current.amountMinor ? snapshot.issuer : undefined;
        const posting = await tx.journalTransaction.findUniqueOrThrow({ where: { id: journalId }, select: { postedAt: true } });
        await issueDocument(tx, booking.id, journalId, { version: 2, kind: 'receipt', issuedAt: posting.postedAt!.toISOString(),
          orderId, amountMinor: current.amountMinor, purpose: current.purpose, disposition: 'refunded', gateway: 'Stripe',
          refundContext: 'capture_review', refundExecutionId: row.id, journalId,
          ...(chargeCurrency !== 'LKR' ? { stripeAmount: stripeCurrencyOption.parse({ currency: chargeCurrency, amountMinor: chargeAmountMinor }) } : {}),
        }, issuer);
        await notifyUsers(tx, [booking.customerId, booking.providerId], 'payment', booking.id, 'stripe-review-refund:' + row.id);
        return presentReviewedRefund(row);
      });
    }
  }
  return PaymentReconciliationController;
}
