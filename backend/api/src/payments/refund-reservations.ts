import type { Booking, ManualPayHereRefundEvidence, Prisma } from '../../../generated/prisma/client.js';
import { notifyUsers } from '../../../shared/notifications.js';
import { openAccount, postedBalance, postJournal } from '../../../shared/payments/journal.js';
import { PublicError } from '../auth/errors.js';
import type { Identity } from '../auth/service.js';
import { capturePostingSelect, matchesCapturePosting } from './capture.js';

const refundOrderInclude = {
  manualPayHereRefunds: { select: { id: true }, take: 1 },
  stripeAttempt: { select: {
    id: true, sessionId: true, expiresAt: true, journalId: true,
    chargeCurrency: true, chargeAmountMinor: true,
    journal: { select: capturePostingSelect },
  } },
  payhereAttempt: { select: { id: true, events: {
    where: { statusCode: '2' },
    select: { reportedPaymentId: true, journalId: true, journal: { select: capturePostingSelect } },
  } } },
} satisfies Prisma.PaymentOrderInclude;

const includes = {
  request: { include: { booking: { select: { customerId: true, providerId: true } } } },
  order: { include: refundOrderInclude },
  stripeExecution: true,
  payHereExecution: true,
} satisfies Prisma.RefundItemInclude;

async function refundItem(tx: Prisma.TransactionClient, requestId: string, orderId: string) {
  const row = await tx.refundItem.findUnique({
    where: { requestId_orderId: { requestId, orderId } }, include: includes,
  });
  if (!row) throw new PublicError(404, 'REFUND_ITEM_NOT_FOUND', 'This refund line is unavailable.');
  return row;
}

export type RefundKey = { requestId: string; orderId: string } | { claimId: string } | { arbitrationId: string; orderId: string };

export async function settledStripeRefundTotals(
  db: Prisma.TransactionClient, orderId: string, paymentIntentId: string, providerCurrency: string,
) {
  const { _sum } = await db.stripeRefundExecution.aggregate({
    where: { orderId, paymentIntentId, providerCurrency, status: 'succeeded', settlement: { postedAt: { not: null } } },
    _sum: { amountMinor: true, providerAmountMinor: true },
  });
  const ledgerMinor = _sum.amountMinor ?? 0;
  return { ledgerMinor, providerMinor: providerCurrency === 'LKR' ? ledgerMinor : (_sum.providerAmountMinor ?? 0) };
}

