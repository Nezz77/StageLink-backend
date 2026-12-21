import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paymentSmokeConfig, runPaymentSmoke } from '../scripts/payment-smoke.js';

const env = {
  STAGELINK_SMOKE_ORIGIN: 'https://staging.example.test',
  STAGELINK_SMOKE_STRIPE_ORDER_ID: 'c51e2bc2-b18e-4e3a-975d-a0d8231af991',
  STAGELINK_SMOKE_PAYHERE_ORDER_ID: '241b384e-fbe5-4933-ba51-aa930776ee32',
  STAGELINK_SMOKE_STRIPE_ACCOUNT_ID: 'acct_fixture',
  STAGELINK_SMOKE_RECOVERY_ORDER_ID: 'acfd4cda-bbed-479c-9466-c11c24f12096',
};
const token = 'test.admin.signature';
const config = paymentSmokeConfig(env, token);
const stripeOrder = env.STAGELINK_SMOKE_STRIPE_ORDER_ID;
const payHereOrder = env.STAGELINK_SMOKE_PAYHERE_ORDER_ID;
const checkedAt = '2026-11-20T16:30:00.000Z';
const readiness = { status: 'ready', dependencies: { postgres: 'up', redis: 'up' }, schemaVersion: 'fixture-migration' };
const order = (orderId: string, gateway: 'stripe' | 'payhere') => ({
  orderId, gateway, localStatus: 'paid', localCaptureRecorded: true, captureEvidence: 'signed_callback',
  providerStatus: 'captured', assessment: 'consistent', checkedAt,
  ...(gateway === 'stripe' && { stripeChargeCurrency: 'LKR' }),
});
const recoveredOrder = (orderId: string, gateway: 'stripe' | 'payhere') => ({
  ...order(orderId, gateway), localStatus: 'review', captureEvidence: 'audited_recovery',
  assessment: 'needs_review', recoveryCaptureVerified: true,
});
const capabilities = {
  status: 'checked', checkedAt,
  platform: { country: 'US', chargesEnabled: true, lkrChargeCurrencyListed: true, availableLkrMinor: '123456',
    availableLkrCardMinor: '120000' },
  connectedAccount: {
    id: config.connectedAccountId, country: 'US', platformControlsAccount: true, transfersCapability: 'active',
    payoutsEnabled: true, lkrBankCurrencyListed: true, destinationCountryListed: true, automaticLkrBankPayoutReady: true,
  },
};

test('payment smoke confirms matching fixtures and returns only selected evidence', async () => {
  const paths: string[] = [];
  const report = await runPaymentSmoke(config, async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, config.origin);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    paths.push(url.pathname);
    const authorization = new Headers(init?.headers).get('Authorization');
    if (url.pathname.endsWith('/health/ready')) {
      assert.equal(authorization, null);
      return Response.json(readiness);
    }
    assert.equal(authorization, 'Bearer ' + token);
    if (url.pathname.endsWith('/stripe-capabilities')) {
      assert.equal(url.searchParams.get('connectedAccountId'), config.connectedAccountId);
      return Response.json(capabilities);
    }
    if (url.pathname.endsWith('/recoveries')) return Response.json({ items: [{
      orderId: config.recoveryOrder, gateway: 'payhere', outcome: 'captured', observedAt: checkedAt,
      journalId: '18ff5d5f-33d8-42a1-8a10-ee254c8c0f01', reason: 'private operator reason',
    }] });
    if (url.pathname.endsWith(config.recoveryOrder + '/reconciliation')) {
      return Response.json(recoveredOrder(config.recoveryOrder!, 'payhere'));
    }
    if (url.pathname.includes(stripeOrder)) return Response.json(order(stripeOrder, 'stripe'));
    assert.ok(url.pathname.includes(payHereOrder));
    return Response.json(order(payHereOrder, 'payhere'));
  });
  assert.equal(paths.length, 6);
  assert.equal(paths[0], '/api/v1/health/ready');
  assert.equal(report.passed, true);
  assert.deepEqual(report.checks.map(check => check.status), ['pass', 'pass', 'pass', 'pass', 'pass']);
  assert.doesNotMatch(JSON.stringify(report), /signature|private operator reason|acct_fixture|123456|c51e2bc2/);
});

test('payment smoke flags mismatched orders, missing country evidence and invalid recovery responses', async () => {
  const report = await runPaymentSmoke(config, async input => {
    const { pathname } = new URL(String(input));
    if (pathname.endsWith('/health/ready')) return Response.json(readiness);
    if (pathname.endsWith('/stripe-capabilities')) return Response.json({
      ...capabilities, connectedAccount: { ...capabilities.connectedAccount, destinationCountryListed: null },
    });
    if (pathname.endsWith('/recoveries')) return Response.json({ error: 'withheld response body' });
    if (pathname.includes(stripeOrder)) return Response.json(order(stripeOrder, 'payhere'));
    return Response.json({ code: 'withheld provider response' }, { status: 403 });
  });
  assert.equal(report.passed, false);
  assert.deepEqual(report.checks.map(check => check.status), ['pass', 'review', 'unavailable', 'review', 'unavailable']);
  assert.deepEqual(report.checks[2], { check: 'payhere_capture_reconciliation', status: 'unavailable', failure: 'http_error', httpStatus: 403 });
  assert.deepEqual(report.checks[4], { check: 'checkout_capture_recovery_audit', status: 'unavailable', failure: 'invalid_response' });
  assert.doesNotMatch(JSON.stringify(report), /withheld/);
});

