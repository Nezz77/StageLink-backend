import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { SignJWT } from 'jose';
import { createApp } from '../api/src/app.js';
import { csrfFor } from '../api/src/auth/security.js';
import type { Prisma } from '../generated/prisma/client.js';
import { analyticsPeriod, readAnalytics } from '../api/src/operations/analytics.js';
import { recordCapture } from '../api/src/payments/capture.js';
import { auditManualSandboxPayout, manualEvidenceInclude } from '../api/src/payments/manual-sandbox-payouts.js';
import { approvedStripeDeduction, payoutReservationAccount } from '../api/src/payments/payout-eligibility.js';
import { auditStripeBankSettlement } from '../api/src/payments/stripe-bank-payout-audit.js';
import { payoutStatementSmokeConfig, runPayoutStatementSmoke } from '../scripts/payout-statement-smoke.js';
import { documentKey, issueDocument, processBookingDocuments } from '../shared/booking-documents.js';
import { readConfig } from '../shared/config.js';
import { databaseNow } from '../shared/database-clock.js';
import { MediaStore } from '../shared/media-store.js';
import { openAccount, postedBalance, postJournal } from '../shared/payments/journal.js';
import { resources } from '../shared/resources.js';
import { serverClock } from './fixtures/server-clock.js';

const testConfig = readConfig({
  ...process.env,
  STRIPE_TEST_PAYOUT_TRANSFERS: 'true', STRIPE_TEST_SECRET_KEY: 'sk_test_transfer', STRIPE_TEST_WEBHOOK_SECRET: 'whsec_transfer',
  STRIPE_TEST_REFUND_EXECUTION: 'true',
});
if (testConfig.NODE_ENV !== 'test' || !new URL(testConfig.DATABASE_URL).pathname.endsWith('_test')) {
  throw new Error('Stripe payout transfers require an isolated *_test database.');
}

test('a fully reversed test transfer can authorize one new attempt using the original reserve', t =>
  checkPayoutReconciliation(t));
test('a transfer already partially reversed at first confirmation records both journal movements', t =>
  checkPayoutReconciliation(t, { initialReversedMinor: 1000 }));
test('a definitive Stripe test balance rejection preserves the reserve for an authorized retry', t =>
  checkPayoutReconciliation(t, { rejectFirst: true }));
test('signed Stripe transfer events reconcile a lost response and ignore duplicate or stale reversals', t =>
  checkPayoutReconciliation(t, { useWebhooks: true }));
test('Stripe transfer leases and replay cutoffs agree across API clocks', t =>
  checkPayoutReconciliation(t, { expireReplay: true }));
test('an approved rental deduction has a separate reserve, transfer and bank settlement', t =>
  checkPayoutReconciliation(t, { damageDeduction: true }));
test('a Stripe test arbitration payout settles its provider and fee allocations and compensates a reversal', t =>
  checkPayoutReconciliation(t, { arbitrationAward: true }));
test('a provider-only arbitration payout settles without a customer refund execution', t =>
  checkPayoutReconciliation(t, { arbitrationAward: true, awardRefundMinor: 0 }));
test('payout preparation uses the current hold, approved destination, and reviewed amounts', t =>
  checkPayoutReconciliation(t, { prepareOnly: true }));
test('an exact payout credit from another booking cannot authorize a transfer', t =>
  checkPayoutReconciliation(t, { wrongFunding: true }));
test('independent manual sandbox confirmation settles the original reserve once', t =>
  checkPayoutReconciliation(t, { manualDecision: 'confirm' }));
test('a corrected sandbox payout preserves the audit and reverses its settlement exactly once', t =>
  checkPayoutReconciliation(t, { manualDecision: 'flag' }));

async function withUnrelatedPayoutReserve(
  db: ReturnType<typeof resources>['db'],
  payoutId: string,
  verify: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  const rollback = new Error('Discard unrelated reserve fixture');
  await assert.rejects(db.$transaction(async tx => {
    const { grossMinor } = await tx.payoutOrder.findUniqueOrThrow({ where: { id: payoutId } });
    const fund = { currency: 'LKR', purpose: 'service' as const };
    const unrelatedBookingId = randomUUID();
    const unrelated = await openAccount(tx, { ...fund, kind: 'available', scope: 'sandbox:booking:' + unrelatedBookingId });
    const reserve = await openAccount(tx, { ...fund, kind: 'reserved', scope: 'sandbox:payout:' + payoutId });
    // Seed a balance and post an exact credit backed by an unrelated booking.
    const clearing = await openAccount(tx, { ...fund, kind: 'clearing', scope: 'fixture:unrelated-payout' });
    const amount = BigInt(grossMinor);
    await postJournal(tx, { ...fund, source: 'fixture.payout.fund', reference: unrelatedBookingId }, [
      { accountId: clearing.id, amountMinor: -amount }, { accountId: unrelated.id, amountMinor: amount },
    ]);
    const reservationId = await postJournal(tx, { ...fund, source: 'payout.sandbox.reserve', reference: unrelatedBookingId }, [
      { accountId: unrelated.id, amountMinor: -amount }, { accountId: reserve.id, amountMinor: amount },
    ]);
    await tx.payoutOrder.update({ where: { id: payoutId }, data: { reservationId } });
    await verify(tx);
    throw rollback;
  }), error => error === rollback);
}