export async function refundTarget(tx: Prisma.TransactionClient, key: RefundKey) {
  if ('arbitrationId' in key) {
    const source = await tx.arbitrationSource.findUnique({
      where: { decisionId_orderId: { decisionId: key.arbitrationId, orderId: key.orderId } },
      include: {
        decision: { include: { dispute: { include: { booking: { select: { id: true, customerId: true, providerId: true } } } } } },
        order: { include: refundOrderInclude }, stripeExecution: true, payHereExecution: true,
      },
    });
    if (!source) throw new PublicError(404, 'ARBITRATION_SOURCE_NOT_FOUND', 'This arbitration payment allocation is unavailable.');
    const { decision, order } = source;
    const { dispute } = decision;
    return {
      booking: dispute.booking, order, reservationId: decision.reservationId, amountMinor: source.refundMinor,
      reserveAmountMinor: decision.refundMinor, stripeExecution: source.stripeExecution, payHereExecution: source.payHereExecution,
      requestId: null, damageClaimId: null, arbitrationId: decision.id,
      approved: !dispute.dismissedAt && decision.providerId === dispute.booking.providerId &&
        order.bookingId === dispute.bookingId && order.purpose !== 'deposit' && order.currency === 'LKR' &&
        source.capturedMinor === order.amountMinor && source.refundMinor > 0 && source.refundMinor <= source.capturedMinor &&
        source.refundMinor <= decision.refundMinor,
      reserve: {
        purpose: 'service' as const, source: 'arbitration.sandbox.reserve',
        scope: 'sandbox:arbitration:' + decision.id + ':customer', reference: dispute.id,
        bookingId: dispute.bookingId, fundingMinor: decision.heldMinor,
      },
    };
  }
  if ('claimId' in key) {
    const claim = await tx.damageClaim.findUnique({
      where: { id: key.claimId },
      include: {
        booking: { select: { id: true, customerId: true, providerId: true, targetKind: true } },
        depositOrder: { include: refundOrderInclude }, stripeExecution: true, payHereExecution: true,
      },
    });
    if (!claim) throw new PublicError(404, 'DAMAGE_CLAIM_NOT_FOUND', 'This deposit claim is unavailable.');
    const order = claim.depositOrder;
    const amountMinor = claim.refundMinor ?? 0;
    return {
      booking: claim.booking, order, reservationId: claim.reservationId, amountMinor, reserveAmountMinor: amountMinor,
      stripeExecution: claim.stripeExecution, payHereExecution: claim.payHereExecution,
      requestId: null, damageClaimId: claim.id, arbitrationId: null,
      approved: Boolean(claim.resolvedAt && claim.booking.targetKind === 'rental' && order?.purpose === 'deposit' &&
        order.bookingId === claim.bookingId && order.currency === 'LKR' && order.amountMinor === claim.depositMinor &&
        amountMinor > 0 && claim.deductionMinor !== null && amountMinor + claim.deductionMinor === claim.depositMinor),
      reserve: {
        purpose: 'deposit' as const, source: 'deposit.sandbox.reserve', scope: 'sandbox:damage:' + claim.id + ':customer',
        reference: claim.id, bookingId: claim.bookingId, fundingMinor: claim.depositMinor,
      },
    };
  }
  const item = await refundItem(tx, key.requestId, key.orderId);
  return {
    booking: { id: item.request.bookingId, ...item.request.booking }, order: item.order,
    reservationId: item.reservationId, amountMinor: item.amountMinor, reserveAmountMinor: item.amountMinor,
    stripeExecution: item.stripeExecution, payHereExecution: item.payHereExecution,
    requestId: item.requestId, damageClaimId: null, arbitrationId: null,
    approved: item.request.status === 'approved' && item.order.bookingId === item.request.bookingId &&
      item.order.currency === 'LKR' && item.amountMinor === item.order.amountMinor,
    reserve: {
      purpose: item.order.purpose === 'deposit' ? 'deposit' as const : 'service' as const,
      source: 'refund.sandbox.reserve', scope: 'sandbox:refund:' + item.requestId + ':' + item.orderId,
      reference: item.requestId + ':' + item.orderId, bookingId: item.request.bookingId, fundingMinor: item.amountMinor,
    },
  };
}

export type RefundTarget = Awaited<ReturnType<typeof refundTarget>>;
type Reserved = { accountId: string; purpose: 'deposit' | 'service' };
type ReserveFunding = {
  purpose: Reserved['purpose'];
  source: string;
  scope: string;
  reference: string;
  bookingId: string;
  fundingMinor: number;
};

export function payHereRefundCapture(target: RefundTarget) {
  const order = target.order;
  const attempt = order?.payhereAttempt;
  const event = attempt?.events[0];
  if (!target.approved || !order || order.stripeAttempt || !attempt || !event ||
    !matchesCapturePosting(order, 'payhere', attempt.id, event.journal)) return null;
  return { order, attemptId: attempt.id, paymentId: event.reportedPaymentId };
}

