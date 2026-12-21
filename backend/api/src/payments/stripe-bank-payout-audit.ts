import type { z } from 'zod';
import type { PayoutOrder, Prisma } from '../../../generated/prisma/client.js';
import { documentSnapshot } from '../../../shared/booking-documents.js';
import { stripeBalanceTransactionId, type StripeBankReversalEvidence, type stripeBankSettlementAudit } from '../../../shared/payments/stripe-bank-payouts.js';
import { PublicError } from '../auth/errors.js';
import { payoutFund, payoutReservationAccount, type PayoutLedgerAmounts, type PayoutPosting } from './payout-eligibility.js';
import { stripeBankLedger } from './stripe-bank-payout-settlement.js';

const journalInclude = { entries: { include: { account: true } } } satisfies Prisma.JournalTransactionInclude;
type Journal = Prisma.JournalTransactionGetPayload<{ include: typeof journalInclude }>;
type Posting = {
  accountId?: string;
  scope: string;
  kind: 'clearing' | 'available' | 'reserved';
  amount: bigint;
};

function matchesPosting(
  journal: PayoutPosting | null, fund: ReturnType<typeof payoutFund>, source: string, reference: string, expected: Posting[],
) {
  return Boolean(journal?.postedAt && journal.source === source && journal.reference === reference &&
    journal.currency === fund.currency && journal.purpose === fund.purpose && journal.entries.length === expected.length &&
    expected.every(posting => journal.entries.some(entry =>
      (!posting.accountId || entry.accountId === posting.accountId) && entry.account.scope === posting.scope &&
      entry.account.kind === posting.kind && entry.amountMinor === posting.amount)));
}

type TransferPosting = {
  reservedAccountId: string;
  amountMinor: number;
  providerTransferId: string | null;
  destination: { providerId: string; destinationRevision: number };
  journal: PayoutPosting | null;
};

export function matchesStripeTransferPosting(
  payout: PayoutLedgerAmounts & Pick<PayoutOrder, 'providerId' | 'destinationRevision'>,
  transfer: TransferPosting, reserve: string | null,
) {
  const net = BigInt(payout.netMinor);
  const fee = BigInt(payout.platformFeeMinor);
  return Boolean(reserve && transfer.reservedAccountId === reserve && transfer.amountMinor === payout.netMinor &&
    transfer.destination.providerId === payout.providerId && transfer.destination.destinationRevision === payout.destinationRevision &&
    net > 0n && fee >= 0n && net + fee === BigInt(payout.grossMinor) && transfer.providerTransferId &&
    matchesPosting(transfer.journal, payoutFund(payout), stripeBankLedger.transferSource, transfer.providerTransferId, [
      { accountId: reserve, scope: 'sandbox:payout:' + payout.id, kind: 'reserved', amount: -net },
      { scope: stripeBankLedger.clearing, kind: 'clearing', amount: net },
    ]));
}

export function matchesStripeBankSettlementPosting(
  payout: PayoutLedgerAmounts, settlement: { id: string; balanceTransactionId: string | null },
  journal: PayoutPosting | null, reserve: string | null, reversed = false,
) {
  if (!reserve || !stripeBalanceTransactionId.safeParse(settlement.balanceTransactionId).success) return false;
  const net = BigInt(payout.netMinor);
  const fee = BigInt(payout.platformFeeMinor);
  const expected: Posting[] = [
    { scope: stripeBankLedger.clearing, kind: 'clearing', amount: -net },
    { scope: stripeBankLedger.bank, kind: 'clearing', amount: net },
  ];
  if (fee > 0n) expected.push(
    { accountId: reserve, scope: 'sandbox:payout:' + payout.id, kind: 'reserved', amount: -fee },
    { scope: stripeBankLedger.revenue, kind: 'available', amount: fee },
  );
  return matchesPosting(journal, payoutFund(payout),
    reversed ? stripeBankLedger.reversalSource : stripeBankLedger.settlementSource, settlement.id,
    reversed ? expected.map(entry => ({ ...entry, amount: -entry.amount })) : expected);
}