async function checkPayoutReconciliation(
  t: TestContext,
  { initialReversedMinor = 0, rejectFirst = false, useWebhooks = false, damageDeduction = false, arbitrationAward = false,
    awardRefundMinor = 50000, manualDecision, expireReplay = false, prepareOnly = false, wrongFunding = false }:
    { initialReversedMinor?: number; rejectFirst?: boolean; useWebhooks?: boolean; damageDeduction?: boolean; arbitrationAward?: boolean;
      awardRefundMinor?: number; manualDecision?: 'confirm' | 'flag'; expireReplay?: boolean; prepareOnly?: boolean;
      wrongFunding?: boolean } = {},
) {
  const config = {
    ...testConfig, AUTH_RATE_PREFIX: 'stripe-transfer-test-' + randomUUID(),
    MANUAL_SANDBOX_PAYOUT_RECONCILIATION: manualDecision || useWebhooks ? 'true' as const : 'false' as const,
  };
  const localFetch = globalThis.fetch;
  const sessions = new Map<string, object>();
  const stripeId = 'acct_' + randomUUID().replaceAll('-', '');
  let platformAccountId = 'acct_platform';
  let disputed = false;
  let cardBalanceMinor = 100000;
  let depositRefundedMinor = 0;
  let serviceRefundedMinor = 0;
  let reversedMinor = 0;
  let providerRefund: ({ id: string } & Record<string, unknown>) | undefined;
  let bankPayoutStatus = 'paid';
  let beforeBankBalanceRead: (() => Promise<void>) | undefined;
  let bankAccountStatus = 'new';
  let transfer: Record<string, unknown> | null = null;
  let transferVisible = true;
  let submissions = 0;
  let gatewayRequests = 0;
  const idempotencyKeys = new Set<string>();
  let sent!: () => void;
  let release!: () => void;
  const sending = new Promise<void>(resolve => { sent = resolve; });
  const waitForResponse = new Promise<void>(resolve => { release = resolve; });

  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== 'api.stripe.com') return localFetch(input, init);
    gatewayRequests++;
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer sk_test_transfer');
    if (['/v1/payouts/po_fixture', '/v1/payouts/po_replacement', '/v1/balance_transactions'].includes(url.pathname)) {
      assert.equal(init?.method, 'GET');
      assert.equal(new Headers(init?.headers).get('Stripe-Account'), stripeId);
      if (url.pathname.startsWith('/v1/payouts/')) {
        return Response.json({
          id: url.pathname.split('/').at(-1), object: 'payout', livemode: false, status: bankPayoutStatus, automatic: true,
          method: 'standard', type: 'bank_account', amount: 105000, currency: 'lkr',
          destination: 'ba_fixture', reconciliation_status: 'completed',
        });
      }
      assert.ok(['po_fixture', 'po_replacement'].includes(url.searchParams.get('payout') ?? ''));
      assert.equal(url.searchParams.get('source'), 'py_fixture');
      await beforeBankBalanceRead?.();
      return Response.json({
        object: 'list', has_more: false, data: [{
          id: 'txn_fixture', object: 'balance_transaction', source: 'py_fixture',
          amount: 95000, net: 95000, currency: 'lkr', status: 'available',
        }],
      });
    }
    assert.equal(new Headers(init?.headers).get('Stripe-Account'), null);
    if (url.pathname === '/v1/account' || url.pathname === '/v1/accounts/' + stripeId) {
      return Response.json({
        object: 'account', id: url.pathname === '/v1/account' ? platformAccountId : stripeId, country: 'US',
        charges_enabled: true, payouts_enabled: true, controller: { is_controller: true }, capabilities: { transfers: 'active' },
        settings: { payouts: { schedule: { interval: 'daily' } } },
      });
    }
    if (url.pathname === '/v1/country_specs/US') {
      assert.equal(init?.method, 'GET');
      return Response.json({
        object: 'country_spec', id: 'US', supported_payment_currencies: ['lkr'],
        supported_bank_account_currencies: { lkr: ['US'] },
      });
    }
    if (url.pathname === '/v1/accounts/' + stripeId + '/external_accounts') {
      assert.equal(init?.method, 'GET');
      assert.equal(url.searchParams.get('object'), 'bank_account');
      return Response.json({
        object: 'list', has_more: false, data: [{
          id: 'ba_fixture', object: 'bank_account', account: stripeId, country: 'US', currency: 'lkr',
          default_for_currency: true, status: bankAccountStatus, available_payout_methods: ['standard'],
        }],
      });
    }
    if (url.pathname === '/v1/balance') {
      return Response.json({
        object: 'balance', livemode: false,
        available: [{ currency: 'lkr', amount: 100000, source_types: { card: cardBalanceMinor } }],
      });
    }
    if (url.pathname.startsWith('/v1/checkout/sessions/')) {
      return Response.json(sessions.get(url.pathname.split('/').at(-1)!));
    }
    if (url.pathname.startsWith('/v1/payment_intents/')) {
      const id = url.pathname.split('/').at(-1)!;
      const amount = id === 'pi_deposit' ? 150000 : arbitrationAward && id === 'pi_balance' ? 50000 + awardRefundMinor : 50000;
      const refunded = id === 'pi_deposit' ? depositRefundedMinor : id === 'pi_advance' ? serviceRefundedMinor : 0;
      assert.equal(url.searchParams.get('expand[]'), 'latest_charge');
      return Response.json({
        object: 'payment_intent', id, livemode: false, currency: 'lkr', amount_received: amount, status: 'succeeded',
        latest_charge: {
          object: 'charge', payment_intent: id, livemode: false, currency: 'lkr',
          paid: true, captured: true, disputed, amount_captured: amount, amount_refunded: refunded,
        },
      });
    }
    if (url.pathname === '/v1/refunds' && init?.method === 'POST' && (damageDeduction || arbitrationAward)) {
      const body = init.body as URLSearchParams;
      const intent = arbitrationAward ? 'pi_advance' : 'pi_deposit';
      const amount = arbitrationAward ? 50000 : 55000;
      assert.equal(body.get('payment_intent'), intent);
      assert.equal(body.get('amount'), String(amount));
      if (arbitrationAward) serviceRefundedMinor = amount;
      else depositRefundedMinor = amount;
      providerRefund = {
        id: 're_' + stripeId.slice(5), object: 'refund', amount, currency: 'lkr',
        payment_intent: intent, status: 'succeeded', metadata: { stagelink_refund_execution: body.get('metadata[stagelink_refund_execution]') },
      };
      return Response.json(providerRefund);
    }
    if (providerRefund && url.pathname === '/v1/refunds/' + providerRefund.id) {
      assert.equal(init?.method, 'GET');
      return Response.json(providerRefund);
    }
    if (url.pathname === '/v1/transfers' && init?.method === 'POST') {
      const body = init.body as URLSearchParams;
      const executionId = body.get('metadata[stagelink_payout_transfer]')!;
      assert.equal(body.get('amount'), '95000');
      assert.equal(body.get('destination'), stripeId);
      const key = new Headers(init.headers).get('Idempotency-Key');
      assert.equal(key, 'stagelink-payout-' + executionId);
      idempotencyKeys.add(key!);
      submissions++;
      if (rejectFirst && submissions === 1) {
        sent();
        await waitForResponse;
        return Response.json({ error: { type: 'invalid_request_error', code: 'balance_insufficient' } }, {
          status: 400, headers: { 'Request-Id': 'req_transferFixture' },
        });
      }
      transfer = {
        id: 'tr_' + executionId.replaceAll('-', ''), object: 'transfer', amount: 95000, currency: 'lkr',
        destination: stripeId, destination_payment: 'py_fixture', transfer_group: body.get('transfer_group'), livemode: false,
        metadata: { stagelink_payout_transfer: executionId }, reversed: false, amount_reversed: 0,
      };
      if (damageDeduction || arbitrationAward || wrongFunding || submissions > 1) return Response.json(transfer);
      sent();
      await waitForResponse;
      return new Response(null, { status: 500 });
    }
    const observedTransfer = { ...transfer, amount_reversed: reversedMinor, reversed: reversedMinor === 95000 };
    if (url.pathname === '/v1/transfers') {
      assert.equal(url.searchParams.get('transfer_group'), transfer?.transfer_group);
      assert.equal(url.searchParams.get('destination'), stripeId);
      return Response.json({ object: 'list', has_more: false, data: transfer && transferVisible ? [observedTransfer] : [] });
    }
    assert.equal(url.pathname, '/v1/transfers/' + transfer?.id);
    return Response.json(observedTransfer);
  });

  const deps = resources(config);
  const { app } = await createApp(config, deps);
  const store = new MediaStore(config);
  const users: string[] = [];
  let bookingId: string | undefined;
  let payoutId: string | undefined;
  try {
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl() + '/api/v1/';
    async function fixture(role: 'admin' | 'customer' | 'artist' | 'renter') {
      const user = await deps.db.authUser.create({ data: {
        roles: [role], email: randomUUID() + '@stagelink.test', emailVerifiedAt: new Date(),
        displayName: 'Transfer fixture', passwordHash: 'unused',
      } });
      users.push(user.id);
      const session = await deps.db.authSession.create({ data: {
        userId: user.id, activeRole: role, expiresAt: new Date(Date.now() + 600_000),
      } });
      const token = await new SignJWT({ sid: session.id }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setSubject(user.id)
        .setIssuer('stagelink-api').setAudience('stagelink-web').setIssuedAt(Math.floor(Date.now() / 1000) - 180).setExpirationTime('10m')
        .sign(Buffer.from(config.AUTH_JWT_SECRET, 'hex'));
      return { id: user.id, headers: {
        Authorization: 'Bearer ' + token, Origin: config.WEB_ORIGIN, 'Content-Type': 'application/json',
        'X-CSRF-Token': csrfFor(config.AUTH_JWT_SECRET, session.id),
      } };
    }
    const admin = await fixture('admin');
    const customer = await fixture('customer');
    const providerRole = damageDeduction ? 'renter' : 'artist';
    const provider = await fixture(providerRole);
    async function verifyAllocationStatement(
      orderId: string,
      settlement: { journalId: string; reversalJournalId?: string | null },
      allocation: { claimId: string } | { arbitrationId: string },
    ) {
      for (const _ of [0, 1, 2]) await processBookingDocuments(deps.db, store);
      const pdfs = await deps.db.bookingDocument.findMany({
        where: { bookingId, kind: 'settlement', sourceId: { in: [settlement.journalId, ...(settlement.reversalJournalId ? [settlement.reversalJournalId] : [])] } },
      });
      const original = pdfs.find(row => row.sourceId === settlement.journalId);
      const reversal = pdfs.find(row => row.sourceId === settlement.reversalJournalId);
      assert.ok(original);
      assert.equal(Boolean(reversal), Boolean(settlement.reversalJournalId));
      const config = payoutStatementSmokeConfig({
        STAGELINK_SMOKE_ORIGIN: 'https://staging.example.test', STAGELINK_SMOKE_BOOKING_ID: bookingId,
        STAGELINK_SMOKE_PAYOUT_ORDER_ID: orderId, STAGELINK_SMOKE_PAYOUT_SETTLEMENT_DOCUMENT_ID: original.id,
        STAGELINK_SMOKE_PAYOUT_REVERSAL_DOCUMENT_ID: reversal?.id,
        STAGELINK_SMOKE_DAMAGE_CLAIM_ID: 'claimId' in allocation ? allocation.claimId : undefined,
        STAGELINK_SMOKE_ARBITRATION_ID: 'arbitrationId' in allocation ? allocation.arbitrationId : undefined,
      }, {
        admin: admin.headers.Authorization.slice('Bearer '.length),
        provider: provider.headers.Authorization.slice('Bearer '.length),
        customer: customer.headers.Authorization.slice('Bearer '.length),
      });
      const report = await runPayoutStatementSmoke(config, (input, init) => {
        const path = new URL(String(input));
        return fetch(new URL(path.pathname + path.search, base), init);
      });
      assert.equal(report.passed, true, JSON.stringify(report));
      assert.equal(report.checks.some(row => row.check === 'stripe_provider_matches_bank_settlement'), !reversal);
      assert.equal(report.checks.some(row => row.check === 'stripe_provider_matches_payout_reversal'), Boolean(reversal));
    }
    const now = new Date();
    const startsAt = new Date(now.getTime() - 7200_000);
    const booking = await deps.db.booking.create({ data: {
      customerId: customer.id, providerId: provider.id, requestKey: randomUUID(), requestDigest: '0'.repeat(64),
      targetKind: damageDeduction ? 'rental' : 'gig', targetId: randomUUID(), targetVersion: 1, startsAt, holdExpiresAt: startsAt,
      endsAt: new Date(now.getTime() - 3600_000), snapshot: {},
    } });
    bookingId = booking.id;
    await deps.db.bookingCompletion.create({ data: {
      bookingId, reportedBy: provider.id, reportedAt: now, verifiedBy: admin.id, verifiedAt: now,
      verificationReason: 'Independent fixture review approved.', originalMinor: 100000, advanceMinor: 50000,
      overtimeMinor: 0, overtimeMinutes: 0, balanceMinor: 50000, platformFeeMinor: 5000,
    } });
    const dest = { userId: provider.id, revision: 1, accountLast4: '1234', sealedDetails: 'fixture', status: 'approved' };
    await deps.db.payoutDestination.create({ data: dest });
    await deps.db.payoutDestinationVersion.create({
      data: { ...dest, reviewerId: admin.id, reviewedAt: now, reviewReason: 'Independent fixture review approved.' },
    });
    await deps.db.verificationCase.create({ data: {
      providerId: provider.id, kind: providerRole, requestKey: randomUUID(), version: 1,
      subject: 'Provider fixture identity', body: 'Fixture documentation for provider identity.',
      status: 'approved', createdAt: now, decidedBy: admin.id, decidedAt: now, reason: 'Independent fixture review approved.',
    } });
    const link = await deps.db.stripePayoutDestinationLink.create({ data: {
      providerId: provider.id, destinationRevision: 1, platformAccountId: 'acct_platform', stripeAccountId: stripeId,
      accountCountry: 'US', linkedBy: admin.id, requestKey: randomUUID(), reason: 'Verified the provider account.',
    } });

    async function captureOrder(tx: Parameters<typeof recordCapture>[0], purpose: 'advance' | 'balance' | 'deposit', amountMinor: number) {
      const order = await tx.paymentOrder.create({ data: { bookingId: booking.id, purpose, amountMinor, status: 'paid' } });
      const sessionId = 'cs_test_' + randomUUID().replaceAll('-', '');
      const journalId = await recordCapture(tx, order, 'stripe', sessionId, 'paid', now);
      const expiresAt = new Date(Math.floor(now.getTime() / 1000 + 2000) * 1000);
      const attempt = await tx.stripeAttempt.create({ data: { orderId: order.id, sessionId, journalId, expiresAt, createdAt: now, returnUrl: 'https://stage.test' } });
      sessions.set(sessionId, {
        id: sessionId, client_reference_id: attempt.id, object: 'checkout.session', livemode: false, mode: 'payment',
        currency: 'lkr', amount_total: amountMinor, status: 'complete', payment_status: 'paid', url: null,
        expires_at: expiresAt.getTime() / 1000, payment_intent: 'pi_' + purpose,
      });
      return order;
    }

    const capturedOrders = await deps.db.$transaction(async tx => {
      const orders = [];
      for (const purpose of ['advance', 'balance'] as const) {
        orders.push(await captureOrder(tx, purpose, arbitrationAward && purpose === 'balance' ? 50000 + awardRefundMinor : 50000));
      }
      return orders;
    });

    if (arbitrationAward) {
      await deps.db.booking.update({ where: { id: bookingId }, data: { agreedAt: now } });
      const quotation = await deps.db.bookingQuotation.create({ data: {
        bookingId, authorId: provider.id, version: 1, lines: [], totalMinor: 100000, terms: 'Fixture service agreement.',
      } });
      const artifact = JSON.stringify({ version: 1, currency: 'LKR', totalMinor: 100000, serviceAdvanceMinor: 50000, depositMinor: 0 });
      await deps.db.bookingAgreement.create({ data: {
        bookingId, quotationId: quotation.id, artifact, digest: createHash('sha256').update(artifact).digest('hex'),
      } });
      const post = (url: string, body: object = {}, actor = admin) => fetch(url, { method: 'POST', headers: actor.headers, body: JSON.stringify(body) });
      const dispute = await post(base + 'bookings/' + bookingId + '/disputes', {
        subject: 'Partial service refund', body: 'Please review the captured service funds and approve the split.',
      }, customer);
      assert.equal(dispute.status, 200);
      const disputeId = (await dispute.json()).id;
      const reviewPath = base + 'admin/disputes/' + disputeId;
      assert.equal((await fetch(reviewPath, { headers: provider.headers })).status, 403);
      const decisionInput = {
        mode: awardRefundMinor ? 'split' : 'provider', expectedHeldMinor: 100000 + awardRefundMinor, refundMinor: awardRefundMinor, destinationRevision: 1,
        evidenceReviewed: true, reason: 'Reviewed the evidence and approved the allocation.',
      };
      const [advance, balance] = capturedOrders;
      assert.ok(advance && balance);
      const capture = await deps.db.stripeAttempt.findUniqueOrThrow({ where: { orderId: advance.id } });
      // A shifted amount leaves the booking balance unchanged but no longer matches each capture.
      await deps.db.$transaction([
        deps.db.paymentOrder.update({ where: { id: advance.id }, data: { amountMinor: advance.amountMinor + 1 } }),
        deps.db.paymentOrder.update({ where: { id: balance.id }, data: { amountMinor: balance.amountMinor - 1 } }),
      ]);
      assert.equal((await (await fetch(reviewPath, { headers: admin.headers })).json()).eligibleHeldMinor, null);
      await deps.db.$transaction([
        deps.db.paymentOrder.update({ where: { id: advance.id }, data: { amountMinor: advance.amountMinor } }),
        deps.db.paymentOrder.update({ where: { id: balance.id }, data: { amountMinor: balance.amountMinor } }),
      ]);
      await deps.db.stripeAttempt.update({ where: { id: capture.id }, data: { sessionId: 'cs_test_' + randomUUID().replaceAll('-', '') } });
      const wrongCapture = await post(reviewPath + '/decisions', decisionInput);
      assert.equal(wrongCapture.status, 409);
      assert.equal((await wrongCapture.json()).code, 'ARBITRATION_FUNDS_UNAVAILABLE');
      assert.equal(await deps.db.arbitrationDecision.count({ where: { disputeId } }), 0);
      await deps.db.stripeAttempt.update({ where: { id: capture.id }, data: { sessionId: capture.sessionId } });

      const review = await fetch(reviewPath, { headers: admin.headers });
      assert.equal(review.status, 200, await review.clone().text());
      const { eligibleHeldMinor, feeLimitMinor, destinationRevision } = await review.json();
      assert.deepEqual({ eligibleHeldMinor, feeLimitMinor, destinationRevision }, {
        eligibleHeldMinor: 100000 + awardRefundMinor, feeLimitMinor: 5000, destinationRevision: 1,
      });
      const staleFee = await post(reviewPath + '/decisions', { ...decisionInput, expectedFeeMinor: 4999 });
      assert.equal(staleFee.status, 409);
      assert.equal((await staleFee.json()).code, 'ARBITRATION_ALLOCATION_CHANGED');
      const decisionResponse = await post(reviewPath + '/decisions', { ...decisionInput, expectedFeeMinor: 5000 });
      assert.equal(decisionResponse.status, 200, await decisionResponse.clone().text());
      const decision = await decisionResponse.json();
      assert.equal(decision.payoutMinor, 95000);
      assert.equal(decision.feeMinor, 5000);
      const completed = await fetch(base + 'admin/disputes?state=closed', { headers: admin.headers });
      assert.equal(completed.status, 200, await completed.clone().text());
      assert.ok((await completed.json()).items.some((item: { id: string }) => item.id === disputeId));
      const refreshed = await fetch(reviewPath, { headers: admin.headers });
      const detail = await refreshed.json();
      assert.equal(detail.decision.id, decision.id);
      assert.equal(detail.eligibleHeldMinor, null);
      assert.equal(detail.destinationRevision, null);
      const awardPath = base + 'admin/arbitrations/' + decision.id;
      const reserveAward = () => post(awardPath + '/payout', { destinationRevision: 1 });
      assert.equal((await post(awardPath + '/payout', { destinationRevision: 1 }, provider)).status, 403);
      if (awardRefundMinor) {
        assert.equal((await reserveAward()).status, 409);
        assert.equal((await (await post(awardPath + '/items/' + advance.id + '/stripe-refund')).json()).state, 'succeeded');
      }
      const holdPath = base + 'admin/bookings/' + bookingId + '/holds';
      assert.equal((await post(holdPath, { expectedRevision: 0, held: true, reason: 'Review the arbitration payout.' })).status, 200);
      assert.equal((await reserveAward()).status, 409);
      assert.equal((await post(holdPath, { expectedRevision: 1, held: false, reason: 'Arbitration payout reviewed.' })).status, 200);
      const reservations = await Promise.all([reserveAward(), reserveAward()]);
      assert.ok(reservations.every(response => response.status === 200));
      const [award, replay] = await Promise.all(reservations.map(response => response.json()));
      assert.deepEqual(award, replay);
      payoutId = award.id;
      assert.equal(award.arbitrationId, decision.id);
      assert.equal(award.status, 'reserved');
      assert.equal(award.grossMinor, 100000);
      const account = await deps.db.financialAccount.findFirstOrThrow({ where: { scope: 'sandbox:payout:' + award.id, kind: 'reserved' } });
      assert.equal(await postedBalance(deps.db, account.id), 100000n);
      const awardOrder = await deps.db.payoutOrder.findUniqueOrThrow({ where: { id: award.id } });
      assert.equal(await payoutReservationAccount(deps.db, awardOrder), account.id);
      assert.equal(await payoutReservationAccount(deps.db, {
        ...awardOrder, netMinor: awardOrder.netMinor - 1, platformFeeMinor: awardOrder.platformFeeMinor + 1,
      }), null, 'the same gross amount does not prove the expected arbitration split');
      const original = await deps.db.financialAccount.findMany({
        where: { scope: { startsWith: 'sandbox:arbitration:' + decision.id + ':' }, kind: 'reserved' },
      });
      for (const source of original) assert.equal(await postedBalance(deps.db, source.id), 0n);

      const newer = { ...dest, revision: 2 };
      await deps.db.payoutDestinationVersion.create({ data: {
        ...newer, reviewerId: admin.id, reviewedAt: now, reviewReason: 'Reviewed updated arbitration destination.',
      } });
      await deps.db.payoutDestination.update({ where: { userId: provider.id }, data: newer });
      const repairBody = { requestKey: randomUUID(), expectedDestinationRevision: 1, destinationRevision: 2, reason: 'Reviewed the current arbitration payout destination.' };
      const repair = await post(awardPath + '/payout-destination-repairs', repairBody);
      assert.equal(repair.status, 200, await repair.clone().text());
      const repaired = await repair.json();
      assert.equal(repaired.payoutId, award.id);
      assert.deepEqual(await (await post(awardPath + '/payout-destination-repairs', repairBody)).json(), repaired);
      assert.equal((await post(base + 'admin/providers/' + provider.id + '/stripe-destination', {
        requestKey: randomUUID(), expectedLinkId: link.id, destinationRevision: 2, accountId: stripeId, reason: repairBody.reason,
      })).status, 200);

      const transferPath = base + 'admin/payouts/' + award.id + '/stripe-transfer';
      serviceRefundedMinor++;
      assert.equal((await post(transferPath)).status, 409);
      serviceRefundedMinor--;
      const sent = await (await post(transferPath)).json();
      assert.equal(sent.state, 'transferred');
      assert.equal(await postedBalance(deps.db, account.id), 5000n);
      const overview = (await (await fetch(base + 'me/earnings', provider)).json()).items[0];
      assert.equal(overview.payout, null);
      assert.equal(overview.arbitrationPayout.id, award.id);
      assert.equal(overview.arbitrationPayout.status, 'reserved');
      const bankPath = transferPath + '/bank-settlements';
      const incorrectBankSettlement = await deps.db.$transaction(async tx => {
        const fund = { currency: 'LKR', purpose: 'service' } as const;
        const wrongClearing = await openAccount(tx, { ...fund, kind: 'clearing', scope: 'test:wrong-clearing:' + award.id });
        const wrongBank = await openAccount(tx, { ...fund, kind: 'clearing', scope: 'test:wrong-bank:' + award.id });
        const id = randomUUID();
        const journalId = await postJournal(tx, { ...fund, source: 'stripe.test.bank_payout.settled', reference: id }, [
          { accountId: wrongClearing.id, amountMinor: -BigInt(award.netMinor) },
          { accountId: wrongBank.id, amountMinor: BigInt(award.netMinor) },
        ]);
        return tx.stripeBankPayoutSettlement.create({
          data: { id, transferId: sent.id, journalId, balanceTransactionId: 'txn_wrongBankFixture',
            bankPayoutId: 'po_wrongBankFixture', actorId: admin.id },
        });
      });
      try {
        const mismatched = await fetch(base + 'arbitrations/' + decision.id, customer);
        assert.equal(mismatched.status, 200);
        assert.equal((await mismatched.json()).execution, 'review_required');
      } finally {
        await deps.db.$transaction([
          deps.db.bookingDocument.deleteMany({ where: { sourceId: incorrectBankSettlement.journalId! } }),
          deps.db.stripeBankPayoutSettlement.delete({ where: { id: incorrectBankSettlement.id } }),
        ]);
      }
      const settlement = await (await post(bankPath, { bankPayoutId: 'po_fixture' })).json();
      assert.equal(settlement.settlement.state, 'settled');
      assert.equal(await postedBalance(deps.db, account.id), 0n);
      assert.deepEqual(await (await post(bankPath, { bankPayoutId: 'po_fixture' })).json(), settlement);
      const from = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
      const to = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
      const report = () => fetch(base + `me/analytics?from=${from}&to=${to}&environment=sandbox`, provider).then(response => response.json());
      const settledReport = await report();
      assert.equal(settledReport.money.payoutReservedMinor, '95000');
      assert.equal(settledReport.money.feeReservedMinor, '5000');
      assert.equal(settledReport.settled.paidOutMinor, '95000');
      assert.equal(settledReport.settled.feeRevenueMinor, '5000');
      const allocationView = await (await fetch(base + 'arbitrations/' + decision.id, customer)).json();
      assert.equal(allocationView.payoutId, award.id);
      assert.equal(allocationView.execution, 'settled');
      const bankRecord = await deps.db.stripeBankPayoutSettlement.findUniqueOrThrow({ where: { id: settlement.settlement.id } });
      const awardAuditPath = bankPath + '/' + bankRecord.id + '/audit';
      assert.equal((await (await fetch(awardAuditPath, admin)).json()).passed, true);
      await verifyAllocationStatement(award.id, settlement.settlement, { arbitrationId: decision.id });
      const savedPayout = await deps.db.payoutOrder.findUniqueOrThrow({ where: { id: award.id } });
      try {
        await deps.db.stripeBankPayoutSettlement.update({
          where: { id: bankRecord.id }, data: { journalId: savedPayout.reservationId },
        });
        assert.equal((await (await fetch(base + 'arbitrations/' + decision.id, customer)).json()).execution, 'review_required');
        assert.equal((await (await fetch(awardAuditPath, admin)).json()).checks.settlementPosted, false);
      } finally {
        await deps.db.stripeBankPayoutSettlement.update({
          where: { id: bankRecord.id }, data: { journalId: bankRecord.journalId },
        });
      }
      reversedMinor = 95000;
      assert.equal((await (await post(transferPath, { reconcileOnly: true })).json()).state, 'review_required');
      assert.equal(await postedBalance(deps.db, account.id), 100000n);
      const reversedReport = await report();
      assert.equal(reversedReport.settled.paidOutMinor, '0');
      assert.equal(reversedReport.settled.feeRevenueMinor, '0');
      assert.equal((await (await fetch(base + 'arbitrations/' + decision.id, customer)).json()).execution, 'review_required');
      const reversedBank = await (await fetch(bankPath, admin)).json();
      await verifyAllocationStatement(award.id, reversedBank.settlements[0], { arbitrationId: decision.id });
      assert.equal(await deps.db.payoutOrder.count({ where: { bookingId } }), 1);
      assert.equal(submissions, 1);
      return;
    }

    if (prepareOnly) {
      const preparation = base + 'admin/bookings/' + bookingId + '/payout-preparation';
      assert.equal((await fetch(preparation, provider)).status, 403);
      const initial = await fetch(preparation, admin);
      assert.equal(initial.status, 200);
      assert.equal(initial.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await initial.json(), {
        bookingId, currency: 'LKR', hold: null, payout: null, blockedBy: null,
        offer: { destinationRevision: 1, grossMinor: 100000, platformFeeMinor: 5000, netMinor: 95000 },
      });
      const holdPath = base + 'admin/bookings/' + bookingId + '/holds';
      const writeHold = (held: boolean, expectedRevision: number) => fetch(holdPath, {
        method: 'POST', headers: admin.headers,
        body: JSON.stringify({ held, expectedRevision, reason: 'Review the fixture payout reservation.' }),
      });
      assert.equal((await writeHold(true, 0)).status, 200);
      const blocked = await (await fetch(preparation, admin)).json();
      assert.equal(blocked.blockedBy, 'held');
      assert.equal(blocked.offer, null);
      assert.equal(blocked.hold.revision, 1);
      assert.equal((await writeHold(false, 0)).status, 409);
      assert.equal((await writeHold(false, 1)).status, 200);
      const reserve = (expectedGrossMinor: number) => fetch(base + 'admin/payouts', {
        method: 'POST', headers: admin.headers,
        body: JSON.stringify({ bookingId, destinationRevision: 1, expectedGrossMinor, expectedPlatformFeeMinor: 5000 }),
      });
      const capture = await deps.db.stripeAttempt.findFirstOrThrow({ where: { order: { bookingId, purpose: 'advance' } } });
      await deps.db.stripeAttempt.update({ where: { id: capture.id }, data: { sessionId: 'cs_test_' + randomUUID().replaceAll('-', '') } });
      const invalidCapture = await (await fetch(preparation, admin)).json();
      assert.equal(invalidCapture.blockedBy, 'payment_review');
      assert.equal(invalidCapture.offer, null);
      const refused = await reserve(100000);
      assert.equal(refused.status, 409);
      assert.equal((await refused.json()).code, 'PAYOUT_NOT_ELIGIBLE');
      assert.equal(await deps.db.payoutOrder.count({ where: { bookingId } }), 0);
      await deps.db.stripeAttempt.update({ where: { id: capture.id }, data: { sessionId: capture.sessionId } });
      assert.equal((await (await reserve(99999)).json()).code, 'PAYOUT_AMOUNTS_CHANGED');
      assert.equal(await deps.db.payoutOrder.count({ where: { bookingId } }), 0);
      const response = await reserve(100000);
      assert.equal(response.status, 200);
      const created = await response.json();
      payoutId = created.id;
      assert.equal(created.netMinor, 95000);
      assert.equal((await (await reserve(100000)).json()).id, created.id);
      assert.equal((await (await reserve(99999)).json()).code, 'PAYOUT_AMOUNTS_CHANGED');
      const current = await (await fetch(preparation, admin)).json();
      assert.equal(current.payout.id, created.id);
      assert.equal(current.offer, null);
      assert.equal(current.hold.revision, 2);
      assert.equal(current.blockedBy, null);
      const account = await deps.db.financialAccount.findFirstOrThrow({ where: { scope: 'sandbox:payout:' + created.id, kind: 'reserved' } });
      assert.equal(await postedBalance(deps.db, account.id), 100000n);
      return;
    }

    const reserved = await deps.db.$transaction(async tx => {
      const id = randomUUID();
      const fund = { currency: 'LKR', purpose: 'service' } as const;
      const fundingScope = 'sandbox:booking:' + (wrongFunding ? randomUUID() : booking.id);
      const available = await openAccount(tx, { ...fund, scope: fundingScope, kind: 'available' });
      if (wrongFunding) {
        const clearing = await openAccount(tx, { ...fund, scope: 'sandbox:fixture:' + id, kind: 'clearing' });
        await postJournal(tx, { ...fund, source: 'fixture.other.booking.capture', reference: id }, [
          { accountId: clearing.id, amountMinor: -100000n }, { accountId: available.id, amountMinor: 100000n },
        ]);
      }
      const account = await openAccount(tx, { ...fund, scope: 'sandbox:payout:' + id, kind: 'reserved' });
      const reservationId = await postJournal(tx, { ...fund, source: 'payout.sandbox.reserve', reference: booking.id }, [
        { accountId: available.id, amountMinor: -100000n }, { accountId: account.id, amountMinor: 100000n },
      ]);
      const payout = await tx.payoutOrder.create({ data: {
        id, bookingId: booking.id, providerId: provider.id, destinationRevision: 1, createdBy: admin.id, createdAt: now,
        grossMinor: 100000, platformFeeMinor: 5000, netMinor: 95000, reservationId,
      } });
      await issueDocument(tx, booking.id, payout.id, {
        version: 1, kind: 'settlement', issuedAt: now.toISOString(),
        grossMinor: payout.grossMinor, platformFeeMinor: payout.platformFeeMinor,
        netMinor: payout.netMinor, destinationRevision: payout.destinationRevision,
      });
      return { payout, account };
    });
    payoutId = reserved.payout.id;
    if (damageDeduction) {
      const deposit = await deps.db.$transaction(tx => captureOrder(tx, 'deposit', 150000));
      const inspection = await deps.db.equipmentInspection.create({ data: { bookingId, stage: 'quarantined', revision: 2, accessories: [] } });
      await deps.db.equipmentInspectionReport.create({ data: {
        inspectionId: inspection.id, revision: 2, phase: 'return', evidence: {}, submittedBy: provider.id,
        decidedBy: customer.id, decidedAt: now, decision: 'acknowledged',
      } });
      const claim = await deps.db.damageClaim.create({ data: {
        bookingId, inspectionId: inspection.id, reportRevision: 2, depositOrderId: deposit.id,
        depositMinor: deposit.amountMinor, proposedMinor: 95000, reason: 'Repair required for damaged equipment.',
      } });
      const damagePath = base + 'admin/damage-claims/' + claim.id;
      const post = (url: string, body: object = {}, actor = admin) => fetch(url, { method: 'POST', headers: actor.headers, body: JSON.stringify(body) });
      const reserveDeduction = (actor = admin) => post(damagePath + '/payout', { destinationRevision: 1 }, actor);
      assert.equal((await reserveDeduction(provider)).status, 403);
      assert.equal((await reserveDeduction()).status, 409);
      assert.equal((await post(base + 'damage-claims/' + claim.id + '/respond', { response: 'accepted' }, customer)).status, 200);
      assert.equal((await post(damagePath + '/resolve', { approveDeduction: true, reason: 'Reviewed the repair evidence and amount.' })).status, 200);
      assert.equal((await reserveDeduction()).status, 409);
      assert.equal(await deps.db.payoutOrder.count({ where: { damageClaimId: claim.id } }), 0);
      const refund = await post(damagePath + '/stripe-refund');
      assert.equal((await refund.json()).state, 'succeeded');
      const discardMismatchedPosting = new Error('Discard the synthetic payout evidence');
      await assert.rejects(deps.db.$transaction(async tx => {
        const attempt = await tx.stripeAttempt.findUniqueOrThrow({ where: { orderId: deposit.id } });
        const sessionId = 'cs_test_' + randomUUID().replaceAll('-', '');
        const journalId = await recordCapture(tx, { ...deposit, amountMinor: deposit.amountMinor + 1 }, 'stripe', sessionId, 'paid', now);
        await tx.stripeAttempt.update({ where: { id: attempt.id }, data: { sessionId, journalId } });
        assert.equal(await approvedStripeDeduction(tx, claim.id, booking.id), null, 'a mismatched capture cannot fund a deduction');
        throw discardMismatchedPosting;
      }), error => error === discardMismatchedPosting);
      await assert.rejects(deps.db.$transaction(async tx => {
        const execution = await tx.stripeRefundExecution.findUniqueOrThrow({ where: { damageClaimId: claim.id } });
        const fund = { currency: 'LKR', purpose: 'deposit' } as const;
        const unrelated = await openAccount(tx, { ...fund, kind: 'clearing', scope: 'test:deduction-refund:' + claim.id });
        const gateway = await openAccount(tx, { ...fund, kind: 'clearing', scope: 'gateway:stripe:test' });
        const providerRefundId = 're_' + randomUUID().replaceAll('-', '');
        const settlementId = await postJournal(tx, { ...fund, source: 'stripe.test.refund.settle', reference: providerRefundId }, [
          { accountId: unrelated.id, amountMinor: -BigInt(execution.amountMinor) },
          { accountId: gateway.id, amountMinor: BigInt(execution.amountMinor) },
        ]);
        await tx.stripeRefundExecution.update({ where: { id: execution.id }, data: { providerRefundId, settlementId } });
        assert.equal(await approvedStripeDeduction(tx, claim.id, booking.id), null, 'the refund must debit the approved customer reserve');
        throw discardMismatchedPosting;
      }), error => error === discardMismatchedPosting);
      const holdPath = base + 'admin/bookings/' + booking.id + '/holds';
      assert.equal((await post(holdPath, { held: true, expectedRevision: 0, reason: 'Review the deduction.' })).status, 200);
      assert.equal((await reserveDeduction()).status, 409);
      assert.equal((await post(holdPath, { held: false, expectedRevision: 1, reason: 'Deduction review completed.' })).status, 200);

      const results = await Promise.all([reserveDeduction(), reserveDeduction()]);
      assert.ok(results.every(result => result.status === 200));
      const [deduction, replay] = await Promise.all(results.map(result => result.json()));
      assert.deepEqual(replay, deduction);
      assert.equal(deduction.damageClaimId, claim.id);
      assert.equal(deduction.netMinor, 95000);
      assert.equal(deduction.platformFeeMinor, 0);
      assert.equal(await deps.db.payoutOrder.count({ where: { bookingId } }), 2);
      const account = (scope: string) => deps.db.financialAccount.findFirstOrThrow({ where: { scope, purpose: 'deposit', kind: 'reserved' } });
      const deductionAccount = await account('sandbox:payout:' + deduction.id);
      assert.equal(await postedBalance(deps.db, deductionAccount.id), 95000n);
      assert.equal(await postedBalance(deps.db, (await account(`sandbox:damage:${claim.id}:provider`)).id), 0n);
      assert.equal(await postedBalance(deps.db, (await account(`sandbox:damage:${claim.id}:customer`)).id), 0n);

      const newer = { ...dest, revision: 2 };
      await deps.db.payoutDestinationVersion.create({ data: {
        ...newer, reviewerId: admin.id, reviewedAt: now, reviewReason: 'Reviewed updated destination for the deduction.',
      } });
      await deps.db.payoutDestination.update({ where: { userId: provider.id }, data: newer });
      const repairInput = {
        requestKey: randomUUID(), expectedDestinationRevision: 1, destinationRevision: 2,
        reason: 'Reviewed the updated deduction payout destination.',
      };
      const repairPath = damagePath + '/payout-destination-repairs';
      const repaired = await post(repairPath, repairInput);
      assert.equal(repaired.status, 200);
      const repair = await repaired.json();
      assert.equal(repair.payoutId, deduction.id);
      assert.deepEqual(await (await post(repairPath, repairInput)).json(), repair);
      assert.equal((await deps.db.payoutOrder.findUniqueOrThrow({ where: { id: payoutId } })).destinationRevision, 1);
      const statement = await deps.db.bookingDocument.findFirstOrThrow({ where: { sourceId: repair.id } });
      assert.equal((statement.snapshot as { damageClaimId: string }).damageClaimId, claim.id);
      assert.equal((await post(base + 'admin/providers/' + provider.id + '/stripe-destination', {
        requestKey: randomUUID(), expectedLinkId: link.id, destinationRevision: 2,
        accountId: stripeId, reason: repairInput.reason,
      })).status, 200);

      const transferPath = base + 'admin/payouts/' + deduction.id + '/stripe-transfer';
      depositRefundedMinor++;
      assert.equal((await post(transferPath)).status, 409);
      assert.equal(submissions, 0);
      depositRefundedMinor--;
      const sent = await (await post(transferPath)).json();
      assert.equal(sent.state, 'transferred');
      assert.equal(sent.amountMinor, 95000);
      assert.equal(await postedBalance(deps.db, deductionAccount.id), 0n);
      const overview = (await (await fetch(base + 'me/earnings', provider)).json()).items[0];
      assert.equal(overview.payout.id, payoutId);
      assert.equal(overview.deductionPayout.id, deduction.id);
      assert.equal(overview.deductionPayout.stripeTransferStatus, 'transferred');

      const settlementPath = transferPath + '/bank-settlements';
      const settled = await (await post(settlementPath, { bankPayoutId: 'po_fixture' })).json();
      assert.equal(settled.settlement.state, 'settled');
      const journal = await deps.db.journalTransaction.findUniqueOrThrow({ where: { id: settled.settlement.journalId }, include: { entries: true } });
      assert.equal(journal.purpose, 'deposit');
      assert.equal(journal.entries.length, 2);
      const deductionAuditPath = settlementPath + '/' + settled.settlement.id + '/audit';
      assert.equal((await (await fetch(deductionAuditPath, admin)).json()).passed, true);
      await verifyAllocationStatement(deduction.id, settled.settlement, { claimId: claim.id });
      const from = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
      const to = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
      const report = () => fetch(base + `me/analytics?from=${from}&to=${to}&environment=sandbox`, provider).then(result => result.json());
      const analytics = await report();
      assert.equal(analytics.money.payoutReservedMinor, '190000');
      assert.equal(analytics.settled.paidOutMinor, '95000');
      assert.equal(analytics.settled.feeRevenueMinor, '0');
      reversedMinor = 95000;
      const reversed = await (await post(transferPath, { reconcileOnly: true })).json();
      assert.equal(reversed.state, 'review_required');
      assert.equal(await postedBalance(deps.db, deductionAccount.id), 95000n);
      const audit = await (await fetch(deductionAuditPath, admin)).json();
      assert.equal(audit.state, 'review_required');
      assert.equal(audit.passed, true);
      assert.equal(audit.checks.reversalPosted, true);
      const reversedBank = await (await fetch(settlementPath, admin)).json();
      await verifyAllocationStatement(deduction.id, reversedBank.settlements[0], { claimId: claim.id });
      assert.equal((await report()).settled.paidOutMinor, '0');
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      assert.equal(submissions, 1);
      return;
    }
    const payoutPath = base + 'admin/payouts/' + payoutId;
    const manualPath = payoutPath + '/manual-sandbox-settlement';
    const path = payoutPath + '/stripe-transfer';
    const manualInput = {
      amountMinor: 95000, destinationRevision: 1,
      testReference: 'SBX-' + randomUUID().toUpperCase(), reason: 'Record a fictional sandbox payout reference.',
    };
    const recordManual = (actor = admin, body = manualInput) => fetch(manualPath, {
      method: 'POST', headers: actor.headers, body: JSON.stringify(body),
    });
    if (manualDecision) {
      const reviewer = await fixture('admin');
      const operator = (await (await fetch(base + 'payments/capabilities', admin)).json()).adminExecution;
      assert.equal(operator.manualSandboxPayoutReconciliationEnabled, true);
      assert.equal(operator.manualBankPayoutsEnabled, false);
      assert.equal((await recordManual(provider)).status, 403);
      assert.equal((await recordManual(admin, { ...manualInput, amountMinor: 94999 })).status, 409);
      assert.equal((await recordManual(admin, { ...manualInput, destinationRevision: 2 })).status, 409);
      assert.deepEqual(await (await fetch(manualPath, admin)).json(), { settlement: null });
      const reports = await Promise.all([recordManual(), recordManual()]);
      assert.ok(reports.every(result => result.status === 200));
      const [report, replay] = await Promise.all(reports.map(result => result.json()));
      assert.deepEqual(report, replay);
      assert.equal(report.recordedBy, admin.id);
      assert.equal(report.revision, 1);
      assert.equal(report.state, 'awaiting_review');
      const auditPath = manualPath + '/' + report.id + '/audit';
      assert.equal((await fetch(auditPath)).status, 401);
      assert.equal((await fetch(auditPath, provider)).status, 403);
      assert.equal((await fetch(manualPath + '/' + randomUUID() + '/audit', admin)).status, 404);
      const awaitingAudit = await (await fetch(auditPath, admin)).json();
      assert.equal(awaitingAudit.passed, false);
      assert.equal(awaitingAudit.checks.originalReservation, true);
      assert.equal(awaitingAudit.checks.independentReview, false);
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      assert.equal((await (await recordManual(admin, { ...manualInput, reason: 'Changed the original recording reason.' })).json()).code,
        'MANUAL_SANDBOX_PAYOUT_STARTED');

      const before = gatewayRequests;
      const submitStripe = () => fetch(path, { method: 'POST', headers: admin.headers, body: '{}' });
      assert.equal((await (await submitStripe()).json()).code, 'MANUAL_SANDBOX_PAYOUT_STARTED');
      const repairInput = {
        requestKey: randomUUID(), expectedDestinationRevision: 1, destinationRevision: 2,
        reason: 'Move the restored sandbox reserve to the newly reviewed destination.',
      };
      const repair = (body = repairInput, actor = admin) => fetch(base + 'admin/bookings/' + booking.id + '/payout-destination-repairs', {
        method: 'POST', headers: actor.headers, body: JSON.stringify(body),
      });
      assert.equal((await (await repair()).json()).code, 'MANUAL_SANDBOX_PAYOUT_STARTED');

      const reviewInput = { decision: manualDecision, reason: 'Independently reviewed the fictional sandbox payout.' };
      const review = (actor = reviewer, input: typeof reviewInput & { expectedRevision?: number } = reviewInput) => fetch(manualPath + '/review', {
        method: 'POST', headers: actor.headers, body: JSON.stringify(input),
      });
      assert.equal((await (await review(admin)).json()).code, 'MANUAL_PAYOUT_INDEPENDENT_REVIEW_REQUIRED');
      if (manualDecision === 'confirm') {
        await deps.db.bookingPayoutHold.create({ data: {
          bookingId, revision: 1, held: true, reason: 'Fixture review hold.', actorId: admin.id, createdAt: now,
        } });
        assert.equal((await review()).status, 409);
        assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
        await deps.db.bookingPayoutHold.create({ data: {
          bookingId, revision: 2, held: false, reason: 'Fixture review hold cleared.', actorId: admin.id, createdAt: now,
        } });
      }
      const reviewed = await Promise.all([review(), review()]);
      assert.ok(reviewed.every(result => result.status === 200));
      const [decision, duplicate] = await Promise.all(reviewed.map(result => result.json()));
      assert.deepEqual(decision, duplicate);
      assert.equal(decision.reviewedBy, reviewer.id);
      assert.equal(decision.amountMinor, 95000);
      const settled = manualDecision === 'confirm';
      assert.equal(decision.state, settled ? 'settled' : 'review_required');
      assert.equal((await (await review(reviewer, { ...reviewInput, reason: 'Changed the original review reason.' })).json()).code,
        'MANUAL_PAYOUT_REVIEW_RECORDED');
      assert.deepEqual((await (await fetch(manualPath, admin)).json()).settlement, decision);
      assert.equal((await fetch(manualPath, provider)).status, 403);
      assert.equal((await (await submitStripe()).json()).code, 'MANUAL_SANDBOX_PAYOUT_STARTED');
      assert.equal(gatewayRequests, before);
      assert.equal(await postedBalance(deps.db, reserved.account.id), settled ? 0n : 100000n);
      const journals = await deps.db.journalTransaction.findMany({
        where: { source: 'payout.sandbox.manual.settle', reference: report.id },
        include: { entries: { include: { account: true } } },
      });
      if (settled) {
        assert.equal(journals.length, 1);
        assert.equal(journals[0]!.id, decision.journalId);
        assert.deepEqual(Object.fromEntries(journals[0]!.entries.map(entry => [entry.account.scope, entry.amountMinor])), {
          [reserved.account.scope]: -100000n, 'platform:sandbox:manual:fees': 5000n, 'sandbox:manual-payouts': 95000n,
        });
        const response = await fetch(auditPath, admin);
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
        const audit = await response.json();
        const statement = await deps.db.bookingDocument.findFirstOrThrow({ where: { bookingId, kind: 'settlement', sourceId: decision.journalId } });
        assert.deepEqual(audit, {
          payoutId, bookingId, settlementId: report.id, journalId: decision.journalId, amountMinor: 95000,
          revision: decision.revision, destinationRevision: decision.destinationRevision, reversalJournalId: null,
          settlementDocumentId: statement.id, reversalDocumentId: null,
          environment: 'sandbox', currency: 'LKR', state: 'settled', passed: true,
          checks: { originalReservation: true, independentReview: true, settlementPosted: true, settlementStatement: true,
            reversalPosted: null, reversalStatement: null },
        });
        assert.ok(!JSON.stringify(audit).includes(manualInput.testReference));

        const period = analyticsPeriod({
          from: new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10),
          to: new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10),
        });
        const adminBefore = (await readAnalytics(deps.db, period)).settled;
        const discardReviewConflict = new Error('Discard the synthetic manual payout review conflict');
        for (const customerId of [admin.id, reviewer.id]) {
          await assert.rejects(deps.db.$transaction(async tx => {
            const conflictingBooking = await tx.booking.update({ where: { id: bookingId }, data: { customerId } });
            const payout = await tx.payoutOrder.findUniqueOrThrow({ where: { id: payoutId } });
            const record = await tx.manualSandboxPayout.findUniqueOrThrow({
              where: { id: report.id }, include: manualEvidenceInclude,
            });
            assert.equal((await auditManualSandboxPayout(tx, payout, record, conflictingBooking)).checks.independentReview, false);
            const providerReport = (await readAnalytics(tx, period, provider.id)).settled;
            assert.equal(providerReport.paidOutMinor, '0');
            assert.equal(providerReport.feeRevenueMinor, '0');
            const adminReport = (await readAnalytics(tx, period)).settled;
            assert.equal(BigInt(adminBefore.paidOutMinor!) - BigInt(adminReport.paidOutMinor!), 95000n);
            assert.equal(BigInt(adminBefore.feeRevenueMinor!) - BigInt(adminReport.feeRevenueMinor!), 5000n);
            throw discardReviewConflict;
          }), error => error === discardReviewConflict);
        }
        await withUnrelatedPayoutReserve(deps.db, payoutId, async tx => {
          const payout = await tx.payoutOrder.findUniqueOrThrow({ where: { id: payoutId } });
          const record = await tx.manualSandboxPayout.findUniqueOrThrow({
            where: { id: report.id }, include: manualEvidenceInclude,
          });
          const audit = await auditManualSandboxPayout(tx, payout, record, booking);
          assert.equal(audit.checks.originalReservation, false);
          const providerReport = (await readAnalytics(tx, period, provider.id)).settled;
          assert.equal(providerReport.paidOutMinor, '0');
          assert.equal(providerReport.feeRevenueMinor, '0');
          const adminReport = (await readAnalytics(tx, period)).settled;
          assert.equal(BigInt(adminBefore.paidOutMinor!) - BigInt(adminReport.paidOutMinor!), 95000n);
          assert.equal(BigInt(adminBefore.feeRevenueMinor!) - BigInt(adminReport.feeRevenueMinor!), 5000n);
        });
      } else {
        assert.equal(journals.length, 0);
        assert.equal(decision.journalId, null);
      }
      const providerView = await (await fetch(base + 'payouts/' + payoutId, provider)).json();
      assert.equal(providerView.manualSandboxPayoutStatus, decision.state);
      assert.ok(!JSON.stringify(providerView).includes(manualInput.testReference));
      const from = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
      const to = new Date(now.getTime() + 86_400_000).toISOString().slice(0, 10);
      const analytics = await (await fetch(base + `me/analytics?from=${from}&to=${to}&environment=sandbox`, provider)).json();
      assert.equal(analytics.settled.paidOutMinor, settled ? '95000' : '0');
      assert.equal(analytics.settled.feeRevenueMinor, settled ? '5000' : '0');
      const correctionInput = {
        expectedRevision: 1, testReference: 'SBX-' + randomUUID().toUpperCase(),
        reason: 'Replace the flagged fictional reference after checking the evidence.',
      };
      const correct = (input: typeof correctionInput & { expectedDestinationRevision?: number } = correctionInput, actor = admin) => fetch(manualPath + '/corrections', {
        method: 'POST', headers: actor.headers, body: JSON.stringify(input),
      });
      if (settled) {
        assert.equal((await (await correct()).json()).code, 'MANUAL_PAYOUT_NOT_FLAGGED');
        return;
      }
      assert.equal((await correct(correctionInput, provider)).status, 403);
      assert.equal((await (await correct({ ...correctionInput, testReference: manualInput.testReference })).json()).code,
        'MANUAL_PAYOUT_REFERENCE_REUSED');
      const corrections = await Promise.all([correct(), correct()]);
      assert.ok(corrections.every(result => result.status === 200));
      const [correction, repeatedCorrection] = await Promise.all(corrections.map(result => result.json()));
      assert.deepEqual(repeatedCorrection, correction);
      assert.equal(correction.revision, 2);
      assert.equal(correction.state, 'awaiting_review');
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      assert.deepEqual((await (await fetch(manualPath, admin)).json()).settlement, correction);
      assert.deepEqual(await (await review()).json(), decision, 'the original flag review can be replayed');
      assert.equal((await (await review(reviewer, { ...reviewInput, decision: 'confirm' })).json()).code,
        'MANUAL_PAYOUT_REVIEW_RECORDED');
      assert.equal((await (await review(reviewer, { ...reviewInput, decision: 'confirm', expectedRevision: 3 })).json()).code,
        'MANUAL_PAYOUT_REVISION_CHANGED');
      assert.equal((await (await submitStripe()).json()).code, 'MANUAL_SANDBOX_PAYOUT_STARTED');
      const confirmation = { decision: 'confirm' as const, reason: reviewInput.reason, expectedRevision: 2 };
      const reversalInput = {
        expectedRevision: 2, requestKey: randomUUID(), reason: 'Record a fictional reversal of the corrected sandbox payout.',
      };
      const reverse = (actor = admin, input = reversalInput) => fetch(manualPath + '/reversals', {
        method: 'POST', headers: actor.headers, body: JSON.stringify(input),
      });
      assert.equal((await (await reverse()).json()).code, 'MANUAL_PAYOUT_NOT_SETTLED');
      assert.equal((await (await review(admin, confirmation)).json()).code, 'MANUAL_PAYOUT_INDEPENDENT_REVIEW_REQUIRED');
      const confirmations = await Promise.all([review(reviewer, confirmation), review(reviewer, confirmation)]);
      assert.ok(confirmations.every(result => result.status === 200));
      const [confirmed, repeatedConfirmation] = await Promise.all(confirmations.map(result => result.json()));
      assert.deepEqual(repeatedConfirmation, confirmed);
      assert.equal(confirmed.revision, 2);
      assert.equal(confirmed.state, 'settled');
      assert.equal(await postedBalance(deps.db, reserved.account.id), 0n);
      const posted = await deps.db.journalTransaction.findUniqueOrThrow({ where: { id: confirmed.journalId } });
      const statement = await deps.db.bookingDocument.findFirstOrThrow({
        where: { bookingId: booking.id, kind: 'settlement', sourceId: confirmed.journalId },
      });
      assert.deepEqual(statement.snapshot, {
        version: 3, kind: 'settlement', issuedAt: posted.postedAt!.toISOString(),
        grossMinor: 100000, platformFeeMinor: 5000, netMinor: 95000, destinationRevision: 1,
        manualSettlement: { state: 'settled', settlementId: correction.id, revision: 2, journalId: posted.id },
      });
      assert.equal(await deps.db.journalTransaction.count({
        where: { source: 'payout.sandbox.manual.settle', reference: { in: [report.id, correction.id] } },
      }), 1);
      assert.deepEqual(await (await recordManual()).json(), decision, 'the initial recording still returns revision one');
      const historyPath = manualPath + '/history';
      assert.equal((await fetch(historyPath, provider)).status, 403);
      assert.deepEqual(await (await fetch(historyPath, admin)).json(), { items: [confirmed, decision], nextBeforeRevision: null });
      assert.deepEqual(await (await fetch(historyPath + '?beforeRevision=2', admin)).json(), {
        items: [decision], nextBeforeRevision: null,
      });
      const latestStatus = await (await fetch(base + 'payouts/' + payoutId, provider)).json();
      assert.equal(latestStatus.manualSandboxPayoutStatus, 'settled');
      assert.ok(!JSON.stringify(latestStatus).includes(correctionInput.testReference));

      const payoutAnalytics = () => fetch(base + `me/analytics?from=${from}&to=${to}&environment=sandbox`, provider).then(result => result.json());
      const settledAnalytics = await payoutAnalytics();
      assert.equal(settledAnalytics.settled.paidOutMinor, '95000');
      assert.equal(settledAnalytics.settled.feeRevenueMinor, '5000');
      assert.equal((await reverse(provider)).status, 403);
      assert.equal((await (await reverse(reviewer)).json()).code, 'MANUAL_PAYOUT_INDEPENDENT_REVERSAL_REQUIRED');
      assert.equal((await (await reverse(admin, { ...reversalInput, expectedRevision: 1 })).json()).code,
        'MANUAL_PAYOUT_REVISION_CHANGED');
      await deps.db.bookingPayoutHold.create({ data: {
        bookingId, revision: 1, held: true, reason: 'Preserve the payout hold during reversal.', actorId: admin.id, createdAt: now,
      } });
      const reversals = await Promise.all([reverse(), reverse()]);
      assert.ok(reversals.every(result => result.status === 200));
      const [reversed, duplicateReversal] = await Promise.all(reversals.map(result => result.json()));
      assert.deepEqual(reversed, duplicateReversal);
      assert.equal(reversed.state, 'reversed');
      assert.equal(reversed.revision, 2);
      assert.equal(reversed.journalId, confirmed.journalId);
      assert.equal(reversed.reviewedBy, reviewer.id);
      assert.equal(reversed.reversal.actorId, admin.id);
      assert.equal(reversed.reversal.settlementId, correction.id);
      assert.equal((await (await reverse(admin, { ...reversalInput, requestKey: randomUUID() })).json()).code,
        'MANUAL_PAYOUT_REVERSAL_RECORDED');
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      const postings = await deps.db.journalEntry.findMany({
        where: { transactionId: { in: [confirmed.journalId, reversed.reversal.journalId] } },
      });
      const original = postings.filter(entry => entry.transactionId === confirmed.journalId);
      const compensating = postings.filter(entry => entry.transactionId === reversed.reversal.journalId);
      assert.equal(original.length, 3);
      assert.deepEqual(Object.fromEntries(compensating.map(entry => [entry.accountId, entry.amountMinor])),
        Object.fromEntries(original.map(entry => [entry.accountId, -entry.amountMinor])));
      assert.equal(await deps.db.manualSandboxPayoutReversal.count({ where: { settlementId: correction.id } }), 1);
      const reversalPosting = await deps.db.journalTransaction.findUniqueOrThrow({ where: { id: reversed.reversal.journalId } });
      const reversalStatement = await deps.db.bookingDocument.findFirstOrThrow({
        where: { bookingId: booking.id, kind: 'settlement', sourceId: reversalPosting.id },
      });
      assert.deepEqual(reversalStatement.snapshot, {
        ...(statement.snapshot as object), issuedAt: reversalPosting.postedAt!.toISOString(),
        manualSettlement: {
          state: 'reversed', settlementId: correction.id, revision: 2, journalId: reversalPosting.id,
          originalJournalId: posted.id,
        },
      });
      const correctionAuditPath = manualPath + '/' + correction.id + '/audit';
      const reversedAudit = await (await fetch(correctionAuditPath, admin)).json();
      assert.equal(reversedAudit.passed, true);
      assert.equal(reversedAudit.state, 'reversed');
      assert.equal(reversedAudit.checks.reversalPosted, true);
      assert.equal(reversedAudit.checks.reversalStatement, true);
      assert.equal(reversedAudit.settlementDocumentId, statement.id);
      assert.equal(reversedAudit.reversalDocumentId, reversalStatement.id);
      assert.equal(reversedAudit.reversalJournalId, reversalPosting.id);
      try {
        await deps.db.bookingDocument.update({
          where: { id: reversalStatement.id }, data: { snapshot: { ...(reversalStatement.snapshot as object), netMinor: 1 } },
        });
        const wrongStatement = await (await fetch(correctionAuditPath, admin)).json();
        assert.equal(wrongStatement.passed, false);
        assert.equal(wrongStatement.checks.reversalPosted, true);
        assert.equal(wrongStatement.checks.reversalStatement, false);
      } finally {
        await deps.db.bookingDocument.update({
          where: { id: reversalStatement.id }, data: { snapshot: reversalStatement.snapshot as object },
        });
      }
      assert.deepEqual(await deps.db.bookingDocument.findUnique({ where: { id: statement.id } }), statement);
      const historical = await deps.db.$transaction(async tx => {
        const where = { bookingId: booking.id, kind: 'settlement' as const, sourceId: { in: [posted.id, reversalPosting.id] } };
        await tx.bookingDocument.deleteMany({ where });
        for (const _ of [0, 1]) {
          await tx.$queryRaw`SELECT record_manual_sandbox_payout_documents(${correction.id}::uuid)::text`;
        }
        return tx.bookingDocument.findMany({ where });
      });
      assert.equal(historical.length, 2);
      for (const document of historical) {
        assert.deepEqual(document.snapshot, document.sourceId === posted.id ? statement.snapshot : reversalStatement.snapshot);
      }
      for (const _ of [0, 1, 2]) await processBookingDocuments(deps.db, store);
      const smokeConfig = payoutStatementSmokeConfig({
        STAGELINK_SMOKE_ORIGIN: 'https://staging.example.test',
        STAGELINK_SMOKE_BOOKING_ID: booking.id,
        STAGELINK_SMOKE_PAYOUT_ORDER_ID: payoutId,
        STAGELINK_SMOKE_PAYOUT_SETTLEMENT_DOCUMENT_ID: historical.find(row => row.sourceId === posted.id)!.id,
        STAGELINK_SMOKE_PAYOUT_REVERSAL_DOCUMENT_ID: historical.find(row => row.sourceId === reversalPosting.id)!.id,
      }, {
        admin: admin.headers.Authorization.slice('Bearer '.length),
        provider: provider.headers.Authorization.slice('Bearer '.length),
        customer: customer.headers.Authorization.slice('Bearer '.length),
      });
      const smokeReport = await runPayoutStatementSmoke(smokeConfig, (input, init) =>
        fetch(new URL(new URL(String(input)).pathname, base), init));
      assert.equal(smokeReport.passed, true, JSON.stringify(smokeReport));
      assert.deepEqual(smokeReport.checks.find(check => check.check === 'payout_ledger_matches_document'),
        { check: 'payout_ledger_matches_document', passed: true });
      const reversedAnalytics = await payoutAnalytics();
      assert.equal(reversedAnalytics.settled.paidOutMinor, '0');
      assert.equal(reversedAnalytics.settled.feeRevenueMinor, '0');
      const discardReversalConflict = new Error('Discard the synthetic manual reversal conflict');
      await assert.rejects(deps.db.$transaction(async tx => {
        const conflictingBooking = await tx.booking.update({ where: { id: bookingId }, data: { customerId: admin.id } });
        const record = await tx.manualSandboxPayout.update({
          where: { id: correction.id }, data: { recordedBy: customer.id }, include: manualEvidenceInclude,
        });
        const payout = await tx.payoutOrder.findUniqueOrThrow({ where: { id: payoutId } });
        const audit = await auditManualSandboxPayout(tx, payout, record, conflictingBooking);
        assert.equal(audit.checks.independentReview, true);
        assert.equal(audit.checks.settlementPosted, true);
        assert.equal(audit.checks.reversalPosted, false);
        const reported = (await readAnalytics(tx, analyticsPeriod({ from, to }), provider.id)).settled;
        assert.equal(reported.paidOutMinor, '95000');
        assert.equal(reported.feeRevenueMinor, '5000');
        throw discardReversalConflict;
      }), error => error === discardReversalConflict);
      const discardWrongDebit = new Error('Discard the synthetic payout settlement');
      await assert.rejects(deps.db.$transaction(async tx => {
        const period = analyticsPeriod({ from, to });
        const adminBaseline = (await readAnalytics(tx, period)).settled;
        const fund = { currency: 'LKR', purpose: 'service' as const };
        const wrongDebit = await openAccount(tx, { ...fund, scope: 'sandbox:fixture:' + randomUUID(), kind: 'clearing' });
        const payee = await openAccount(tx, { ...fund, scope: 'sandbox:manual-payouts', kind: 'clearing' });
        const fees = await openAccount(tx, { ...fund, scope: 'platform:sandbox:manual:fees', kind: 'available' });
        const id = randomUUID();
        const journalId = await postJournal(tx, { ...fund, source: 'payout.sandbox.manual.settle', reference: id }, [
          { accountId: wrongDebit.id, amountMinor: -100000n },
          { accountId: payee.id, amountMinor: 95000n },
          { accountId: fees.id, amountMinor: 5000n },
        ]);
        await tx.manualSandboxPayout.update({
          where: { id: confirmed.id }, data: { supersededReversalId: reversed.reversal.id },
        });
        await tx.manualSandboxPayout.create({ data: {
          id, payoutId: reserved.payout.id, revision: 3, testReference: 'SBX-' + randomUUID().toUpperCase(),
          amountMinor: 95000, destinationRevision: reserved.payout.destinationRevision, recordedBy: admin.id,
          recordReason: 'Synthetic settlement with the wrong account debit.', reviewedBy: reviewer.id,
          reviewReason: 'Synthetic independent review.', reviewedAt: new Date(), journalId,
        } });
        assert.deepEqual((await readAnalytics(tx, period, provider.id)).settled, reversedAnalytics.settled);
        assert.deepEqual((await readAnalytics(tx, period)).settled, adminBaseline);
        throw discardWrongDebit;
      }), error => error === discardWrongDebit);
      assert.deepEqual(await (await review(reviewer, confirmation)).json(), reversed);
      assert.deepEqual(await (await fetch(historyPath, admin)).json(), { items: [reversed, decision], nextBeforeRevision: null });
      assert.equal((await (await fetch(base + 'payouts/' + payoutId, provider)).json()).manualSandboxPayoutStatus, 'reversed');

      const replacementInput = {
        expectedRevision: 2, testReference: 'SBX-' + randomUUID().toUpperCase(),
        reason: 'Replace the reversed sandbox payout with new evidence.',
      };
      assert.equal((await (await correct(replacementInput)).json()).code, 'PAYOUT_NOT_ELIGIBLE');
      const pendingDestination = { ...dest, revision: 2, accountLast4: '2345', status: 'pending' };
      await deps.db.payoutDestinationVersion.create({ data: pendingDestination });
      await deps.db.payoutDestination.update({ where: { userId: provider.id }, data: pendingDestination });
      assert.equal((await (await repair()).json()).code, 'PAYOUT_NOT_ELIGIBLE');
      await deps.db.bookingPayoutHold.create({ data: {
        bookingId, revision: 2, held: false, reason: 'Fixture review hold cleared for replacement.', actorId: admin.id, createdAt: now,
      } });
      assert.equal((await repair(repairInput, provider)).status, 403);
      assert.equal((await (await repair()).json()).code, 'DESTINATION_NOT_APPROVED');
      await deps.db.payoutDestinationVersion.update({
        where: { userId_revision: { userId: provider.id, revision: 2 } },
        data: { status: 'approved', reviewerId: reviewer.id, reviewedAt: now, reviewReason: repairInput.reason },
      });
      await deps.db.payoutDestination.update({ where: { userId: provider.id }, data: { status: 'approved' } });
      assert.equal((await (await correct(replacementInput)).json()).code, 'DESTINATION_NOT_APPROVED');
      const repairs = await Promise.all([repair(), repair()]);
      assert.ok(repairs.every(result => result.status === 200));
      const [repaired, replayedRepair] = await Promise.all(repairs.map(result => result.json()));
      assert.deepEqual(replayedRepair, repaired);
      assert.equal(repaired.previousDestinationRevision, 1);
      assert.equal(repaired.destinationRevision, 2);
      assert.equal(repaired.payoutId, payoutId);
      assert.equal(await deps.db.payoutDestinationRepair.count({ where: { payoutId } }), 1);
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      const repairedStatement = await deps.db.bookingDocument.findFirstOrThrow({ where: { bookingId, kind: 'settlement', sourceId: repaired.id } });
      assert.equal((repairedStatement.snapshot as { destinationRevision: number }).destinationRevision, 2);
      assert.equal((await (await correct(replacementInput)).json()).code, 'PAYOUT_DESTINATION_CHANGED');
      assert.equal((await (await correct({ ...replacementInput, expectedDestinationRevision: 1 })).json()).code, 'PAYOUT_DESTINATION_CHANGED');
      const alignedReplacement = { ...replacementInput, expectedDestinationRevision: 2 };
      assert.equal((await (await correct({ ...alignedReplacement, testReference: manualInput.testReference })).json()).code,
        'MANUAL_PAYOUT_REFERENCE_REUSED');
      assert.equal((await deps.db.manualSandboxPayout.findUniqueOrThrow({ where: { id: correction.id } })).supersededReversalId, null);
      const replacements = await Promise.all([correct(alignedReplacement), correct(alignedReplacement)]);
      assert.ok(replacements.every(result => result.status === 200));
      const [replacement, repeatedReplacement] = await Promise.all(replacements.map(result => result.json()));
      assert.deepEqual(repeatedReplacement, replacement);
      assert.equal(replacement.revision, 3);
      assert.equal(replacement.destinationRevision, 2);
      assert.equal(replacement.state, 'awaiting_review');
      assert.equal(replacement.journalId, null);
      assert.ok(!('supersededReversalId' in replacement));
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      assert.equal((await (await correct({ ...alignedReplacement, expectedDestinationRevision: 1 })).json()).code,
        'MANUAL_PAYOUT_REVISION_CHANGED');
      assert.equal((await deps.db.manualSandboxPayout.findUniqueOrThrow({ where: { id: correction.id } })).supersededReversalId, reversed.reversal.id);
      assert.deepEqual(await (await reverse()).json(), reversed, 'an older reversal still replays after replacement');
      assert.equal((await (await reverse(admin, { ...reversalInput, requestKey: randomUUID() })).json()).code,
        'MANUAL_PAYOUT_REVISION_CHANGED');
      assert.deepEqual((await (await fetch(historyPath, admin)).json()).items, [replacement, reversed, decision]);
      assert.equal((await (await repair({
        ...repairInput, requestKey: randomUUID(), expectedDestinationRevision: 2, destinationRevision: 3,
      })).json()).code, 'MANUAL_SANDBOX_PAYOUT_STARTED');
      const replacementConfirmation = { ...confirmation, expectedRevision: 3 };
      assert.equal((await review(admin, replacementConfirmation)).status, 403);
      const replacementReviews = await Promise.all([review(reviewer, replacementConfirmation), review(reviewer, replacementConfirmation)]);
      assert.ok(replacementReviews.every(result => result.status === 200));
      const [newSettlement, repeatedSettlement] = await Promise.all(replacementReviews.map(result => result.json()));
      assert.deepEqual(repeatedSettlement, newSettlement);
      assert.equal(newSettlement.state, 'settled');
      assert.equal(await postedBalance(deps.db, reserved.account.id), 0n);
      assert.deepEqual((await (await fetch(historyPath, admin)).json()).items, [newSettlement, reversed, decision]);
      const replacementAnalytics = await payoutAnalytics();
      assert.equal(replacementAnalytics.settled.paidOutMinor, '95000');
      assert.equal(replacementAnalytics.settled.feeRevenueMinor, '5000');
      const newStatement = await deps.db.bookingDocument.findFirstOrThrow({ where: { bookingId, kind: 'settlement', sourceId: newSettlement.journalId } });
      assert.equal((newStatement.snapshot as { destinationRevision: number }).destinationRevision, 2);
      const priorStatement = await deps.db.bookingDocument.findFirstOrThrow({ where: { bookingId, kind: 'settlement', sourceId: reversalPosting.id } });
      assert.equal((priorStatement.snapshot as { destinationRevision: number }).destinationRevision, 1);
      assert.deepEqual((newStatement.snapshot as { manualSettlement: object }).manualSettlement, {
        state: 'settled', settlementId: replacement.id, revision: 3, journalId: newSettlement.journalId,
      });
      for (const _ of [0, 1, 2]) await processBookingDocuments(deps.db, store);
      for (const config of [smokeConfig, { ...smokeConfig, settlementId: newStatement.id, reversalId: undefined }]) {
        const report = await runPayoutStatementSmoke(config, (input, init) =>
          fetch(new URL(new URL(String(input)).pathname, base), init));
        assert.equal(report.passed, true, JSON.stringify(report));
      }
      await assert.rejects(deps.db.manualSandboxPayout.update({
        where: { id: replacement.id }, data: { supersededReversalId: reversed.reversal.id },
      }), { code: 'P2003' });
      await assert.rejects(deps.db.manualSandboxPayout.create({
        data: {
          payoutId, revision: 4, amountMinor: 95000, destinationRevision: 1,
          testReference: 'SBX-' + randomUUID().toUpperCase(), recordedBy: admin.id, recordReason: replacementInput.reason,
        },
      }), { code: 'P2002' });
      assert.equal((await (await submitStripe()).json()).code, 'MANUAL_SANDBOX_PAYOUT_STARTED');
      assert.equal(gatewayRequests, before);
      return;
    }
    const investigationPath = (attemptId: string) => path + '/attempts/' + attemptId + '/investigation';
    const bankPath = path + '/bank-payout?bankPayoutId=po_fixture';
    const settlementPath = path + '/bank-settlements';
    const settleBank = (bankPayoutId = 'po_fixture', actor = admin) => fetch(settlementPath, {
      method: 'POST', headers: actor.headers, body: JSON.stringify({ bankPayoutId }),
    });
    const submit = (actor = admin, body: object = {}) => fetch(path, { method: 'POST', headers: actor.headers, body: JSON.stringify(body) });
    if (wrongFunding) {
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      const rejected = await submit();
      assert.equal(rejected.status, 409);
      assert.equal((await rejected.json()).code, 'STRIPE_TRANSFER_NOT_ELIGIBLE');
      assert.equal(submissions, 0);
      assert.equal(await deps.db.stripePayoutTransfer.count({ where: { payoutId } }), 0);
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      return;
    }
    const webhookEvent = (type: string, reversal: number, details: object = {}) => ({
      id: 'evt_' + randomUUID().replaceAll('-', ''), object: 'event', type, livemode: false, created: Math.floor(Date.now() / 1000),
      data: { object: { ...(transfer ?? {}), amount_reversed: reversal, reversed: reversal === 95000 } }, ...details,
    });
    const notify = (event: object, signed = true) => {
      const raw = JSON.stringify(event);
      const time = Math.floor(Date.now() / 1000);
      const signature = createHmac('sha256', config.STRIPE_TEST_WEBHOOK_SECRET!).update(time + '.' + raw).digest('hex');
      return fetch(base + 'payments/webhooks/stripe', {
        method: 'POST', body: raw, headers: {
          'Content-Type': 'application/json', 'Stripe-Signature': 't=' + time + ',v1=' + (signed ? signature : '0'.repeat(64)),
        },
      });
    };
    const retryReason = 'Reviewed the Stripe test transfer and its full reserve.';
    const authorize = (transferId: string, actor = admin, reason = retryReason) => fetch(path + '/retry-authorizations', {
      method: 'POST', headers: actor.headers, body: JSON.stringify({ transferId, reason }),
    });
    const repairPath = base + 'admin/bookings/' + booking.id + '/payout-destination-repairs';
    const repairInput = {
      requestKey: randomUUID(), expectedDestinationRevision: 1, destinationRevision: 2, reason: 'Reviewed the updated payout destination.',
    };
    const repair = (body = repairInput, actor = admin) => fetch(repairPath, {
      method: 'POST', headers: actor.headers, body: JSON.stringify(body),
    });
    let activeLinkId = link.id;
    let holdRevision = 1;
    if (!initialReversedMinor && !rejectFirst && !useWebhooks && !expireReplay) {
      assert.equal((await (await recordManual()).json()).code, 'MANUAL_SANDBOX_PAYOUT_DISABLED');
      const pending = { ...dest, revision: 2, status: 'pending' };
      await deps.db.payoutDestinationVersion.create({ data: pending });
      await deps.db.payoutDestination.update({ where: { userId: provider.id }, data: pending });
      assert.equal((await repair(repairInput, provider)).status, 403);
      assert.equal((await (await repair()).json()).code, 'DESTINATION_NOT_APPROVED');
      await deps.db.payoutDestinationVersion.update({
        where: { userId_revision: { userId: provider.id, revision: 2 } },
        data: { status: 'approved', reviewerId: admin.id, reviewedAt: now, reviewReason: repairInput.reason },
      });
      await deps.db.payoutDestination.update({ where: { userId: provider.id }, data: { status: 'approved' } });
      await deps.db.bookingPayoutHold.create({ data: {
        bookingId, revision: 1, held: true, reason: 'Review destination first.', actorId: admin.id, createdAt: now,
      } });
      assert.equal((await (await repair()).json()).code, 'PAYOUT_NOT_ELIGIBLE');
      await deps.db.bookingPayoutHold.create({ data: {
        bookingId, revision: 2, held: false, reason: 'Destination review completed.', actorId: admin.id, createdAt: now,
      } });
      holdRevision = 3;
      const [repaired, replay] = await Promise.all([repair(), repair()]);
      assert.equal(repaired.status, 200);
      assert.equal(replay.status, 200);
      const decision = await repaired.json();
      assert.deepEqual(await replay.json(), decision);
      assert.equal(decision.previousDestinationRevision, 1);
      assert.equal(decision.destinationRevision, 2);
      assert.equal(decision.actorId, admin.id);
      assert.equal((await (await repair({ ...repairInput, reason: 'A different reason for the repair.' })).json()).code, 'REQUEST_KEY_REUSED');
      assert.equal((await (await repair({ ...repairInput, requestKey: randomUUID() })).json()).code, 'PAYOUT_DESTINATION_CHANGED');
      assert.equal(await deps.db.payoutDestinationRepair.count({ where: { payoutId } }), 1);
      const updated = await deps.db.payoutOrder.findUniqueOrThrow({ where: { id: payoutId } });
      assert.deepEqual(updated, { ...reserved.payout, destinationRevision: 2 });
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      const statements = await deps.db.bookingDocument.findMany({ where: { bookingId, kind: 'settlement' } });
      assert.equal(statements.length, 2);
      for (const [sourceId, destinationRevision] of [[payoutId, 1], [decision.id, 2]]) {
        const snapshot = statements.find(row => row.sourceId === sourceId)?.snapshot;
        assert.equal((snapshot as { destinationRevision: number } | undefined)?.destinationRevision, destinationRevision);
      }
      assert.equal((await submit()).status, 409);
      assert.equal(submissions, 0);
      const replacement = await fetch(base + 'admin/providers/' + provider.id + '/stripe-destination', {
        method: 'POST', headers: admin.headers, body: JSON.stringify({
          requestKey: randomUUID(), expectedLinkId: link.id, destinationRevision: 2, accountId: stripeId, reason: repairInput.reason,
        }),
      });
      assert.equal(replacement.status, 200);
      activeLinkId = (await replacement.json()).id;
    }
    assert.equal((await submit(provider)).status, 403);
    assert.equal((await submit(admin, { reconcileOnly: true })).status, 409);
    cardBalanceMinor = 90000;
    assert.equal((await submit()).status, 409);
    cardBalanceMinor = 100000;
    if (expireReplay) {
      bankAccountStatus = 'errored';
      assert.equal((await submit()).status, 409);
      assert.equal(await deps.db.stripePayoutTransfer.count({ where: { payoutId } }), 0);
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      bankAccountStatus = 'new';
    }
    disputed = true;
    assert.equal((await submit()).status, 409);
    assert.equal(submissions, 0);
    disputed = false;

    const first = submit();
    await Promise.race([sending, first.then(async value => assert.fail(await value.clone().text()))]);
    try {
      const pending = await (await submit()).json();
      assert.equal(pending.state, 'processing');
      if (expireReplay) {
        const requestsBefore = gatewayRequests;
        await serverClock(120_000, async () => {
          assert.deepEqual((await (await fetch(path, admin)).json()).transfer, pending);
          assert.deepEqual((await (await fetch(path + '/attempts', admin)).json()).attempts, [pending]);
          assert.deepEqual(await (await submit()).json(), pending);
          assert.equal(gatewayRequests, requestsBefore);
        });
      }
      if (useWebhooks) {
        assert.equal((await (await recordManual()).json()).code, 'PAYOUT_TRANSFER_STARTED');
        const snapshot = await (await fetch(investigationPath(pending.id), admin)).json();
        assert.equal(snapshot.transfer.state, 'processing');
        assert.ok(Date.parse(snapshot.leaseExpiresAt) > Date.parse(snapshot.checkedAt));
        assert.equal(snapshot.payoutBlocked, false);
      }
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      const expectedDestinationRevision = initialReversedMinor || rejectFirst || useWebhooks || expireReplay ? 1 : 2;
      const claimedRepair = { ...repairInput, requestKey: randomUUID(), expectedDestinationRevision, destinationRevision: expectedDestinationRevision + 1 };
      assert.equal((await (await repair(claimedRepair)).json()).code, 'PAYOUT_TRANSFER_STARTED');
      if (!expireReplay) {
        await deps.db.bookingPayoutHold.create({ data: {
          bookingId: booking.id, revision: holdRevision, held: true, reason: 'Manual review hold fixture', actorId: admin.id, createdAt: now,
        } });
      }
      if (useWebhooks) {
        const partial = webhookEvent('transfer.reversed', 1000);
        assert.equal((await notify(partial, false)).status, 401);
        assert.equal((await notify({ ...partial, livemode: true })).status, 400);
        assert.equal((await notify({ ...partial, account: stripeId })).status, 200);
        assert.equal((await notify({
          ...partial, data: { object: { ...partial.data.object, amount: 95001 } },
        })).status, 409);
        assert.equal((await notify(partial)).status, 503, 'Stripe retrieval is behind the signed reversal snapshot');
        reversedMinor = 1000;
        platformAccountId = 'acct_wrongPlatform';
        assert.equal((await notify(partial)).status, 409);
        platformAccountId = 'acct_platform';
        assert.equal(await deps.db.stripePayoutTransferEvent.count({ where: { transfer: { payoutId } } }), 0);
        assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);

        const deliveries = await Promise.all([notify(partial), notify(partial)]);
        assert.ok(deliveries.every(response => response.status === 200));
        assert.equal(await deps.db.stripePayoutTransferEvent.count({ where: { transfer: { payoutId } } }), 1);
        assert.equal(await postedBalance(deps.db, reserved.account.id), 6000n);
        assert.equal((await (await fetch(path, admin)).json()).transfer.state, 'review_required');

        reversedMinor = 0;
        assert.equal((await notify(webhookEvent('transfer.created', 0, { created: partial.created - 1 }))).status, 200);
        assert.equal(await postedBalance(deps.db, reserved.account.id), 6000n);
        reversedMinor = 95000;
        const full = webhookEvent('transfer.reversed', 95000);
        assert.equal((await notify(full)).status, 200);
        assert.equal((await notify(full)).status, 200);
      }
    } finally { release(); }
    const firstOutcome = await (await first).json();
    if (expireReplay) {
      assert.equal(firstOutcome.state, 'uncertain');
      const moment = await databaseNow(deps.db);
      await deps.db.stripePayoutTransfer.update({
        where: { id: firstOutcome.id }, data: { createdAt: new Date(moment.getTime() - 23 * 3600_000 - 30_000) },
      });
      transferVisible = false;
      await serverClock(-120_000, async () => {
        const retry = await submit();
        assert.equal(retry.status, 200);
        const result = await retry.json();
        assert.equal(result.id, firstOutcome.id);
        assert.equal(result.state, 'uncertain');
        assert.equal(submissions, 1);
        assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      });
      transferVisible = true;
      bankAccountStatus = 'errored';
      const reconciled = await (await submit(admin, { reconcileOnly: true })).json();
      assert.equal(reconciled.id, firstOutcome.id);
      assert.equal(reconciled.state, 'transferred');
      assert.equal(submissions, 1);
      assert.equal(await postedBalance(deps.db, reserved.account.id), 5000n);
      return;
    }
    if (useWebhooks) {
      assert.equal(firstOutcome.state, 'review_required');
      assert.equal(firstOutcome.reversedMinor, 95000);
      assert.equal(submissions, 1);
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      const receipts = await deps.db.stripePayoutTransferEvent.findMany({ where: { transferId: firstOutcome.id } });
      assert.deepEqual(receipts.map(row => row.observedReversedMinor).sort((a, b) => a - b), [0, 1000, 95000]);
      const requestsBefore = gatewayRequests;
      const snapshot = await (await fetch(investigationPath(firstOutcome.id), admin)).json();
      assert.deepEqual(snapshot.transfer, firstOutcome);
      assert.ok(snapshot.transferJournalId);
      assert.equal(snapshot.postedReserveMinor, '100000');
      assert.equal(snapshot.hasOlderEvents, false);
      assert.deepEqual(snapshot.events.map((event: { id: string }) => event.id).sort(), receipts.map(row => row.id).sort());
      assert.equal(gatewayRequests, requestsBefore);
      const postings = await deps.db.journalEntry.findMany({
        where: { accountId: reserved.account.id, transaction: { source: { in: ['stripe.test.payout.transfer', 'stripe.test.payout.transfer_reversal'] } } },
        orderBy: { amountMinor: 'asc' },
      });
      assert.deepEqual(postings.map(posting => posting.amountMinor), [-95000n, 1000n, 94000n]);
      return;
    }
    if (rejectFirst) {
      assert.equal(firstOutcome.state, 'rejected');
      assert.deepEqual(firstOutcome.rejection, { code: 'balance_insufficient', requestId: 'req_transferFixture' });
      assert.equal(firstOutcome.providerTransferId, null);
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
      assert.equal(await deps.db.journalEntry.count({
        where: { accountId: reserved.account.id, transaction: { source: 'stripe.test.payout.transfer' } },
      }), 0);
      assert.deepEqual(await (await submit(admin, { reconcileOnly: true })).json(), firstOutcome);
      const retryCommand = { retryOfTransferId: firstOutcome.id };
      assert.equal((await (await submit(admin, retryCommand)).json()).code, 'STRIPE_RETRY_NOT_AUTHORIZED');
      const approved = await authorize(firstOutcome.id);
      assert.equal(approved.status, 200);
      const decision = await approved.json();
      assert.equal(decision.transferId, firstOutcome.id);
      assert.equal((await submit(admin, retryCommand)).status, 409);
      await deps.db.bookingPayoutHold.create({ data: {
        bookingId, revision: holdRevision + 1, held: false, reason: 'Confirmed Stripe rejection reviewed.', actorId: admin.id, createdAt: now,
      } });
      const retried = await submit(admin, retryCommand);
      assert.equal(retried.status, 200);
      const latest = await retried.json();
      assert.equal(latest.state, 'transferred');
      assert.equal(latest.attempt, 2);
      assert.equal(latest.rejection, null);
      assert.equal((await (await submit(admin, retryCommand)).json()).id, latest.id);
      const history = await (await fetch(path + '/attempts', admin)).json();
      assert.deepEqual(history.attempts, [latest, { ...firstOutcome, retryAuthorization: decision }]);
      const oldAttempt = await (await fetch(investigationPath(firstOutcome.id), admin)).json();
      assert.equal(oldAttempt.latestAttempt, false);
      assert.equal(oldAttempt.transfer.id, firstOutcome.id);
      assert.equal(submissions, 2);
      assert.equal(idempotencyKeys.size, 2);
      assert.equal(await postedBalance(deps.db, reserved.account.id), 5000n);
      return;
    }
    if (!initialReversedMinor) {
      assert.equal(firstOutcome.state, 'uncertain');
      const investigation = investigationPath(firstOutcome.id);
      const requestsBefore = gatewayRequests;
      assert.equal((await fetch(investigation, provider)).status, 403);
      assert.equal((await fetch(investigationPath(randomUUID()), admin)).status, 404);
      const response = await fetch(investigation, admin);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const snapshot = await response.json();
      assert.deepEqual(snapshot, {
        transfer: firstOutcome, latestAttempt: true, leaseExpiresAt: null, transferJournalId: null,
        originalGrossReserveMinor: 100000, postedReserveMinor: '100000',
        payoutBlocked: true, reconciliationConfigured: true, events: [], hasOlderEvents: false,
        checkedAt: snapshot.checkedAt,
      });
      assert.ok(Number.isFinite(Date.parse(snapshot.checkedAt)));
      assert.equal(gatewayRequests, requestsBefore);
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
    }
    const uncertain = firstOutcome;
    assert.equal(uncertain.state, 'uncertain');
    assert.equal((await (await authorize(uncertain.id)).json()).code, 'STRIPE_RETRY_NOT_ELIGIBLE');
    assert.equal((await fetch(bankPath, admin)).status, 409);

    reversedMinor = initialReversedMinor;
    const reconciliation = await submit(admin, { reconcileOnly: true });
    assert.equal(reconciliation.status, 200);
    const saved = await reconciliation.json();
    const expectedState = initialReversedMinor ? 'review_required' : 'transferred';
    assert.equal(saved.state, expectedState);
    assert.equal(saved.destinationLinkId, activeLinkId);
    assert.equal(saved.amountMinor, 95000);
    assert.equal(saved.reversedMinor, initialReversedMinor);
    assert.equal(submissions, 1);
    assert.equal(await postedBalance(deps.db, reserved.account.id), 5000n + BigInt(initialReversedMinor));
    const view = await fetch(base + 'payouts/' + payoutId, provider);
    assert.equal((await view.json()).stripeTransferStatus, expectedState);
    const earnings = await fetch(base + 'me/earnings', provider);
    const summary = (await earnings.json()).items[0].payout;
    assert.equal(summary.id, payoutId);
    assert.equal(summary.stripeTransferStatus, expectedState);
    assert.equal(Object.hasOwn(summary, 'stripeTransfer'), false);
    assert.deepEqual(await (await fetch(path, admin)).json(), { transfer: saved });
    assert.deepEqual(await (await submit()).json(), saved);
    const stored = await deps.db.stripePayoutTransfer.findUniqueOrThrow({ where: { id: saved.id }, include: { journal: true } });
    assert.equal(stored.journal?.source, 'stripe.test.payout.transfer');
    if (!initialReversedMinor) {
      const dayMs = 86_400_000;
      const from = new Date(now.getTime() - dayMs).toISOString().slice(0, 10);
      const to = new Date(now.getTime() + 2 * dayMs).toISOString().slice(0, 10);
      const dashboard = async (actor = provider, environment = 'sandbox') => {
        const audience = actor.id === admin.id ? 'admin' : 'me';
        const response = await fetch(base + audience + '/analytics?' + new URLSearchParams({ from, to, environment }), actor);
        assert.equal(response.status, 200, await response.clone().text());
        return response.json();
      };
      const beforeBank = await dashboard();
      assert.equal(beforeBank.settled.paidOutMinor, '0');
      assert.equal(beforeBank.settled.feeRevenueMinor, '0');
      const adminBefore = (await dashboard(admin)).settled;

      assert.equal((await fetch(bankPath, provider)).status, 403);
      assert.equal((await fetch(path + '/bank-payout?bankPayoutId=tr_fixture', admin)).status, 400);
      const included = await fetch(bankPath, admin);
      assert.equal(included.status, 200);
      assert.equal(included.headers.get('cache-control'), 'no-store');
      const reference = { transferId: saved.id, bankPayoutId: 'po_fixture', stripeAccountId: stripeId };
      assert.deepEqual(await included.json(), {
        ...reference, status: 'included', balanceTransactionId: 'txn_fixture', stripePayoutStatus: 'paid',
      });
      bankPayoutStatus = 'failed';
      assert.deepEqual(await (await fetch(bankPath, admin)).json(), {
        ...reference, status: 'review_required', balanceTransactionId: null, stripePayoutStatus: 'failed',
      });
      assert.deepEqual(await deps.db.stripePayoutTransfer.findUniqueOrThrow({ where: { id: saved.id }, include: { journal: true } }), stored);
      assert.equal(await postedBalance(deps.db, reserved.account.id), 5000n);

      bankPayoutStatus = 'paid';
      assert.equal((await settleBank('po_fixture', provider)).status, 403);
      assert.equal((await settleBank()).status, 409);
      await deps.db.bookingPayoutHold.create({ data: {
        bookingId, revision: ++holdRevision, held: false, reason: 'Bank payout ready for review.', actorId: admin.id, createdAt: now,
      } });
      const staleOperator = await fixture('admin');
      try {
        beforeBankBalanceRead = async () => {
          beforeBankBalanceRead = undefined;
          await deps.db.stripePayoutTransfer.update({ where: { id: saved.id }, data: { destinationLinkId: link.id } });
        };
        const staleDestination = await settleBank('po_fixture', staleOperator);
        assert.equal(staleDestination.status, 409);
        assert.equal((await staleDestination.json()).code, 'STRIPE_BANK_PAYOUT_NOT_ELIGIBLE');
        assert.equal((await fetch(bankPath, staleOperator)).status, 409);
        assert.equal(await deps.db.stripeBankPayoutSettlement.count({ where: { transferId: saved.id } }), 0);
        assert.equal(await postedBalance(deps.db, reserved.account.id), 5000n);
      } finally {
        beforeBankBalanceRead = undefined;
        await deps.db.stripePayoutTransfer.update({ where: { id: saved.id }, data: { destinationLinkId: activeLinkId } });
      }
      const settledResponses = await Promise.all([settleBank(), settleBank()]);
      assert.ok(settledResponses.every(result => result.status === 200));
      const [firstSettlement, duplicateSettlement] = await Promise.all(settledResponses.map(result => result.json()));
      assert.deepEqual(firstSettlement, duplicateSettlement);
      assert.equal(firstSettlement.settlement.state, 'settled');
      assert.equal(firstSettlement.settlement.balanceTransactionId, 'txn_fixture');
      assert.equal(await postedBalance(deps.db, reserved.account.id), 0n);
      const settlement = firstSettlement.settlement;
      const statement = await deps.db.bookingDocument.findFirstOrThrow({
        where: { bookingId, kind: 'settlement', sourceId: settlement.journalId },
      });
      const posted = await deps.db.journalTransaction.findUniqueOrThrow({ where: { id: settlement.journalId } });
      assert.deepEqual(statement.snapshot, {
        version: 2, kind: 'settlement', issuedAt: posted.postedAt!.toISOString(),
        grossMinor: 100000, platformFeeMinor: 5000, netMinor: 95000, destinationRevision: 2,
        bankSettlement: { state: 'settled', settlementId: settlement.id, journalId: settlement.journalId },
      });
      const auditPath = settlementPath + '/' + settlement.id + '/audit';
      const expectedChecks = { originalReservation: true, transferPosted: true, settlementPosted: true, settlementStatement: true,
        reversalPosted: null, reversalStatement: null };
      assert.equal((await fetch(auditPath, provider)).status, 403);
      assert.equal((await fetch(settlementPath + '/' + randomUUID() + '/audit', admin)).status, 404);
      const beforeAudit = gatewayRequests;
      const auditResponse = await fetch(auditPath, admin);
      assert.equal(auditResponse.status, 200);
      assert.equal(auditResponse.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await auditResponse.json(), {
        settlementId: settlement.id, payoutId, transferId: saved.id, stripeAccountId: stripeId,
        bankPayoutId: 'po_fixture', balanceTransactionId: 'txn_fixture', journalId: settlement.journalId,
        settlementDocumentId: statement.id, reversalDocumentId: null,
        environment: 'sandbox', currency: 'LKR', state: 'settled', passed: true, checks: expectedChecks,
      });
      assert.equal(gatewayRequests, beforeAudit, 'the journal audit does not call the provider');

      await withUnrelatedPayoutReserve(deps.db, payoutId, async tx => {
        const payout = await tx.payoutOrder.findUniqueOrThrow({ where: { id: payoutId } });
        const { audit } = await auditStripeBankSettlement(tx, payout, settlement.id);
        assert.equal(audit.checks.originalReservation, false);
        const period = analyticsPeriod({ from, to });
        const providerReport = (await readAnalytics(tx, period, provider.id)).settled;
        assert.equal(providerReport.paidOutMinor, '0');
        assert.equal(providerReport.feeRevenueMinor, '0');
        assert.deepEqual((await readAnalytics(tx, period)).settled, adminBefore);
      });

      const discardTransferFixture = new Error('Discard the synthetic transfer journal');
      await assert.rejects(deps.db.$transaction(async tx => {
        const fund = { currency: 'LKR', purpose: 'service' as const };
        const unrelated = await openAccount(tx, { ...fund, scope: 'test:unrelated-transfer:' + payoutId, kind: 'clearing' });
        const clearing = await openAccount(tx, { ...fund, scope: 'gateway:stripe:test', kind: 'clearing' });
        const providerTransferId = 'tr_fixture_' + randomUUID().replaceAll('-', '');
        const journalId = await postJournal(tx, { ...fund, source: 'stripe.test.payout.transfer', reference: providerTransferId }, [
          { accountId: unrelated.id, amountMinor: -95000n }, { accountId: clearing.id, amountMinor: 95000n },
        ]);
        // Keep the exact bank posting, but link its transfer to a journal debiting an unrelated account.
        await tx.stripePayoutTransfer.update({ where: { id: saved.id }, data: { journalId, providerTransferId } });
        const payout = await tx.payoutOrder.findUniqueOrThrow({ where: { id: payoutId } });
        const { audit } = await auditStripeBankSettlement(tx, payout, settlement.id);
        assert.equal(audit.checks.transferPosted, false);
        const period = analyticsPeriod({ from, to });
        const providerReport = (await readAnalytics(tx, period, provider.id)).settled;
        assert.equal(providerReport.paidOutMinor, '0');
        assert.equal(providerReport.feeRevenueMinor, '0');
        assert.deepEqual((await readAnalytics(tx, period)).settled, adminBefore);
        throw discardTransferFixture;
      }), error => error === discardTransferFixture);
      const discardSettlementMismatch = new Error('Discard the synthetic bank settlement mismatch');
      for (const data of [{ destinationLinkId: link.id }, { status: 'review_required' as const }]) {
        await assert.rejects(deps.db.$transaction(async tx => {
          await tx.stripePayoutTransfer.update({ where: { id: saved.id }, data });
          const payout = await tx.payoutOrder.findUniqueOrThrow({ where: { id: payoutId } });
          const { audit } = await auditStripeBankSettlement(tx, payout, settlement.id);
          assert.equal(audit.checks.settlementPosted, false);
          const period = analyticsPeriod({ from, to });
          const providerReport = (await readAnalytics(tx, period, provider.id)).settled;
          assert.equal(providerReport.paidOutMinor, '0');
          assert.equal(providerReport.feeRevenueMinor, '0');
          assert.deepEqual((await readAnalytics(tx, period)).settled, adminBefore);
          throw discardSettlementMismatch;
        }), error => error === discardSettlementMismatch);
      }
      const ledger = await deps.db.journalEntry.findMany({
        where: { transactionId: firstSettlement.settlement.journalId }, include: { account: true, transaction: true },
      });
      assert.deepEqual(Object.fromEntries(ledger.map(entry => [entry.account.scope, entry.amountMinor])), {
        'gateway:stripe:test': -95000n, 'gateway:stripe:test:bank': 95000n, 'platform:stripe:test:fees': 5000n,
        ['sandbox:payout:' + payoutId]: -5000n,
      });
      const settledReport = await dashboard();
      assert.equal(settledReport.settled.paidOutMinor, '95000');
      assert.equal(settledReport.settled.feeRevenueMinor, '5000');
      const postedOn = ledger[0]?.transaction.postedAt?.toISOString().slice(0, 10);
      assert.ok(postedOn);
      const settledDay = settledReport.days.find((day: { date: string }) => day.date === postedOn);
      assert.equal(settledDay.settled.paidOutMinor, '95000');
      assert.equal(settledDay.settled.feeRevenueMinor, '5000');
      const adminSettled = (await dashboard(admin)).settled;
      assert.equal(BigInt(adminSettled.paidOutMinor) - BigInt(adminBefore.paidOutMinor), 95000n);
      assert.equal(BigInt(adminSettled.feeRevenueMinor) - BigInt(adminBefore.feeRevenueMinor), 5000n);
      const otherProvider = await fixture('artist');
      const other = (await dashboard(otherProvider)).settled;
      assert.equal(other.paidOutMinor, '0');
      assert.equal(other.feeRevenueMinor, '0');
      const live = (await dashboard(provider, 'live')).settled;
      assert.equal(live.paidOutMinor, null);
      assert.equal(live.feeRevenueMinor, null);
      assert.equal((await settleBank('po_replacement')).status, 409);
      bankPayoutStatus = 'failed';
      const failed = await (await settleBank()).json();
      assert.equal(failed.settlement.state, 'review_required');
      assert.equal(failed.settlement.reviewReason, 'bank_payout_failed');
      assert.equal(failed.settlement.reviewActorId, admin.id);
      assert.ok(failed.settlement.reversalJournalId);
      assert.deepEqual(await (await settleBank()).json(), failed);
      const reversal = await deps.db.bookingDocument.findFirstOrThrow({
        where: { bookingId, kind: 'settlement', sourceId: failed.settlement.reversalJournalId },
      });
      const reversalPosting = await deps.db.journalTransaction.findUniqueOrThrow({
        where: { id: failed.settlement.reversalJournalId },
      });
      assert.deepEqual(reversal.snapshot, {
        ...(statement.snapshot as object), issuedAt: reversalPosting.postedAt!.toISOString(),
        bankSettlement: {
          state: 'reversed', reason: 'bank_payout_failed', settlementId: settlement.id,
          journalId: reversal.sourceId, originalJournalId: statement.sourceId,
        },
      });
      assert.deepEqual(await deps.db.bookingDocument.findUnique({ where: { id: statement.id } }), statement);
      const ledgerOnlyAudit = await (await fetch(auditPath, admin)).json();
      assert.equal(ledgerOnlyAudit.passed, true);
      assert.equal(ledgerOnlyAudit.providerReversalStatus, undefined);
      const providerAuditPath = auditPath + '?verifyProvider=true';
      const reversedAudit = await (await fetch(providerAuditPath, admin)).json();
      assert.equal(reversedAudit.state, 'review_required');
      assert.equal(reversedAudit.passed, true);
      assert.equal(reversedAudit.settlementDocumentId, statement.id);
      assert.equal(reversedAudit.reversalDocumentId, reversal.id);
      assert.deepEqual(reversedAudit.checks, { ...expectedChecks, reversalPosted: true, reversalStatement: true });
      assert.equal(reversedAudit.providerReversalStatus, 'confirmed');
      bankPayoutStatus = 'paid';
      assert.equal((await (await fetch(providerAuditPath, admin)).json()).providerReversalStatus, 'unconfirmed');
      bankPayoutStatus = 'failed';

      const rollbackFixture = new Error('Discard the synthetic incorrect journal');
      await assert.rejects(deps.db.$transaction(async tx => {
        const period = analyticsPeriod({ from, to });
        const adminBaseline = (await readAnalytics(tx, period)).settled;
        const providerBaseline = (await readAnalytics(tx, period, provider.id)).settled;
        const fund = { currency: 'LKR', purpose: 'service' as const };
        const clearing = await openAccount(tx, { ...fund, scope: 'gateway:stripe:test', kind: 'clearing' });
        const bank = await openAccount(tx, { ...fund, scope: 'gateway:stripe:test:bank', kind: 'clearing' });
        const id = randomUUID();
        const journalId = await postJournal(tx, { ...fund, source: 'stripe.test.bank_payout.settled', reference: id }, [
          { accountId: clearing.id, amountMinor: -95000n }, { accountId: bank.id, amountMinor: 95000n },
        ]);
        await tx.stripeBankPayoutSettlement.create({
          data: { id, transferId: saved.id, bankPayoutId: 'po_missingFee', balanceTransactionId: 'txn_missingFee', journalId, actorId: admin.id },
        });
        const payout = await tx.payoutOrder.findUniqueOrThrow({ where: { id: payoutId } });
        const { audit: invalid } = await auditStripeBankSettlement(tx, payout, id);
        assert.equal(invalid.passed, false);
        assert.equal(invalid.checks.settlementStatement, true);
        assert.equal(invalid.checks.settlementPosted, false);
        assert.deepEqual((await readAnalytics(tx, period, provider.id)).settled, providerBaseline);
        assert.deepEqual((await readAnalytics(tx, period)).settled, adminBaseline);
        throw rollbackFixture;
      }), error => error === rollbackFixture);

      // Replace synthetic statements with the migration backfill to verify its historical output and replay.
      const historical = await deps.db.$transaction(async tx => {
        const where = { bookingId, kind: 'settlement' as const, sourceId: { in: [statement.sourceId, reversal.sourceId] } };
        await tx.bookingDocument.deleteMany({ where });
        for (const _ of [0, 1]) {
          await tx.$queryRaw`
            SELECT record_stripe_bank_payout_documents(s)::text
            FROM stripe_bank_payout_settlements s WHERE id = ${settlement.id}::uuid
          `;
        }
        return tx.bookingDocument.findMany({ where });
      });
      assert.equal(historical.length, 2);
      for (const entry of historical) {
        assert.deepEqual(entry.snapshot, entry.sourceId === statement.sourceId ? statement.snapshot : reversal.snapshot);
      }
      const statementsPath = base + 'bookings/' + bookingId + '/documents';
      const memberList = await (await fetch(statementsPath, provider)).json();
      const customerList = await (await fetch(statementsPath, customer)).json();
      for (const entry of historical) {
        assert.ok(memberList.items.some((item: { id: string }) => item.id === entry.id));
        assert.ok(customerList.items.every((item: { id: string }) => item.id !== entry.id));
      }
      for (const _ of [0, 1, 2]) await processBookingDocuments(deps.db, store);
      for (const entry of historical) {
        const pdfPath = base + 'documents/' + entry.id + '/download';
        assert.equal((await fetch(pdfPath, customer)).status, 404);
        const pdf = await fetch(pdfPath, provider);
        assert.equal(pdf.status, 200);
        assert.equal(pdf.headers.get('content-type'), 'application/pdf');
        assert.equal(pdf.headers.get('cache-control'), 'private, no-store');
        assert.match(Buffer.from(await pdf.arrayBuffer()).toString('latin1'), /^%PDF-/);
      }
      assert.equal(await postedBalance(deps.db, reserved.account.id), 5000n);
      const compensating = await deps.db.journalEntry.findMany({ where: { transactionId: failed.settlement.reversalJournalId } });
      assert.deepEqual(Object.fromEntries(compensating.map(entry => [entry.accountId, entry.amountMinor])),
        Object.fromEntries(ledger.map(entry => [entry.accountId, -entry.amountMinor])));
      const afterFailure = (await dashboard()).settled;
      assert.equal(afterFailure.paidOutMinor, '0');
      assert.equal(afterFailure.feeRevenueMinor, '0');
      bankPayoutStatus = 'paid';
      assert.deepEqual((await (await settleBank()).json()).settlement, failed.settlement);
      const replacement = await (await settleBank('po_replacement')).json();
      assert.equal(replacement.settlement.state, 'settled');
      assert.equal(await postedBalance(deps.db, reserved.account.id), 0n);
      await deps.db.bookingPayoutHold.create({ data: {
        bookingId, revision: ++holdRevision, held: true, reason: 'Review transfer reversal.', actorId: admin.id, createdAt: now,
      } });
    }

    reversedMinor = 1000;
    const partial = await (await submit(admin, { reconcileOnly: true })).json();
    assert.equal(partial.state, 'review_required');
    assert.equal(partial.reversedMinor, 1000);
    assert.equal(await postedBalance(deps.db, reserved.account.id), 6000n);
    if (!initialReversedMinor) {
      const { settlements } = await (await fetch(settlementPath, admin)).json();
      assert.equal(settlements.length, 2);
      const reversedBank = settlements.find((row: { bankPayoutId: string }) => row.bankPayoutId === 'po_replacement');
      assert.equal(reversedBank.reviewReason, 'transfer_reversed');
      assert.ok(reversedBank.reversalJournalId);
      const reversal = await deps.db.bookingDocument.findFirstOrThrow({
        where: { bookingId, kind: 'settlement', sourceId: reversedBank.reversalJournalId },
      });
      assert.deepEqual((reversal.snapshot as { bankSettlement: object }).bankSettlement, {
        state: 'reversed', reason: 'transfer_reversed', settlementId: reversedBank.id,
        journalId: reversedBank.reversalJournalId, originalJournalId: reversedBank.journalId,
      });
      const reversedAuditPath = settlementPath + '/' + reversedBank.id + '/audit?verifyProvider=true';
      assert.equal((await (await fetch(reversedAuditPath, admin)).json()).providerReversalStatus, 'confirmed');
      reversedMinor = 500;
      assert.equal((await (await fetch(reversedAuditPath, admin)).json()).providerReversalStatus, 'unconfirmed');
      reversedMinor = 1000;
    }
    assert.equal((await (await authorize(partial.id)).json()).code, 'STRIPE_RETRY_NOT_ELIGIBLE');

    assert.equal((await (await submit(admin, { reconcileOnly: true })).json()).reversedMinor, 1000);
    reversedMinor = 500;
    assert.equal((await (await submit(admin, { reconcileOnly: true })).json()).reversedMinor, 1000);
    assert.equal(await postedBalance(deps.db, reserved.account.id), 6000n);

    reversedMinor = 95000;
    const full = await (await submit(admin, { reconcileOnly: true })).json();
    assert.equal(full.state, 'review_required');
    assert.equal(full.reversedMinor, 95000);
    assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);
    const reversalPostings = await deps.db.journalEntry.findMany({
      where: { accountId: reserved.account.id, transaction: { source: 'stripe.test.payout.transfer_reversal' } },
      orderBy: { amountMinor: 'asc' },
    });
    assert.deepEqual(reversalPostings.map(posting => posting.amountMinor), [1000n, 94000n]);
    assert.equal((await deps.db.stripePayoutTransfer.findUniqueOrThrow({ where: { id: saved.id } })).journalId, stored.journalId);
    assert.equal(submissions, 1);

    if (!initialReversedMinor) {
      const retryCommand = { retryOfTransferId: full.id };
      assert.equal((await (await submit(admin, retryCommand)).json()).code, 'STRIPE_RETRY_NOT_AUTHORIZED');
      assert.equal((await authorize(full.id, provider)).status, 403);
      const [approved, approvalReplay] = await Promise.all([authorize(full.id), authorize(full.id)]);
      assert.equal(approved.status, 200);
      assert.equal(approvalReplay.status, 200);
      const decision = await approved.json();
      assert.deepEqual(await approvalReplay.json(), decision);
      assert.equal(decision.actorId, admin.id);
      assert.equal(decision.transferId, full.id);
      assert.equal((await (await authorize(full.id, admin, 'A different review reason for this attempt.')).json()).code,
        'STRIPE_RETRY_ALREADY_AUTHORIZED');
      assert.equal((await (await submit()).json()).id, full.id);
      assert.equal((await submit(admin, retryCommand)).status, 409);
      assert.equal(submissions, 1);
      assert.equal(await postedBalance(deps.db, reserved.account.id), 100000n);

      await deps.db.bookingPayoutHold.create({ data: {
        bookingId, revision: holdRevision + 1, held: false, reason: 'Full reversal confirmed.', actorId: admin.id, createdAt: now,
      } });
      const newer = { ...dest, revision: 3 };
      await deps.db.payoutDestinationVersion.create({
        data: { ...newer, reviewerId: admin.id, reviewedAt: now, reviewReason: retryReason },
      });
      await deps.db.payoutDestination.update({ where: { userId: provider.id }, data: newer });
      assert.equal((await repair({
        ...repairInput, requestKey: randomUUID(), expectedDestinationRevision: 2, destinationRevision: 3,
      })).status, 200);
      const replacement = await fetch(base + 'admin/providers/' + provider.id + '/stripe-destination', {
        method: 'POST', headers: admin.headers, body: JSON.stringify({
          requestKey: randomUUID(), expectedLinkId: activeLinkId, destinationRevision: 3, accountId: stripeId, reason: retryReason,
        }),
      });
      assert.equal(replacement.status, 200);
      const newLink = await replacement.json();
      const retries = await Promise.all([submit(admin, retryCommand), submit(admin, retryCommand)]);
      assert.ok(retries.every(response => response.status === 200));
      const [retry, duplicate] = await Promise.all(retries.map(response => response.json()));
      assert.equal(retry.id, duplicate.id);
      assert.notEqual(retry.id, full.id);
      assert.equal(retry.attempt, 2);
      assert.equal(retry.destinationLinkId, newLink.id);
      const latest = (await (await fetch(path, admin)).json()).transfer;
      assert.equal(latest.state, 'transferred');
      assert.equal(latest.reversedMinor, 0);
      assert.equal((await (await submit(admin, retryCommand)).json()).id, retry.id);
      assert.deepEqual(await (await authorize(full.id)).json(), decision);
      const history = await (await fetch(path + '/attempts', admin)).json();
      assert.deepEqual(history.attempts, [latest, { ...full, retryAuthorization: decision }]);
      assert.equal(submissions, 2);
      assert.equal(idempotencyKeys.size, 2);
      assert.equal(await postedBalance(deps.db, reserved.account.id), 5000n);
      assert.equal(await deps.db.payoutOrder.count({ where: { bookingId } }), 1);
    }
  } finally {
    release();
    try {
      if (bookingId) {
        const payout = { bookingId };
        await deps.db.stripeBankPayoutSettlement.deleteMany({ where: { transfer: { payout } } });
        await deps.db.stripePayoutTransferEvent.deleteMany({ where: { transfer: { payout } } });
        await deps.db.stripePayoutTransfer.deleteMany({ where: { payout } });
        await deps.db.$transaction(async tx => {
          await tx.manualSandboxPayoutReversal.deleteMany({ where: { settlement: { payout } } });
          await tx.manualSandboxPayout.deleteMany({ where: { payout } });
        });
        await deps.db.payoutDestinationRepair.deleteMany({ where: { payout } });
        await deps.db.payoutOrder.deleteMany({ where: payout });
        await deps.db.stripeRefundExecution.deleteMany({ where: { damageClaim: { bookingId } } });
        const arbitration = { decision: { dispute: { bookingId } } };
        await deps.db.stripeRefundExecution.deleteMany({ where: { arbitrationSource: arbitration } });
        await deps.db.arbitrationSource.deleteMany({ where: arbitration });
        await deps.db.arbitrationDecision.deleteMany({ where: { dispute: { bookingId } } });
        await deps.db.bookingDispute.deleteMany({ where: { bookingId } });
        await deps.db.damageClaim.deleteMany({ where: { bookingId } });
        await deps.db.equipmentInspectionReport.deleteMany({ where: { inspection: { bookingId } } });
        await deps.db.equipmentInspection.deleteMany({ where: { bookingId } });
        await deps.db.outboxEvent.deleteMany({ where: { payload: { path: ['sourceId'], equals: bookingId } } });
        await deps.db.stripeAttempt.deleteMany({ where: { order: { bookingId } } });
        await deps.db.bookingPayoutHold.deleteMany({ where: { bookingId } });
        await deps.db.bookingCompletion.deleteMany({ where: { bookingId } });
        const documents = await deps.db.bookingDocument.findMany({
          where: { bookingId, renderId: { not: null } }, select: { id: true, renderId: true },
        });
        await Promise.all(documents.map(row => store.remove(documentKey(row.id, row.renderId!))));
        await deps.db.bookingDocument.deleteMany({ where: { bookingId } });
        await deps.db.bookingAgreement.deleteMany({ where: { bookingId } });
        await deps.db.bookingQuotation.deleteMany({ where: { bookingId } });
        await deps.db.paymentOrder.deleteMany({ where: { bookingId } });
        await deps.db.booking.delete({ where: { id: bookingId } });
      }
      await deps.db.stripePayoutDestinationLink.deleteMany({ where: { providerId: { in: users } } });
      await deps.db.verificationCase.deleteMany({ where: { providerId: { in: users } } });
      await deps.db.authUser.deleteMany({ where: { id: { in: users } } });
    } finally { store.close(); await app.close(); }
  }
}
