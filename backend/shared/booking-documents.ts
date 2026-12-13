import { randomUUID } from 'node:crypto';
import { jsPDF } from 'jspdf';
import { z } from 'zod';
import type { BookingDocument, BookingDocumentKind, Prisma } from '../generated/prisma/client.js';
import type { MediaStore } from './media-store.js';
import type { Resources } from './resources.js';
import { bookingDocumentIssuer, type BookingDocumentIssuer } from './booking-document-issuer.js';
import { stripeCurrencyOption } from './payments/stripe-currencies.js';

const minor = z.number().int().nonnegative().max(2_147_483_647);
const time = z.iso.datetime();
const invoice = z.object({
  version: z.literal(1), kind: z.literal('invoice'), issuedAt: time,
  issuer: bookingDocumentIssuer.optional(),
  totalMinor: minor, advanceMinor: minor, depositMinor: minor,
  startsAt: time, endsAt: time, agreementDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
const receiptFields = {
  kind: z.literal('receipt'), issuedAt: time,
  purpose: z.enum(['advance', 'balance', 'deposit']), amountMinor: minor,
  gateway: z.enum(['PayHere', 'Stripe']), orderId: z.string().uuid(),
  stripeAmount: stripeCurrencyOption.optional(),
};
const receipt = z.discriminatedUnion('version', [
  z.object({ ...receiptFields, version: z.literal(1), disposition: z.enum(['captured', 'review']), issuer: bookingDocumentIssuer.optional() }),
  z.object({
    ...receiptFields, version: z.literal(2), disposition: z.literal('refunded'), amountMinor: minor.positive(),
    refundExecutionId: z.uuid(), journalId: z.uuid(), refundContext: z.enum(['cancellation', 'deposit_claim', 'arbitration']),
    refundMethod: z.literal('manual_bank').optional(),
  }),
]);
const settlementReference = { settlementId: z.uuid(), journalId: z.uuid() };
const bankSettlement = z.discriminatedUnion('state', [
  z.object({ ...settlementReference, state: z.literal('settled') }),
  z.object({
    ...settlementReference, state: z.literal('reversed'), originalJournalId: z.uuid(),
    reason: z.enum(['bank_payout_failed', 'transfer_reversed']),
  }),
]);
const manualSettlementReference = { ...settlementReference, revision: z.number().int().positive() };
const manualSettlement = z.discriminatedUnion('state', [
  z.object({ ...manualSettlementReference, state: z.literal('settled') }),
  z.object({ ...manualSettlementReference, state: z.literal('reversed'), originalJournalId: z.uuid() }),
]);
const settlementFields = {
  kind: z.literal('settlement'), issuedAt: time,
  grossMinor: minor, platformFeeMinor: minor, netMinor: minor,
  destinationRevision: z.number().int().positive(), damageClaimId: z.uuid().optional(), arbitrationId: z.uuid().optional(),
};
const settlement = z.discriminatedUnion('version', [
  z.object({ ...settlementFields, version: z.literal(1) }),
  z.object({ ...settlementFields, version: z.literal(2), bankSettlement }),
  z.object({ ...settlementFields, version: z.literal(3), manualSettlement }),
]);
export const documentSnapshot = z.discriminatedUnion('kind', [invoice, receipt, settlement]);
export async function issueDocument(
  tx: Prisma.TransactionClient, bookingId: string, sourceId: string, snapshot: z.infer<typeof documentSnapshot>,
  issuer?: BookingDocumentIssuer,
) {
  await tx.bookingDocument.create({
    data: { bookingId, sourceId, kind: snapshot.kind, snapshot: documentSnapshot.parse({
      ...snapshot, ...(issuer ? { issuer } : {}),
    }) },
  });
}

export const documentKey = (id: string, renderId: string) => 'booking-documents/' + id + '/' + renderId + '.pdf';
export const documentNumber = (kind: BookingDocumentKind, id: string) =>
  ({ invoice: 'INV', receipt: 'RCT', settlement: 'SET' })[kind] + '-' + id.toUpperCase();

const titles = { invoice: 'Booking invoice', receipt: 'Payment receipt', settlement: 'Provider settlement statement' };
const refundContexts = { cancellation: 'Booking cancellation', deposit_claim: 'Rental deposit claim', arbitration: 'Dispute arbitration' };
const amount = (minorUnits: number) => 'LKR ' + (minorUnits / 100).toFixed(2);

export function renderBookingDocument(record: Pick<BookingDocument, 'id' | 'kind' | 'bookingId' | 'snapshot'>) {
  const snapshot = documentSnapshot.parse(record.snapshot);
  if (snapshot.kind !== record.kind) throw new Error('Document kind mismatch');
  const bank = snapshot.kind === 'settlement' && snapshot.version === 2 ? snapshot.bankSettlement : undefined;
  const manual = snapshot.kind === 'settlement' && snapshot.version === 3 ? snapshot.manualSettlement : undefined;
  const movement = bank ?? manual;
  const title = movement
    ? (manual ? 'Manual payout settlement' : 'Bank payout settlement') + (movement.state === 'reversed' ? ' reversal' : '')
    : snapshot.kind === 'receipt' && snapshot.version === 2 ? 'Refund receipt' : titles[snapshot.kind];
  const number = documentNumber(record.kind, record.id);
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  pdf.setFileId(record.id.replaceAll('-', ''));
  pdf.setCreationDate(new Date(snapshot.issuedAt));
  pdf.setProperties({ title: 'StageLink ' + title, author: 'StageLink', subject: 'Sandbox record' });
  pdf.setLanguage('en');
  pdf.viewerPreferences({ DisplayDocTitle: true });
  pdf.setFillColor(255, 255, 255);
  pdf.rect(0, 0, 210, 297, 'F');
  pdf.setFillColor(25, 18, 44);
  pdf.rect(0, 0, 210, 34, 'F');
  pdf.setTextColor(255, 255, 255);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(20);
  pdf.text('StageLink', 17, 17);
  pdf.setFontSize(9);
  pdf.text('SANDBOX RECORD', 17, 25);
  pdf.setTextColor(34, 30, 44);
  pdf.setFontSize(17);
  pdf.text(title, 17, 48);
  const rows: [string, string][] = [
    ['Document', number], ['Booking', record.bookingId], ['Issued (UTC)', snapshot.issuedAt],
  ];
  if ('issuer' in snapshot && snapshot.issuer) {
    const { legalName, registeredAddress, registrationNumber, taxRegistration } = snapshot.issuer;
    rows.push(['Issuer', legalName], ['Registered address', registeredAddress]);
    if (registrationNumber) rows.push(['Company registration', registrationNumber]);
    if (taxRegistration) rows.push(['Tax registration', taxRegistration]);
  }
  switch (snapshot.kind) {
    case 'invoice':
      rows.push(['Service price', amount(snapshot.totalMinor)], ['Service advance', amount(snapshot.advanceMinor)],
        ['Refundable deposit', amount(snapshot.depositMinor)], ['Starts (UTC)', snapshot.startsAt],
        ['Ends (UTC)', snapshot.endsAt], ['Agreement SHA-256', snapshot.agreementDigest]);
      break;
    case 'receipt': {
      const refunded = snapshot.version === 2;
      const amountLabel = refunded ? 'Refunded amount' : 'Captured amount';
      rows.push(['Payment', snapshot.purpose], [snapshot.stripeAmount ? 'Ledger amount' : amountLabel, amount(snapshot.amountMinor)]);
      if (snapshot.stripeAmount) {
        const { currency, amountMinor } = snapshot.stripeAmount;
        rows.push([refunded ? 'Stripe refund amount' : 'Stripe charge amount', `${currency} ${(amountMinor / 100).toFixed(2)}`]);
      }
      rows.push(['Gateway', snapshot.gateway], ['Payment order', snapshot.orderId]);
      if (snapshot.version === 2) {
        if (snapshot.refundMethod === 'manual_bank') rows.push(['Refund method', 'Manual bank refund (sandbox)']);
        rows.push(['Refund context', refundContexts[snapshot.refundContext]], ['Refund execution', snapshot.refundExecutionId],
          ['Ledger journal', snapshot.journalId], ['Refund status', 'Posted in the sandbox ledger']);
      } else {
        rows.push(['Capture disposition', snapshot.disposition === 'review' ? 'Reconciliation required' : 'Captured in sandbox']);
      }
      break;
    }
    case 'settlement':
      if (snapshot.damageClaimId) rows.push(['Damage claim', snapshot.damageClaimId]);
      if (snapshot.arbitrationId) rows.push(['Arbitration decision', snapshot.arbitrationId]);
      const grossLabel = snapshot.damageClaimId
        ? (movement ? 'Deposit deduction' : 'Reserved deposit deduction')
        : (movement ? 'Gross service funds' : 'Reserved service funds');
      rows.push([grossLabel, amount(snapshot.grossMinor)],
        ['Platform fee', amount(snapshot.platformFeeMinor)], ['Provider net', amount(snapshot.netMinor)],
        ['Destination revision', String(snapshot.destinationRevision)]);
      if (movement) {
        rows.push([manual ? 'Manual settlement' : 'Bank settlement', movement.settlementId], ['Ledger journal', movement.journalId]);
        if (manual) rows.push(['Evidence revision', String(manual.revision)]);
        if (movement.state === 'settled') {
          rows.push(['Settlement status', bank ? 'Posted from Stripe test bank payout evidence' : 'Posted in the sandbox ledger']);
        } else {
          rows.push(['Original journal', movement.originalJournalId], ['Settlement status', 'Reversed in the sandbox ledger']);
          if (bank?.state === 'reversed') {
            rows.push(['Reason', bank.reason === 'bank_payout_failed' ? 'Stripe test bank payout failed' : 'Stripe test transfer reversed']);
          }
        }
      } else {
        rows.push(['Settlement status', 'Funds reserved in sandbox']);
      }
      break;
  }
  let y = 65;
  for (const [label, value] of rows) {
    pdf.setFontSize(10);
    pdf.setFont('helvetica', 'bold');
    pdf.text(label, 17, y);
    pdf.setFont('helvetica', 'normal');
    const lines = pdf.splitTextToSize(value, 119) as string[];
    pdf.text(lines, 73, y);
    y += 8 + (lines.length - 1) * 5;
  }
  pdf.setDrawColor(215, 208, 228);
  pdf.line(17, 275, 193, 275);
  pdf.setFontSize(8);
  pdf.text('StageLink sandbox record. For testing purposes.', 17, 283);
  return Buffer.from(pdf.output('arraybuffer'));
}

export async function processBookingDocuments(db: Resources['db'], store: MediaStore) {
  for (let processed = 0; processed < 4; processed++) {
    const leaseId = randomUUID();
    const [row] = await db.$queryRaw<Pick<BookingDocument, 'id' | 'bookingId' | 'kind' | 'snapshot'>[]>`
      WITH pending AS (
        SELECT id FROM booking_documents
        WHERE status = 'pending' AND (lease_until IS NULL OR lease_until <= clock_timestamp())
        ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE booking_documents d
      SET lease_id = ${leaseId}::uuid, lease_until = clock_timestamp() + INTERVAL '60 seconds'
      FROM pending WHERE d.id = pending.id
      RETURNING d.id, d.booking_id AS "bookingId", d.kind, d.snapshot
    `;
    if (!row) break;
    let status: 'ready' | 'failed' = 'ready';
    try {
      await store.put(documentKey(row.id, leaseId), renderBookingDocument(row), 'application/pdf');
    } catch {
      status = 'failed';
    }
    const saved = await db.bookingDocument.updateMany({
      where: { id: row.id, leaseId }, data: { status, leaseId: null, leaseUntil: null, renderId: status === 'ready' ? leaseId : null },
    });
    if (status === 'ready' && !saved.count) await store.remove(documentKey(row.id, leaseId));
  }
}
