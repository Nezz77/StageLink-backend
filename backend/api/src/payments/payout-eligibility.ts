import type { AuthRole, Booking, PayoutOrder, Prisma, VerificationStatus } from '../../../generated/prisma/client.js';
import { PublicError } from '../auth/errors.js';
import { paymentBlocked } from '../bookings/lifecycle.js';
import { assertReviewedDestination, reviewedDestination } from '../profiles/service.js';
import { capturePostingSelect, matchesCapturePosting } from './capture.js';
import { matchesRefundSettlement, type RefundSettlementReserve } from './refund-reservations.js';

type BookingProvider = Pick<Booking, 'providerId' | 'targetKind'>;
type Verification = { kind: AuthRole; status: VerificationStatus };

const payoutProviderKind = (targetKind: Booking['targetKind']) => targetKind === 'rental' ? 'renter' : 'artist';

export function providerVerifiedForPayout(
  targetKind: Booking['targetKind'], roles: AuthRole[], latestCases: Verification[],
) {
  const kind = payoutProviderKind(targetKind);
  return roles.includes(kind) && latestCases.find(row => row.kind === kind)?.status === 'approved';
}

async function payoutIdentityApproved(tx: Prisma.TransactionClient, booking: BookingProvider) {
  const kind = payoutProviderKind(booking.targetKind);
  const latest = await tx.verificationCase.findFirst({
    where: { providerId: booking.providerId, kind, provider: { roles: { has: kind } } },
    orderBy: { version: 'desc' },
    select: { status: true },
  });
  return latest?.status === 'approved';
}

export async function reviewedPayoutRevision(tx: Prisma.TransactionClient, booking: BookingProvider) {
  const destination = await reviewedDestination(tx, booking.providerId);
  return destination && await payoutIdentityApproved(tx, booking) ? destination.revision : null;
}

// Call after locking the provider account and booking in the financial transaction.
export async function assertPayoutProvider(
  tx: Prisma.TransactionClient, booking: BookingProvider, destinationRevision: number,
) {
  const destination = await assertReviewedDestination(tx, booking.providerId, destinationRevision);
  if (!await payoutIdentityApproved(tx, booking)) {
    throw new PublicError(409, 'PAYOUT_PROVIDER_VERIFICATION_REQUIRED', 'Approve the provider’s identity verification for this booking role before reserving a payout.');
  }
  return destination.revision;
}

export type PayoutLedgerAmounts = Pick<PayoutOrder, 'id' | 'grossMinor' | 'netMinor' | 'platformFeeMinor' | 'damageClaimId'>;
type PayoutReserve = PayoutLedgerAmounts & Pick<PayoutOrder, 'bookingId' | 'arbitrationId' | 'reservationId'>;
export const payoutPostingSelect = {
  ...capturePostingSelect,
  entries: { select: { ...capturePostingSelect.entries.select, accountId: true } },
} satisfies Prisma.JournalTransactionSelect;
export type PayoutPosting = Prisma.JournalTransactionGetPayload<{ select: typeof payoutPostingSelect }>;

export async function payoutReservationAccount(tx: Prisma.TransactionClient, payout: PayoutReserve) {
  const { purpose, currency } = payoutFund(payout);
  const gross = BigInt(payout.grossMinor);
  if (gross <= 0n || (payout.arbitrationId && payout.damageClaimId)) return null;
  const journal = await tx.journalTransaction.findUnique({
    where: {
      id: payout.reservationId, postedAt: { not: null }, source: payoutReservationSource(payout),
      reference: payout.arbitrationId ?? payout.damageClaimId ?? payout.bookingId, currency, purpose,
    },
    select: { entries: { select: { accountId: true, amountMinor: true,
      account: { select: { kind: true, scope: true } },
    } } },
  });
  if (!journal) return null;
  const credit = journal.entries.find(entry => entry.account.kind === 'reserved' &&
    entry.account.scope === 'sandbox:payout:' + payout.id && entry.amountMinor === gross);
  if (!credit) return null;

  if (payout.arbitrationId) {
    const scope = 'sandbox:arbitration:' + payout.arbitrationId;
    const funding = [
      { scope: scope + ':provider', amountMinor: payout.netMinor },
      { scope: scope + ':fee', amountMinor: payout.platformFeeMinor },
    ].filter(entry => entry.amountMinor > 0);
    const exactFunding = journal.entries.length === funding.length + 1 &&
      funding.every(source => journal.entries.some(entry => entry.account.kind === 'reserved' &&
        entry.account.scope === source.scope && entry.amountMinor === -BigInt(source.amountMinor)));
    return exactFunding ? credit.accountId : null;
  }
  const scope = payout.damageClaimId ? 'sandbox:damage:' + payout.damageClaimId + ':provider' : 'sandbox:booking:' + payout.bookingId;
  const kind = payout.damageClaimId ? 'reserved' : 'available';
  const exactFunding = journal.entries.length === 2 && journal.entries.some(entry =>
    entry.account.kind === kind && entry.account.scope === scope && entry.amountMinor === -gross);
  return exactFunding ? credit.accountId : null;
}

export function payoutFund(payout: Pick<PayoutOrder, 'damageClaimId'>) {
  return { currency: 'LKR', purpose: payout.damageClaimId ? 'deposit' as const : 'service' as const };
}

export const payoutReservationSources = {
  booking: 'payout.sandbox.reserve',
  deduction: 'payout.sandbox.deduction.reserve',
  arbitration: 'payout.sandbox.arbitration.reserve',
} as const;

