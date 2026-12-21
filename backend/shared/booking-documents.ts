import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { z } from 'zod';
import { Prisma, type BookingDocument, type BookingDocumentKind } from '../generated/prisma/client.js';
import type { MediaStore } from './media-store.js';
import type { Resources } from './resources.js';
import { bookingDocumentIssuer, type BookingDocumentIssuer } from './booking-document-issuer.js';
import { log } from './log.js';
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
    refundExecutionId: z.uuid(), journalId: z.uuid(), refundContext: z.enum(['cancellation', 'deposit_claim', 'arbitration', 'capture_review']),
    refundMethod: z.literal('manual_bank').optional(), issuer: bookingDocumentIssuer.optional(),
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
export const maxBookingDocumentBytes = 1024 * 1024;
export const bookingPdfContentDigest = (sha256: string) => 'sha-256=:' + Buffer.from(sha256, 'hex').toString('base64') + ':';
export const bookingDocumentBytesMatch = (record: Pick<BookingDocument, 'pdfByteLength' | 'pdfSha256'>, bytes: Buffer) =>
  bytes.length === record.pdfByteLength && createHash('sha256').update(bytes).digest('hex') === record.pdfSha256;
type RenderedDocumentData = Pick<BookingDocument, 'id' | 'bookingId' | 'kind' | 'snapshot'>;

function bookingDocumentSnapshotHash(row: RenderedDocumentData) {
  // The parsed snapshot has a stable field order regardless of JSONB key order.
  const parsed = documentSnapshot.safeParse(row.snapshot);
  if (!parsed.success || parsed.data.kind !== row.kind) return null;
  const data = JSON.stringify([row.id, row.bookingId, parsed.data]);
  return createHash('sha256').update(data).digest('hex');
}

export function bookingDocumentSnapshotMatches(row: RenderedDocumentData & Pick<BookingDocument, 'pdfSnapshotSha256'>) {
  return row.pdfSnapshotSha256 === null || row.pdfSnapshotSha256 === bookingDocumentSnapshotHash(row);
}

export const bookingPdfIntegrityStatus = z.enum(['verified', 'not_ready', 'unavailable', 'legacy_unverified', 'mismatch']);

export async function bookingPdfIntegrity(store: MediaStore, row: RenderedDocumentData & Pick<BookingDocument,
  'status' | 'renderId' | 'pdfSnapshotSha256' | 'pdfSha256' | 'pdfByteLength'>): Promise<z.infer<typeof bookingPdfIntegrityStatus>> {
  if (row.status !== 'ready' || !row.renderId) return 'not_ready';
  if (row.pdfSha256 === null || row.pdfByteLength === null) return 'legacy_unverified';
  if (!bookingDocumentSnapshotMatches(row)) return 'mismatch';
  try {
    const bytes = await store.get(documentKey(row.id, row.renderId), maxBookingDocumentBytes);
    if (bytes.subarray(0, 5).toString() !== '%PDF-' || !bookingDocumentBytesMatch(row, bytes)) return 'mismatch';
    return row.pdfSnapshotSha256 === null ? 'legacy_unverified' : 'verified';
  } catch {
    return 'unavailable';
  }
}

export const documentNumber = (kind: BookingDocumentKind, id: string) =>
  ({ invoice: 'INV', receipt: 'RCT', settlement: 'SET' })[kind] + '-' + id.toUpperCase();

const titles = { invoice: 'Booking invoice', receipt: 'Payment receipt', settlement: 'Provider settlement statement' };
const refundContexts = { cancellation: 'Booking cancellation', deposit_claim: 'Rental deposit claim',
  arbitration: 'Dispute arbitration', capture_review: 'Payment capture review' };
const amount = (minorUnits: number) => 'LKR ' + (minorUnits / 100).toFixed(2);
const require = createRequire(import.meta.url);
const regularFont = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const boldFont = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');
const points = (millimeters: number) => millimeters * 72 / 25.4;

