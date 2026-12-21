import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Booking, ManualSandboxPayout, ManualSandboxPayoutReversal, PayoutOrder, Prisma } from '../../../generated/prisma/client.js';
import { documentSnapshot } from '../../../shared/booking-documents.js';
import { databaseNow } from '../../../shared/database-clock.js';
import { openAccount, postedBalance, postJournal } from '../../../shared/payments/journal.js';
import { PublicError } from '../auth/errors.js';
import { maxMinor } from '../bookings/lifecycle.js';
import { uuid } from './orders.js';
import { payoutFund, payoutReservationAccount, type PayoutLedgerAmounts, type PayoutPosting } from './payout-eligibility.js';

const positive = z.number().int().positive().max(maxMinor);
const reason = z.string().trim().min(10).max(500);
const testReference = z.string().trim().toUpperCase().regex(/^SBX-[A-Z0-9][A-Z0-9-]{3,75}$/);
export const manualPayoutLedger = {
  settlementSource: 'payout.sandbox.manual.settle', reversalSource: 'payout.sandbox.manual.reversal',
  clearingScope: 'sandbox:manual-payouts', feeScope: 'platform:sandbox:manual:fees',
};
const { settlementSource, reversalSource, clearingScope, feeScope } = manualPayoutLedger;
export const manualSandboxStatus = z.enum(['awaiting_review', 'settled', 'review_required', 'reversed']);
export const manualSandboxRecord = z.object({
  testReference, amountMinor: positive, destinationRevision: positive, reason,
}).strict();
export const manualSandboxCorrection = z.object({
  expectedRevision: positive.max(maxMinor - 1), expectedDestinationRevision: positive.optional(), testReference, reason,
}).strict();
export const manualSandboxReview = z.object({
  decision: z.enum(['confirm', 'flag']), reason, expectedRevision: positive.optional(),
}).strict();
export const manualSandboxReversal = z.object({ expectedRevision: positive, requestKey: uuid, reason }).strict();
const reversalView = z.object({
  id: uuid, settlementId: uuid, requestKey: uuid, actorId: uuid, reason: z.string(), journalId: uuid, createdAt: z.iso.datetime(),
});
export const manualSandboxView = z.object({
  id: uuid, payoutId: uuid, revision: positive, testReference, amountMinor: positive, destinationRevision: positive,
  environment: z.literal('sandbox'), currency: z.literal('LKR'), state: manualSandboxStatus,
  recordedBy: uuid, recordReason: z.string(), createdAt: z.iso.datetime(),
  reviewedBy: uuid.nullable(), reviewReason: z.string().nullable(), reviewedAt: z.iso.datetime().nullable(),
  journalId: uuid.nullable(), reversal: reversalView.nullable(),
});
export const manualSandboxAudit = z.object({
  payoutId: uuid, bookingId: uuid, settlementId: uuid, journalId: uuid.nullable(), amountMinor: positive,
  revision: positive, destinationRevision: positive, reversalJournalId: uuid.nullable(),
  settlementDocumentId: uuid.nullable(), reversalDocumentId: uuid.nullable(),
  environment: z.literal('sandbox'), currency: z.literal('LKR'), state: manualSandboxStatus, passed: z.boolean(),
  checks: z.object({
    originalReservation: z.boolean(), independentReview: z.boolean(), settlementPosted: z.boolean(),
    settlementStatement: z.boolean(), reversalPosted: z.boolean().nullable(), reversalStatement: z.boolean().nullable(),
  }),
});
export const manualEvidenceInclude = { reversal: true } satisfies Prisma.ManualSandboxPayoutInclude;
export const latestManualSandboxPayout = {
  orderBy: { revision: 'desc' }, take: 1,
} satisfies Prisma.PayoutOrder$manualSandboxPayoutsArgs;
type ManualEvidence = ManualSandboxPayout & { reversal: ManualSandboxPayoutReversal | null };
const journalInclude = {
  entries: { include: { account: { select: { scope: true, kind: true } } } },
} satisfies Prisma.JournalTransactionInclude;
type Posting = Prisma.JournalTransactionGetPayload<{ include: typeof journalInclude }>;

