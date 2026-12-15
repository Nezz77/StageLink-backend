import { isDeepStrictEqual } from 'node:util';
import type { PaymentOrder, Prisma } from '../../../generated/prisma/client.js';
import { documentSnapshot } from '../../../shared/booking-documents.js';
import { captureGateways } from './capture.js';

type Order = Pick<PaymentOrder, 'id' | 'bookingId' | 'amountMinor' | 'purpose'>;
type Gateway = keyof typeof captureGateways;
type RefundSnapshot = Extract<ReturnType<typeof documentSnapshot.parse>, { kind: 'receipt'; version: 2 }>;

export async function matchesRefundReceiptDetails(
  tx: Prisma.TransactionClient, order: Order | null, captureId: string | null | undefined, gateway: Gateway,
  refund: RefundSnapshot, expectedStripeAmount: { currency: string; amountMinor: number | null } | undefined,
  captureDisposition: 'captured' | 'review' = 'captured',
) {
  if (!order || !captureId || !isDeepStrictEqual(refund.stripeAmount, expectedStripeAmount)) return false;
  const capture = await tx.bookingDocument.findUnique({
    where: { bookingId_kind_sourceId: { bookingId: order.bookingId, kind: 'receipt', sourceId: captureId } },
    select: { snapshot: true },
  });
  const snapshot = documentSnapshot.safeParse(capture?.snapshot).data;
  return !!snapshot && snapshot.kind === 'receipt' && snapshot.version === 1 && snapshot.disposition === captureDisposition &&
    snapshot.orderId === order.id && snapshot.gateway === captureGateways[gateway].label &&
    snapshot.amountMinor === order.amountMinor && snapshot.purpose === order.purpose &&
    isDeepStrictEqual(refund.issuer, snapshot.issuer);
}