test('review refund smoke requires the same verified settlement and exact local and Stripe amounts on the private PDF', async () => {
  const orderId = 'afe46f81-ebe3-491d-a594-18a6e05451b2';
  const refundId = 'a49471fc-0d82-40ab-b894-e4ef25e3c16d';
  const fixtureEnv = {
    ...env, STAGELINK_SMOKE_GATEWAY: 'stripe', STAGELINK_SMOKE_STRIPE_ACCOUNT_ID: undefined,
    STAGELINK_SMOKE_RECOVERY_ORDER_ID: undefined,
    STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_ORDER_ID: orderId,
    STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_AMOUNT_MINOR: '600000',
    STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_CHARGE_CURRENCY: 'SGD',
    STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_CHARGE_AMOUNT_MINOR: '2334',
  };
  assert.throws(() => paymentSmokeConfig({ ...fixtureEnv, STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_CHARGE_AMOUNT_MINOR: undefined }, token),
    /supply the review refund/);
  assert.throws(() => paymentSmokeConfig({ ...fixtureEnv, STAGELINK_SMOKE_STRIPE_REVIEW_REFUND_ORDER_ID: stripeOrder }, token),
    /distinct sandbox orders/);
  const scope = paymentSmokeConfig(fixtureEnv, token);
  const refundReceipt = {
    id: refundId, currency: 'LKR', amountMinor: 600000, chargeCurrency: 'SGD', chargeAmountMinor: 2334,
    receiptId: 'e7ea924f-32b9-4dca-aa67-24cbd6315133', receiptLinked: true, pdfIntegrity: 'verified',
  };
  for (const [verified, patch, expected] of [
    [true, {}, true], [false, {}, false], [true, { id: stripeOrder }, false],
    [true, { amountMinor: 600001 }, false], [true, { chargeAmountMinor: 2335 }, false],
    [true, { chargeCurrency: 'USD' }, false], [true, { receiptLinked: false }, false],
    [true, { pdfIntegrity: 'legacy_unverified' }, false],
  ] as const) {
    const report = await runPaymentSmoke(scope, async (input, init) => {
      const { pathname } = new URL(String(input));
      assert.equal(init?.method, 'GET');
      if (pathname.endsWith('/health/ready')) return Response.json(readiness);
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + token);
      if (pathname.includes(stripeOrder)) return Response.json(order(stripeOrder, 'stripe'));
      assert.ok(pathname.includes(orderId));
      if (pathname.endsWith('/receipt-audit')) return Response.json({
        orderId, environment: 'sandbox', refund: { ...refundReceipt, ...patch },
      });
      return Response.json({ ...recoveredOrder(orderId, 'stripe'), providerStatus: 'refunded', assessment: 'consistent',
        reviewRefund: { id: refundId, settlementVerified: verified },
      });
    });
    assert.equal(report.passed, expected, JSON.stringify(report));
    assert.doesNotMatch(JSON.stringify(report), /a49471fc|afe46f81|600000|2334|signature/);
  }
});

test('required capture receipts must match the selected order and verified evidence and have readable PDF integrity', async () => {
  const scope = paymentSmokeConfig({
    ...env, STAGELINK_SMOKE_GATEWAY: 'stripe', STAGELINK_SMOKE_STRIPE_ACCOUNT_ID: undefined,
    STAGELINK_SMOKE_REQUIRE_CAPTURE_RECEIPTS: 'true',
  }, token);
  const checks = { captureVerified: true, receiptMatchesCapture: true, issuerRecorded: true, pdfIntegrity: 'verified' };
  for (const [override, passed] of [
    [{}, true], [{ receiptId: null }, false], [{ captureEvidence: 'unverified' }, false],
    [{ gateway: 'payhere' }, false], [{ orderId: payHereOrder }, false],
    [{ checks: { ...checks, pdfIntegrity: 'legacy_unverified' } }, false],
  ] as const) {
    const report = await runPaymentSmoke(scope, async (input, init) => {
      const { pathname } = new URL(String(input));
      assert.equal(init?.method, 'GET');
      if (pathname.endsWith('/health/ready')) return Response.json(readiness);
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + token);
      const recovery = pathname.includes(scope.recoveryOrder!);
      if (pathname.endsWith('/capture-receipt-audit')) {
        return Response.json({
          orderId: recovery ? scope.recoveryOrder : stripeOrder, receiptId: 'afbb9c33-7854-436f-95a7-b4fde10ee6f4',
          gateway: 'stripe', environment: 'sandbox', captureEvidence: recovery ? 'audited_recovery' : 'signed_callback',
          passed: true, checks, ...(recovery ? {} : override),
        });
      }
      if (pathname.endsWith('/recoveries')) return Response.json({ items: [{
        orderId: scope.recoveryOrder, gateway: 'stripe', outcome: 'captured', observedAt: checkedAt, journalId: stripeOrder,
      }] });
      return Response.json(recovery ? recoveredOrder(scope.recoveryOrder!, 'stripe') : order(stripeOrder, 'stripe'));
    });
    assert.equal(report.passed, passed, JSON.stringify(report));
    assert.equal(report.checks.find(check => check.check === 'stripe_recovery_receipt')?.status, 'pass');
    assert.doesNotMatch(JSON.stringify(report), /afbb9c33|signature|c51e2bc2/);
  }
});