export function payoutReservationSource(payout: Pick<PayoutOrder, 'damageClaimId' | 'arbitrationId'>) {
  if (payout.arbitrationId) return payoutReservationSources.arbitration;
  return payout.damageClaimId ? payoutReservationSources.deduction : payoutReservationSources.booking;
}

export async function payoutBlocked(tx: Prisma.TransactionClient, bookingId: string, arbitrationId?: string | null) {
  if (arbitrationId && !await tx.arbitrationDecision.count({
    where: { id: arbitrationId, dispute: { bookingId, dismissedAt: null } },
  })) return true;
  const hold = await tx.bookingPayoutHold.findFirst({ where: { bookingId }, orderBy: { revision: 'desc' }, select: { held: true } });
  return hold?.held || await paymentBlocked(tx, bookingId, !arbitrationId);
}

export const stripePayoutCaptureInclude = {
  payhereAttempt: { select: { id: true } },
  stripeAttempt: { include: { journal: { select: capturePostingSelect } } },
} satisfies Prisma.PaymentOrderInclude;

export function stripePayoutCapture(order: Prisma.PaymentOrderGetPayload<{ include: typeof stripePayoutCaptureInclude }>, amountMinor: number) {
  const attempt = order.stripeAttempt;
  if (order.status !== 'paid' || order.currency !== 'LKR' || order.amountMinor !== amountMinor ||
    order.payhereAttempt || !attempt?.sessionId || !matchesCapturePosting(order, 'stripe', attempt.sessionId, attempt.journal)) return null;
  return {
    id: attempt.id, sessionId: attempt.sessionId, amountMinor, expiresAt: attempt.expiresAt,
    chargeCurrency: attempt.chargeCurrency, chargeAmountMinor: attempt.chargeAmountMinor,
  };
}

type StripePayoutRefund = Prisma.StripeRefundExecutionGetPayload<{
  include: { settlement: { select: typeof capturePostingSelect } };
}>;

export function matchesStripePayoutRefund(
  refund: StripePayoutRefund | null, orderId: string, refundMinor: number, reserve: RefundSettlementReserve,
) {
  if (refundMinor === 0) return refund === null;
  return refund?.status === 'succeeded' && refund.orderId === orderId && refund.amountMinor === refundMinor &&
    matchesRefundSettlement(refund.settlement, 'stripe', refund.providerRefundId, refundMinor, reserve);
}

export async function approvedStripeDeduction(tx: Prisma.TransactionClient, claimId: string, bookingId: string) {
  const claim = await tx.damageClaim.findUnique({
    where: { id: claimId, bookingId },
    include: {
      booking: { select: { targetKind: true } }, depositOrder: { include: stripePayoutCaptureInclude },
      stripeExecution: { include: { settlement: { select: capturePostingSelect } } },
    },
  });
  if (!claim?.resolvedAt || !claim.reservationId || claim.booking.targetKind !== 'rental' || !claim.deductionMinor ||
    claim.refundMinor === null || claim.deductionMinor + claim.refundMinor !== claim.depositMinor ||
    claim.depositOrder?.purpose !== 'deposit' || claim.depositOrder.bookingId !== bookingId) return null;
  const capture = stripePayoutCapture(claim.depositOrder, claim.depositMinor);
  if (!capture) return null;
  const refund = claim.stripeExecution;
  const reserve = { purpose: 'deposit', scope: 'sandbox:damage:' + claim.id + ':customer' } as const;
  if (!matchesStripePayoutRefund(refund, claim.depositOrder.id, claim.refundMinor, reserve)) return null;
  return {
    reservationId: claim.reservationId, amountMinor: claim.deductionMinor, fundingMinor: claim.depositMinor,
    capture: { ...capture, refundMinor: refund?.providerAmountMinor ?? claim.refundMinor, refundPaymentIntentId: refund?.paymentIntentId },
  };
}

export async function approvedStripeArbitration(tx: Prisma.TransactionClient, arbitrationId: string, bookingId: string) {
  const decision = await tx.arbitrationDecision.findUnique({
    where: { id: arbitrationId, dispute: { bookingId } },
    include: {
      dispute: { select: { id: true, dismissedAt: true, booking: { select: { providerId: true } } } },
      sources: { orderBy: { orderId: 'asc' }, include: {
        order: { include: stripePayoutCaptureInclude },
        stripeExecution: { include: { settlement: { select: capturePostingSelect } } },
      } },
    },
  });
  if (!decision || decision.dispute.dismissedAt || decision.providerId !== decision.dispute.booking.providerId ||
    decision.sources.reduce((sum, source) => sum + source.capturedMinor, 0) !== decision.heldMinor ||
    decision.sources.reduce((sum, source) => sum + source.refundMinor, 0) !== decision.refundMinor) return null;
  const reserve = { purpose: 'service', scope: 'sandbox:arbitration:' + decision.id + ':customer' } as const;
  const captures = [];
  for (const source of decision.sources) {
    if (source.order.bookingId !== bookingId || source.order.purpose === 'deposit') return null;
    const capture = stripePayoutCapture(source.order, source.capturedMinor);
    if (!capture) return null;
    const refund = source.stripeExecution;
    if (!matchesStripePayoutRefund(refund, source.orderId, source.refundMinor, reserve)) return null;
    captures.push({ ...capture, refundMinor: refund?.providerAmountMinor ?? source.refundMinor, refundPaymentIntentId: refund?.paymentIntentId });
  }
  return { decision, captures };
}