export function manualSandboxState(
  row: Pick<ManualSandboxPayout, 'journalId' | 'reviewedAt'> & { reversal: { id: string } | null },
): z.infer<typeof manualSandboxStatus> {
  if (row.reversal) return 'reversed';
  return row.journalId ? 'settled' : row.reviewedAt ? 'review_required' : 'awaiting_review';
}

export function presentManualSandbox(row: ManualEvidence) {
  const { supersededReversalId: _supersededReversalId, ...evidence } = row;
  return {
    ...evidence, state: manualSandboxState(row), environment: 'sandbox' as const, currency: 'LKR' as const,
    createdAt: row.createdAt.toISOString(), reviewedAt: row.reviewedAt?.toISOString() ?? null,
    reversal: row.reversal ? { ...row.reversal, createdAt: row.reversal.createdAt.toISOString() } : null,
  };
}

export function assertNoManualSandboxPayout(row: { manualSandboxPayouts: { id: string }[] }) {
  if (row.manualSandboxPayouts.length) {
    throw new PublicError(409, 'MANUAL_SANDBOX_PAYOUT_STARTED', 'This reservation is assigned to manual sandbox reconciliation.');
  }
}

export function matchesManualEvidence(
  row: ManualSandboxPayout, actorId: string, input: { testReference: string; reason: string },
) {
  return row.recordedBy === actorId && row.testReference === input.testReference && row.recordReason === input.reason;
}

export async function createManualEvidence(
  tx: Prisma.TransactionClient, payout: PayoutOrder, revision: number, actorId: string,
  input: { testReference: string; reason: string },
) {
  const payoutId = payout.id;
  const inserted = await tx.manualSandboxPayout.createMany({
    data: {
      payoutId, revision, amountMinor: payout.netMinor, destinationRevision: payout.destinationRevision,
      testReference: input.testReference, recordedBy: actorId, recordReason: input.reason,
    },
    skipDuplicates: true,
  });
  if (!inserted.count) {
    throw new PublicError(409, 'MANUAL_PAYOUT_REFERENCE_REUSED', 'This test reference has already been recorded.');
  }
  const row = await tx.manualSandboxPayout.findUniqueOrThrow({
    where: { payoutId_revision: { payoutId, revision } }, include: manualEvidenceInclude,
  });
  return presentManualSandbox(row);
}

export async function reviewManualSandboxPayout(
  tx: Prisma.TransactionClient, payout: PayoutOrder, record: ManualEvidence, actorId: string,
  input: z.infer<typeof manualSandboxReview>, reserve: () => Promise<string>,
) {
  if (record.recordedBy === actorId) {
    throw new PublicError(403, 'MANUAL_PAYOUT_INDEPENDENT_REVIEW_REQUIRED', 'A different administrator must review this record.');
  }
  if (record.reviewedAt) {
    if (record.reviewedBy === actorId && record.reviewReason === input.reason &&
      Boolean(record.journalId) === (input.decision === 'confirm')) {
      return presentManualSandbox(record);
    }
    throw new PublicError(409, 'MANUAL_PAYOUT_REVIEW_RECORDED', 'This sandbox review has already been recorded.');
  }

  let journalId: string | undefined;
  if (input.decision === 'confirm') {
    const reserved = await reserve();
    const fund = payoutFund(payout);
    const cleared = await openAccount(tx, { ...fund, scope: clearingScope, kind: 'clearing' });
    const entries = [
      { accountId: reserved, amountMinor: -BigInt(payout.grossMinor) },
      { accountId: cleared.id, amountMinor: BigInt(payout.netMinor) },
    ];
    if (payout.platformFeeMinor > 0) {
      const fee = await openAccount(tx, { ...fund, scope: feeScope, kind: 'available' });
      entries.push({ accountId: fee.id, amountMinor: BigInt(payout.platformFeeMinor) });
    }
    journalId = await postJournal(tx, { ...fund, source: settlementSource, reference: record.id }, entries);
  }
  return presentManualSandbox(await tx.manualSandboxPayout.update({
    where: { id: record.id },
    data: { reviewedBy: actorId, reviewReason: input.reason, reviewedAt: await databaseNow(tx), journalId },
    include: manualEvidenceInclude,
  }));
}