export async function renderBookingDocument(record: RenderedDocumentData) {
  const snapshot = documentSnapshot.parse(record.snapshot);
  if (snapshot.kind !== record.kind) throw new Error('Document kind mismatch');
  const bank = snapshot.kind === 'settlement' && snapshot.version === 2 ? snapshot.bankSettlement : undefined;
  const manual = snapshot.kind === 'settlement' && snapshot.version === 3 ? snapshot.manualSettlement : undefined;
  const movement = bank ?? manual;
  const title = movement
    ? (manual ? 'Manual payout settlement' : 'Bank payout settlement') + (movement.state === 'reversed' ? ' reversal' : '')
    : snapshot.kind === 'receipt' && snapshot.version === 2 ? 'Refund receipt' : titles[snapshot.kind];
  const number = documentNumber(record.kind, record.id);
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

  const pdf = new PDFDocument({
    size: 'A4', margin: 0, pdfVersion: '1.7', tagged: true, lang: 'en', displayTitle: true, font: regularFont,
    info: { Title: 'StageLink ' + title, Author: 'StageLink', Subject: 'Sandbox record ' + number, CreationDate: new Date(snapshot.issuedAt) },
  });
  // PDFKit's PDF/UA subset writes a CIDSet that can omit component glyphs of accented letters.
  // PDF/UA-1 permits leaving the CIDSet out, so add the identification through the XMP metadata API.
  pdf.appendXML(`<rdf:Description xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/" rdf:about="">
    <pdfuaid:part>1</pdfuaid:part>
  </rdf:Description>`);
  const left = points(17);
  pdf.markContent('Artifact', { type: 'Layout' });
  pdf.rect(0, 0, pdf.page.width, points(34)).fill('#19122c');
  pdf.endMarkedContent();

  const document = pdf.struct('Document');
  pdf.addStructure(document);
  document.add(pdf.struct('P', {}, () => {
    pdf.font(boldFont).fontSize(20).fillColor('#ffffff').text('StageLink ', left, points(10));
  }));
  document.add(pdf.struct('P', {}, () => {
    pdf.fontSize(9).text('SANDBOX RECORD ', left, points(21));
  }));
  document.add(pdf.struct('H1', {}, () => {
    pdf.fontSize(17).fillColor('#221e2c').text(title + ' ', left, points(41));
  }));

  const details = pdf.struct('L');
  document.add(details);
  const labelWidth = points(52);
  const valueWidth = points(120);
  const valueX = points(73);
  let y = points(61);
  for (const [label, value] of rows) {
    const labelText = label + ' ';
    const valueText = value + ' ';
    const labelHeight = pdf.font(boldFont).fontSize(10).heightOfString(labelText, { width: labelWidth });
    const valueHeight = pdf.font(regularFont).heightOfString(valueText, { width: valueWidth });
    const row = pdf.struct('LI');
    details.add(row);
    row.add(pdf.struct('Lbl', {}, () => { pdf.font(boldFont).text(labelText, left, y, { width: labelWidth }); }));
    row.add(pdf.struct('LBody', {}, () => { pdf.font(regularFont).text(valueText, valueX, y, { width: valueWidth }); }));
    row.end();
    y += Math.max(points(8), Math.max(labelHeight, valueHeight) + points(3));
  }
  details.end();

  pdf.markContent('Artifact', { type: 'Layout' });
  pdf.moveTo(left, points(275)).lineTo(points(193), points(275)).stroke('#d7d0e4');
  pdf.endMarkedContent();
  document.add(pdf.struct('P', {}, () => {
    pdf.font(regularFont).fontSize(8).text('StageLink sandbox record. For testing purposes. ', left, points(280));
  }));
  document.end();
  pdf.end();
  const chunks: Buffer[] = [];
  for await (const chunk of pdf) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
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
    const lease = { id: row.id, leaseId };
    const releaseLease = { leaseId: null, leaseUntil: null };
    const renderedVersion = {
      ...lease, bookingId: row.bookingId, kind: row.kind, snapshot: { equals: row.snapshot ?? Prisma.JsonNull },
    };
    const pdfSnapshotSha256 = bookingDocumentSnapshotHash(row);
    let bytes: Buffer;
    try {
      if (!pdfSnapshotSha256) throw new Error('Invalid booking document snapshot');
      bytes = await renderBookingDocument(row);
      if (!bytes.length || bytes.length > maxBookingDocumentBytes) throw new Error('Invalid booking PDF size');
    } catch {
      const failed = await db.bookingDocument.updateMany({
        where: renderedVersion,
        data: { ...releaseLease, status: 'failed', pdfSha256: null, pdfByteLength: null, pdfSnapshotSha256: null },
      });
      if (!failed.count) await db.bookingDocument.updateMany({ where: lease, data: releaseLease });
      continue;
    }
    const pdfSha256 = createHash('sha256').update(bytes).digest('hex');
    const key = documentKey(row.id, leaseId);
    try {
      await store.put(key, bytes, 'application/pdf');
    } catch {
      // A lost response can leave an object behind. This key belongs only to this attempt.
      await store.remove(key).catch(() => log('booking_document.cleanup_failed', { code: 'PDF_STORAGE_CLEANUP' }));
      log('booking_document.upload_deferred', { code: 'PDF_STORAGE_RETRY' });
      // Leave this lease in place so the next scan waits before retrying.
      continue;
    }
    const saved = await db.bookingDocument.updateMany({
      where: renderedVersion,
      data: { ...releaseLease, status: 'ready', renderId: leaseId, pdfSha256, pdfByteLength: bytes.length, pdfSnapshotSha256 },
    });
    if (!saved.count) {
      await store.remove(key);
      await db.bookingDocument.updateMany({ where: lease, data: releaseLease });
    }
  }
}
