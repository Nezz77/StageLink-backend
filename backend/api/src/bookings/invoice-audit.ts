import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { BookingDocument, Prisma } from '../../../generated/prisma/client.js';
import { bookingDocumentBytesMatch, documentKey, documentSnapshot, maxBookingDocumentBytes } from '../../../shared/booking-documents.js';
import type { MediaStore } from '../../../shared/media-store.js';
import { PublicError } from '../auth/errors.js';
import { acceptedQuotationArtifact } from './quotations.js';

const pdfIntegrity = z.enum(['verified', 'not_ready', 'unavailable', 'legacy_unverified', 'mismatch']);
export const invoiceAudit = z.object({
  documentId: z.uuid(), bookingId: z.uuid(), agreementId: z.uuid().nullable(),
  environment: z.literal('sandbox'), passed: z.boolean(),
  checks: z.object({
    acceptedAgreement: z.boolean(), agreementIntegrity: z.boolean(), invoiceMatchesAgreement: z.boolean(),
    issuerRecorded: z.boolean(), pdfIntegrity,
  }),
});

export async function readInvoiceAudit(tx: Prisma.TransactionClient, id: string) {
  const row = await tx.bookingDocument.findUnique({ where: { id, kind: 'invoice' } });
  if (!row) throw new PublicError(404, 'DOCUMENT_NOT_FOUND', 'This booking document is unavailable.');
  const agreement = await tx.bookingAgreement.findUnique({
    where: { id: row.sourceId, bookingId: row.bookingId, quotation: { bookingId: row.bookingId } },
    include: { booking: true, quotation: true },
  });
  const saved = documentSnapshot.safeParse(row.snapshot);
  const invoice = saved.success && saved.data.kind === 'invoice' ? saved.data : null;
  let acceptedAgreement = false;
  let agreementIntegrity = false;
  let invoiceMatchesAgreement = false;
  if (agreement) {
    const { booking, quotation, createdAt } = agreement;
    const participants = [booking.customerId, booking.providerId];
    const acceptedBy = quotation.decidedBy;
    acceptedAgreement = Boolean(acceptedBy && acceptedBy !== quotation.authorId &&
      participants.includes(acceptedBy) && participants.includes(quotation.authorId) &&
      quotation.decision === 'accepted' && quotation.decidedAt?.getTime() === createdAt.getTime() &&
      booking.agreedAt?.getTime() === createdAt.getTime());
    if (acceptedAgreement && acceptedBy) {
      try {
        const terms = acceptedQuotationArtifact(booking, quotation, acceptedBy, createdAt);
        const total = terms.lines.reduce((sum, line) => sum + line.quantity * line.unitPriceMinor, 0);
        agreementIntegrity = createHash('sha256').update(agreement.artifact).digest('hex') === agreement.digest &&
          total > 0 && total === terms.totalMinor && isDeepStrictEqual(JSON.parse(agreement.artifact), terms);
        invoiceMatchesAgreement = Boolean(agreementIntegrity && invoice && invoice.agreementDigest === agreement.digest &&
          invoice.issuedAt === terms.acceptedAt && invoice.startsAt === terms.startsAt && invoice.endsAt === terms.endsAt &&
          invoice.totalMinor === terms.totalMinor && invoice.advanceMinor === terms.serviceAdvanceMinor &&
          invoice.depositMinor === terms.depositMinor);
      } catch {
        // Invalid historical quotation or agreement data cannot establish provenance.
      }
    }
  }
  return { row, agreementId: agreement?.id ?? null,
    checks: { acceptedAgreement, agreementIntegrity, invoiceMatchesAgreement, issuerRecorded: Boolean(invoice?.issuer) } };
}

export async function invoicePdfIntegrity(store: MediaStore, row: BookingDocument): Promise<z.infer<typeof pdfIntegrity>> {
  if (row.status !== 'ready' || !row.renderId) return 'not_ready';
  if (row.pdfSha256 === null || row.pdfByteLength === null) return 'legacy_unverified';
  try {
    const bytes = await store.get(documentKey(row.id, row.renderId), maxBookingDocumentBytes);
    return bytes.subarray(0, 5).toString() === '%PDF-' && bookingDocumentBytesMatch(row, bytes) ? 'verified' : 'mismatch';
  } catch {
    return 'unavailable';
  }
}