export async function auditStripeBankSettlement(
  tx: Prisma.TransactionClient, payout: PayoutOrder, settlementId: string,
): Promise<{ audit: z.output<typeof stripeBankSettlementAudit>; reversalEvidence: StripeBankReversalEvidence | null }> {
  const [reserve, row] = await Promise.all([
    payoutReservationAccount(tx, payout),
    tx.stripeBankPayoutSettlement.findUnique({
      where: { id: settlementId, transfer: { payoutId: payout.id } },
      include: {
        transfer: { include: { destination: true, journal: { include: journalInclude } } },
        journal: { include: journalInclude },
        reversalJournal: { include: journalInclude },
      },
    }),
  ]);
  if (!row) throw new PublicError(404, 'STRIPE_BANK_SETTLEMENT_NOT_FOUND', 'This Stripe test bank settlement is unavailable.');
  const { transfer, journal, reversalJournal, reviewReason } = row;
  const transferPosted = matchesStripeTransferPosting(payout, transfer, reserve);
  const settlementPosted = transferPosted && matchesStripeBankSettlementPosting(payout, row, journal, reserve) &&
    (reviewReason !== null || (transfer.status === 'transferred' && transfer.reversedMinor === 0));
  const reversed = reviewReason !== null || row.reversalJournalId !== null;
  const reversalPosted = reversed ? settlementPosted && (reviewReason === 'bank_payout_failed' || reviewReason === 'transfer_reversed') &&
    matchesStripeBankSettlementPosting(payout, row, reversalJournal, reserve, true) : null;

  const matchingStatementId = async (posting: Journal | null, state: 'settled' | 'reversed') => {
    if (!posting?.postedAt) return null;
    const document = await tx.bookingDocument.findUnique({
      where: { bookingId_kind_sourceId: { bookingId: payout.bookingId, kind: 'settlement', sourceId: posting.id } },
      select: { id: true, snapshot: true },
    });
    const snapshot = documentSnapshot.safeParse(document?.snapshot);
    if (!document || !snapshot.success || snapshot.data.kind !== 'settlement' || snapshot.data.version !== 2) return null;
    const { bankSettlement, ...details } = snapshot.data;
    const matches = details.issuedAt === posting.postedAt.toISOString() && details.grossMinor === payout.grossMinor &&
      details.netMinor === payout.netMinor && details.platformFeeMinor === payout.platformFeeMinor &&
      details.destinationRevision === payout.destinationRevision && details.damageClaimId === (payout.damageClaimId ?? undefined) &&
      details.arbitrationId === (payout.arbitrationId ?? undefined) && bankSettlement.state === state &&
      bankSettlement.settlementId === row.id && bankSettlement.journalId === posting.id &&
      (bankSettlement.state === 'settled' || (bankSettlement.originalJournalId === row.journalId && bankSettlement.reason === reviewReason));
    return matches ? document.id : null;
  };

  const [settlementDocumentId, reversalDocumentId] = await Promise.all([
    matchingStatementId(journal, 'settled'), reversed ? matchingStatementId(reversalJournal, 'reversed') : null,
  ]);
  const checks = {
    originalReservation: reserve !== null, transferPosted, settlementPosted, settlementStatement: settlementDocumentId !== null,
    reversalPosted, reversalStatement: reversed ? reversalDocumentId !== null : null,
  };
  const audit: z.output<typeof stripeBankSettlementAudit> = {
    settlementId: row.id, payoutId: payout.id, transferId: transfer.id, stripeAccountId: transfer.destination.stripeAccountId,
    bankPayoutId: row.bankPayoutId, balanceTransactionId: row.balanceTransactionId, journalId: row.journalId,
    settlementDocumentId, reversalDocumentId,
    environment: 'sandbox', currency: 'LKR', state: reversed ? 'review_required' : 'settled',
    passed: !Object.values(checks).includes(false), checks,
  };
  if (!audit.passed || !transfer.providerTransferId) return { audit, reversalEvidence: null };
  const expected = {
    id: transfer.id, amountMinor: transfer.amountMinor, providerTransferId: transfer.providerTransferId,
    stripeAccountId: transfer.destination.stripeAccountId, platformAccountId: transfer.destination.platformAccountId,
  };
  if (reviewReason === 'bank_payout_failed') {
    return { audit, reversalEvidence: { ...expected, reason: reviewReason, bankPayoutId: row.bankPayoutId } };
  }
  if (reviewReason === 'transfer_reversed') {
    return { audit, reversalEvidence: { ...expected, reason: reviewReason, reversedMinor: transfer.reversedMinor } };
  }
  return { audit, reversalEvidence: null };
}
