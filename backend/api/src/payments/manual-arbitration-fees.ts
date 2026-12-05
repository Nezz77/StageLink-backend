import { Body, Controller, Get, Header, HttpCode, Param, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiParam, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import type { ArbitrationDecision, ManualArbitrationFeeSettlement, Prisma } from '../../../generated/prisma/client.js';
import { databaseNow } from '../../../shared/database-clock.js';
import { notifyUsers } from '../../../shared/notifications.js';
import { openAccount, postedBalance, postJournal } from '../../../shared/payments/journal.js';
import { PublicError } from '../auth/errors.js';
import type { AuthService } from '../auth/service.js';
import { lockBooking, maxMinor } from '../bookings/lifecycle.js';
import { ProfileService } from '../profiles/service.js';
import { parse, schema, uuid } from './orders.js';
import { approvedManualPayHereArbitration } from './payhere-payout-eligibility.js';
import { payoutBlocked } from './payout-eligibility.js';
import { findReservedFunds, requireRecentIndependentAdmin } from './refund-reservations.js';

const amount = z.number().int().positive().max(maxMinor);
const evidence = z.object({ requestKey: uuid, reason: z.string().trim().min(10).max(500) }).strict();
const command = evidence.extend({ expectedFeeMinor: amount });
export const sandboxManualFeeState = z.enum(['settled', 'review_required']);
const view = z.object({
  arbitrationId: uuid, amountMinor: amount, currency: z.literal('LKR'), environment: z.literal('sandbox'),
  actorId: uuid, reason: z.string(), journalId: uuid, createdAt: z.iso.datetime(),
  reversedBy: uuid.nullable(), reversalReason: z.string().nullable(), reversalJournalId: uuid.nullable(), reversedAt: z.iso.datetime().nullable(),
  state: sandboxManualFeeState,
});
const auditView = z.object({
  environment: z.literal('sandbox'), state: z.enum(['settled', 'reversed']), passed: z.boolean(),
  checks: z.object({
    independentlyReviewed: z.boolean(), confirmedRefunds: z.boolean(), feeOnlyAllocation: z.boolean(),
    originalPosting: z.boolean(), currentReserve: z.boolean(), reversalPosting: z.boolean().nullable(),
  }),
});
const fund = { currency: 'LKR', purpose: 'service' } as const;
const feeScope = 'platform:sandbox:manual:fees';
const settlementSource = 'arbitration.sandbox.manual.fee.settle';
const reversalSource = 'arbitration.sandbox.manual.fee.reversal';
const notEligible = () => new PublicError(409, 'MANUAL_ARBITRATION_FEE_NOT_ELIGIBLE', 'Review the approved fee, customer refunds and sandbox reservation.');
const changed = () => new PublicError(409, 'MANUAL_ARBITRATION_FEE_RECORDED', 'A different command has already been recorded for this arbitration fee.');

function present(row: ManualArbitrationFeeSettlement) {
  const { requestKey: _requestKey, reversalRequestKey: _reversalRequestKey, ...record } = row;
  return { ...record, createdAt: row.createdAt.toISOString(), reversedAt: row.reversedAt?.toISOString() ?? null,
    currency: 'LKR' as const, environment: 'sandbox' as const, state: row.reversalJournalId ? 'review_required' : 'settled' };
}

function reservation(decision: Pick<ArbitrationDecision, 'id' | 'disputeId'>) {
  return { ...fund, source: 'arbitration.sandbox.reserve', reference: decision.disputeId, scope: 'sandbox:arbitration:' + decision.id + ':fee' };
}

async function confirmedFeePosting(tx: Prisma.TransactionClient, decision: ArbitrationDecision, row: ManualArbitrationFeeSettlement) {
  const value = BigInt(row.amountMinor);
  const fundAtApproval = reservation(decision);
  const [journal, originalReserve] = await Promise.all([
    tx.journalTransaction.findUniqueOrThrow({ where: { id: row.journalId },
      include: { entries: { include: { account: { select: { scope: true, kind: true } } } } } }),
    tx.journalEntry.findFirst({ where: {
      transactionId: decision.reservationId, amountMinor: value,
      transaction: { source: fundAtApproval.source, reference: fundAtApproval.reference, postedAt: { not: null } },
      account: { scope: fundAtApproval.scope, kind: 'reserved' },
    } }),
  ]);
  const revenue = journal.entries.find(entry => entry.account.scope === feeScope && entry.account.kind === 'available');
  const debit = journal.entries.find(entry => entry.accountId === originalReserve?.accountId);
  if (!journal.postedAt || journal.source !== settlementSource || journal.reference !== decision.id ||
    journal.currency !== fund.currency || journal.purpose !== fund.purpose || journal.entries.length !== 2 ||
    row.amountMinor !== decision.feeMinor || revenue?.amountMinor !== value || debit?.amountMinor !== -value) return null;
  return { entries: journal.entries, reserveAccountId: debit.accountId, revenueAccountId: revenue.accountId };
}

export function makeManualArbitrationFeesController(auth: AuthService) {
  const db = auth.deps.db;
  const profiles = new ProfileService(auth);

  async function admin(req: Request) {
    const actor = await auth.authenticate(req.get('Authorization'));
    if (actor.session.activeRole !== 'admin') throw new PublicError(403, 'ROLE_FORBIDDEN', 'Administrator access is required.');
    profiles.verified(actor);
    return actor;
  }

  async function decisionFor(tx: Prisma.TransactionClient, arbitrationId: string) {
    const decision = await tx.arbitrationDecision.findUnique({
      where: { id: arbitrationId },
      include: { dispute: { select: { booking: { select: { id: true, customerId: true, providerId: true } } } } },
    });
    if (!decision) throw new PublicError(404, 'ARBITRATION_NOT_FOUND', 'This arbitration decision is unavailable.');
    return decision;
  }

  type Decision = Awaited<ReturnType<typeof decisionFor>>;
  async function write<T>(req: Request, arbitrationId: string,
    work: (tx: Prisma.TransactionClient, decision: Decision, actorId: string, now: Date) => Promise<T>,
  ) {
    if (req.get('Origin') !== auth.config.WEB_ORIGIN || req.get('Sec-Fetch-Site') === 'cross-site' || !req.is('application/json')) {
      throw new PublicError(403, 'ORIGIN_REJECTED', 'Open StageLink in its own browser tab and try again.');
    }
    const actor = await admin(req);
    profiles.checkCsrf(actor, req.get('X-CSRF-Token'));
    if (auth.config.MANUAL_SANDBOX_PAYOUT_RECONCILIATION !== 'true') {
      throw new PublicError(503, 'MANUAL_SANDBOX_PAYOUT_DISABLED', 'Manual sandbox reconciliation is disabled.');
    }
    return db.$transaction(async tx => {
      const current = await profiles.actor(tx, actor, undefined, true);
      profiles.verified(current);
      const original = await decisionFor(tx, arbitrationId);
      await lockBooking(tx, original.dispute.booking.id);
      const decision = await decisionFor(tx, arbitrationId);
      const now = await databaseNow(tx);
      requireRecentIndependentAdmin(current, decision.dispute.booking, now.getTime());
      return work(tx, decision, current.user.id, now);
    });
  }

  @ApiTags('Manual sandbox arbitration fees')
  @ApiBearerAuth()
  @Controller('admin/arbitrations/:id/manual-sandbox-fee')
  class ManualArbitrationFeesController {
    @Get()
    @Header('Cache-Control', 'no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(z.object({ settlement: view.nullable() })) })
    async read(@Req() req: Request, @Param('id') id: string) {
      await admin(req);
      const arbitrationId = parse(uuid, id).toLowerCase();
      await decisionFor(db, arbitrationId);
      const settlement = await db.manualArbitrationFeeSettlement.findUnique({ where: { arbitrationId } });
      return { settlement: settlement ? present(settlement) : null };
    }

    @Get('audit')
    @Header('Cache-Control', 'private, no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiOkResponse({ schema: schema(auditView) })
    async audit(@Req() req: Request, @Param('id') id: string) {
      await admin(req);
      const arbitrationId = parse(uuid, id).toLowerCase();
      return db.$transaction(async tx => {
        const decision = await decisionFor(tx, arbitrationId);
        const row = await tx.manualArbitrationFeeSettlement.findUnique({ where: { arbitrationId } });
        if (!row) throw new PublicError(404, 'MANUAL_ARBITRATION_FEE_NOT_FOUND', 'There is no posted fee to audit.');
        const [approved, posting, payoutOrders, stripeFee] = await Promise.all([
          approvedManualPayHereArbitration(tx, arbitrationId, decision.dispute.booking.id),
          confirmedFeePosting(tx, decision, row),
          tx.payoutOrder.count({ where: { arbitrationId } }),
          tx.stripeArbitrationFeeSettlement.count({ where: { arbitrationId } }),
        ]);
        const reversed = row.reversalJournalId !== null;
        const reserveBalance = posting ? await postedBalance(tx, posting.reserveAccountId) : null;
        const reversal = row.reversalJournalId ? await tx.journalTransaction.findUnique({
          where: { id: row.reversalJournalId }, include: { entries: true },
        }) : null;
        const checks = {
          independentlyReviewed: row.actorId !== decision.decidedBy && (!reversed || (row.reversedBy !== null && row.reversedBy !== row.actorId)),
          confirmedRefunds: approved !== null,
          feeOnlyAllocation: decision.payoutMinor === 0 && payoutOrders === 0 && stripeFee === 0,
          originalPosting: posting !== null,
          currentReserve: reserveBalance === (reversed ? BigInt(row.amountMinor) : 0n),
          reversalPosting: reversed ? Boolean(posting && reversal?.postedAt && reversal.id !== row.journalId &&
            reversal.source === reversalSource && reversal.reference === arbitrationId && reversal.currency === fund.currency &&
            reversal.purpose === fund.purpose && reversal.entries.length === posting.entries.length && posting.entries.every(entry =>
              reversal.entries.some(reversedEntry => reversedEntry.accountId === entry.accountId && reversedEntry.amountMinor === -entry.amountMinor))) : null,
        };
        return { environment: 'sandbox', state: reversed ? 'reversed' : 'settled', passed: !Object.values(checks).includes(false), checks };
      }, { isolationLevel: 'RepeatableRead' });
    }

    @Post()
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiBody({ schema: schema(command) })
    @ApiOkResponse({ schema: schema(view) })
    settle(@Req() req: Request, @Param('id') id: string, @Body() raw: unknown) {
      const arbitrationId = parse(uuid, id).toLowerCase();
      const input = parse(command, raw);
      const requestKey = input.requestKey.toLowerCase();
      return write(req, arbitrationId, async (tx, decision, actorId, now) => {
        const previous = await tx.manualArbitrationFeeSettlement.findUnique({ where: { arbitrationId } });
        if (previous) {
          if (previous.requestKey !== requestKey || previous.actorId !== actorId || previous.amountMinor !== input.expectedFeeMinor ||
            previous.reason !== input.reason) throw changed();
          return present(previous);
        }
        if (decision.decidedBy === actorId) throw new PublicError(403, 'MANUAL_ARBITRATION_FEE_INDEPENDENT_REVIEW_REQUIRED',
          'A different administrator must reconcile the fee.');
        const booking = decision.dispute.booking;
        if (decision.payoutMinor !== 0 || decision.feeMinor !== input.expectedFeeMinor ||
          await payoutBlocked(tx, booking.id, arbitrationId) ||
          await tx.stripeArbitrationFeeSettlement.count({ where: { arbitrationId } }) ||
          !await approvedManualPayHereArbitration(tx, arbitrationId, booking.id)) throw notEligible();
        const reserve = await findReservedFunds(tx, decision.reservationId, reservation(decision), decision.feeMinor);
        if (!reserve) throw notEligible();
        const revenue = await openAccount(tx, { ...fund, scope: feeScope, kind: 'available' });
        const value = BigInt(decision.feeMinor);
        const journalId = await postJournal(tx, { ...fund, source: settlementSource, reference: arbitrationId }, [
          { accountId: reserve.accountId, amountMinor: -value }, { accountId: revenue.id, amountMinor: value },
        ]);
        const saved = await tx.manualArbitrationFeeSettlement.create({
          data: { arbitrationId, actorId, requestKey, reason: input.reason, amountMinor: decision.feeMinor, journalId, createdAt: now },
        });
        await notifyUsers(tx, [booking.customerId, booking.providerId], 'arbitration', booking.id, 'sandbox-fee:' + arbitrationId);
        return present(saved);
      });
    }

    @Post('reversals')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    @ApiParam({ name: 'id', format: 'uuid' })
    @ApiBody({ schema: schema(evidence) })
    @ApiOkResponse({ schema: schema(view) })
    reverse(@Req() req: Request, @Param('id') id: string, @Body() raw: unknown) {
      const arbitrationId = parse(uuid, id).toLowerCase();
      const input = parse(evidence, raw);
      const requestKey = input.requestKey.toLowerCase();
      return write(req, arbitrationId, async (tx, decision, actorId, now) => {
        const row = await tx.manualArbitrationFeeSettlement.findUnique({ where: { arbitrationId } });
        if (!row) throw notEligible();
        if (row.reversalJournalId) {
          if (row.reversedBy !== actorId || row.reversalRequestKey !== requestKey || row.reversalReason !== input.reason) throw changed();
          return present(row);
        }
        if (row.actorId === actorId) throw new PublicError(403, 'MANUAL_ARBITRATION_FEE_INDEPENDENT_REVERSAL_REQUIRED',
          'A different administrator must reconcile this reversal.');
        const posting = await confirmedFeePosting(tx, decision, row);
        if (!posting || await postedBalance(tx, posting.revenueAccountId) < BigInt(row.amountMinor)) throw notEligible();
        const reversalJournalId = await postJournal(tx, { ...fund, source: reversalSource, reference: arbitrationId },
          posting.entries.map(entry => ({ accountId: entry.accountId, amountMinor: -entry.amountMinor })));
        const saved = await tx.manualArbitrationFeeSettlement.update({
          where: { arbitrationId }, data: { reversalJournalId, reversedBy: actorId,
            reversalRequestKey: requestKey, reversalReason: input.reason, reversedAt: now },
        });
        const booking = decision.dispute.booking;
        await notifyUsers(tx, [booking.customerId, booking.providerId], 'arbitration', booking.id, 'sandbox-fee-reversal:' + arbitrationId);
        return present(saved);
      });
    }
  }
  return ManualArbitrationFeesController;
}
