import { isWebOrigin } from '../../../shared/config.js';
import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Request } from 'express';
import { z } from 'zod';
import type { Prisma, StripeBankPayoutSettlement, StripePayoutTransfer } from '../../../generated/prisma/client.js';
import { databaseNow } from '../../../shared/database-clock.js';
import { postedBalance } from '../../../shared/payments/journal.js';
import { checkStripeBankPayout, checkStripeBankReversal, stripeBankPayoutCheck, stripeBankPayoutEvidence, stripeBankPayoutId, stripeBankSettlementAudit } from '../../../shared/payments/stripe-bank-payouts.js';
import { readStripeTestAccounts, supportsAutomaticLkrBankPayout } from '../../../shared/payments/stripe-capabilities.js';
import { processStripePayoutTransfer, stripeTransferRejection, verifyStripeTransferCapture } from '../../../shared/payments/stripe-transfers.js';
import { PublicError } from '../auth/errors.js';
import type { AuthService, Identity } from '../auth/service.js';
import { lockBooking } from '../bookings/lifecycle.js';
import { ProfileService } from '../profiles/service.js';
import { parse, schema, uuid } from './orders.js';
import { approvedStripeArbitration, approvedStripeDeduction, assertPayoutProvider, payoutBlocked, payoutPostingSelect, payoutReservationAccount, stripePayoutCapture, stripePayoutCaptureInclude } from './payout-eligibility.js';
import { reconcileBankSettlement } from './stripe-bank-payout-settlement.js';
import { auditStripeBankSettlement, matchesStripeTransferPosting } from './stripe-bank-payout-audit.js';
import { recordConfirmedStripeTransfer } from './stripe-transfer-settlement.js';
import { assertNoManualSandboxPayout } from './manual-sandbox-payouts.js';

