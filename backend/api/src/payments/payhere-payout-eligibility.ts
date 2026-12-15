import type { Prisma } from '../../../generated/prisma/client.js';
import { stripePayoutCapture, stripePayoutCaptureInclude } from './payout-eligibility.js';

const payoutCaptureInclude = {
  ...stripePayoutCaptureInclude,
  payhereAttempt: { select: {
    id: true, events: { where: { statusCode: '2' }, select: {
      reportedPaymentId: true, journal: { select: { postedAt: true, source: true, reference: true } },
    } },
  } },
} satisfies Prisma.PaymentOrderInclude;
const settlement = { select: { postedAt: true, source: true, reference: true } } as const;
const refundEvidence = {
  payHereExecution: { include: { settlement } },
  stripeExecution: { include: { settlement } },
  manualPayHereRefunds: { orderBy: { revision: 'desc' }, take: 1, include: { settlement } },
} as const;
type Order = Prisma.PaymentOrderGetPayload<{ include: typeof payoutCaptureInclude }>;
type Evidence = Prisma.ArbitrationSourceGetPayload<{ include: typeof refundEvidence }>;

function payHerePayment(order: Order, capturedMinor: number) {
  const attempt = order.payhereAttempt;
  const event = attempt?.events[0];
  if (order.status !== 'paid' || order.currency !== 'LKR' || order.amountMinor !== capturedMinor || order.stripeAttempt ||
    !attempt || !event?.journal?.postedAt || event.journal.source !== 'payhere.sandbox.capture' ||
    event.journal.reference !== attempt.id) return null;
  return event.reportedPaymentId;
}

function payHereRefundConfirmed(
  order: Order, paymentId: string, refundMinor: number, reservationId: string,
  evidence: Pick<Evidence, 'payHereExecution' | 'stripeExecution' | 'manualPayHereRefunds'>,
) {
  const { payHereExecution: gateway, stripeExecution, manualPayHereRefunds: [manual] } = evidence;
  if (stripeExecution) return false;
  if (refundMinor === 0) return !gateway && !manual;
  if (refundMinor === order.amountMinor) {
    return !manual && gateway?.status === 'succeeded' && gateway.orderId === order.id &&
      gateway.paymentId === paymentId && gateway.amountMinor === refundMinor &&
      Boolean(gateway.settlement?.postedAt) && gateway.settlement?.source === 'payhere.sandbox.refund.settle' &&
      gateway.settlement.reference === (gateway.providerRefundId ?? 'recovery:' + gateway.id);
  }
  return !gateway && manual?.decision === 'confirmed' && manual.orderId === order.id &&
    manual.paymentId === paymentId && manual.amountMinor === refundMinor && manual.reservationId === reservationId &&
    Boolean(manual.settlement?.postedAt) && manual.settlement?.source === 'payhere.sandbox.manual.refund.settle' &&
    manual.settlement.reference === manual.id;
}

export async function approvedManualPayHereDeduction(tx: Prisma.TransactionClient, claimId: string, bookingId: string) {
  const claim = await tx.damageClaim.findUnique({
    where: { id: claimId, bookingId },
    include: { ...refundEvidence, booking: { select: { targetKind: true } }, depositOrder: { include: payoutCaptureInclude } },
  });
  const order = claim?.depositOrder;
  if (!claim?.resolvedAt || !claim.reservationId || claim.booking.targetKind !== 'rental' ||
    !claim.deductionMinor || claim.refundMinor === null || claim.deductionMinor + claim.refundMinor !== claim.depositMinor ||
    !order || order.purpose !== 'deposit' || order.bookingId !== bookingId) return null;
  const paymentId = payHerePayment(order, claim.depositMinor);
  if (!paymentId || !payHereRefundConfirmed(order, paymentId, claim.refundMinor, claim.reservationId, claim)) return null;
  return { reservationId: claim.reservationId, amountMinor: claim.deductionMinor, fundingMinor: claim.depositMinor };
}

export async function approvedManualPayHereArbitration(tx: Prisma.TransactionClient, arbitrationId: string, bookingId: string) {
  const decision = await tx.arbitrationDecision.findUnique({
    where: { id: arbitrationId, dispute: { bookingId } },
    include: {
      dispute: { select: { id: true, dismissedAt: true, booking: { select: { providerId: true } } } },
      sources: { include: { ...refundEvidence, order: { include: payoutCaptureInclude } } },
    },
  });
  if (!decision || decision.dispute.dismissedAt || decision.providerId !== decision.dispute.booking.providerId ||
    decision.sources.reduce((sum, source) => sum + source.capturedMinor, 0) !== decision.heldMinor ||
    decision.sources.reduce((sum, source) => sum + source.refundMinor, 0) !== decision.refundMinor ||
    decision.refundMinor + decision.payoutMinor + decision.feeMinor !== decision.heldMinor) return null;

  let hasPayHere = false;
  for (const source of decision.sources) {
    const { order, capturedMinor, refundMinor, stripeExecution } = source;
    if (order.bookingId !== bookingId || order.purpose === 'deposit' || refundMinor < 0 || refundMinor > capturedMinor) return null;
    const paymentId = payHerePayment(order, capturedMinor);
    if (paymentId) {
      if (!payHereRefundConfirmed(order, paymentId, refundMinor, decision.reservationId, source)) return null;
      hasPayHere = true;
      continue;
    }
    if (!stripePayoutCapture(order, capturedMinor) || source.payHereExecution || source.manualPayHereRefunds.length) return null;
    if (refundMinor === 0) {
      if (stripeExecution) return null;
    } else if (stripeExecution?.status !== 'succeeded' || stripeExecution.orderId !== order.id ||
      stripeExecution.amountMinor !== refundMinor || !stripeExecution.providerRefundId || !stripeExecution.settlement?.postedAt ||
      stripeExecution.settlement.source !== 'stripe.test.refund.settle' ||
      stripeExecution.settlement.reference !== stripeExecution.providerRefundId) return null;
  }
  return hasPayHere ? { decision } : null;
}
