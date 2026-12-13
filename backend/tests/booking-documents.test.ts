import { test } from 'node:test';
import assert from 'node:assert/strict';
import { documentNumber, renderBookingDocument } from '../shared/booking-documents.js';
import { bookingPdfFixtures } from './fixtures/booking-documents.js';

test('server renders tagged sandbox booking documents from stable snapshots', async () => {
  for (const { title, record } of bookingPdfFixtures) {
    const pdf = await renderBookingDocument(record);
    const source = pdf.toString('latin1');
    assert.match(source, /^%PDF-/);
    assert.match(source, /%%EOF\s*$/);
    assert.ok(source.includes('(StageLink ' + title + ')'));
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
  const invoice = bookingPdfFixtures.find(fixture => fixture.name === 'invoice')!.record;
  const reservation = bookingPdfFixtures.find(fixture => fixture.name === 'payout-reservation')!.record;
  const refund = bookingPdfFixtures.find(fixture => fixture.name === 'payhere-refund')!.record;
  assert.equal(documentNumber('receipt', invoice.id), 'RCT-' + invoice.id.toUpperCase());
  await assert.rejects(renderBookingDocument({ ...invoice, kind: 'receipt' }), /kind mismatch/);
  await assert.rejects(renderBookingDocument({ ...reservation, snapshot: { ...reservation.snapshot, version: 2 } }));
  await assert.rejects(renderBookingDocument({ ...refund, snapshot: { ...refund.snapshot, amountMinor: 0 } }));
});
