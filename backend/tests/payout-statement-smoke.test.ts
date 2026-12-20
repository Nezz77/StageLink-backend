import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { payoutStatementSmokeConfig, runPayoutStatementSmoke } from '../scripts/payout-statement-smoke.js';
import { documentNumber } from '../shared/booking-documents.js';

const bookingId = 'a018594a-02ce-445f-97c7-6ebc73d5bb14';
const settlementId = '5f6fe928-b401-416b-91d0-9a0af6a11203';
const reversalId = 'e269bb37-7a18-4809-bb0c-50e08bce915e';
const originalJournalId = '668bc5c4-3510-4400-b69f-238d03c4d2d1';
const reversalJournalId = '4367728b-ec8b-4e54-9a70-8062cf68d7b2';
const payoutId = '6fe98539-d97a-4c73-905e-db0b965042b3';
const manualPath = `/api/v1/admin/payouts/${payoutId}/manual-sandbox-settlement`;
const ledgerAuditPath = manualPath + '/' + settlementId + '/audit';
const reviewedPayout = {
  id: settlementId, payoutId, journalId: originalJournalId, revision: 2, amountMinor: 950, destinationRevision: 1,
  currency: 'LKR', environment: 'sandbox', state: 'settled', recordedBy: settlementId, reviewedBy: reversalId,
  reviewedAt: '2026-11-27T08:02:00.000Z', reversal: null, reason: 'private evidence',
};
const payoutAudit = {
  payoutId, bookingId, settlementId, journalId: originalJournalId, amountMinor: 950, currency: 'LKR', environment: 'sandbox',
  revision: 2, destinationRevision: 1, settlementDocumentId: settlementId, reversalDocumentId: null, reversalJournalId: null,
  state: 'settled', passed: true, checks: { originalReservation: true, independentReview: true, settlementPosted: true,
    settlementStatement: true, reversalPosted: null, reversalStatement: null },
};
const env = {
  STAGELINK_SMOKE_ORIGIN: 'https://staging.example.test',
  STAGELINK_SMOKE_BOOKING_ID: bookingId,
  STAGELINK_SMOKE_PAYOUT_SETTLEMENT_DOCUMENT_ID: settlementId,
  STAGELINK_SMOKE_PAYOUT_REVERSAL_DOCUMENT_ID: reversalId,
};
const credentials = { admin: 'staging.admin.signature', provider: 'staging.provider.signature', customer: 'staging.customer.signature' };
const config = payoutStatementSmokeConfig(env, credentials);

function transport(fault?: 'link' | 'cache' | 'access' | 'storage' | 'same_pdf' | 'size' | 'missing_digest' | 'wrong_digest', claimId?: string, stripe = false): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    const parts = url.pathname.split('/');
    const id = parts[4]!;
    assert.equal(url.origin, config.origin);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(url.search, '');
    assert.ok(id === settlementId || id === reversalId);
    const headers = new Headers(init?.headers);
    const auth = headers.get('Authorization');
    const reversing = id === reversalId;
    const number = documentNumber('settlement', id);
    if (parts.length === 5) {
      assert.equal(auth, 'Bearer ' + credentials.admin);
      const original = { settlementId, state: 'settled', journalId: originalJournalId };
      const reversal = {
        settlementId, state: 'reversed', journalId: reversalJournalId,
        originalJournalId: fault === 'link' ? reversalJournalId : originalJournalId,
      };
      const linkage = stripe
        ? { version: 2, bankSettlement: reversing ? { ...reversal, reason: 'transfer_reversed' } : original }
        : { version: 3, manualSettlement: { ...(reversing ? reversal : original), revision: 2 } };
      return Response.json({
        id, bookingId, number, status: 'ready', currency: 'LKR', environment: 'sandbox',
        snapshot: {
          kind: 'settlement', issuedAt: '2026-11-27T08:00:00.000Z',
          grossMinor: claimId ? 950 : 1000, platformFeeMinor: claimId ? 0 : 50, netMinor: 950, destinationRevision: 1,
          damageClaimId: claimId,
          ...linkage,
        },
      });
    }
    assert.equal(parts[5], 'download');
    if (!auth) return new Response(null, { status: 401 });
    if (auth === 'Bearer ' + credentials.customer && fault !== 'access') return new Response(null, { status: 404 });
    const marker = reversing && fault !== 'same_pdf' ? reversalId : settlementId;
    const suffix = fault === 'storage' && auth === 'Bearer ' + credentials.admin ? 'other bytes' : 'private bytes';
    const body = fault === 'size' ? '%PDF-' + 'x'.repeat(1024 * 1024) : '%PDF-' + marker + suffix;
    const digest = createHash('sha256').update(fault === 'wrong_digest' ? 'different PDF' : body).digest('base64');
    return new Response(body, {
      headers: {
        'Content-Type': 'application/pdf',
        ...(fault === 'missing_digest' ? {} : { 'Content-Digest': 'sha-256=:' + digest + ':' }),
        'Content-Disposition': 'attachment; filename="' + number + '.pdf"',
        'Cache-Control': fault === 'cache' ? 'public, no-store' : 'private, no-store',
      },
    });
  };
}