test('Connect preflight requires available LKR card funds, even when the aggregate LKR balance is positive', async () => {
  const scope = paymentSmokeConfig({ ...env, STAGELINK_SMOKE_GATEWAY: 'stripe', STAGELINK_SMOKE_RECOVERY_ORDER_ID: undefined }, token);
  for (const cardFunds of [undefined, null, '0', '-25', '150'] as const) {
    const report = await runPaymentSmoke(scope, async input => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith('/health/ready')) return Response.json(readiness);
      if (pathname.endsWith('/stripe-capabilities')) return Response.json({
        ...capabilities, platform: { ...capabilities.platform, availableLkrCardMinor: cardFunds },
      });
      assert.ok(pathname.endsWith(stripeOrder + '/reconciliation'));
      return Response.json(order(stripeOrder, 'stripe'));
    });
    const funded = cardFunds === '150';
    assert.equal(report.passed, funded);
    const connect = report.checks.find(check => check.check === 'stripe_lkr_and_connect_evidence');
    assert.equal(connect?.status, funded ? 'pass' : 'review');
    if (connect?.status === 'pass' || connect?.status === 'review') {
      assert.equal(connect.evidence?.hasAvailableLkr, true);
      assert.equal(connect.evidence?.hasAvailableLkrCardBalance, cardFunds == null ? null : funded);
    }
  }
});

test('country-level evidence cannot clear the Connect preflight without the automatic LKR bank route', async () => {
  const scope = paymentSmokeConfig({ ...env, STAGELINK_SMOKE_GATEWAY: 'stripe', STAGELINK_SMOKE_RECOVERY_ORDER_ID: undefined }, token);
  for (const bankReady of [false, null, undefined]) {
    const report = await runPaymentSmoke(scope, async input => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith('/health/ready')) return Response.json(readiness);
      if (pathname.endsWith('/stripe-capabilities')) return Response.json({
        ...capabilities, connectedAccount: { ...capabilities.connectedAccount, automaticLkrBankPayoutReady: bankReady },
      });
      return Response.json(order(stripeOrder, 'stripe'));
    });
    assert.equal(report.passed, false);
    assert.equal(report.checks[2]?.status, 'review');
  }
});

test('a failed readiness request stops before sending credentials', async () => {
  let requests = 0;
  const report = await runPaymentSmoke(config, async (_input, init) => {
    requests++;
    assert.equal(new Headers(init?.headers).get('Authorization'), null);
    throw new Error('private network failure details');
  });
  assert.equal(requests, 1);
  assert.deepEqual(report, { passed: false, checks: [{ check: 'api_readiness', status: 'unavailable', failure: 'request_failed' }] });
  assert.throws(() => paymentSmokeConfig({ ...env, STAGELINK_SMOKE_ORIGIN: 'http://staging.example.test' }, token), /STAGELINK_SMOKE_ORIGIN/);
  assert.throws(() => paymentSmokeConfig({ ...env, STAGELINK_SMOKE_ORIGIN: 'https://user@staging.example.test' }, token), /STAGELINK_SMOKE_ORIGIN/);
  assert.throws(() => paymentSmokeConfig({ ...env, STAGELINK_SMOKE_PAYHERE_ORDER_ID: stripeOrder }, token), /distinct sandbox orders/);
});

test('payment smoke requires signed callback evidence for the checkout fixture', async () => {
  const stripeOnly = paymentSmokeConfig({ STAGELINK_SMOKE_ORIGIN: env.STAGELINK_SMOKE_ORIGIN,
    STAGELINK_SMOKE_GATEWAY: 'stripe', STAGELINK_SMOKE_STRIPE_ORDER_ID: stripeOrder }, token);
  for (const captureEvidence of ['audited_recovery', 'unverified', undefined]) {
    const report = await runPaymentSmoke(stripeOnly, async input => {
      if (new URL(String(input)).pathname.endsWith('/health/ready')) return Response.json(readiness);
      return Response.json({ ...order(stripeOrder, 'stripe'), captureEvidence });
    });
    assert.equal(report.passed, false);
    assert.equal(report.checks[1]?.status, captureEvidence ? 'review' : 'unavailable');
  }
});

test('payment smoke checks settled refunds against the exact fixture and requires fresh provider and journal proof', async () => {
  const executionId = '7c1d64e5-09f1-484d-a5f1-7cdf572abc82';
  const withRefund = paymentSmokeConfig({ ...env, STAGELINK_SMOKE_GATEWAY: 'stripe',
    STAGELINK_SMOKE_RECOVERY_ORDER_ID: undefined, STAGELINK_SMOKE_STRIPE_ACCOUNT_ID: undefined,
    STAGELINK_SMOKE_STRIPE_SETTLED_REFUND_ID: executionId, STAGELINK_SMOKE_STRIPE_SETTLED_REFUND_AMOUNT_MINOR: '150001',
  }, token);
  const actual = { executionId, gateway: 'stripe', currency: 'LKR', environment: 'sandbox', amountMinor: 150001,
    source: 'provider', providerStatus: 'confirmed', passed: true,
    checks: { approvedRefund: true, originalReservation: true, settlementPosted: true, receiptLinked: true } };
  for (const [override, expected] of [
    [{}, true], [{ amountMinor: 150002 }, false], [{ providerStatus: 'unconfirmed' }, false],
    [{ checks: { ...actual.checks, settlementPosted: false } }, false],
    [{ checks: { ...actual.checks, receiptLinked: false } }, false],
  ] as const) {
    const report = await runPaymentSmoke(withRefund, async (input, init) => {
      const path = new URL(String(input)).pathname;
      assert.equal(init?.method, 'GET');
      if (path.endsWith('/health/ready')) return Response.json(readiness);
      if (path.endsWith('/reconciliation')) return Response.json(order(stripeOrder, 'stripe'));
      assert.equal(path, `/api/v1/admin/refund-executions/stripe/${executionId}/audit`);
      return Response.json({ ...actual, ...override });
    });
    assert.equal(report.passed, expected);
    assert.doesNotMatch(JSON.stringify(report), /7c1d64e5|150001|150002/);
  }
});

