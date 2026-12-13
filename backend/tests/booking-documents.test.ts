import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { documentNumber, renderBookingDocument } from '../shared/booking-documents.js';

test('server renders each sandbox booking document from its stable snapshot', () => {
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
    const pdf = renderBookingDocument(record);
    const source = pdf.toString('latin1');
    assert.match(source, /^%PDF-/);
    assert.match(source, /%%EOF$/);
    assert.ok(source.includes('/Title (StageLink ' + expectedTitles[index] + ')'));
    assert.match(source, /\/Lang \(en\)/);
    assert.match(source, /\/DisplayDocTitle true/);
    assert.deepEqual(renderBookingDocument(record), pdf);
    if ('stripeAmount' in snapshot) {
      const stream = '\nstream\n';
      const offset = pdf.indexOf(stream);
      assert.ok(offset >= 0);
      const dataStart = offset + stream.length;
      const dataEnd = pdf.indexOf('\nendstream', dataStart);
      assert.ok(dataEnd > dataStart);
      const content = inflateSync(pdf.subarray(dataStart, dataEnd)).toString('latin1');
      const labels = snapshot.version === 1 ? ['Stripe charge amount', 'LKR 6000.00', 'SGD 23.36']
        : ['Stripe refund amount', 'LKR 150.00', 'USD 4.25'];
      for (const label of ['Ledger amount', ...labels]) assert.ok(content.includes('(' + label + ')'), label);
    }
  }
  assert.equal(documentNumber('receipt', id), 'RCT-' + id.toUpperCase());
  assert.throws(() => renderBookingDocument({ id, bookingId, kind: 'receipt', snapshot: snapshots[0] }), /kind mismatch/);
  assert.throws(() => renderBookingDocument({ id, bookingId, kind: 'settlement', snapshot: { ...snapshots[3], version: 2 } }));
  assert.throws(() => renderBookingDocument({ id, bookingId, kind: 'receipt', snapshot: { ...snapshots[2], amountMinor: 0 } }));
});