test('payout statement smoke verifies linked PDFs and access without reporting record IDs or data', async () => {
  const report = await runPayoutStatementSmoke(config, transport());
  assert.equal(report.passed, true);
  assert.equal(report.checks.length, 12);
  assert.doesNotMatch(JSON.stringify(report), /signature|5f6fe928|private bytes|[a-f0-9]{64}/);
});

test('payout statement smoke rejects invalid fixtures, public access, byte mismatches and oversized PDFs', async () => {
  for (const [fault, check] of [
    ['link', 'linked_manual_statement_fixtures'], ['cache', 'provider_settlement'], ['access', 'customer_reversal_denied'],
    ['storage', 'settlement_pdf_matches'], ['same_pdf', 'settlement_and_reversal_pdfs_differ'], ['size', 'admin_reversal'],
  ] as const) {
    const report = await runPayoutStatementSmoke(config, transport(fault));
    assert.equal(report.passed, false);
    assert.equal(report.checks.find(row => row.check === check)?.passed, false);
  }
  assert.throws(() => payoutStatementSmokeConfig(env, { ...credentials, customer: credentials.provider }));
  assert.throws(() => payoutStatementSmokeConfig({ ...env, STAGELINK_SMOKE_ORIGIN: env.STAGELINK_SMOKE_ORIGIN + '/api' }, credentials));
});

test('payout statement smoke rejects identical PDFs without matching server integrity evidence', async () => {
  for (const fault of ['missing_digest', 'wrong_digest'] as const) {
    const report = await runPayoutStatementSmoke(config, transport(fault));
    assert.equal(report.passed, false, fault);
    assert.equal(report.checks.find(row => row.check === 'provider_settlement')?.passed, false);
    assert.equal(report.checks.find(row => row.check === 'settlement_pdf_matches')?.passed, false);
  }
});

test('payout statement smoke makes reversals optional and rejects ambiguous or unapproved allocations', async () => {
  const settlementOnly = { ...env, STAGELINK_SMOKE_PAYOUT_REVERSAL_DOCUMENT_ID: undefined };
  const report = await runPayoutStatementSmoke(payoutStatementSmokeConfig(settlementOnly, credentials), transport());
  assert.equal(report.passed, true);
  assert.equal(report.checks.length, 6);
  assert.throws(() => payoutStatementSmokeConfig({ ...settlementOnly, STAGELINK_SMOKE_DAMAGE_CLAIM_ID: bookingId }, credentials), /payout order/);
  assert.throws(() => payoutStatementSmokeConfig({
    ...settlementOnly, STAGELINK_SMOKE_DAMAGE_CLAIM_ID: bookingId, STAGELINK_SMOKE_ARBITRATION_ID: settlementId,
    STAGELINK_SMOKE_PAYOUT_ORDER_ID: reversalId,
  }, credentials), /one payout allocation/);
  const wrongAllocation = payoutStatementSmokeConfig({
    ...settlementOnly, STAGELINK_SMOKE_DAMAGE_CLAIM_ID: bookingId, STAGELINK_SMOKE_PAYOUT_ORDER_ID: reversalId,
  }, credentials);
  assert.deepEqual(await runPayoutStatementSmoke(wrongAllocation, transport()), {
    passed: false, checks: [{ check: 'linked_manual_statement_fixtures', passed: false }],
  });
});

