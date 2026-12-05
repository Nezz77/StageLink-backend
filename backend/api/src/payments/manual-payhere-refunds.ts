import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import type { ManualPayHereRefundEvidence, Prisma } from '../../../generated/prisma/client.js';
import { issueDocument } from '../../../shared/booking-documents.js';
import { databaseNow } from '../../../shared/database-clock.js';
import { makePayHereSandboxClient } from '../../../shared/payments/reconciliation.js';
import { PublicError } from '../auth/errors.js';
import type { AuthService, Identity } from '../auth/service.js';
import { lockBooking, maxMinor, paymentBlocked } from '../bookings/lifecycle.js';
import { ProfileService } from '../profiles/service.js';
import { lockPaymentOrder } from './capture.js';
import { parse, schema, uuid } from './orders.js';
import { findReservedFunds, lockPayHereRefundPayment, payHereRefundCapture, refundTarget, requireRecentIndependentAdmin, settleRefund, type RefundKey } from './refund-reservations.js';

const positive = z.number().int().positive().max(maxMinor);
const record = z.object({
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('deposit_claim'), claimId: uuid }).strict(),
    z.object({ kind: z.literal('arbitration'), arbitrationId: uuid }).strict(),
  ]),
  requestKey: uuid,
  recipientId: uuid,
  amountMinor: positive,
  transferReference: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/),
}).strict();
const decision = z.enum(['flagged', 'confirmed']);
const review = z.object({ evidenceId: uuid, decision, reason: z.string().trim().min(10).max(500) }).strict();
export const manualPayHereRefundState = z.enum(['awaiting_review', 'review_required', 'settled']);
const view = z.object({
  id: uuid, orderId: uuid, claimId: uuid.nullable(), arbitrationId: uuid.nullable(), revision: positive,
  amountMinor: positive, currency: z.literal('LKR'), mode: z.literal('sandbox'), transferReference: z.string(),
  state: manualPayHereRefundState, recordedBy: uuid, recordedAt: z.iso.datetime(), reviewedBy: uuid.nullable(),
  reviewedAt: z.iso.datetime().nullable(), reviewReason: review.shape.reason.nullable(), settlementId: uuid.nullable(),
});
const history = z.object({ items: z.array(view), nextRevision: positive.nullable() });

export function manualPayHereRefundStatus(row: Pick<ManualPayHereRefundEvidence, 'decision' | 'settlementId'>) {
  if (row.settlementId) return 'settled';
  return row.decision === 'flagged' ? 'review_required' : 'awaiting_review';
}

export const latestManualPayHereRefund = {
  orderBy: { revision: 'desc' }, take: 1, select: { decision: true, settlementId: true },
} as const;

function present(row: ManualPayHereRefundEvidence) {
  const { id, orderId, damageClaimId, arbitrationId, revision, amountMinor, transferReference, recordedBy, recordedAt,
    reviewedBy, reviewedAt, reviewReason, settlementId } = row;
  return { id, orderId, claimId: damageClaimId, arbitrationId, revision, amountMinor, transferReference, recordedBy,
    recordedAt: recordedAt.toISOString(), reviewedBy, reviewedAt: reviewedAt?.toISOString() ?? null, reviewReason, settlementId,
    state: manualPayHereRefundStatus(row), currency: 'LKR' as const, mode: 'sandbox' as const };
}

function evidenceTarget(row: ManualPayHereRefundEvidence): RefundKey {
  return row.damageClaimId ? { claimId: row.damageClaimId } : { arbitrationId: row.arbitrationId!, orderId: row.orderId };
}

const unavailable = () => new PublicError(409, 'MANUAL_PAYHERE_REFUND_NOT_ELIGIBLE', 'An approved partial PayHere sandbox refund with an available reservation is required.');
const stale = () => new PublicError(409, 'MANUAL_PAYHERE_EVIDENCE_CHANGED', 'Reload the current refund evidence before continuing.');

async function eligiblePartial(tx: Prisma.TransactionClient, key: RefundKey, orderId: string) {
  const target = await refundTarget(tx, key);
  const captured = payHereRefundCapture(target);
  if (!captured || captured.order.id !== orderId || captured.order.status !== 'paid' ||
    target.amountMinor >= captured.order.amountMinor || !target.reservationId ||
    await paymentBlocked(tx, target.booking.id, false)) throw unavailable();
  await lockPayHereRefundPayment(tx, captured.paymentId);
  if (await tx.payHereRefundExecution.count({ where: { OR: [{ paymentId: captured.paymentId }, { orderId }] } }) ||
    await tx.manualPayHereRefundEvidence.count({ where: { paymentId: captured.paymentId, orderId: { not: orderId } } })) throw unavailable();
  const reserved = await findReservedFunds(tx, target.reservationId, target.reserve, target.amountMinor, target.reserveAmountMinor);
  if (!reserved) throw unavailable();
  return { ...target, ...captured, reservationId: target.reservationId, reserved };
}