test('a strict payment rehearsal also requires the settled refund receipt PDF to be verified', async () => {
  const executionId = '7c1d64e5-09f1-484d-a5f1-7cdf572abc82';
  const config = paymentSmokeConfig({ ...env, STAGELINK_SMOKE_GATEWAY: 'stripe',
    STAGELINK_SMOKE_RECOVERY_ORDER_ID: undefined, STAGELINK_SMOKE_STRIPE_ACCOUNT_ID: undefined,
    STAGELINK_SMOKE_REQUIRE_CAPTURE_RECEIPTS: 'true', STAGELINK_SMOKE_STRIPE_SETTLED_REFUND_ID: executionId,
    STAGELINK_SMOKE_STRIPE_SETTLED_REFUND_AMOUNT_MINOR: '150001',
  }, token);
  for (const integrity of ['verified', 'not_ready', 'mismatch', 'legacy_unverified', 'unavailable', undefined]) {
    const report = await runPaymentSmoke(config, async input => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith('/health/ready')) return Response.json(readiness);
      if (pathname.endsWith('/reconciliation')) return Response.json(order(stripeOrder, 'stripe'));
      if (pathname.endsWith('/capture-receipt-audit')) return Response.json({ orderId: stripeOrder, gateway: 'stripe',
        receiptId: executionId, environment: 'sandbox', passed: true, captureEvidence: 'signed_callback', checks: {
          captureVerified: true, receiptMatchesCapture: true, issuerRecorded: true, pdfIntegrity: 'verified',
        } });
      return Response.json({ executionId, gateway: 'stripe', currency: 'LKR', environment: 'sandbox', amountMinor: 150001,
        source: 'provider', providerStatus: 'confirmed', passed: true, receiptPdfIntegrity: integrity, checks: {
          approvedRefund: true, originalReservation: true, settlementPosted: true, receiptLinked: true,
        } });
    });
    assert.equal(report.passed, integrity === 'verified');
    assert.equal(report.checks.at(-1)?.status, integrity === 'verified' ? 'pass' : 'review');
  }
});

const settlementEnv = {
  ...env,
  STAGELINK_SMOKE_PAYHERE_REFUND_EXECUTION_ID: '7c1d64e5-09f1-484d-a5f1-7cdf572abc82',
  STAGELINK_SMOKE_PAYHERE_REFUND_AMOUNT_MINOR: '245000',
  STAGELINK_SMOKE_STRIPE_PAYOUT_ORDER_ID: '813d79bf-9ac7-4161-b914-e93a48d97131',
  STAGELINK_SMOKE_STRIPE_BANK_PAYOUT_ID: 'po_settlementFixture',
};
const settlementConfig = paymentSmokeConfig(settlementEnv, token);
const bankEvidence = {
  bankPayoutId: settlementEnv.STAGELINK_SMOKE_STRIPE_BANK_PAYOUT_ID, transferId: 'ce00230d-7b9b-4355-a374-f26b19bbbc5d',
  status: 'included', stripePayoutStatus: 'paid', balanceTransactionId: 'txn_settlementFixture',
  stripeAccountId: settlementEnv.STAGELINK_SMOKE_STRIPE_ACCOUNT_ID,
};
const journalId = '18ff5d5f-33d8-42a1-8a10-ee254c8c0f01';
const bankSettlement = {
  id: 'cc137b3f-7505-4058-a82d-411441ed2540',
  bankPayoutId: bankEvidence.bankPayoutId, transferId: bankEvidence.transferId,
  balanceTransactionId: bankEvidence.balanceTransactionId, state: 'settled', journalId, reversalJournalId: null,
};
const bankAudit = {
  settlementId: bankSettlement.id, payoutId: settlementEnv.STAGELINK_SMOKE_STRIPE_PAYOUT_ORDER_ID,
  transferId: bankEvidence.transferId, stripeAccountId: bankEvidence.stripeAccountId,
  bankPayoutId: bankEvidence.bankPayoutId, balanceTransactionId: bankEvidence.balanceTransactionId, journalId,
  settlementDocumentId: '947de971-00d5-4c2b-b639-f4ac28ee7085', reversalDocumentId: null,
  environment: 'sandbox', currency: 'LKR', state: 'settled', passed: true,
  checks: { originalReservation: true, transferPosted: true, settlementPosted: true, settlementStatement: true,
    reversalPosted: null, reversalStatement: null },
};
const refundAudit = {
  executionId: settlementEnv.STAGELINK_SMOKE_PAYHERE_REFUND_EXECUTION_ID, amountMinor: 245000, journalId, observedAt: checkedAt,
  paymentId: 'provider_payment_fixture', reason: 'private operator notes',
};
const refundedPayHereEvidence = {
  gateway: 'payhere', currency: 'LKR', environment: 'sandbox', source: 'audited_recovery', providerStatus: 'confirmed', passed: true,
  checks: { approvedRefund: true, originalReservation: true, settlementPosted: true, receiptLinked: true },
};