test('a matching manual payout statement requires exact ledger audit evidence when a payout order is supplied', async () => {
  const checked = payoutStatementSmokeConfig({
    ...env, STAGELINK_SMOKE_PAYOUT_REVERSAL_DOCUMENT_ID: undefined, STAGELINK_SMOKE_PAYOUT_ORDER_ID: payoutId,
  }, credentials);
  const sendDocument = transport();
  const cases = [
    [payoutAudit, true], [null, false], [{ ...payoutAudit, passed: false }, false],
    [{ ...payoutAudit, journalId: reversalJournalId }, false], [{ ...payoutAudit, bookingId: reversalId }, false],
    [{ ...payoutAudit, amountMinor: 951 }, false], [{ ...payoutAudit, revision: 3 }, false],
    [{ ...payoutAudit, destinationRevision: 2 }, false], [{ ...payoutAudit, settlementDocumentId: reversalId }, false],
    [{ ...payoutAudit, settlementDocumentId: undefined }, false],
    [{ ...payoutAudit, checks: { ...payoutAudit.checks, originalReservation: false } }, false],
    [{ ...payoutAudit, checks: { ...payoutAudit.checks, independentReview: false } }, false],
    [{ ...payoutAudit, checks: { ...payoutAudit.checks, reversalPosted: true } }, false],
  ] as const;
  for (const [audit, passed] of cases) {
    const result = await runPayoutStatementSmoke(checked, (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname !== ledgerAuditPath) return sendDocument(input, init);
      assert.equal(init?.method, 'GET');
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + credentials.admin);
      return Promise.resolve(audit ? Response.json({ ...audit, testReference: 'private audit' }) : new Response(null, { status: 404 }));
    });
    assert.equal(result.passed, passed);
    assert.deepEqual(result.checks.find(check => check.check === 'payout_ledger_matches_document'),
      { check: 'payout_ledger_matches_document', passed });
    assert.doesNotMatch(JSON.stringify(result), /private audit|6fe98539|668bc5c4/);
  }
});

test('a manual reversal statement verifies its original revision after a replacement', async () => {
  const historical = payoutStatementSmokeConfig({ ...env, STAGELINK_SMOKE_PAYOUT_ORDER_ID: payoutId }, credentials);
  const latest = { ...reviewedPayout, revision: 3, destinationRevision: 2, id: reversalId };
  const audit = { ...payoutAudit, revision: 2, destinationRevision: 1, state: 'reversed',
    settlementDocumentId: settlementId, reversalDocumentId: reversalId, reversalJournalId,
    checks: { ...payoutAudit.checks, reversalPosted: true, reversalStatement: true } };
  const sendDocument = transport();
  for (const [observation, passed] of [
    [audit, true],
    [{ ...audit, reversalDocumentId: settlementId }, false],
    [{ ...audit, reversalJournalId: originalJournalId }, false],
  ] as const) {
    const paths: string[] = [];
    const report = await runPayoutStatementSmoke(historical, async (input, init) => {
      const { pathname } = new URL(String(input));
      paths.push(pathname);
      if (pathname === manualPath) return Response.json({ settlement: latest });
      if (pathname === ledgerAuditPath) return Response.json(observation);
      return sendDocument(input, init);
    });
    assert.equal(report.passed, passed, JSON.stringify(report));
    assert.ok(paths.includes(ledgerAuditPath));
    assert.ok(!paths.includes(manualPath));
  }
});

