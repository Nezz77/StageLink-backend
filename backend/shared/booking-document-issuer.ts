import { z } from 'zod';

// Booking PDFs use Helvetica. Use the registered Latin-script form of each value.
const printable = (limit: number) => z.string().trim().min(1).max(limit).regex(/^[\x20-\x7e\xa0-\xff]+$/);

export const bookingDocumentIssuer = z.object({
  legalName: printable(120),
  registeredAddress: printable(220),
  registrationNumber: printable(60).optional(),
  taxRegistration: printable(60).optional(),
}).strict();

export type BookingDocumentIssuer = z.infer<typeof bookingDocumentIssuer>;