const command = z.object({
  reconcileOnly: z.boolean().optional(), retryOfTransferId: uuid.optional(),
}).strict().refine(input => !input.reconcileOnly || !input.retryOfTransferId, 'Choose reconciliation or an authorized retry.');
const authorizeCommand = z.object({ transferId: uuid, reason: z.string().trim().min(10).max(500) }).strict();
const authorizationView = z.object({ transferId: uuid, payoutId: uuid, actorId: uuid, reason: z.string(), createdAt: z.iso.datetime() });
const bankSettlementCommand = z.object({ bankPayoutId: stripeBankPayoutId }).strict();
const bankSettlementView = z.object({
  id: uuid, transferId: uuid, bankPayoutId: stripeBankPayoutId, balanceTransactionId: z.string().nullable(),
  journalId: uuid.nullable(), reversalJournalId: uuid.nullable(), actorId: uuid, reviewActorId: uuid.nullable(),
  state: z.enum(['settled', 'review_required']), reviewReason: z.enum(['bank_payout_failed', 'transfer_reversed']).nullable(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
});
const view = z.object({
  id: uuid, payoutId: uuid, destinationLinkId: uuid, amountMinor: z.number().int().positive(), currency: z.literal('LKR'),
  attempt: z.number().int().positive(), retryAuthorization: authorizationView.nullable(),
  reversedMinor: z.number().int().nonnegative(),
  state: z.enum(['processing', 'uncertain', 'transferred', 'review_required', 'rejected']),
  rejection: stripeTransferRejection.nullable(),
  providerTransferId: z.string().nullable(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
});
const investigationEventLimit = 20;
const investigationView = z.object({
  transfer: view,
  latestAttempt: z.boolean(),
  leaseExpiresAt: z.iso.datetime().nullable(),
  transferJournalId: uuid.nullable(),
  originalGrossReserveMinor: z.number().int().positive(),
  postedReserveMinor: z.string().regex(/^-?\d+$/).nullable(),
  payoutBlocked: z.boolean(),
  reconciliationConfigured: z.boolean(),
  events: z.array(z.object({
    id: z.string(), type: z.string(), observedReversedMinor: z.number().int().nonnegative(),
    createdAt: z.iso.datetime(), receivedAt: z.iso.datetime(),
  })).max(investigationEventLimit),
  hasOlderEvents: z.boolean(),
  checkedAt: z.iso.datetime(),
});

const payoutInclude = {
  manualSandboxPayouts: { select: { id: true }, take: 1 },
  stripeTransfers: { include: { destination: true }, orderBy: { attempt: 'desc' }, take: 2 },
  booking: { select: { customerId: true, providerId: true, targetKind: true } },
} satisfies Prisma.PayoutOrderInclude;

function presentAuthorization(row: StripePayoutTransfer) {
  if (!row.retryAuthorizedAt || !row.retryAuthorizedBy || !row.retryReason) return null;
  return {
    transferId: row.id, payoutId: row.payoutId, actorId: row.retryAuthorizedBy,
    reason: row.retryReason, createdAt: row.retryAuthorizedAt.toISOString(),
  };
}

function present(row: StripePayoutTransfer, now: Date) {
  const { id, payoutId, destinationLinkId, amountMinor, attempt, reversedMinor, status, providerTransferId, createdAt, updatedAt } = row;
  return {
    id, payoutId, destinationLinkId, amountMinor, attempt, retryAuthorization: presentAuthorization(row),
    rejection: row.rejectionCode === 'balance_insufficient' && row.rejectionRequestId
      ? { code: row.rejectionCode, requestId: row.rejectionRequestId } : null,
    reversedMinor, currency: 'LKR' as const, providerTransferId,
    state: row.leaseUntil && row.leaseUntil > now ? 'processing' : status,
    createdAt: createdAt.toISOString(), updatedAt: updatedAt.toISOString(),
  };
}

function presentBankSettlement(row: StripeBankPayoutSettlement) {
  return {
    ...row, state: row.reviewReason ? 'review_required' : 'settled',
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
  };
}

function notEligible() {
  return new PublicError(409, 'STRIPE_TRANSFER_NOT_ELIGIBLE', 'Check the payout reservation, destination and Stripe test evidence.');
}

async function loadPayout(tx: Prisma.TransactionClient, id: string) {
  const row = await tx.payoutOrder.findUnique({ where: { id }, include: payoutInclude });
  if (!row) throw new PublicError(404, 'PAYOUT_NOT_FOUND', 'This payout reservation is unavailable.');
  return row;
}

type Payout = Awaited<ReturnType<typeof loadPayout>>;

function bankTransfer(payout: Payout) {
  const [transfer] = payout.stripeTransfers;
  if (!transfer?.providerTransferId || !transfer.journalId || transfer.status !== 'transferred' || transfer.reversedMinor !== 0 ||
    transfer.amountMinor !== payout.netMinor || transfer.destination.providerId !== payout.providerId ||
    transfer.destination.destinationRevision !== payout.destinationRevision || payout.providerId !== payout.booking.providerId) return null;
  return {
    transfer,
    evidenceTarget: {
      id: transfer.id, amountMinor: transfer.amountMinor, providerTransferId: transfer.providerTransferId,
      destinationLinkId: transfer.destinationLinkId, journalId: transfer.journalId, reservedAccountId: transfer.reservedAccountId,
      stripeAccountId: transfer.destination.stripeAccountId, platformAccountId: transfer.destination.platformAccountId,
    },
  };
}

function transferTarget(payout: Payout, retryOfTransferId?: string) {
  const [latest, previous] = payout.stripeTransfers;
  if (!retryOfTransferId) return { existing: latest, retryOf: null };
  if (latest?.id === retryOfTransferId && latest.retryAuthorizedAt) return { existing: null, retryOf: latest };
  if (previous?.id === retryOfTransferId && previous.retryAuthorizedAt) return { existing: latest, retryOf: null };
  throw new PublicError(409, 'STRIPE_RETRY_NOT_AUTHORIZED', 'Review the latest transfer attempt before retrying.');
}

function returnWithoutClaim(row: StripePayoutTransfer, input: z.infer<typeof command>, now: Date) {
  return row.status === 'rejected' || row.retryAuthorizedAt !== null || (row.leaseUntil !== null && row.leaseUntil > now) ||
    (!input.reconcileOnly && (row.status !== 'uncertain' || (row.attempt > 1 && !input.retryOfTransferId)));
}

function requireOperator(actor: Identity, payout: Payout) {
  if ([payout.booking.customerId, payout.providerId].includes(actor.user.id)) {
    throw new PublicError(403, 'SELF_REVIEW_FORBIDDEN', 'Another administrator must execute this transfer.');
  }
  if (Date.now() - actor.session.createdAt.getTime() >= 15 * 60_000) {
    throw new PublicError(403, 'RECENT_LOGIN_REQUIRED', 'Sign in again before managing the transfer.');
  }
}

async function submissionEvidence(tx: Prisma.TransactionClient, payout: Payout) {
  if (payout.netMinor <= 0 || payout.providerId !== payout.booking.providerId) return null;
  const [blocked, link] = await Promise.all([
    payoutBlocked(tx, payout.bookingId, payout.arbitrationId),
    tx.stripePayoutDestinationLink.findFirst({
      where: { providerId: payout.providerId, destinationRevision: payout.destinationRevision, endedAt: null },
    }),
  ]);
  if (blocked || !link) return null;

  if (payout.arbitrationId) {
    const award = await approvedStripeArbitration(tx, payout.arbitrationId, payout.bookingId);
    if (!award || payout.netMinor !== award.decision.payoutMinor || payout.platformFeeMinor !== award.decision.feeMinor ||
      payout.grossMinor !== award.decision.payoutMinor + award.decision.feeMinor) return null;
    return { link, captures: award.captures };
  }

  if (payout.damageClaimId) {
    const deduction = await approvedStripeDeduction(tx, payout.damageClaimId, payout.bookingId);
    if (!deduction || payout.grossMinor !== deduction.amountMinor || payout.netMinor !== deduction.amountMinor ||
      payout.platformFeeMinor !== 0) return null;
    return { link, captures: [deduction.capture] };
  }

  const [completion, orders] = await Promise.all([
    tx.bookingCompletion.findUnique({ where: { bookingId: payout.bookingId } }),
    tx.paymentOrder.findMany({
      where: { bookingId: payout.bookingId, purpose: { in: ['advance', 'balance'] } }, orderBy: { purpose: 'asc' },
      include: stripePayoutCaptureInclude,
    }),
  ]);
  if (!completion?.verifiedAt ||
    completion.advanceMinor + completion.balanceMinor !== payout.grossMinor ||
    completion.platformFeeMinor !== payout.platformFeeMinor ||
    payout.netMinor !== payout.grossMinor - payout.platformFeeMinor) return null;

  const amounts = { advance: completion.advanceMinor, balance: completion.balanceMinor, deposit: 0 };
  if (orders.length !== (amounts.balance > 0 ? 2 : 1)) return null;
  const captures = [];
  for (const order of orders) {
    const capture = stripePayoutCapture(order, amounts[order.purpose]);
    if (!capture) return null;
    captures.push(capture);
  }
  return { link, captures };
}

async function validProvider(tx: Prisma.TransactionClient, payout: Payout) {
  try {
    await assertPayoutProvider(tx, payout.booking, payout.destinationRevision);
    return true;
  } catch (error) {
    if (error instanceof PublicError && ['DESTINATION_NOT_APPROVED', 'PAYOUT_PROVIDER_VERIFICATION_REQUIRED'].includes(error.code)) return false;
    throw error;
  }
}

export function makeStripePayoutTransfersController(auth: AuthService) {
  const db = auth.deps.db;
  const config = auth.config;
  const profiles = new ProfileService(auth);

  async function admin(req: Request) {
    const actor = await auth.authenticate(req.get('Authorization'));
    if (actor.session.activeRole !== 'admin') throw new PublicError(403, 'ROLE_FORBIDDEN', 'Administrator access is required.');
    profiles.verified(actor);
    return actor;
  }

  async function operatorRequest(req: Request) {
    if (!isWebOrigin(config, req.get('Origin')) || req.get('Sec-Fetch-Site') === 'cross-site' || !req.is('application/json')) {
      throw new PublicError(403, 'ORIGIN_REJECTED', 'Open StageLink in its own browser tab and try again.');
    }
    const actor = await admin(req);
    profiles.checkCsrf(actor, req.get('X-CSRF-Token'));
    return actor;
  }

  async function lockPayout(tx: Prisma.TransactionClient, source: Payout, actor: Identity) {
    for (const userId of [...new Set([actor.user.id, source.providerId])].sort()) {
      await tx.$queryRaw`SELECT id FROM auth_users WHERE id=${userId}::uuid FOR UPDATE`;
    }
    const operator = await profiles.actor(tx, actor, undefined, true);
    profiles.verified(operator);
    await lockBooking(tx, source.bookingId);
    const payout = await loadPayout(tx, source.id);
    requireOperator(operator, payout);
    return { payout, operator };
  }

  async function readBankEvidence(actor: Identity, payout: Payout, bankPayoutId: string) {
    const attempt = bankTransfer(payout);
    if (!attempt) {
      throw new PublicError(409, 'STRIPE_BANK_PAYOUT_NOT_ELIGIBLE', 'Review the recorded transfer and its approved destination.');
    }
    const key = config.STRIPE_TEST_SECRET_KEY;
    if (!key) throw new PublicError(503, 'STRIPE_TRANSFERS_DISABLED', 'Stripe test transfer verification is unavailable.');
    await auth.limits.check('stripe-bank-payout-admin', actor.user.id, 10, 60);
    await auth.limits.check('stripe-bank-payout-shared', 'shared', 20, 60);
    const { payoutFailed, ...evidence } = await checkStripeBankPayout(key, attempt.evidenceTarget, bankPayoutId);
    return { attempt, evidence, payoutFailed };
  }

  @ApiTags('Stripe test payout transfers')
  @ApiBearerAuth()
  @Controller('admin/payouts/:id/stripe-transfer')
  class StripePayoutTransfersController {
    @Get()
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(z.object({ transfer: view.nullable() })) })
    async read(@Req() req: Request, @Param('id') rawId: string) {
      await admin(req);
      const payout = await loadPayout(db, parse(uuid, rawId));
      const latest = payout.stripeTransfers[0];
      return { transfer: latest ? present(latest, await databaseNow(db)) : null };
    }

    @Get('bank-payout')
    @Header('Cache-Control', 'no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiQuery({ name: 'bankPayoutId', type: String })
    @ApiOkResponse({ schema: schema(stripeBankPayoutCheck) })
    async bankPayout(@Req() req: Request, @Param('id') rawId: string, @Query('bankPayoutId') rawBankPayoutId: unknown) {
      const actor = await admin(req);
      const bankPayoutId = parse(stripeBankPayoutId, rawBankPayoutId);
      const payout = await loadPayout(db, parse(uuid, rawId));
      const { attempt, evidence } = await readBankEvidence(actor, payout, bankPayoutId);
      const { id: transferId, stripeAccountId } = attempt.evidenceTarget;
      const reference = { transferId, bankPayoutId, stripeAccountId };
      const current = bankTransfer(await loadPayout(db, payout.id));
      if (!isDeepStrictEqual(current?.evidenceTarget, attempt.evidenceTarget)) {
        return { ...reference, status: 'review_required', stripePayoutStatus: null, balanceTransactionId: null };
      }
      return { ...reference, ...evidence };
    }

    @Get('bank-settlements')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(z.object({ settlements: z.array(bankSettlementView) })) })
    async bankSettlements(@Req() req: Request, @Param('id') rawId: string) {
      await admin(req);
      const payout = await loadPayout(db, parse(uuid, rawId));
      const rows = await db.stripeBankPayoutSettlement.findMany({
        where: { transfer: { payoutId: payout.id } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20,
      });
      return { settlements: rows.map(presentBankSettlement) };
    }

    @Get('bank-settlements/:settlementId/audit')
    @Header('Cache-Control', 'private, no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiParam({ name: 'settlementId', format: 'uuid' })
    @ApiQuery({ name: 'verifyProvider', required: false, enum: ['true', 'false'] })
    @ApiOkResponse({ schema: schema(stripeBankSettlementAudit) })
    async bankSettlementAudit(
      @Req() req: Request, @Param('id') rawId: string, @Param('settlementId') rawSettlementId: string,
      @Query('verifyProvider') rawVerifyProvider: unknown,
    ) {
      const actor = await admin(req);
      const payoutId = parse(uuid, rawId);
      const settlementId = parse(uuid, rawSettlementId);
      const verifyProvider = parse(z.enum(['true', 'false']).optional(), rawVerifyProvider) === 'true';
      const readAudit = () => db.$transaction(async tx => {
        const payout = await loadPayout(tx, payoutId);
        return auditStripeBankSettlement(tx, payout, settlementId);
      }, { isolationLevel: 'RepeatableRead' });
      const original = await readAudit();
      if (!verifyProvider || !original.reversalEvidence) return original.audit;

      const key = config.STRIPE_TEST_SECRET_KEY;
      if (!key) return { ...original.audit, providerReversalStatus: 'unavailable' };
      await auth.limits.check('stripe-bank-reversal-audit-admin', actor.user.id, 10, 60);
      await auth.limits.check('stripe-bank-reversal-audit-shared', 'shared', 20, 60);
      const providerReversalStatus = await checkStripeBankReversal(key, original.reversalEvidence);
      await admin(req);
      const current = await readAudit();
      return { ...current.audit, providerReversalStatus: isDeepStrictEqual(current, original) ? providerReversalStatus : 'changed' };
    }

    @Post('bank-settlements')
    @HttpCode(200)
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiBody({ schema: schema(bankSettlementCommand) })
    @ApiOkResponse({ schema: schema(z.object({ evidence: stripeBankPayoutEvidence, settlement: bankSettlementView.nullable() })) })
    async settleBankPayout(@Req() req: Request, @Param('id') rawId: string, @Body() raw: unknown) {
      const actor = await operatorRequest(req);
      const { bankPayoutId } = parse(bankSettlementCommand, raw);
      const source = await loadPayout(db, parse(uuid, rawId));
      requireOperator(actor, source);
      const { attempt, evidence, payoutFailed } = await readBankEvidence(actor, source, bankPayoutId);
      const settlement = await db.$transaction(async tx => {
        const { payout, operator } = await lockPayout(tx, source, actor);
        const current = bankTransfer(payout);
        if (!current || !isDeepStrictEqual(current.evidenceTarget, attempt.evidenceTarget)) {
          throw new PublicError(409, 'STRIPE_BANK_PAYOUT_NOT_ELIGIBLE', 'The Stripe transfer changed. Review its current state.');
        }
        const [reserve, journal] = await Promise.all([
          payoutReservationAccount(tx, payout),
          tx.journalTransaction.findUnique({ where: { id: current.evidenceTarget.journalId }, select: payoutPostingSelect }),
        ]);
        if (!reserve || !matchesStripeTransferPosting(payout, { ...current.transfer, journal }, reserve)) {
          throw new PublicError(409, 'STRIPE_BANK_SETTLEMENT_NOT_ELIGIBLE', 'Review the Stripe transfer journal and payout reserve.');
        }
        return reconcileBankSettlement(tx, payout, current.transfer, reserve, bankPayoutId, { ...evidence, payoutFailed }, operator.user.id);
      });
      return { evidence, settlement: settlement ? presentBankSettlement(settlement) : null };
    }

    @Get('attempts')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(z.object({ attempts: z.array(view) })) })
    async attempts(@Req() req: Request, @Param('id') rawId: string) {
      await admin(req);
      const payout = await loadPayout(db, parse(uuid, rawId));
      const attempts = await db.stripePayoutTransfer.findMany({
        where: { payoutId: payout.id }, orderBy: { attempt: 'desc' }, take: 20,
      });
      const now = await databaseNow(db);
      return { attempts: attempts.map(attempt => present(attempt, now)) };
    }

    @Get('attempts/:attemptId/investigation')
    @Header('Cache-Control', 'no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiParam({ name: 'attemptId', format: 'uuid' })
    @ApiOkResponse({ schema: schema(investigationView) })
    async investigate(@Req() req: Request, @Param('id') rawId: string, @Param('attemptId') rawAttemptId: string) {
      await admin(req);
      const id = parse(uuid, rawId);
      const attemptId = parse(uuid, rawAttemptId);
      return db.$transaction(async tx => {
        const payout = await loadPayout(tx, id);
        const attempt = await tx.stripePayoutTransfer.findFirst({ where: { id: attemptId, payoutId: payout.id } });
        if (!attempt) throw new PublicError(404, 'STRIPE_TRANSFER_NOT_FOUND', 'This transfer attempt is unavailable.');
        const [account, blocked, events, now] = await Promise.all([
          payoutReservationAccount(tx, payout),
          payoutBlocked(tx, payout.bookingId, payout.arbitrationId),
          tx.stripePayoutTransferEvent.findMany({
            where: { transferId: attempt.id },
            orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
            take: investigationEventLimit + 1,
          }),
          databaseNow(tx),
        ]);
        const balance = account === attempt.reservedAccountId ? await postedBalance(tx, account) : null;
        return {
          transfer: present(attempt, now),
          latestAttempt: payout.stripeTransfers[0]?.id === attempt.id,
          leaseExpiresAt: attempt.leaseUntil?.toISOString() ?? null,
          transferJournalId: attempt.journalId,
          originalGrossReserveMinor: payout.grossMinor,
          postedReserveMinor: balance?.toString() ?? null,
          payoutBlocked: blocked,
          reconciliationConfigured: Boolean(config.STRIPE_TEST_SECRET_KEY),
          events: events.slice(0, investigationEventLimit).map(event => ({
            id: event.id, type: event.eventType, observedReversedMinor: event.observedReversedMinor,
            createdAt: event.createdAt.toISOString(), receivedAt: event.receivedAt.toISOString(),
          })),
          hasOlderEvents: events.length > investigationEventLimit,
          checkedAt: now.toISOString(),
        };
      }, { isolationLevel: 'RepeatableRead' });
    }

    @Post('retry-authorizations')
    @HttpCode(200)
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiBody({ schema: schema(authorizeCommand) })
    @ApiOkResponse({ schema: schema(authorizationView) })
    async authorizeRetry(@Req() req: Request, @Param('id') rawId: string, @Body() body: unknown) {
      const actor = await operatorRequest(req);
      const { transferId, reason } = parse(authorizeCommand, body);
      const source = await loadPayout(db, parse(uuid, rawId));
      requireOperator(actor, source);
      return db.$transaction(async tx => {
        const { payout, operator } = await lockPayout(tx, source, actor);
        const attempt = await tx.stripePayoutTransfer.findFirst({ where: { id: transferId, payoutId: payout.id } });
        if (!attempt) throw new PublicError(404, 'STRIPE_TRANSFER_NOT_FOUND', 'This transfer attempt is unavailable.');
        const previous = presentAuthorization(attempt);
        if (previous) {
          if (previous.actorId !== operator.user.id || previous.reason !== reason) {
            throw new PublicError(409, 'STRIPE_RETRY_ALREADY_AUTHORIZED', 'This transfer already has a recorded retry authorization.');
          }
          return previous;
        }
        const now = await databaseNow(tx);
        const reversed = attempt.status === 'review_required' && attempt.reversedMinor === attempt.amountMinor && attempt.journalId;
        if (payout.stripeTransfers[0]?.id !== attempt.id || (attempt.status !== 'rejected' && !reversed) ||
          attempt.amountMinor !== payout.netMinor ||
          (attempt.leaseUntil && attempt.leaseUntil > now)) {
          throw new PublicError(409, 'STRIPE_RETRY_NOT_ELIGIBLE', 'Confirm a transfer rejection or reconcile a full reversal before authorizing a new transfer.');
        }
        const account = await payoutReservationAccount(tx, payout);
        if (!account || account !== attempt.reservedAccountId || await postedBalance(tx, account) !== BigInt(payout.grossMinor)) {
          throw new PublicError(409, 'STRIPE_RETRY_NOT_ELIGIBLE', 'The full original payout reserve must be available.');
        }
        const updated = await tx.stripePayoutTransfer.update({
          where: { id: attempt.id },
          data: { retryAuthorizedBy: operator.user.id, retryAuthorizedAt: now, retryReason: reason, leaseId: null, leaseUntil: null },
        });
        return presentAuthorization(updated)!;
      });
    }

    @Post()
    @HttpCode(200)
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiBody({ schema: schema(command) })
    @ApiOkResponse({ schema: schema(view) })
    async execute(@Req() req: Request, @Param('id') rawId: string, @Body() body: unknown) {
      const actor = await operatorRequest(req);
      const input = parse(command, body);
      const { reconcileOnly } = input;
      const retryOfTransferId = input.retryOfTransferId?.toLowerCase();
      const id = parse(uuid, rawId);
      const source = await loadPayout(db, id);
      requireOperator(actor, source);
      assertNoManualSandboxPayout(source);
      const { existing: prior } = transferTarget(source, retryOfTransferId);
      if (prior) {
        const now = await databaseNow(db);
        if (returnWithoutClaim(prior, input, now)) return present(prior, now);
      }
      if (!prior && reconcileOnly) throw new PublicError(409, 'STRIPE_TRANSFER_NOT_STARTED', 'Start the transfer before reconciling it.');
      const key = config.STRIPE_TEST_SECRET_KEY;
      const enabled = config.STRIPE_TEST_PAYOUT_TRANSFERS === 'true';
      if (!key || (!enabled && !prior)) {
        throw new PublicError(503, 'STRIPE_TRANSFERS_DISABLED', 'Stripe test transfer submission is unavailable.');
      }

      const candidate = enabled && !reconcileOnly && (!prior || prior.status === 'uncertain') ? await submissionEvidence(db, source) : null;
      const destination = prior?.destination ?? candidate?.link;
      if (!destination) throw notEligible();
      await auth.limits.check('stripe-payout-transfer-admin', actor.user.id, 10, 60);
      await auth.limits.check('stripe-payout-transfer-shared', 'shared', 20, 60);
      const remote = await readStripeTestAccounts(key, candidate?.link.id === destination.id ? destination.stripeAccountId : undefined);
      if (!remote || remote.platform.id !== destination.platformAccountId) throw notEligible();
      const stripeDestination = remote.destination;
      const funds = remote.funds.available.find(row => row.currency === 'lkr');
      const gatewayReady = candidate?.link.id === destination.id && stripeDestination?.controller?.is_controller === true &&
        stripeDestination.country === destination.accountCountry && stripeDestination.capabilities?.transfers === 'active' &&
        (funds?.source_types?.card ?? 0) >= source.netMinor;
      const canSubmit = Boolean(gatewayReady && candidate &&
        await supportsAutomaticLkrBankPayout(key, remote.platform.country, stripeDestination) &&
        (await Promise.all(candidate.captures.map(capture => verifyStripeTransferCapture(key, capture)))).every(Boolean));

      const claim = await db.$transaction(async tx => {
        const { payout, operator } = await lockPayout(tx, source, actor);
        assertNoManualSandboxPayout(payout);
        const { existing, retryOf } = transferTarget(payout, retryOfTransferId);
        if (existing) {
          const now = await databaseNow(tx);
          if (returnWithoutClaim(existing, input, now) || (reconcileOnly && existing.id !== prior?.id)) {
            return { response: present(existing, now) };
          }
        }
        if (existing && existing.destinationLinkId !== destination.id) throw notEligible();

        const current = canSubmit ? await submissionEvidence(tx, payout) : null;
        const same = current && candidate && current.link.id === destination.id &&
          JSON.stringify(current.captures) === JSON.stringify(candidate.captures);
        const account = same && await validProvider(tx, payout) ? await payoutReservationAccount(tx, payout) : null;
        const balance = account ? await postedBalance(tx, account) : 0n;
        const sufficient = retryOf
          ? account === retryOf.reservedAccountId && balance === BigInt(payout.grossMinor)
          : balance >= BigInt(payout.netMinor);
        const reserved = sufficient ? account : null;
        const allowSubmission = Boolean(reserved && (!existing || reserved === existing.reservedAccountId));
        if (!existing && !reserved) throw notEligible();

        const now = await databaseNow(tx);
        const lease = { leaseId: randomUUID(), leaseUntil: new Date(now.getTime() + 30_000), updatedAt: now };
        const record = existing
          ? await tx.stripePayoutTransfer.update({ where: { id: existing.id }, data: lease })
          : await tx.stripePayoutTransfer.create({ data: {
            payoutId: id, attempt: (retryOf?.attempt ?? 0) + 1, destinationLinkId: destination.id, actorId: operator.user.id,
            reservedAccountId: reserved!, amountMinor: payout.netMinor, createdAt: now, ...lease,
          } });
        return { record, leaseId: lease.leaseId, submission: allowSubmission ? existing ? 'retry' as const : 'first' as const : false as const };
      });
      if (claim.response) return claim.response;

      const result = await processStripePayoutTransfer(key, {
        ...claim.record, stripeAccountId: destination.stripeAccountId,
      }, claim.submission, () => databaseNow(db));
      return db.$transaction(async tx => {
        await lockBooking(tx, source.bookingId);
        const current = await tx.stripePayoutTransfer.findUniqueOrThrow({ where: { id: claim.record.id } });
        const now = await databaseNow(tx);
        if (current.leaseId !== claim.leaseId) return present(current, now);

        if (result && 'rejection' in result) {
          return present(await tx.stripePayoutTransfer.update({
            where: { id: current.id }, data: {
              status: 'rejected', rejectionCode: result.rejection.code, rejectionRequestId: result.rejection.requestId,
              leaseId: null, leaseUntil: null, updatedAt: now,
            },
          }), now);
        }
        const settled = result ? await recordConfirmedStripeTransfer(tx, source, current, result) : current;
        if (!settled.leaseId) return present(settled, now);
        return present(await tx.stripePayoutTransfer.update({
          where: { id: current.id }, data: {
            leaseId: null, leaseUntil: null, updatedAt: now,
          },
        }), now);
      });
    }
  }
  return StripePayoutTransfersController;
}