test('a Stripe rental refund requires a current audit matching the approved deposit allocation', async () => {
  const claimId = '04bb5598-ac02-4db3-bfd6-31ab7ecfdd18';
  const orderId = '08566aa6-16ff-4f38-b463-d1950367e38a';
  const executionId = 'b32122b3-fb10-4e02-943e-ad9a6a664e12';
  const fixture = payoutStatementSmokeConfig({
    ...env, STAGELINK_SMOKE_PAYOUT_REVERSAL_DOCUMENT_ID: undefined, STAGELINK_SMOKE_PAYOUT_ORDER_ID: payoutId,
    STAGELINK_SMOKE_DAMAGE_CLAIM_ID: claimId,
  }, credentials);
  const original = transport(undefined, claimId);
  for (const [change, passed] of [
    [{}, true], [{ providerStatus: 'unconfirmed' }, false], [{ amountMinor: 51 }, false],
    [{ receiptPdfIntegrity: 'mismatch' }, false], [{ receiptPdfIntegrity: 'legacy_unverified' }, false],
    [{ receiptPdfIntegrity: undefined }, false],
  ] as const) {
    const report = await runPayoutStatementSmoke(fixture, (input, init) => {
      const { pathname } = new URL(String(input));
      const actor = new Headers(init?.headers).get('Authorization');
      if (pathname.startsWith('/api/v1/documents/')) return original(input, init);
      if (pathname.startsWith('/api/v1/bookings/')) {
        assert.equal(actor, 'Bearer ' + credentials.customer);
        if (pathname.endsWith('/payment-orders')) return Promise.resolve(Response.json({ items: [
          { id: orderId, bookingId, purpose: 'deposit', amountMinor: 1000, currency: 'LKR', status: 'paid' },
        ] }));
        assert.equal(pathname, `/api/v1/bookings/${bookingId}/damage-claim`);
        return Promise.resolve(Response.json({ claim: { id: claimId, bookingId, status: 'reserved', currency: 'LKR',
          depositMinor: 1000, deductionMinor: 950, refundMinor: 50, stripeRefundState: 'succeeded',
          payHereRefundState: null, manualPayHereRefundState: null } }));
      }
      assert.equal(init?.method, 'GET');
      assert.equal(actor, 'Bearer ' + credentials.admin);
      if (pathname === ledgerAuditPath) return Promise.resolve(Response.json(payoutAudit));
      if (pathname === `/api/v1/admin/damage-claims/${claimId}/stripe-refund`) {
        return Promise.resolve(Response.json({ execution: { id: executionId, orderId, claimId, amountMinor: 50, state: 'succeeded' } }));
      }
      assert.equal(pathname, `/api/v1/admin/refund-executions/stripe/${executionId}/audit`);
      return Promise.resolve(Response.json({ executionId, gateway: 'stripe', currency: 'LKR', environment: 'sandbox',
        amountMinor: 50, source: 'provider', providerStatus: 'confirmed', passed: true, receiptPdfIntegrity: 'verified', ...change,
        checks: { approvedRefund: true, originalReservation: true, settlementPosted: true, receiptLinked: true } }));
    });
    assert.equal(report.passed, passed);
    assert.deepEqual(report.checks.find(check => check.check === 'gateway_refunds_match_allocation'),
      { check: 'gateway_refunds_match_allocation', passed });
    assert.doesNotMatch(JSON.stringify(report), new RegExp(executionId));
  }
});