export async function lockPayHereRefundPayment(tx: Prisma.TransactionClient, paymentId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('payhere-sandbox-refund:' || ${paymentId}, 0))`;
}

export async function findReservedFunds(
  tx: Prisma.TransactionClient, reservationId: string,
  fund: ReserveFunding, amountMinor: number, originalAmountMinor = amountMinor,
): Promise<Reserved | null> {
  const accountId = await refundReservationAccount(tx, reservationId, fund, originalAmountMinor);
  return accountId && await postedBalance(tx, accountId) >= BigInt(amountMinor) ? { accountId, purpose: fund.purpose } : null;
}

export async function refundReservationAccount(
  tx: Prisma.TransactionClient, reservationId: string,
  fund: ReserveFunding, originalAmountMinor: number,
) {
  const { purpose, source, scope, reference, bookingId, fundingMinor } = fund;
  if (originalAmountMinor <= 0 || fundingMinor < originalAmountMinor) return null;
  const debit = {
    amountMinor: -BigInt(fundingMinor),
    account: { scope: 'sandbox:booking:' + bookingId, kind: 'available' },
  } satisfies Prisma.JournalEntryWhereInput;
  const posting = await tx.journalEntry.findFirst({
    where: {
      transactionId: reservationId, amountMinor: BigInt(originalAmountMinor),
      transaction: {
        source, reference, postedAt: { not: null },
        entries: { some: debit, none: { amountMinor: { lt: 0n }, NOT: debit } },
      },
      account: { scope, kind: 'reserved', currency: 'LKR', purpose },
    },
    select: { accountId: true },
  });
  return posting?.accountId ?? null;
}

export function requireRecentIndependentAdmin(actor: Identity, booking: { customerId: string; providerId: string }, now = Date.now()) {
  const { customerId, providerId } = booking;
  if (actor.user.id === customerId || actor.user.id === providerId) {
    throw new PublicError(403, 'SELF_REVIEW_FORBIDDEN', 'Another administrator must execute this refund.');
  }
  if (now - actor.session.createdAt.getTime() >= 15 * 60_000) {
    throw new PublicError(403, 'RECENT_LOGIN_REQUIRED', 'Sign in again before executing this refund.');
  }
}

export const manualPayHereReviewSelect = {
  decision: true, recordedBy: true, recordedAt: true, reviewedBy: true, reviewedAt: true, captureObservedAt: true,
} as const satisfies Prisma.ManualPayHereRefundEvidenceSelect;

export function independentlyReviewedManualPayHereRefund(
  row: Pick<ManualPayHereRefundEvidence, keyof typeof manualPayHereReviewSelect>,
  booking: Pick<Booking, 'customerId' | 'providerId'>,
) {
  const participants = [booking.customerId, booking.providerId];
  return Boolean(row.decision === 'confirmed' && row.reviewedBy && row.reviewedAt && row.captureObservedAt &&
    row.recordedBy !== row.reviewedBy && !participants.includes(row.recordedBy) && !participants.includes(row.reviewedBy) &&
    row.recordedAt <= row.captureObservedAt && row.captureObservedAt <= row.reviewedAt);
}

export const refundPosting = {
  stripe: { source: 'stripe.test.refund.settle', scope: 'gateway:stripe:test' },
  payhere: { source: 'payhere.sandbox.refund.settle', scope: 'gateway:payhere:sandbox' },
  'payhere-manual': { source: 'payhere.sandbox.manual.refund.settle', scope: 'sandbox:payhere:manual-refunds' },
} as const;

export type RefundSettlementReserve = Pick<ReserveFunding, 'purpose' | 'scope'>;

export function matchesRefundSettlement(
  posting: Prisma.JournalTransactionGetPayload<{ select: typeof capturePostingSelect }> | null,
  gateway: keyof typeof refundPosting, reference: string | null, amountMinor: number, reserve: RefundSettlementReserve,
) {
  const { source, scope } = refundPosting[gateway];
  if (!reference || amountMinor <= 0 || !posting?.postedAt || posting.source !== source || posting.reference !== reference ||
    posting.currency !== 'LKR' || posting.purpose !== reserve.purpose || posting.entries.length !== 2) return false;
  const amount = BigInt(amountMinor);
  return posting.entries.some(entry =>
    entry.account.kind === 'reserved' && entry.account.scope === reserve.scope && entry.amountMinor === -amount) &&
    posting.entries.some(entry =>
      entry.account.kind === 'clearing' && entry.account.scope === scope && entry.amountMinor === amount);
}

export async function settleRefund(
  tx: Prisma.TransactionClient, booking: { id: string; customerId: string; providerId: string }, reserved: Reserved, gateway: keyof typeof refundPosting,
  reference: string, executionId: string, amountMinor: number,
) {
  const { source, scope } = refundPosting[gateway];
  const fund = { currency: 'LKR', purpose: reserved.purpose };
  const clearing = await openAccount(tx, { ...fund, scope, kind: 'clearing' });
  const amount = BigInt(amountMinor);
  const settlementId = await postJournal(tx, { ...fund, source, reference }, [
    { accountId: reserved.accountId, amountMinor: -amount }, { accountId: clearing.id, amountMinor: amount },
  ]);
  await notifyUsers(tx, [booking.customerId, booking.providerId], 'payment', booking.id, gateway + '-refund:' + executionId);
  return settlementId;
}