function settlementFixture(
  bank: object,
  stored: object,
  refund: typeof refundAudit | null,
  sequence: string[] = [],
  audit: object | null = bankAudit,
): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input));
    const { pathname } = url;
    assert.equal(url.origin, config.origin);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    if (pathname.endsWith('/health/ready')) return Response.json(readiness);
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + token);
    if (pathname.endsWith('/stripe-capabilities')) return Response.json(capabilities);
    if (pathname.endsWith('/recoveries')) return Response.json({ items: [{
      orderId: config.recoveryOrder, gateway: 'payhere', outcome: 'captured', observedAt: checkedAt, journalId,
    }] });
    if (pathname.endsWith(config.recoveryOrder + '/reconciliation')) {
      return Response.json(recoveredOrder(config.recoveryOrder!, 'payhere'));
    }
    if (pathname === `/api/v1/admin/refund-executions/payhere/${refundAudit.executionId}/audit`) {
      return refund ? Response.json({ ...refund, ...refundedPayHereEvidence })
        : Response.json({ ...refundAudit, ...refundedPayHereEvidence, source: null, providerStatus: 'not_checked', passed: false });
    }
    const payoutPath = `/api/v1/admin/payouts/${settlementEnv.STAGELINK_SMOKE_STRIPE_PAYOUT_ORDER_ID}/stripe-transfer`;
    if (pathname === payoutPath + '/bank-payout') {
      assert.equal(url.searchParams.get('bankPayoutId'), bankEvidence.bankPayoutId);
      sequence.push('provider');
      return Response.json(bank);
    }
    if (pathname === payoutPath + '/bank-settlements') {
      sequence.push('journal');
      return Response.json({ settlements: [stored] });
    }
    if (pathname === payoutPath + '/bank-settlements/' + bankSettlement.id + '/audit') {
      sequence.push('audit');
      return audit ? Response.json(audit) : new Response(null, { status: 404 });
    }
    if (pathname.includes(stripeOrder)) return Response.json(order(stripeOrder, 'stripe'));
    assert.ok(pathname.includes(payHereOrder));
    return Response.json(order(payHereOrder, 'payhere'));
  };
}

test('payment smoke matches a PayHere refund audit and a fresh bank payout with its posted journal', async () => {
  const sequence: string[] = [];
  const report = await runPaymentSmoke(settlementConfig, settlementFixture(bankEvidence, bankSettlement, refundAudit, sequence));
  assert.equal(report.passed, true);
  assert.deepEqual(sequence, ['provider', 'journal', 'audit']);
  assert.deepEqual(report.checks.slice(-2), [
    { check: 'payhere_refund_recovery_audit', status: 'pass', evidence: {
      matchesFixture: true, recoveryRecorded: true, providerStatus: 'confirmed', source: 'audited_recovery', receiptPdfIntegrity: null,
      ...refundedPayHereEvidence.checks,
    } },
    { check: 'stripe_bank_payout_settlement', status: 'pass', evidence: {
      payoutMatches: true, matchesConnectedAccount: true, providerStatus: 'included', stripePayoutStatus: 'paid',
      settlementRecorded: true, journalRecorded: true, matchesBalanceTransaction: true, ledgerMatches: true,
    } },
  ]);
  assert.doesNotMatch(JSON.stringify(report), /signature|private operator|provider_payment|245000|po_settlement|txn_settlement|18ff5d5f|ce00230d|acct_fixture/);
});

test('the Stripe bank payout gate needs exact ledger and statement evidence for the same settlement', async () => {
  for (const audit of [
    null,
    { ...bankAudit, journalId: '5ace530e-c6c1-4098-ad24-c36be417a634' },
    { ...bankAudit, stripeAccountId: 'acct_someoneElse' },
    { ...bankAudit, settlementDocumentId: null },
    { ...bankAudit, checks: { ...bankAudit.checks, settlementPosted: false } },
    { ...bankAudit, checks: { ...bankAudit.checks, settlementStatement: false } },
    { ...bankAudit, checks: { ...bankAudit.checks, reversalPosted: true } },
  ]) {
    const result = await runPaymentSmoke(settlementConfig, settlementFixture(bankEvidence, bankSettlement, refundAudit, [], audit));
    assert.equal(result.passed, false);
    assert.equal(result.checks.at(-1)?.status, audit ? 'review' : 'unavailable');
    assert.doesNotMatch(JSON.stringify(result), /5ace530e|acct_someoneElse|cc137b3f/);
  }
});

test('an independently verified settled payout does not need leftover card funds', async () => {
  const send = settlementFixture(bankEvidence, bankSettlement, refundAudit);
  const report = await runPaymentSmoke(settlementConfig, async (input, init) => {
    if (new URL(String(input)).pathname.endsWith('/stripe-capabilities')) return Response.json({
      ...capabilities, platform: { ...capabilities.platform, availableLkrMinor: '0', availableLkrCardMinor: '0' },
      connectedAccount: { ...capabilities.connectedAccount, automaticLkrBankPayoutReady: false },
    });
    return send(input, init);
  });
  assert.equal(report.passed, true);
  assert.equal(report.checks.find(check => check.check === 'stripe_bank_payout_settlement')?.status, 'pass');
});