test('Stripe settlement statements require the exact audited documents and fresh provider evidence', async () => {
  const path = `/api/v1/admin/payouts/${payoutId}/stripe-transfer`;
  const live = { ...env, STAGELINK_SMOKE_PAYOUT_REVERSAL_DOCUMENT_ID: undefined, STAGELINK_SMOKE_PAYOUT_ORDER_ID: payoutId };
  const bank = { bankPayoutId: 'po_fixture', stripeAccountId: 'acct_fixture', transferId: reversalJournalId, balanceTransactionId: 'txn_fixture' };
  const audit = {
    ...bank, settlementId, payoutId, journalId: originalJournalId,
    settlementDocumentId: settlementId, reversalDocumentId: null, environment: 'sandbox', currency: 'LKR', passed: true,
    state: 'settled', checks: {
      originalReservation: true, transferPosted: true, settlementPosted: true, settlementStatement: true,
      reversalPosted: null, reversalStatement: null,
    },
  };
  const historicalLedger = { ...audit, state: 'review_required', reversalDocumentId: reversalId,
    checks: { ...audit.checks, reversalPosted: true, reversalStatement: true } };
  const reversedAudit = { ...historicalLedger, providerReversalStatus: 'confirmed' };
  const fixture = transport(undefined, undefined, true);
  for (const [isReversed, evidence, observation, expect] of [
    [false, audit, {}, true],
    [false, { ...audit, settlementDocumentId: reversalId }, {}, false],
    [false, reversedAudit, {}, false],
    [false, audit, { stripeAccountId: 'acct_wrong' }, false],
    [false, audit, { transferId: originalJournalId }, false],
    [false, audit, { balanceTransactionId: 'txn_wrong' }, false],
    [false, audit, { stripePayoutStatus: 'pending' }, false],
    [true, reversedAudit, {}, true],
    [true, historicalLedger, {}, false],
    [true, { ...reversedAudit, providerReversalStatus: 'changed' }, {}, false],
    [true, { ...reversedAudit, providerReversalStatus: 'unavailable' }, {}, false],
    [true, { ...reversedAudit, providerReversalStatus: 'unconfirmed' }, {}, false],
    [true, { ...reversedAudit, reversalDocumentId: originalJournalId }, {}, false],
    [true, { ...reversedAudit, checks: { ...reversedAudit.checks, reversalPosted: false } }, {}, false],
  ] as const) {
    let bankReads = 0;
    const checked = payoutStatementSmokeConfig(isReversed ? { ...env, STAGELINK_SMOKE_PAYOUT_ORDER_ID: payoutId } : live, credentials);
    const report = await runPayoutStatementSmoke(checked, async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.startsWith('/api/v1/documents/')) return fixture(input, init);
      assert.equal(init?.method, 'GET');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + credentials.admin);
      if (url.pathname === path + '/bank-settlements/' + settlementId + '/audit') {
        assert.equal(url.searchParams.get('verifyProvider'), isReversed ? 'true' : null);
        return Response.json(evidence);
      }
      assert.equal(url.pathname, path + '/bank-payout');
      assert.equal(url.searchParams.get('bankPayoutId'), bank.bankPayoutId);
      bankReads++;
      return Response.json({ ...bank, status: 'included', stripePayoutStatus: 'paid', ...observation });
    });
    assert.equal(report.passed, expect, JSON.stringify(report));
    assert.equal(bankReads, !isReversed && evidence === audit ? 1 : 0);
    assert.doesNotMatch(JSON.stringify(report), /acct_fixture|txn_fixture|signature|private bytes/);
  }
  const withoutPayout = await runPayoutStatementSmoke(config, fixture);
  assert.deepEqual(withoutPayout, { passed: false, checks: [{ check: 'linked_stripe_statement_fixtures', passed: false }] });
  const mixed = await runPayoutStatementSmoke(payoutStatementSmokeConfig({ ...env, STAGELINK_SMOKE_PAYOUT_ORDER_ID: payoutId }, credentials),
    (input, init) => String(input).includes(reversalId) ? transport()(input, init) : fixture(input, init));
  assert.deepEqual(mixed, withoutPayout);
});
