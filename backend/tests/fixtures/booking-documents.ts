const id = '5f6fe928-b401-416b-91d0-9a0af6a11203';
const bookingId = 'a018594a-02ce-445f-97c7-6ebc73d5bb14';
const issuedAt = '2026-12-13T00:00:00.000Z';
const common = { version: 1, issuedAt } as const;
const issuer = {
  legalName: 'StageLink Café Fixture Company',
  registeredAddress: 'A synthetic address with a long registered location for layout verification in Colombo, Sri Lanka, including the fictional suite and mailing information.',
  registrationNumber: 'QA-13456', taxRegistration: 'QA-000222',
};
const allocation = { grossMinor: 35_011, platformFeeMinor: 1_751, netMinor: 33_260, destinationRevision: 2 };
const reference = { settlementId: id, journalId: '668bc5c4-3510-4400-b69f-238d03c4d2d1' };
const invoice = {
  ...common, kind: 'invoice', issuer, totalMinor: 600_000, advanceMinor: 300_000, depositMinor: 100_000,
  startsAt: issuedAt, endsAt: '2026-12-13T09:00:00.000Z', agreementDigest: '0'.repeat(64),
} as const;
const capture = {
  ...common, kind: 'receipt', purpose: 'advance', amountMinor: 600_000, gateway: 'Stripe', orderId: id,
} as const;
const refund = {
  version: 2, issuedAt, kind: 'receipt', purpose: 'deposit', amountMinor: 15_000, gateway: 'PayHere',
  orderId: id, disposition: 'refunded', refundContext: 'deposit_claim', refundExecutionId: id, journalId: reference.journalId,
} as const;

export const bookingPdfFixtures = ([
  ['invoice', 'Booking invoice', invoice],
  ['max-issuer', 'Booking invoice', { ...invoice, issuer: {
    legalName: 'W'.repeat(120), registeredAddress: 'WWWW '.repeat(44).trimEnd(),
    registrationNumber: 'W'.repeat(60), taxRegistration: 'W'.repeat(60),
  } }],
  ['capture-review', 'Payment receipt', { ...capture, disposition: 'review' }],
  ['payhere-refund', 'Refund receipt', refund],
  ['manual-refund', 'Refund receipt', { ...refund, refundMethod: 'manual_bank' }],
  ['payout-reservation', 'Provider settlement statement', { ...common, ...allocation, kind: 'settlement' }],
  ['bank-settlement', 'Bank payout settlement', {
    version: 2, issuedAt, ...allocation, kind: 'settlement', bankSettlement: { ...reference, state: 'settled' },
  }],
  ['bank-reversal', 'Bank payout settlement reversal', { version: 2, issuedAt, ...allocation, kind: 'settlement', bankSettlement: {
    ...reference, state: 'reversed', originalJournalId: id, reason: 'transfer_reversed',
  } }],
  ['manual-settlement', 'Manual payout settlement', { version: 3, issuedAt, ...allocation, kind: 'settlement', manualSettlement: {
    ...reference, revision: 2, state: 'settled',
  } }],
  ['manual-reversal', 'Manual payout settlement reversal', { version: 3, issuedAt, ...allocation, kind: 'settlement', manualSettlement: {
    ...reference, revision: 2, state: 'reversed', originalJournalId: id,
  } }],
  ['stripe-charge', 'Payment receipt', { ...capture, issuer, disposition: 'captured', stripeAmount: { currency: 'SGD', amountMinor: 2336 } }],
  ['stripe-refund', 'Refund receipt', { ...refund, gateway: 'Stripe', stripeAmount: { currency: 'USD', amountMinor: 425 } }],
  ['stripe-review-refund', 'Refund receipt', {
    ...refund, gateway: 'Stripe', refundContext: 'capture_review', amountMinor: 600_000,
    stripeAmount: { currency: 'SGD', amountMinor: 2334 },
  }],
] as const).map(([name, title, snapshot]) => ({ name, title, record: { id, bookingId, kind: snapshot.kind, snapshot } }));