test('a matching payout journal cannot verify a different or unidentified connected account', async () => {
  for (const stripeAccountId of ['acct_other', undefined]) {
    const report = await runPaymentSmoke(settlementConfig, settlementFixture(
      { ...bankEvidence, stripeAccountId }, bankSettlement, refundAudit,
    ));
    assert.equal(report.passed, false);
    const result = report.checks.find(check => check.check === 'stripe_bank_payout_settlement');
    assert.equal(result?.status, 'review');
    assert.equal(result?.status === 'review' && result.evidence?.matchesConnectedAccount, false);
    assert.doesNotMatch(JSON.stringify(report), /acct_other|acct_fixture/);
  }
});

test('combined release evidence requires a freshly confirmed LKR Stripe charge', async () => {
  const send = settlementFixture(bankEvidence, bankSettlement, refundAudit);
  for (const stripeChargeCurrency of ['LKR', 'SGD', undefined]) {
    const report = await runPaymentSmoke(settlementConfig, async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith(stripeOrder + '/reconciliation')) return Response.json({ ...order(stripeOrder, 'stripe'), stripeChargeCurrency });
      return send(input, init);
    });
    assert.equal(report.passed, stripeChargeCurrency === 'LKR', JSON.stringify(report));
    const capture = report.checks.find(item => item.check === 'stripe_capture_reconciliation');
    assert.equal(capture?.status, stripeChargeCurrency === 'LKR' ? 'pass' : 'review');
  }
});

test('the PayHere recovery fixture requires a current provider audit of an audited recovery', async () => {
  const send = settlementFixture(bankEvidence, bankSettlement, refundAudit);
  for (const [patch, passed] of [
    [{}, true],
    [{ providerStatus: 'unconfirmed' }, false],
    [{ providerStatus: 'changed' }, false],
    [{ source: 'provider' }, false],
    [{ checks: { ...refundedPayHereEvidence.checks, settlementPosted: false } }, false],
  ] as const) {
    const auditCalls: string[] = [];
    const report = await runPaymentSmoke(settlementConfig, async (input, init) => {
      const { pathname } = new URL(String(input));
      if (pathname === `/api/v1/admin/refund-executions/payhere/${refundAudit.executionId}/audit`) {
        auditCalls.push(pathname);
        return Response.json({ ...refundAudit, ...refundedPayHereEvidence, ...patch });
      }
      return send(input, init);
    });
    assert.equal(report.passed, passed, JSON.stringify(report));
    assert.equal(auditCalls.length, 1);
    assert.doesNotMatch(JSON.stringify(report), /private operator|provider_payment|245000/);
  }
});

test('a PayHere execution used as both the recovery and settled refund is audited once', async () => {
  const duplicate = paymentSmokeConfig({
    ...settlementEnv, STAGELINK_SMOKE_PAYHERE_SETTLED_REFUND_ID: refundAudit.executionId,
    STAGELINK_SMOKE_PAYHERE_SETTLED_REFUND_AMOUNT_MINOR: String(refundAudit.amountMinor),
  }, token);
  const send = settlementFixture(bankEvidence, bankSettlement, refundAudit);
  let calls = 0;
  const report = await runPaymentSmoke(duplicate, (input, init) => {
    if (new URL(String(input)).pathname === `/api/v1/admin/refund-executions/payhere/${refundAudit.executionId}/audit`) calls++;
    return send(input, init);
  });
  assert.equal(report.passed, true, JSON.stringify(report));
  assert.equal(calls, 1);
  assert.ok(report.checks.some(item => item.check === 'payhere_refund_provider_and_journal'));
});

test('payment smoke flags missing or mismatched refund evidence and reversed or stale bank settlements', async () => {
  const differentTransfer = 'ae44eae4-634d-48fe-88e9-0b54f5312daf';
  const reviewCases = [
    { bank: { ...bankEvidence, status: 'review_required', stripePayoutStatus: 'failed', balanceTransactionId: null },
      local: bankSettlement, refund: null },
    { bank: bankEvidence, local: { ...bankSettlement, state: 'review_required', reversalJournalId: differentTransfer },
      refund: { ...refundAudit, amountMinor: 245001 } },
    { bank: bankEvidence, local: { ...bankSettlement, balanceTransactionId: 'txn_other' },
      refund: { ...refundAudit, executionId: differentTransfer } },
    { bank: bankEvidence, local: { ...bankSettlement, transferId: differentTransfer }, refund: null },
  ];
  for (const { bank, local, refund } of reviewCases) {
    const report = await runPaymentSmoke(settlementConfig, settlementFixture(bank, local, refund));
    assert.equal(report.passed, false);
    assert.deepEqual(report.checks.slice(-2).map(check => check.status), ['review', 'review']);
  }
});

