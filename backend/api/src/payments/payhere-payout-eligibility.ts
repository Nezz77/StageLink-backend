import type { Booking, Prisma } from '../../../generated/prisma/client.js';
import { capturePostingSelect, matchesCapturePosting } from './capture.js';
import { independentlyReviewedManualPayHereRefund, matchesRefundSettlement, type RefundSettlementReserve } from './refund-reservations.js';
import { matchesStripePayoutRefund, stripePayoutCapture, stripePayoutCaptureInclude } from './payout-eligibility.js';

const payoutCaptureInclude = {
  ...stripePayoutCaptureInclude,
  payhereAttempt: { select: {
    id: true, events: { where: { statusCode: '2' }, select: {
      reportedPaymentId: true, journal: { select: capturePostingSelect },
    } },
  } },
} satisfies Prisma.PaymentOrderInclude;
const settlement = { select: capturePostingSelect };
const refundEvidence = {
  payHereExecution: { include: { settlement, recovery: { select: { attemptId: true, paymentId: true, amountMinor: true, journalId: true } } } },
  stripeExecution: { include: { settlement } },
  manualPayHereRefunds: { orderBy: { revision: 'desc' }, take: 1, include: { settlement } },
} as const;
type Order = Prisma.PaymentOrderGetPayload<{ include: typeof payoutCaptureInclude }>;
type Evidence = Prisma.ArbitrationSourceGetPayload<{ include: typeof refundEvidence }>;

function payHerePayment(order: Order, capturedMinor: number) {
  const attempt = order.payhereAttempt;
  const event = attempt?.events[0];
  if (order.status !== 'paid' || order.currency !== 'LKR' || order.amountMinor !== capturedMinor || order.stripeAttempt ||
    !attempt || !event || !matchesCapturePosting(order, 'payhere', attempt.id, event.journal)) return null;
  return { attemptId: attempt.id, paymentId: event.reportedPaymentId };
}

function payHereRefundConfirmed(
  order: Order, capture: NonNullable<ReturnType<typeof payHerePayment>>, refundMinor: number,
  reserve: RefundSettlementReserve & { reservationId: string },
  booking: Pick<Booking, 'customerId' | 'providerId'>,
  evidence: Pick<Evidence, 'payHereExecution' | 'stripeExecution' | 'manualPayHereRefunds'>,
) {
  const { payHereExecution: gateway, stripeExecution, manualPayHereRefunds: [manual] } = evidence;
  if (stripeExecution) return false;
  if (refundMinor === 0) return !gateway && !manual;
  if (refundMinor === order.amountMinor) {
    if (manual || gateway?.status !== 'succeeded' || gateway.orderId !== order.id ||
      gateway.paymentId !== capture.paymentId || gateway.amountMinor !== refundMinor) return false;
    const recovery = gateway.recovery;
    const recovered = recovery?.attemptId === capture.attemptId && recovery.paymentId === capture.paymentId &&
      recovery.amountMinor === refundMinor && recovery.journalId === gateway.settlementId;
    const reference = gateway.providerRefundId ?? (recovered ? 'recovery:' + gateway.id : null);
    return matchesRefundSettlement(gateway.settlement, 'payhere', reference, refundMinor, reserve);
  }
  return !gateway && manual && independentlyReviewedManualPayHereRefund(manual, booking) && manual.orderId === order.id &&
    manual.paymentId === capture.paymentId && manual.amountMinor === refundMinor && manual.reservationId === reserve.reservationId &&
    matchesRefundSettlement(manual.settlement, 'payhere-manual', manual.id, refundMinor, reserve);
}

export async function approvedManualPayHereDeduction(tx: Prisma.TransactionClient, claimId: string, bookingId: string) {
  const claim = await tx.damageClaim.findUnique({
    where: { id: claimId, bookingId },
    include: { ...refundEvidence, booking: { select: { targetKind: true, customerId: true, providerId: true } }, depositOrder: { include: payoutCaptureInclude } },
  });
  const order = claim?.depositOrder;
  if (!claim?.resolvedAt || !claim.reservationId || claim.booking.targetKind !== 'rental' ||
    !claim.deductionMinor || claim.refundMinor === null || claim.deductionMinor + claim.refundMinor !== claim.depositMinor ||
    !order || order.purpose !== 'deposit' || order.bookingId !== bookingId) return null;
  const capture = payHerePayment(order, claim.depositMinor);
  const reserve = { purpose: 'deposit', scope: 'sandbox:damage:' + claim.id + ':customer', reservationId: claim.reservationId } as const;
  if (!capture || !payHereRefundConfirmed(order, capture, claim.refundMinor, reserve, claim.booking, claim)) return null;
  return { reservationId: claim.reservationId, amountMinor: claim.deductionMinor, fundingMinor: claim.depositMinor };
}

export async function approvedManualPayHereArbitration(tx: Prisma.TransactionClient, arbitrationId: string, bookingId: string) {
  const decision = await tx.arbitrationDecision.findUnique({
    where: { id: arbitrationId, dispute: { bookingId } },
    include: {
      dispute: { select: { id: true, dismissedAt: true, booking: { select: { customerId: true, providerId: true } } } },
      sources: { include: { ...refundEvidence, order: { include: payoutCaptureInclude } } },
    },
  });
  if (!decision || decision.dispute.dismissedAt || decision.providerId !== decision.dispute.booking.providerId ||
    decision.sources.reduce((sum, source) => sum + source.capturedMinor, 0) !== decision.heldMinor ||
    decision.sources.reduce((sum, source) => sum + source.refundMinor, 0) !== decision.refundMinor ||
    decision.refundMinor + decision.payoutMinor + decision.feeMinor !== decision.heldMinor) return null;

  const reserve = {
    purpose: 'service', scope: 'sandbox:arbitration:' + decision.id + ':customer', reservationId: decision.reservationId,
  } as const;
  let hasPayHere = false;
  for (const source of decision.sources) {
    const { order, capturedMinor, refundMinor, stripeExecution } = source;
    if (order.bookingId !== bookingId || order.purpose === 'deposit' || refundMinor < 0 || refundMinor > capturedMinor) return null;
    const capture = payHerePayment(order, capturedMinor);
    if (capture) {
      if (!payHereRefundConfirmed(order, capture, refundMinor, reserve, decision.dispute.booking, source)) return null;
      hasPayHere = true;
      continue;
    }
    if (!stripePayoutCapture(order, capturedMinor) || source.payHereExecution || source.manualPayHereRefunds.length) return null;
    if (!matchesStripePayoutRefund(stripeExecution, order.id, refundMinor, reserve)) return null;
  }
  return hasPayHere ? { decision } : null;
}