export function makeManualPayHereRefundController(auth: AuthService) {
  const db = auth.deps.db;
  const profiles = new ProfileService(auth);
  const config = auth.config;
  const payHere = makePayHereSandboxClient(config.PAYHERE_SANDBOX_RETRIEVAL_APP_ID, config.PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET);

  async function admin(req: Request) {
    const actor = await auth.authenticate(req.get('Authorization'));
    if (actor.session.activeRole !== 'admin') throw new PublicError(403, 'ROLE_FORBIDDEN', 'Administrator access is required.');
    profiles.verified(actor);
    return actor;
  }

  async function mutation(req: Request) {
    if (req.get('Origin') !== config.WEB_ORIGIN || req.get('Sec-Fetch-Site') === 'cross-site' || !req.is('application/json')) {
      throw new PublicError(403, 'ORIGIN_REJECTED', 'Open StageLink in its own browser tab and try again.');
    }
    const actor = await admin(req);
    profiles.checkCsrf(actor, req.get('X-CSRF-Token'));
    if (config.PAYHERE_SANDBOX_MANUAL_REFUND_RECONCILIATION !== 'true') {
      throw new PublicError(503, 'MANUAL_PAYHERE_REFUNDS_DISABLED', 'Manual PayHere sandbox refund reconciliation is unavailable.');
    }
    return actor;
  }

  async function bookingFor(tx: Prisma.TransactionClient, orderId: string) {
    const order = await tx.paymentOrder.findUnique({
      where: { id: orderId }, select: { booking: { select: { id: true, customerId: true, providerId: true } } },
    });
    if (!order) throw new PublicError(404, 'PAYMENT_ORDER_NOT_FOUND', 'This payment order is unavailable.');
    return order.booking;
  }

  function transact<T>(actor: Identity, orderId: string, work: (tx: Prisma.TransactionClient, actorId: string, now: Date) => Promise<T>) {
    return db.$transaction(async tx => {
      const current = await profiles.actor(tx, actor, undefined, true);
      profiles.verified(current);
      const booking = await bookingFor(tx, orderId);
      await lockBooking(tx, booking.id);
      await lockPaymentOrder(tx, orderId);
      const now = await databaseNow(tx);
      requireRecentIndependentAdmin(current, booking, now.getTime());
      return work(tx, current.user.id, now);
    });
  }

  @ApiTags('Manual PayHere sandbox refunds')
  @ApiBearerAuth()
  @Controller('admin/payment-orders/:orderId/manual-payhere-refunds')
  class ManualPayHereRefundController {
    @Get()
    @Header('Cache-Control', 'no-store')
    @ApiParam({ name: 'orderId', format: 'uuid' })
    @ApiQuery({ name: 'beforeRevision', required: false, type: Number })
    @ApiOkResponse({ schema: schema(history) })
    async read(@Req() req: Request, @Param('orderId') rawId: string, @Query('beforeRevision') rawBefore?: string) {
      const actor = await admin(req);
      const orderId = parse(uuid, rawId);
      requireRecentIndependentAdmin(actor, await bookingFor(db, orderId), (await databaseNow(db)).getTime());
      const before = rawBefore === undefined ? undefined : parse(z.coerce.number().pipe(positive), rawBefore);
      const rows = await db.manualPayHereRefundEvidence.findMany({
        where: { orderId, ...(before !== undefined && { revision: { lt: before } }) },
        orderBy: { revision: 'desc' }, take: 31,
      });
      return { items: rows.slice(0, 30).map(present), nextRevision: rows.length > 30 ? rows[29]!.revision : null };
    }

    @Post()
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    @ApiParam({ name: 'orderId', format: 'uuid' })
    @ApiBody({ schema: schema(record) })
    @ApiOkResponse({ schema: schema(view) })
    async record(@Req() req: Request, @Param('orderId') rawId: string, @Body() body: unknown) {
      const actor = await mutation(req);
      const orderId = parse(uuid, rawId);
      const input = parse(record, body);
      const transferReference = input.transferReference.toUpperCase();
      const claimId = input.target.kind === 'deposit_claim' ? input.target.claimId : null;
      const arbitrationId = input.target.kind === 'arbitration' ? input.target.arbitrationId : null;
      const key = claimId ? { claimId } : { arbitrationId: arbitrationId!, orderId };

      return transact(actor, orderId, async (tx, actorId, now) => {
        if ((await bookingFor(tx, orderId)).customerId !== input.recipientId) throw unavailable();
        const existing = await tx.manualPayHereRefundEvidence.findUnique({ where: { orderId_requestKey: { orderId, requestKey: input.requestKey } } });
        if (existing) {
          if (existing.recordedBy !== actorId || existing.amountMinor !== input.amountMinor ||
            existing.transferReference !== transferReference || existing.damageClaimId !== claimId ||
            existing.arbitrationId !== arbitrationId) throw stale();
          return present(existing);
        }
        const previous = await tx.manualPayHereRefundEvidence.findFirst({ where: { orderId }, orderBy: { revision: 'desc' } });
        if (previous && previous.decision !== 'flagged') throw stale();
        const target = await eligiblePartial(tx, key, orderId);
        if (input.amountMinor !== target.amountMinor || (previous && (previous.paymentId !== target.paymentId ||
          previous.reservationId !== target.reservationId || previous.damageClaimId !== claimId ||
          previous.arbitrationId !== arbitrationId))) throw unavailable();
        const saved = await tx.manualPayHereRefundEvidence.createMany({
          data: {
            orderId, revision: (previous?.revision ?? 0) + 1, requestKey: input.requestKey,
            damageClaimId: claimId, arbitrationId, reservationId: target.reservationId, paymentId: target.paymentId,
            amountMinor: target.amountMinor, transferReference, recordedBy: actorId, recordedAt: now,
          },
          skipDuplicates: true,
        });
        if (!saved.count) throw new PublicError(409, 'MANUAL_PAYHERE_REFERENCE_USED', 'This transfer reference has already been recorded.');
        return present(await tx.manualPayHereRefundEvidence.findUniqueOrThrow({ where: { transferReference } }));
      });
    }

    @Post('review')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    @ApiParam({ name: 'orderId', format: 'uuid' })
    @ApiBody({ schema: schema(review) })
    @ApiOkResponse({ schema: schema(view) })
    async review(@Req() req: Request, @Param('orderId') rawId: string, @Body() body: unknown) {
      const actor = await mutation(req);
      const orderId = parse(uuid, rawId);
      const input = parse(review, body);
      requireRecentIndependentAdmin(actor, await bookingFor(db, orderId), (await databaseNow(db)).getTime());
      const row = await db.manualPayHereRefundEvidence.findFirst({ where: { id: input.evidenceId, orderId } });
      if (!row) throw stale();
      if (row.recordedBy === actor.user.id) throw new PublicError(403, 'MANUAL_PAYHERE_INDEPENDENT_REVIEW_REQUIRED', 'A different administrator must review this transfer evidence.');
      let observed: { attemptId: string; paymentId: string; at: Date } | undefined;
      if (row.decision === null && input.decision === 'confirmed') {
        const target = await refundTarget(db, evidenceTarget(row));
        const capture = payHereRefundCapture(target);
        if (!capture || capture.order.id !== orderId || capture.paymentId !== row.paymentId ||
          target.amountMinor !== row.amountMinor || target.reservationId !== row.reservationId) throw unavailable();
        await auth.limits.check('reconciliation-admin', actor.user.id, 10, 60);
        await auth.limits.check('reconciliation-gateway', 'payhere', 4, 10);
        const retrieved = await payHere.observe({ id: capture.attemptId, amountMinor: capture.order.amountMinor });
        if (retrieved.status !== 'captured' || retrieved.paymentReference !== capture.paymentId) throw unavailable();
        observed = { attemptId: capture.attemptId, paymentId: capture.paymentId, at: await databaseNow(db) };
      }

      return transact(actor, orderId, async (tx, actorId, now) => {
        const current = await tx.manualPayHereRefundEvidence.findUniqueOrThrow({ where: { id: row.id } });
        if (current.decision !== null) {
          if (current.reviewedBy !== actorId || current.decision !== input.decision || current.reviewReason !== input.reason) throw stale();
          return present(current);
        }
        let settlementId: string | null = null;
        if (input.decision === 'confirmed') {
          const target = await eligiblePartial(tx, evidenceTarget(current), orderId);
          if (!observed || now.getTime() - observed.at.getTime() > 30_000 || target.attemptId !== observed.attemptId ||
            target.paymentId !== observed.paymentId || target.paymentId !== current.paymentId ||
            target.amountMinor !== current.amountMinor || target.reservationId !== current.reservationId) throw unavailable();
          settlementId = await settleRefund(tx, target.booking, target.reserved, 'payhere-manual', current.id, current.id, current.amountMinor);
          const { postedAt } = await tx.journalTransaction.findUniqueOrThrow({ where: { id: settlementId }, select: { postedAt: true } });
          if (!postedAt) throw unavailable();
          await issueDocument(tx, target.booking.id, settlementId, {
            kind: 'receipt', version: 2, disposition: 'refunded', issuedAt: postedAt.toISOString(), purpose: target.order.purpose,
            amountMinor: current.amountMinor, gateway: 'PayHere', orderId, refundExecutionId: current.id,
            journalId: settlementId, refundContext: current.damageClaimId ? 'deposit_claim' : 'arbitration', refundMethod: 'manual_bank',
          });
        }
        return present(await tx.manualPayHereRefundEvidence.update({
          where: { id: current.id }, data: {
            decision: input.decision, reviewedBy: actorId, reviewedAt: now, reviewReason: input.reason,
            captureObservedAt: observed?.at ?? null, settlementId,
          },
        }));
      });
    }
  }
  return ManualPayHereRefundController;
}