test('optional settlement fixtures must include both fields and an exact integer refund amount', () => {
  assert.throws(() => paymentSmokeConfig({ ...settlementEnv, STAGELINK_SMOKE_PAYHERE_REFUND_AMOUNT_MINOR: undefined }, token),
    /expected refund amount/);
  assert.throws(() => paymentSmokeConfig({ ...settlementEnv, STAGELINK_SMOKE_STRIPE_BANK_PAYOUT_ID: undefined }, token),
    /bank payout ID/);
  assert.throws(() => paymentSmokeConfig({ ...settlementEnv, STAGELINK_SMOKE_PAYHERE_REFUND_AMOUNT_MINOR: '100.50' }, token),
    /STAGELINK_SMOKE_PAYHERE_REFUND_AMOUNT_MINOR/);
});

test('a selected provider checkout can be checked without the other merchant or a Stripe Connect fixture', async () => {
  for (const [gateway, setting, id] of [
    ['stripe', 'STAGELINK_SMOKE_STRIPE_ORDER_ID', stripeOrder],
    ['payhere', 'STAGELINK_SMOKE_PAYHERE_ORDER_ID', payHereOrder],
  ] as const) {
    const scopedEnv = { STAGELINK_SMOKE_ORIGIN: env.STAGELINK_SMOKE_ORIGIN, STAGELINK_SMOKE_GATEWAY: gateway };
    assert.throws(() => paymentSmokeConfig(scopedEnv, token), new RegExp(setting));
    const scope = paymentSmokeConfig({ ...scopedEnv, [setting]: id }, token);
    const requested: string[] = [];
    const report = await runPaymentSmoke(scope, async (input, init) => {
      const path = new URL(String(input)).pathname;
      requested.push(path);
      assert.equal(init?.method, 'GET');
      if (path.endsWith('/health/ready')) return Response.json(readiness);
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + token);
      return Response.json({ ...order(id, gateway), ...(gateway === 'stripe' && { stripeChargeCurrency: 'SGD' }) });
    });
    assert.deepEqual(requested, ['/api/v1/health/ready', '/api/v1/admin/payment-orders/' + id + '/reconciliation']);
    assert.equal(report.passed, true);
    assert.deepEqual(report.checks.map(check => check.check), ['api_readiness', gateway + '_capture_reconciliation']);
  }
  assert.throws(() => paymentSmokeConfig({ ...env, STAGELINK_SMOKE_STRIPE_ACCOUNT_ID: undefined }, token),
    /STAGELINK_SMOKE_STRIPE_ACCOUNT_ID/);
});

test('a PayHere-only check requires the recovery evidence to belong to PayHere', async () => {
  const scope = paymentSmokeConfig({ ...settlementEnv, STAGELINK_SMOKE_GATEWAY: 'payhere' }, token);
  for (const gateway of ['stripe', 'payhere']) {
    const requested: string[] = [];
    const report = await runPaymentSmoke(scope, async input => {
      const path = new URL(String(input)).pathname;
      requested.push(path);
      if (path.endsWith('/health/ready')) return Response.json(readiness);
      if (path.endsWith('/recoveries')) return Response.json({ items: [{
        orderId: scope.recoveryOrder, gateway, outcome: 'captured', observedAt: checkedAt, journalId,
      }] });
      if (path.endsWith('/audit')) return Response.json({ ...refundAudit, ...refundedPayHereEvidence });
      if (path.endsWith(scope.recoveryOrder + '/reconciliation')) {
        return Response.json(recoveredOrder(scope.recoveryOrder!, 'payhere'));
      }
      if (path.endsWith(payHereOrder + '/reconciliation')) return Response.json(order(payHereOrder, 'payhere'));
      return new Response(null, { status: 404 });
    });
    assert.equal(report.passed, gateway === 'payhere');
    assert.equal(requested.length, gateway === 'payhere' ? 5 : 4);
    assert.ok(requested.every(path => !path.includes('/stripe-')));
    assert.deepEqual(report.checks.map(check => check.status), ['pass', 'pass', gateway === 'payhere' ? 'pass' : 'review', 'pass']);
  }
});

test('recovery smoke rejects historical successes without current capture evidence on the same order and gateway', async () => {
  const recoveryOrderId = env.STAGELINK_SMOKE_RECOVERY_ORDER_ID;
  for (const [override, expected] of [
    [{}, 'pass'],
    [{ providerStatus: 'chargeback', recoveryCaptureVerified: false }, 'review'],
    [{ providerStatus: 'unavailable', recoveryCaptureVerified: false }, 'review'],
    [{ providerStatus: 'refunded', recoveryCaptureVerified: false }, 'review'],
    [{ recoveryCaptureVerified: false }, 'review'],
    [{ recoveryCaptureVerified: undefined }, 'unavailable'],
    [{ captureEvidence: 'unverified' }, 'review'],
    [{ localCaptureRecorded: false }, 'review'],
    [{ gateway: 'stripe' }, 'review'],
    [{ orderId: stripeOrder }, 'review'],
  ] as const) {
    const report = await runPaymentSmoke(config, async input => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith('/health/ready')) return Response.json(readiness);
      if (pathname.endsWith('/stripe-capabilities')) return Response.json(capabilities);
      if (pathname.endsWith('/recoveries')) return Response.json({ items: [{
        orderId: recoveryOrderId, gateway: 'payhere', outcome: 'captured', observedAt: checkedAt, journalId,
      }] });
      if (pathname.endsWith(recoveryOrderId + '/reconciliation')) {
        return Response.json({ ...recoveredOrder(recoveryOrderId, 'payhere'), ...override,
          id: journalId, description: 'private provider response' });
      }
      if (pathname.endsWith(stripeOrder + '/reconciliation')) return Response.json(order(stripeOrder, 'stripe'));
      assert.ok(pathname.endsWith(payHereOrder + '/reconciliation'));
      return Response.json(order(payHereOrder, 'payhere'));
    });
    assert.equal(report.checks.at(-1)?.status, expected, JSON.stringify(override));
    assert.equal(report.passed, expected === 'pass');
    assert.ok(!JSON.stringify(report).includes(journalId));
    assert.ok(!JSON.stringify(report).includes(recoveryOrderId));
    assert.doesNotMatch(JSON.stringify(report), /private provider response/);
  }
});