export function matchesManualReversal(
  reversal: ManualSandboxPayoutReversal, actorId: string, input: z.infer<typeof manualSandboxReversal>,
) {
  return reversal.requestKey === input.requestKey.toLowerCase() && reversal.actorId === actorId && reversal.reason === input.reason;
}

export function matchesManualPayoutSettlement(
  payout: PayoutLedgerAmounts, record: Pick<ManualSandboxPayout, 'id' | 'amountMinor'>, original: PayoutPosting | null, reserve: string | null,
) {
  const fund = payoutFund(payout);
  const debit = original?.entries.find(entry => entry.accountId === reserve);
  const net = original?.entries.find(entry => entry.account.scope === clearingScope && entry.account.kind === 'clearing');
  const fee = original?.entries.find(entry => entry.account.scope === feeScope && entry.account.kind === 'available');
  const feeMinor = BigInt(payout.platformFeeMinor);
  return Boolean(reserve && original?.postedAt && original.source === settlementSource && original.reference === record.id &&
    original.currency === fund.currency && original.purpose === fund.purpose && record.amountMinor === payout.netMinor &&
    debit?.amountMinor === -BigInt(payout.grossMinor) && net?.amountMinor === BigInt(payout.netMinor) &&
    fee?.amountMinor === (feeMinor > 0n ? feeMinor : undefined) && original.entries.length === (feeMinor > 0n ? 3 : 2));
}

export function independentlyReviewedManualPayout(
  record: Pick<ManualSandboxPayout, 'recordedBy' | 'reviewedBy' | 'reviewedAt'>,
  booking: Pick<Booking, 'providerId' | 'customerId'>,
) {
  const participants = [booking.customerId, booking.providerId];
  return record.reviewedBy !== null && record.reviewedAt !== null && record.reviewedBy !== record.recordedBy &&
    !participants.includes(record.reviewedBy) && !participants.includes(record.recordedBy);
}

