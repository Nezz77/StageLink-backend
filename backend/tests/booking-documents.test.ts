import { test } from 'node:test';
import assert from 'node:assert/strict';
import { documentNumber, renderBookingDocument } from '../shared/booking-documents.js';

test('server renders tagged sandbox booking documents from stable snapshots', async () => {
  const id = '5f6fe928-b401-416b-91d0-9a0af6a11203';
  const bookingId = 'a018594a-02ce-445f-97c7-6ebc73d5bb14';
  const issuedAt = '2026-11-13T18:00:00.000Z';
  const common = { version: 1, issuedAt };
  const allocation = { grossMinor: 35_011, platformFeeMinor: 1_751, netMinor: 33_260, destinationRevision: 2 };
  const reference = { settlementId: id, journalId: '668bc5c4-3510-4400-b69f-238d03c4d2d1' };
  const snapshots = [
    { ...common, kind: 'invoice', totalMinor: 35_011, advanceMinor: 17_506, depositMinor: 0,
      startsAt: issuedAt, endsAt: '2026-11-13T19:00:00.000Z', agreementDigest: '0'.repeat(64) },
    { ...common, kind: 'receipt', purpose: 'advance', amountMinor: 17_506, gateway: 'Stripe', orderId: id, disposition: 'review' },
    { version: 2, issuedAt, kind: 'receipt', purpose: 'deposit', amountMinor: 15_000, gateway: 'PayHere',
      orderId: id, disposition: 'refunded', refundContext: 'deposit_claim', refundExecutionId: id, journalId: reference.journalId },
    { ...common, ...allocation, kind: 'settlement' },
    { version: 2, issuedAt, ...allocation, kind: 'settlement', bankSettlement: { ...reference, state: 'settled' } },
    { version: 2, issuedAt, ...allocation, kind: 'settlement', bankSettlement: {
      ...reference, state: 'reversed', originalJournalId: id, reason: 'transfer_reversed',
    } },
    { version: 3, issuedAt, ...allocation, kind: 'settlement', manualSettlement: { ...reference, revision: 2, state: 'settled' } },
    { version: 3, issuedAt, ...allocation, kind: 'settlement', manualSettlement: {
      ...reference, revision: 2, state: 'reversed', originalJournalId: id,
    } },
    { ...common, kind: 'receipt', purpose: 'advance', amountMinor: 600_000, gateway: 'Stripe', orderId: id, disposition: 'captured',
      stripeAmount: { currency: 'SGD', amountMinor: 2336 } },
    { version: 2, issuedAt, kind: 'receipt', purpose: 'deposit', amountMinor: 15_000, gateway: 'Stripe',
      orderId: id, disposition: 'refunded', refundContext: 'deposit_claim', refundExecutionId: id, journalId: reference.journalId,
      stripeAmount: { currency: 'USD', amountMinor: 425 } },
  ] as const;
  const expectedTitles = [
    'Booking invoice', 'Payment receipt', 'Refund receipt', 'Provider settlement statement',
    'Bank payout settlement', 'Bank payout settlement reversal',
    'Manual payout settlement', 'Manual payout settlement reversal', 'Payment receipt', 'Refund receipt',
  ];
  for (const [index, snapshot] of snapshots.entries()) {
    const record = { id, bookingId, kind: snapshot.kind, snapshot };
    const pdf = await renderBookingDocument(record);
    const source = pdf.toString('latin1');
    assert.match(source, /^%PDF-/);
    assert.match(source, /%%EOF\s*$/);
    assert.ok(source.includes('(StageLink ' + expectedTitles[index] + ')'));
    assert.match(source, /\/Lang \(en\)/);
    assert.match(source, /\/DisplayDocTitle true/);
    assert.match(source, /<pdfuaid:part>1<\/pdfuaid:part>/);
    assert.match(source, /\/StructTreeRoot \d+ 0 R/);
    assert.match(source, /\/Marked true/);
    assert.match(source, /\/S \/H1\b/);
    const labels = source.match(/\/S \/Lbl\b/g) ?? [];
    assert.ok(labels.length > 3);
    assert.equal(source.match(/\/S \/LBody\b/g)?.length, labels.length);
    assert.match(source, /\/ToUnicode \d+ 0 R/);
    assert.match(source, /\/FontFile2 \d+ 0 R/);
    assert.doesNotMatch(source, /\/CIDSet\b/);
    assert.deepEqual(await renderBookingDocument(record), pdf);
  }
  assert.equal(documentNumber('receipt', id), 'RCT-' + id.toUpperCase());
  await assert.rejects(renderBookingDocument({ id, bookingId, kind: 'receipt', snapshot: snapshots[0] }), /kind mismatch/);
  await assert.rejects(renderBookingDocument({ id, bookingId, kind: 'settlement', snapshot: { ...snapshots[3], version: 2 } }));
  await assert.rejects(renderBookingDocument({ id, bookingId, kind: 'receipt', snapshot: { ...snapshots[2], amountMinor: 0 } }));
});