const releaseRecoveryEnv = {
  ...env,
  STAGELINK_SMOKE_RECOVERY_ORDER_ID: undefined,
  STAGELINK_SMOKE_REQUIRE_GATEWAY_RECOVERIES: 'true',
  STAGELINK_SMOKE_STRIPE_RECOVERY_ORDER_ID: env.STAGELINK_SMOKE_RECOVERY_ORDER_ID,
  STAGELINK_SMOKE_PAYHERE_RECOVERY_ORDER_ID: '392c8480-56e6-465d-9434-e5d079a2db16',
};

test('release recovery requires separate order IDs for both gateway fixtures', () => {
  assert.throws(() => paymentSmokeConfig({ ...releaseRecoveryEnv, STAGELINK_SMOKE_PAYHERE_RECOVERY_ORDER_ID: undefined }, token),
    /STAGELINK_SMOKE_PAYHERE_RECOVERY_ORDER_ID/);
  assert.throws(() => paymentSmokeConfig({ ...releaseRecoveryEnv, STAGELINK_SMOKE_RECOVERY_ORDER_ID: env.STAGELINK_SMOKE_RECOVERY_ORDER_ID }, token),
    /general recovery fixture or gateway-specific/);
  assert.throws(() => paymentSmokeConfig({
    ...releaseRecoveryEnv, STAGELINK_SMOKE_PAYHERE_RECOVERY_ORDER_ID: releaseRecoveryEnv.STAGELINK_SMOKE_STRIPE_RECOVERY_ORDER_ID.toUpperCase(),
  }, token), /distinct sandbox orders/);
  assert.throws(() => paymentSmokeConfig({ ...releaseRecoveryEnv, STAGELINK_SMOKE_STRIPE_RECOVERY_ORDER_ID: payHereOrder }, token),
    /distinct sandbox orders/);
  assert.throws(() => paymentSmokeConfig({ ...releaseRecoveryEnv, STAGELINK_SMOKE_GATEWAY: 'payhere' }, token),
    /selected gateways only/);
  const payHereOnly = paymentSmokeConfig({ ...releaseRecoveryEnv, STAGELINK_SMOKE_GATEWAY: 'payhere',
    STAGELINK_SMOKE_STRIPE_RECOVERY_ORDER_ID: undefined }, token);
  assert.deepEqual(payHereOnly.gatewayRecoveries, [{ provider: 'payhere', orderId: releaseRecoveryEnv.STAGELINK_SMOKE_PAYHERE_RECOVERY_ORDER_ID }]);
});

test('release recovery checks both providers independently and rejects a fixture assigned to the wrong gateway', async () => {
  const release = paymentSmokeConfig(releaseRecoveryEnv, token);
  const { STAGELINK_SMOKE_STRIPE_RECOVERY_ORDER_ID: stripeId, STAGELINK_SMOKE_PAYHERE_RECOVERY_ORDER_ID: payHereId } = releaseRecoveryEnv;
  const recoveryOrderGateways = new Map<string, 'stripe' | 'payhere'>([[stripeId, 'stripe'], [payHereId, 'payhere']]);
  for (const mismatch of [undefined, 'history', 'current'] as const) {
    const report = await runPaymentSmoke(release, async (input, init) => {
      const { pathname } = new URL(String(input));
      assert.equal(init?.method, 'GET');
      if (pathname.endsWith('/health/ready')) return Response.json(readiness);
      if (pathname.endsWith('/stripe-capabilities')) return Response.json(capabilities);
      const id = pathname.split('/')[5]!;
      if (id === stripeOrder) return Response.json(order(id, 'stripe'));
      if (id === payHereOrder) return Response.json(order(id, 'payhere'));
      const expected = recoveryOrderGateways.get(id);
      assert.ok(expected);
      if (pathname.endsWith('/recoveries')) {
        const gateway = expected === 'payhere' && mismatch === 'history' ? 'stripe' : expected;
        return Response.json({ items: [{ orderId: id, gateway, outcome: 'captured', observedAt: checkedAt, journalId }] });
      }
      const gateway = expected === 'payhere' && mismatch === 'current' ? 'stripe' : expected;
      return Response.json(recoveredOrder(id, gateway));
    });
    assert.equal(report.passed, mismatch === undefined);
    assert.deepEqual(report.checks.slice(-2).map(({ check, status }) => ({ check, status })), [
      { check: 'stripe_checkout_capture_recovery_audit', status: 'pass' },
      { check: 'payhere_checkout_capture_recovery_audit', status: mismatch === undefined ? 'pass' : 'review' },
    ]);
    for (const privateValue of [stripeId, payHereId, journalId, token]) {
      assert.ok(!JSON.stringify(report).includes(privateValue));
    }
  }
});