export async function auditManualSandboxPayout(
  tx: Prisma.TransactionClient, payout: PayoutOrder, record: ManualEvidence,
  booking: Pick<Booking, 'providerId' | 'customerId'>,
) {
  const getPosting = (id: string) => tx.journalTransaction.findUnique({ where: { id }, include: journalInclude });
  const [reserve, original, compensating] = await Promise.all([
    payoutReservationAccount(tx, payout), record.journalId ? getPosting(record.journalId) : null,
    record.reversal ? getPosting(record.reversal.journalId) : null,
  ]);
  const participants = [booking.customerId, booking.providerId];
  const independentReview = independentlyReviewedManualPayout(record, booking);
  const settlementPosted = matchesManualPayoutSettlement(payout, record, original, reserve);
  const reversal = record.reversal;
  const reversalPosted = reversal ? Boolean(settlementPosted && original && compensating?.postedAt &&
    reversal.actorId !== record.reviewedBy && !participants.includes(reversal.actorId) &&
    compensating.source === reversalSource && compensating.reference === reversal.id &&
    compensating.currency === original.currency && compensating.purpose === original.purpose &&
    compensating.entries.length === original.entries.length && original.entries.every(entry =>
      compensating.entries.some(offset => offset.accountId === entry.accountId && offset.amountMinor === -entry.amountMinor))) : null;

  async function matchingStatementId(posting: Posting, state: 'settled' | 'reversed') {
    const document = await tx.bookingDocument.findUnique({
      where: { bookingId_kind_sourceId: { bookingId: payout.bookingId, kind: 'settlement', sourceId: posting.id } },
      select: { id: true, snapshot: true },
    });
    const snapshot = documentSnapshot.safeParse(document?.snapshot);
    if (!document || !snapshot.success || snapshot.data.kind !== 'settlement' || snapshot.data.version !== 3) return null;
    const { manualSettlement, ...details } = snapshot.data;
    const matches = details.issuedAt === posting.postedAt?.toISOString() && details.grossMinor === payout.grossMinor &&
      details.platformFeeMinor === payout.platformFeeMinor && details.netMinor === payout.netMinor &&
      details.destinationRevision === record.destinationRevision && details.damageClaimId === (payout.damageClaimId ?? undefined) &&
      details.arbitrationId === (payout.arbitrationId ?? undefined) && manualSettlement.state === state &&
      manualSettlement.settlementId === record.id && manualSettlement.revision === record.revision && manualSettlement.journalId === posting.id &&
      (manualSettlement.state === 'settled' || manualSettlement.originalJournalId === record.journalId);
    return matches ? document.id : null;
  }

  const [settlementDocumentId, reversalDocumentId] = await Promise.all([
    original ? matchingStatementId(original, 'settled') : null,
    compensating ? matchingStatementId(compensating, 'reversed') : null,
  ]);
  const checks = {
    originalReservation: reserve !== null, independentReview, settlementPosted, settlementStatement: settlementDocumentId !== null,
    reversalPosted, reversalStatement: reversal ? reversalDocumentId !== null : null,
  };
  return {
    payoutId: payout.id, bookingId: payout.bookingId, settlementId: record.id, journalId: record.journalId,
    revision: record.revision, destinationRevision: record.destinationRevision, reversalJournalId: reversal?.journalId ?? null,
    settlementDocumentId, reversalDocumentId, amountMinor: record.amountMinor, environment: 'sandbox' as const, currency: 'LKR' as const,
    state: manualSandboxState(record), passed: Object.values(checks).every(check => check !== false), checks,
  };
}

export async function reverseManualSandboxPayout(
  tx: Prisma.TransactionClient, payout: PayoutOrder, record: ManualEvidence, actorId: string,
  input: z.infer<typeof manualSandboxReversal>,
) {
  const requestKey = input.requestKey.toLowerCase();
  const prior = record.reversal;
  if (prior) {
    if (matchesManualReversal(prior, actorId, input)) {
      return presentManualSandbox(record);
    }
    throw new PublicError(409, 'MANUAL_PAYOUT_REVERSAL_RECORDED', 'This sandbox reversal has already been recorded.');
  }
  if (!record.journalId || !record.reviewedBy) {
    throw new PublicError(409, 'MANUAL_PAYOUT_NOT_SETTLED', 'Only a posted manual sandbox settlement can be reversed.');
  }
  if (record.reviewedBy === actorId) {
    throw new PublicError(403, 'MANUAL_PAYOUT_INDEPENDENT_REVERSAL_REQUIRED', 'A different administrator must record the reversal.');
  }

  const fund = payoutFund(payout);
  const [original, reserve] = await Promise.all([
    tx.journalTransaction.findUnique({
      where: { id: record.journalId },
      include: journalInclude,
    }),
    payoutReservationAccount(tx, payout),
  ]);
  if (!reserve || !original || !matchesManualPayoutSettlement(payout, record, original, reserve) || await postedBalance(tx, reserve) !== 0n) {
    throw new PublicError(409, 'MANUAL_PAYOUT_REVERSAL_NOT_ELIGIBLE', 'Review the original settlement journal and reserve before reversing.');
  }

  const id = randomUUID();
  const journalId = await postJournal(tx, { ...fund, source: reversalSource, reference: id },
    original.entries.map(entry => ({ accountId: entry.accountId, amountMinor: -entry.amountMinor })));
  const reversal = await tx.manualSandboxPayoutReversal.create({
    data: { id, settlementId: record.id, requestKey, actorId, reason: input.reason, journalId },
  });
  return presentManualSandbox({ ...record, reversal });
}
