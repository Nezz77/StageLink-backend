import type { ArbitrationDecision, Prisma } from '../../../generated/prisma/client.js';

const fund = { currency: 'LKR', purpose: 'service' } as const;

export const stripeArbitrationFeeLedger = {
  source: 'stripe.test.arbitration.fee.settle', reversalSource: 'stripe.test.arbitration.fee.reversal',
  revenueScope: 'platform:stripe:test:fees',
};
export const manualArbitrationFeeLedger = {
  source: 'arbitration.sandbox.manual.fee.settle', reversalSource: 'arbitration.sandbox.manual.fee.reversal',
  revenueScope: 'platform:sandbox:manual:fees',
};

export function arbitrationFeeReserve(decision: Pick<ArbitrationDecision, 'id' | 'disputeId'>) {
  return { ...fund, source: 'arbitration.sandbox.reserve', reference: decision.disputeId, scope: 'sandbox:arbitration:' + decision.id + ':fee' };
}

export async function confirmedFeePosting(tx: Prisma.TransactionClient,
  decision: Pick<ArbitrationDecision, 'id' | 'disputeId' | 'reservationId' | 'feeMinor'>,
  settlement: { journalId: string; amountMinor: number }, route: { source: string; revenueScope: string },
) {
  const amount = BigInt(settlement.amountMinor);
  const reserve = arbitrationFeeReserve(decision);
  const [journal, originalReserve] = await Promise.all([
    tx.journalTransaction.findUniqueOrThrow({ where: { id: settlement.journalId },
      include: { entries: { include: { account: { select: { scope: true, kind: true } } } } } }),
    tx.journalEntry.findFirst({ where: {
      transactionId: decision.reservationId, amountMinor: amount,
      transaction: { source: reserve.source, reference: reserve.reference, postedAt: { not: null } },
      account: { scope: reserve.scope, kind: 'reserved' },
    } }),
  ]);
  const revenue = journal.entries.find(entry => entry.account.scope === route.revenueScope && entry.account.kind === 'available');
  const debit = journal.entries.find(entry => entry.accountId === originalReserve?.accountId);
  if (!journal.postedAt || journal.source !== route.source || journal.reference !== decision.id ||
    journal.currency !== fund.currency || journal.purpose !== fund.purpose || journal.entries.length !== 2 ||
    settlement.amountMinor !== decision.feeMinor || revenue?.amountMinor !== amount || debit?.amountMinor !== -amount) return null;
  return { journalId: journal.id, entries: journal.entries, reserveAccountId: debit.accountId, revenueAccountId: revenue.accountId };
}

export async function matchesFeeReversal(tx: Prisma.TransactionClient, arbitrationId: string,
  reversalId: string, source: string, posting: Awaited<ReturnType<typeof confirmedFeePosting>>,
) {
  if (!posting) return false;
  const reversal = await tx.journalTransaction.findUnique({ where: { id: reversalId }, include: { entries: true } });
  return Boolean(reversal?.postedAt && reversal.id !== posting.journalId && reversal.source === source &&
    reversal.reference === arbitrationId && reversal.currency === fund.currency && reversal.purpose === fund.purpose &&
    reversal.entries.length === posting.entries.length && posting.entries.every(entry =>
      reversal.entries.some(reversed => reversed.accountId === entry.accountId && reversed.amountMinor === -entry.amountMinor)));
}
