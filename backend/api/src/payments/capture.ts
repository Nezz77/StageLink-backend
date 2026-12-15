import type { PaymentOrder, Prisma } from '../../../generated/prisma/client.js';
import { issueDocument } from '../../../shared/booking-documents.js';
import type { BookingDocumentIssuer } from '../../../shared/booking-document-issuer.js';
import { notifyUsers } from '../../../shared/notifications.js';
import { openAccount, postJournal } from '../../../shared/payments/journal.js';
import { stripeCharge } from '../../../shared/payments/stripe.js';

export const captureGateways = {
  stripe: { label: 'Stripe', clearingScope: 'gateway:stripe:test', journalSource: 'stripe.test.capture' },
  payhere: { label: 'PayHere', clearingScope: 'gateway:payhere:sandbox', journalSource: 'payhere.sandbox.capture' },
} as const;
export const stripeReviewedRefundSource = 'stripe.test.review-refund.settle';

type Order = Pick<PaymentOrder, 'id' | 'bookingId' | 'purpose' | 'amountMinor' | 'currency' | 'status'>;

export const capturePostingSelect = {
  postedAt: true, source: true, reference: true, purpose: true, currency: true,
  entries: { select: { amountMinor: true, account: { select: { scope: true, kind: true } } } },
} satisfies Prisma.JournalTransactionSelect;

export function matchesCapturePosting(
  order: Order, gateway: keyof typeof captureGateways, reference: string | null,
  posting: Prisma.JournalTransactionGetPayload<{ select: typeof capturePostingSelect }> | null | undefined,
  allowReviewAccount = false,
) {
  const { clearingScope, journalSource } = captureGateways[gateway];
  if (!reference || !posting?.postedAt || posting.source !== journalSource || posting.reference !== reference ||
    posting.currency !== order.currency || posting.purpose !== (order.purpose === 'deposit' ? 'deposit' : 'service') ||
    posting.entries.length !== 2) return false;

  const amount = BigInt(order.amountMinor);
  const bookingScope = 'sandbox:booking:' + order.bookingId;
  const reviewScope = 'sandbox:review:' + order.id;
  return posting.entries.some(({ amountMinor, account }) =>
    account.kind === 'clearing' && account.scope === clearingScope && amountMinor === -amount) &&
    posting.entries.some(({ amountMinor, account }) => account.kind === 'available' && amountMinor === amount &&
      (account.scope === bookingScope || (allowReviewAccount && account.scope === reviewScope)));
}

export const bookedCaptureInclude = {
  payhereAttempt: { select: { id: true, events: { where: { statusCode: '2' }, select: { journal: { select: capturePostingSelect } } } } },
  stripeAttempt: { select: { sessionId: true, journal: { select: capturePostingSelect } } },
} satisfies Prisma.PaymentOrderInclude;

export function hasBookedCapture(order: Prisma.PaymentOrderGetPayload<{ include: typeof bookedCaptureInclude }>) {
  const { stripeAttempt, payhereAttempt } = order;
  if (order.status !== 'paid' || order.currency !== 'LKR' || (stripeAttempt && payhereAttempt)) return false;
  if (stripeAttempt) return matchesCapturePosting(order, 'stripe', stripeAttempt.sessionId, stripeAttempt.journal);
  return payhereAttempt !== null && matchesCapturePosting(order, 'payhere', payhereAttempt.id, payhereAttempt.events[0]?.journal);
}

export async function lockPaymentOrder(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM payment_orders WHERE id=${id}::uuid FOR UPDATE`;
}

export async function recordCapture(
  tx: Prisma.TransactionClient, order: Order, gateway: keyof typeof captureGateways,
  reference: string, disposition: 'paid' | 'review', at: Date,
  issuer?: BookingDocumentIssuer,
  stripeAttempt?: { chargeCurrency: string; chargeAmountMinor: number | null },
) {
  const { label, clearingScope, journalSource } = captureGateways[gateway];
  const fund = { currency: order.currency, purpose: order.purpose === 'deposit' ? 'deposit' as const : 'service' as const };
  const clearing = await openAccount(tx, { ...fund, scope: clearingScope, kind: 'clearing' });
  const destination = await openAccount(tx, {
    ...fund, scope: disposition === 'paid' ? 'sandbox:booking:' + order.bookingId : 'sandbox:review:' + order.id, kind: 'available',
  });
  const journalId = await postJournal(tx, { ...fund, source: journalSource, reference }, [
    { accountId: clearing.id, amountMinor: -BigInt(order.amountMinor) },
    { accountId: destination.id, amountMinor: BigInt(order.amountMinor) },
  ]);
  const stripeAmount = gateway === 'stripe' && stripeAttempt ? stripeCharge({ ...stripeAttempt, amountMinor: order.amountMinor }) : null;
  await issueDocument(tx, order.bookingId, journalId, {
    version: 1, kind: 'receipt', issuedAt: at.toISOString(), orderId: order.id,
    purpose: order.purpose, amountMinor: order.amountMinor, gateway: label,
    disposition: disposition === 'paid' ? 'captured' : 'review',
    ...(stripeAmount && stripeAmount.currency !== 'LKR' ? { stripeAmount } : {}),
  }, issuer);
  return journalId;
}

export async function updatePaymentStatus(tx: Prisma.TransactionClient, order: Order, status: Order['status']) {
  if (status === order.status) return;
  const booking = await tx.booking.findUniqueOrThrow({
    where: { id: order.bookingId }, select: { customerId: true, providerId: true },
  });
  await tx.paymentOrder.update({ where: { id: order.id }, data: { status } });
  await notifyUsers(tx, [booking.customerId, booking.providerId], 'payment', order.bookingId, order.id + ':' + status);
}
