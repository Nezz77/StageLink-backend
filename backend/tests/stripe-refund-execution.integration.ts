import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { SignJWT } from 'jose';
import { createApp } from '../api/src/app.js';
import { csrfFor } from '../api/src/auth/security.js';
import { analyticsPeriod, readAnalytics } from '../api/src/operations/analytics.js';
import { recordCapture } from '../api/src/payments/capture.js';
import { approvedManualPayHereArbitration, approvedManualPayHereDeduction } from '../api/src/payments/payhere-payout-eligibility.js';
import { payoutStatementSmokeConfig, runPayoutStatementSmoke } from '../scripts/payout-statement-smoke.js';
import { documentKey, processBookingDocuments, renderBookingDocument } from '../shared/booking-documents.js';
import { readConfig } from '../shared/config.js';
import { databaseNow } from '../shared/database-clock.js';
import { MediaStore } from '../shared/media-store.js';
import { hasJournalSqlState, openAccount, postedBalance, postJournal } from '../shared/payments/journal.js';
import { resources } from '../shared/resources.js';
import { serverClock } from './fixtures/server-clock.js';

const originalStripeIssuer = { legalName: 'Original Stripe Fixture', registeredAddress: '25 Fixture Road, Colombo' };
const originalPayHereIssuer = { legalName: 'Original PayHere Fixture', registeredAddress: '12 Fixture Lane, Colombo' };

const config = readConfig({
  ...process.env, AUTH_RATE_PREFIX: 'stripe-refund-test-' + randomUUID(),
  STRIPE_TEST_REFUND_EXECUTION: 'true', STRIPE_TEST_PAYOUT_TRANSFERS: 'true',
  STRIPE_TEST_SECRET_KEY: 'sk_test_refund', STRIPE_TEST_WEBHOOK_SECRET: 'whsec_refund',
  PAYHERE_SANDBOX_REFUND_EXECUTION: 'true', PAYHERE_SANDBOX_RETRIEVAL_APP_ID: 'fixture-app', PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET: 'fixture-secret',
  PAYHERE_SANDBOX_MANUAL_REFUND_RECONCILIATION: 'true',
  MANUAL_SANDBOX_PAYOUT_RECONCILIATION: 'true',
  BOOKING_DOCUMENT_ISSUER: JSON.stringify({ legalName: 'Current Fixture Issuer', registeredAddress: '42 Fixture Road, Colombo' }),
});
if (config.NODE_ENV !== 'test' || !new URL(config.DATABASE_URL).pathname.endsWith('_test')) {
  throw new Error('Stripe refund execution requires an isolated *_test database.');
}

test('approved sandbox refunds settle reserved funds once after exact authenticated evidence', async t => {
  const localFetch = globalThis.fetch;
  const checkoutSessions = new Map<string, object>();
  const providerRefunds = new Map<string, { id: string; status: string; amount: number }>();
  const captureAmounts = new Map<string, number>();
  const unmatchedRefunds = new Map<string, number>();
  let feeEvidenceUnavailable = false;
  let feeChargeDisputed = false;
  let feeProviderReads = 0;
  let stripeProviderRequests = 0;
  let payHereProviderRequests = 0;
  const submissions: string[] = [];
  const damageRefundMinor = 120001;
  const usdChargeMinor = 425;
  const refundAmounts = new Map([['pi_service', usdChargeMinor], ['pi_deposit', 150001], ['pi_damage', damageRefundMinor]]);
  let payHereAttemptId: string | undefined;
  let payHereSubmissions = 0;
  let payHereReads = 0;
  let payHereStatus = 'RECEIVED';
  let payHereMethod: string | undefined;
  let payHereAmount = '1500.01';
  const paymentId = '320025071278';
  let activePayHerePaymentId = paymentId;
  const firstProviderRefundId = randomInt(100_000_000_000, 900_000_000_000);
  let providerRefundId = firstProviderRefundId;
  let nextPayHerePaymentId = 320025071281;
  let payHereResponseGate: Promise<void> | undefined;
  let payHereSubmitted: (() => void) | undefined;
  let losePayHereResponse = false;
  let release!: () => void;
  let sent!: () => void;
  const awaitResponse = new Promise<void>(resolve => { release = resolve; });
  const awaitingStripe = new Promise<void>(resolve => { sent = resolve; });

  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'sandbox.payhere.lk') {
      payHereProviderRequests++;
      if (url.pathname.endsWith('/oauth/token')) return Response.json({
        scope: 'SANDBOX', expires_in: 599, access_token: 'fixture-token', token_type: 'bearer',
      });
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture-token');
      if (url.pathname.endsWith('/payment/search')) {
        payHereReads++;
        assert.equal(url.searchParams.get('order_id'), payHereAttemptId);
        return Response.json({ status: 1, data: [{
          payment_id: activePayHerePaymentId, order_id: payHereAttemptId, currency: 'LKR', amount: payHereAmount, status: payHereStatus,
          payment_method: payHereMethod ? { method: payHereMethod } : undefined,
        }] });
      }
      assert.equal(url.pathname, '/merchant/v1/payment/refund');
      assert.equal(init?.method, 'POST');
      const request = JSON.parse(String(init?.body));
      assert.deepEqual(Object.keys(request).sort(), ['description', 'payment_id']);
      assert.equal(request.payment_id, activePayHerePaymentId);
      payHereSubmissions++;
      payHereSubmitted?.();
      if (payHereResponseGate) await payHereResponseGate;
      if (losePayHereResponse) return new Response(null, { status: 500 });
      return Response.json({ status: 1, data: providerRefundId });
    }
    if (url.hostname !== 'api.stripe.com') return localFetch(input, init);
    stripeProviderRequests++;
    if (url.pathname.startsWith('/v1/checkout/sessions/')) {
      return Response.json(checkoutSessions.get(url.pathname.split('/').at(-1)!));
    }
    if (url.pathname.startsWith('/v1/payment_intents/')) {
      feeProviderReads++;
      if (feeEvidenceUnavailable) return new Response(null, { status: 503 });
      const id = url.pathname.split('/').at(-1)!;
      const currency = id === 'pi_service' ? 'usd' : 'lkr';
      const amount = currency === 'usd' ? usdChargeMinor : captureAmounts.get(id);
      assert.ok(amount);
      return Response.json({
        id, object: 'payment_intent', livemode: false, currency, amount_received: amount, status: 'succeeded',
        latest_charge: {
          object: 'charge', payment_intent: id, livemode: false, currency, paid: true, captured: true,
          disputed: feeChargeDisputed, amount_captured: amount,
          amount_refunded: (providerRefunds.get(id)?.amount ?? 0) + (unmatchedRefunds.get(id) ?? 0),
        },
      });
    }
    if (url.pathname === '/v1/refunds' && init?.method === 'POST') {
      const body = init.body as URLSearchParams;
      const intent = body.get('payment_intent')!;
      const executionId = body.get('metadata[stagelink_refund_execution]')!;
      const amount = refundAmounts.get(intent);
      assert.ok(amount);
      assert.equal(body.get('amount'), String(amount));
      assert.equal(new Headers(init.headers).get('Idempotency-Key'), 'stagelink-refund-' + executionId);
      submissions.push(intent);
      const response = {
        id: 're_' + randomUUID().replaceAll('-', ''), status: intent === 'pi_service' ? 'pending' : 'succeeded',
        object: 'refund', amount, currency: intent === 'pi_service' ? 'usd' : 'lkr', payment_intent: intent,
        metadata: { stagelink_refund_execution: executionId },
      };
      providerRefunds.set(intent, response);
      if (intent !== 'pi_service') return new Response(null, { status: 500 });
      sent();
      await awaitResponse;
      return Response.json(response);
    }
    if (url.pathname === '/v1/refunds') {
      const matching = providerRefunds.get(url.searchParams.get('payment_intent')!);
      return Response.json({ object: 'list', has_more: false, data: matching ? [matching] : [] });
    }
    const matching = [...providerRefunds.values()].find(refund => url.pathname === '/v1/refunds/' + refund.id);
    assert.ok(matching);
    return Response.json({ ...matching, status: 'succeeded' });
  });

  const deps = resources(config);
  const { app } = await createApp(config, deps);
  const store = new MediaStore(config);
  const users: string[] = [];
  const bookingIds: string[] = [];
  let refundId: string | undefined;
  try {
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl() + '/api/v1/';
    const refundReceipt = (executionId: string) => deps.db.bookingDocument.findFirstOrThrow({
      where: { kind: 'receipt', snapshot: { path: ['refundExecutionId'], equals: executionId } },
    });
    async function fixture(role: 'admin' | 'customer' | 'artist' | 'renter', recent = true) {
      const user = await deps.db.authUser.create({ data: {
        roles: [role], email: randomUUID() + '@stagelink.test', emailVerifiedAt: new Date(), displayName: 'Stripe fixture', passwordHash: 'unused',
      } });
      users.push(user.id);
      const session = await deps.db.authSession.create({ data: {
        userId: user.id, activeRole: role, expiresAt: new Date(Date.now() + 600_000),
        createdAt: recent ? new Date() : new Date(Date.now() - 20 * 60_000),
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
    const old = await fixture('admin', false);
    const customer = await fixture('customer');
    const artist = await fixture('artist');
    const outsider = await fixture('artist');
    const startsAt = new Date(Date.now() + 3600_000);
    const booking = await deps.db.booking.create({ data: {
      customerId: customer.id, providerId: artist.id, requestKey: randomUUID(), requestDigest: '0'.repeat(64),
      targetKind: 'gig', targetId: randomUUID(), targetVersion: 1, startsAt, holdExpiresAt: startsAt,
      endsAt: new Date(startsAt.getTime() + 3600_000), snapshot: {},
    } });
    bookingIds.push(booking.id);
    const refund = await deps.db.refundRequest.create({ data: {
      bookingId: booking.id, status: 'approved', createdAt: new Date(), decidedAt: new Date(), decidedBy: admin.id,
      reason: 'Customer refund fixture request', decisionReason: 'Authorized test refund fixture',
    } });
    refundId = refund.id;

    async function stripeCapture(tx: Parameters<typeof recordCapture>[0], order: Parameters<typeof recordCapture>[1], intent: string, postedMinor = order.amountMinor) {
      captureAmounts.set(intent, order.amountMinor);
      const sessionId = 'cs_test_' + randomUUID().replaceAll('-', '');
      const expiresAt = new Date(Math.floor(Date.now() / 1000 + 2100) * 1000);
      const inUsd = intent === 'pi_service';
      const journalId = await recordCapture(tx, { ...order, amountMinor: postedMinor }, 'stripe', sessionId, 'paid', new Date(),
        inUsd ? originalStripeIssuer : undefined);
      const attempt = await tx.stripeAttempt.create({ data: {
        orderId: order.id, sessionId, journalId, createdAt: new Date(), expiresAt, returnUrl: 'https://stage.test',
        ...(inUsd ? { chargeCurrency: 'USD', chargeAmountMinor: usdChargeMinor, currencyRateUpdatedAt: new Date() } : {}),
      } });
      checkoutSessions.set(sessionId, {
        id: sessionId, client_reference_id: attempt.id, object: 'checkout.session', livemode: false, mode: 'payment',
        currency: inUsd ? 'usd' : 'lkr', amount_total: inUsd ? usdChargeMinor : order.amountMinor,
        status: 'complete', payment_status: 'paid', url: null,
        expires_at: expiresAt.getTime() / 1000, payment_intent: intent,
      });
    }

    async function payHereCapture(tx: Parameters<typeof recordCapture>[0], order: Parameters<typeof recordCapture>[1], capturedPaymentId: string, postedMinor = order.amountMinor) {
      const attempt = await tx.payHereAttempt.create({ data: {
        orderId: order.id, createdAt: new Date(), expiresAt: new Date(Date.now() + 60_000),
      } });
      const journalId = await recordCapture(tx, { ...order, amountMinor: postedMinor }, 'payhere', attempt.id, 'paid', new Date(), originalPayHereIssuer);
      await tx.payHereEvent.create({ data: { attemptId: attempt.id, statusCode: '2', reportedPaymentId: capturedPaymentId, journalId } });
      payHereAttemptId = attempt.id;
      activePayHerePaymentId = capturedPaymentId;
    }

    async function swapPayHereCaptures(leftOrderId: string, rightOrderId: string) {
      await deps.db.$transaction(async tx => {
        const capture = (orderId: string) => tx.payHereEvent.findFirstOrThrow({ where: { statusCode: '2', attempt: { orderId } } });
        const left = await capture(leftOrderId);
        const right = await capture(rightOrderId);
        assert.ok(left.journalId && right.journalId);
        const link = (attemptId: string, journalId: string | null) => tx.payHereEvent.update({
          where: { attemptId_statusCode: { attemptId, statusCode: '2' } }, data: { journalId },
        });
        await link(left.attemptId, null);
        await link(right.attemptId, left.journalId);
        await link(left.attemptId, right.journalId);
      });
    }

    async function reserve(
      purpose: 'advance' | 'deposit' | 'balance', gateway: 'stripe' | 'payhere' = 'stripe',
      targetBooking = booking, targetRefund = refund, capturedPaymentId = paymentId, wrongFundingBookingId?: string,
      captureDelta = 0,
    ) {
      return deps.db.$transaction(async tx => {
        const order = await tx.paymentOrder.create({ data: { bookingId: targetBooking.id, purpose, amountMinor: 150001, status: 'paid' } });
        if (gateway === 'stripe') {
          await stripeCapture(tx, order, wrongFundingBookingId ? 'pi_wrong_funding' : purpose === 'advance' ? 'pi_service' : 'pi_deposit',
            order.amountMinor + captureDelta);
        } else {
          await payHereCapture(tx, order, capturedPaymentId, order.amountMinor + captureDelta);
        }
        const fund = { currency: 'LKR', purpose: purpose === 'deposit' ? 'deposit' as const : 'service' as const };
        const available = await openAccount(tx, {
          ...fund, scope: 'sandbox:booking:' + (wrongFundingBookingId ?? targetBooking.id), kind: 'available',
        });
        if (wrongFundingBookingId) {
          const clearing = await openAccount(tx, { ...fund, scope: 'test:refund-funding:' + order.id, kind: 'clearing' });
          await postJournal(tx, { ...fund, source: 'test.refund.wrong-funding', reference: order.id }, [
            { accountId: clearing.id, amountMinor: -150001n }, { accountId: available.id, amountMinor: 150001n },
          ]);
        }
        const reserved = await openAccount(tx, { ...fund, scope: 'sandbox:refund:' + targetRefund.id + ':' + order.id, kind: 'reserved' });
        const reservationId = await postJournal(tx, { ...fund, source: 'refund.sandbox.reserve', reference: targetRefund.id + ':' + order.id }, [
          { accountId: available.id, amountMinor: -150001n }, { accountId: reserved.id, amountMinor: 150001n },
        ]);
        await tx.refundItem.create({ data: { requestId: targetRefund.id, orderId: order.id, amountMinor: 150001, reservationId } });
        return { id: order.id, accountId: reserved.id };
      });
    }
    const advance = await reserve('advance');
    const deposit = await reserve('deposit');
    const path = (id: string) => base + 'admin/refund-requests/' + refund.id + '/items/' + id + '/stripe-execution';
    const submit = (id: string, actor = admin) => fetch(path(id), { method: 'POST', headers: actor.headers, body: '{}' });
    assert.equal((await submit(advance.id, customer)).status, 403);
    assert.equal((await (await submit(advance.id, old)).json()).code, 'RECENT_LOGIN_REQUIRED');
    assert.equal((await (await fetch(path(advance.id), admin)).json()).execution, null);
    const now = Date.now();
    const periodStart = new Date(now - 86_400_000).toISOString().slice(0, 10);
    const periodEnd = new Date(now + 2 * 86_400_000).toISOString().slice(0, 10);
    const selection = '?from=' + periodStart + '&to=' + periodEnd;
    const reportPeriod = analyticsPeriod({ from: periodStart, to: periodEnd });
    const dashboard = async (actor = artist, environment = 'sandbox') => {
      const response = await fetch(base + 'me/analytics' + selection + '&environment=' + environment, actor);
      assert.equal(response.status, 200);
      return response.json();
    };

    const waiting = submit(advance.id);
    await Promise.race([awaitingStripe, waiting.then(async response => assert.fail(await response.clone().text()))]);
    try {
      await serverClock(120_000, async () => {
        const inFlight = (await (await fetch(path(advance.id), admin)).json()).execution;
        assert.equal(inFlight.state, 'processing');
        assert.deepEqual(await (await submit(advance.id)).json(), inFlight);
        assert.deepEqual(submissions, ['pi_service']);
      });
    } finally { release(); }
    assert.equal((await (await waiting).json()).state, 'pending');
    assert.equal(await postedBalance(deps.db, advance.accountId), 150001n);
    assert.equal(await deps.db.bookingDocument.count({
      where: { bookingId: booking.id, kind: 'receipt', snapshot: { path: ['disposition'], equals: 'refunded' } },
    }), 0);
    const before = await dashboard();
    assert.equal(before.money.refundReservedMinor, '300002');
    assert.equal(before.settled.refundedMinor, '0');
    const settled = await (await submit(advance.id)).json();
    assert.equal(settled.state, 'succeeded');
    assert.deepEqual(await (await submit(advance.id)).json(), settled);
    assert.equal(await postedBalance(deps.db, advance.accountId), 0n);
    const auditAdmin = await fixture('admin');
    const reconciledCharge = await (await fetch(base + 'admin/payment-orders/' + advance.id + '/reconciliation', auditAdmin)).json();
    assert.equal(reconciledCharge.providerStatus, 'captured');
    assert.equal(reconciledCharge.assessment, 'consistent');
    const auditPath = (gateway: 'stripe' | 'payhere', id: string) => base + `admin/refund-executions/${gateway}/${id}/audit`;
    const audited = (gateway: 'stripe' | 'payhere', id: string) => fetch(auditPath(gateway, id), auditAdmin);
    const verifiedChecks = { approvedRefund: true, originalReservation: true, settlementPosted: true, receiptLinked: true };
    assert.equal((await fetch(auditPath('stripe', settled.id))).status, 401);
    assert.equal((await fetch(auditPath('stripe', settled.id), customer)).status, 403);
    assert.equal((await audited('stripe', randomUUID())).status, 404);
    const stripeAudit = await audited('stripe', settled.id);
    assert.equal(stripeAudit.status, 200);
    assert.equal(stripeAudit.headers.get('cache-control'), 'private, no-store');
    const stripeEvidence = await stripeAudit.json();
    assert.deepEqual(stripeEvidence, {
      executionId: settled.id, gateway: 'stripe', environment: 'sandbox', currency: 'LKR', amountMinor: 150001,
      source: 'provider', providerStatus: 'confirmed', checks: verifiedChecks, receiptPdfIntegrity: 'not_ready', passed: true,
    });
    const providerRefund = providerRefunds.get('pi_service')!;
    providerRefunds.set('pi_service', { ...providerRefund, amount: providerRefund.amount - 1 });
    assert.deepEqual(await (await audited('stripe', settled.id)).json(), { ...stripeEvidence, providerStatus: 'unconfirmed', passed: false });
    providerRefunds.set('pi_service', providerRefund);
    const { sessionId: auditSessionId } = await deps.db.stripeAttempt.findUniqueOrThrow({ where: { orderId: advance.id } });
    assert.ok(auditSessionId);
    const auditSession = checkoutSessions.get(auditSessionId);
    assert.ok(auditSession);
    try {
      checkoutSessions.set(auditSessionId, { ...auditSession, payment_intent: 'pi_other' });
      assert.deepEqual(await (await audited('stripe', settled.id)).json(), { ...stripeEvidence, providerStatus: 'unconfirmed', passed: false });
    } finally {
      checkoutSessions.set(auditSessionId, auditSession);
    }
    const auditedReceipt = await refundReceipt(settled.id);
    const receiptSnapshot = auditedReceipt.snapshot as { amountMinor: number; stripeAmount: object };
    const { stripeAmount: _stripeAmount, ...withoutProviderAmount } = receiptSnapshot;
    try {
      for (const snapshot of [
        { ...receiptSnapshot, amountMinor: receiptSnapshot.amountMinor + 1 },
        withoutProviderAmount,
        { ...receiptSnapshot, issuer: originalPayHereIssuer },
      ]) {
        await deps.db.bookingDocument.update({ where: { id: auditedReceipt.id }, data: { snapshot } });
        assert.deepEqual(await (await audited('stripe', settled.id)).json(), {
          ...stripeEvidence, providerStatus: 'not_checked', passed: false, checks: { ...verifiedChecks, receiptLinked: false },
        });
      }
    } finally {
      await deps.db.bookingDocument.update({ where: { id: auditedReceipt.id }, data: { snapshot: receiptSnapshot } });
    }
    assert.deepEqual(submissions, ['pi_service']);

    const uncertainDeposit = await (await submit(deposit.id)).json();
    assert.equal(uncertainDeposit.state, 'uncertain');
    assert.equal(await postedBalance(deps.db, deposit.accountId), 150001n);
    const observedDeposit = providerRefunds.get('pi_deposit');
    assert.ok(observedDeposit);
    providerRefunds.delete('pi_deposit');
    unmatchedRefunds.set('pi_deposit', 20000);
    const blockedRetry = await (await submit(deposit.id)).json();
    assert.equal(blockedRetry.state, 'uncertain');
    assert.equal(blockedRetry.id, uncertainDeposit.id);
    assert.deepEqual(submissions, ['pi_service', 'pi_deposit']);
    assert.equal(await postedBalance(deps.db, deposit.accountId), 150001n);
    unmatchedRefunds.delete('pi_deposit');
    const moment = await databaseNow(deps.db);
    await deps.db.stripeRefundExecution.update({
      where: { id: uncertainDeposit.id }, data: { createdAt: new Date(moment.getTime() - 23 * 3600_000 - 30_000) },
    });
    await serverClock(-120_000, async () => {
      const older = await (await submit(deposit.id)).json();
      assert.equal(older.state, 'uncertain');
      assert.equal(older.id, uncertainDeposit.id);
      assert.deepEqual(submissions, ['pi_service', 'pi_deposit']);
      assert.equal(await postedBalance(deps.db, deposit.accountId), 150001n);
    });
    providerRefunds.set('pi_deposit', observedDeposit);
    const settledDeposit = await (await submit(deposit.id)).json();
    assert.equal(settledDeposit.id, uncertainDeposit.id);
    assert.equal(settledDeposit.state, 'succeeded');
    assert.equal(await postedBalance(deps.db, deposit.accountId), 0n);
    assert.deepEqual(submissions, ['pi_service', 'pi_deposit']);
    const after = await dashboard();
    assert.equal(after.money.refundReservedMinor, '300002');
    assert.equal(after.settled.refundedMinor, '300002');
    const daily = after.days.reduce((sum: bigint, day: { settled: { refundedMinor: string } }) =>
      sum + BigInt(day.settled.refundedMinor), 0n);
    assert.equal(daily, 300002n);
    assert.equal((await dashboard(outsider)).settled.refundedMinor, '0');
    assert.equal((await dashboard(artist, 'live')).settled.refundedMinor, null);
    const aggregate = await fetch(base + 'admin/analytics' + selection, admin);
    assert.equal(aggregate.status, 200);
    assert.ok(BigInt((await aggregate.json()).settled.refundedMinor) >= 300002n);

    const rows = await deps.db.stripeRefundExecution.findMany({ where: { requestId: refund.id }, include: { settlement: true } });
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.actorId === admin.id && row.status === 'succeeded' &&
      row.settlement?.source === 'stripe.test.refund.settle' && row.settlement.reference === row.providerRefundId));
    const stripeRow = rows.find(row => row.id === settled.id)!;
    const stripeReceipt = await refundReceipt(stripeRow.id);
    assert.equal(stripeReceipt.sourceId, stripeRow.settlementId);
    assert.deepEqual(stripeReceipt.snapshot, {
      version: 2, kind: 'receipt', issuedAt: stripeRow.settlement!.postedAt!.toISOString(),
      orderId: advance.id, purpose: 'advance', amountMinor: 150001, gateway: 'Stripe',
      disposition: 'refunded', refundExecutionId: settled.id, journalId: stripeRow.settlementId, refundContext: 'cancellation',
      stripeAmount: { currency: 'USD', amountMinor: usdChargeMinor }, issuer: originalStripeIssuer,
    });
    const unbrandedReceipt = await refundReceipt(settledDeposit.id);
    assert.equal((unbrandedReceipt.snapshot as { issuer?: unknown }).issuer, undefined);
    for (const _ of [0, 1]) await processBookingDocuments(deps.db, store);
    const receiptPath = base + 'documents/' + stripeReceipt.id;
    const documents = await (await fetch(base + 'bookings/' + booking.id + '/documents', customer)).json();
    assert.ok(documents.items.some((item: { id: string }) => item.id === stripeReceipt.id));
    assert.deepEqual((await (await fetch(receiptPath, customer)).json()).snapshot, stripeReceipt.snapshot);
    assert.equal((await fetch(receiptPath + '/download', artist)).status, 404);
    assert.equal((await fetch(receiptPath + '/download', outsider)).status, 404);
    const pdf = await fetch(receiptPath + '/download', customer);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.equal(pdf.headers.get('cache-control'), 'private, no-store');
    const receiptBytes = Buffer.from(await pdf.arrayBuffer());
    assert.match(receiptBytes.toString('latin1'), /^%PDF-/);
    const storedReceipt = await refundReceipt(stripeRow.id);
    assert.ok(storedReceipt.renderId);
    const pdfAuditAdmin = await fixture('admin');
    const auditPdf = () => fetch(auditPath('stripe', settled.id), pdfAuditAdmin);
    const stripeGatewayKey = createHmac('sha256', Buffer.from(config.AUTH_JWT_SECRET, 'hex')).update('stripe').digest('hex');
    await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${stripeGatewayKey}`);
    assert.deepEqual(await (await auditPdf()).json(), { ...stripeEvidence, receiptPdfIntegrity: 'verified' });
    const key = documentKey(storedReceipt.id, storedReceipt.renderId);
    const changedPdf = Buffer.from(receiptBytes);
    const lastByte = changedPdf.length - 1;
    changedPdf.writeUInt8(changedPdf.readUInt8(lastByte) ^ 1, lastByte);
    try {
      await store.put(key, changedPdf, 'application/pdf');
      assert.deepEqual(await (await auditPdf()).json(), { ...stripeEvidence, receiptPdfIntegrity: 'mismatch' });
    } finally {
      await store.put(key, receiptBytes, 'application/pdf');
      await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${stripeGatewayKey}`);
    }
    const receiptStructure = execFileSync('pdfinfo', ['-struct-text', '-'], { input: receiptBytes, encoding: 'utf8' });
    assert.match(receiptStructure, /H1 \(block\)\s+"Refund receipt\s*"/);
    assert.ok(receiptStructure.includes(originalStripeIssuer.legalName));
    assert.ok(!receiptStructure.includes('Current Fixture Issuer'));
    const ledgerRow = /Lbl \(block\)\s+"Ledger amount\s*"\s+LBody \(block\)\s+"LKR 1500\.01\s*"/;
    const stripeRowText = new RegExp('Lbl \\(block\\)\\s+"Stripe refund amount\\s*"\\s+LBody \\(block\\)\\s+"USD ' +
      (usdChargeMinor / 100).toFixed(2).replace('.', '\\.') + '\\s*"');
    const ledgerOffset = receiptStructure.search(ledgerRow);
    assert.ok(ledgerOffset >= 0 && receiptStructure.search(stripeRowText) > ledgerOffset);
    const customerRefund = await (await fetch(base + 'bookings/' + booking.id + '/refund-requests', customer)).json();
    assert.ok(customerRefund.request.items.every((item: { stripeExecutionStatus: string }) => item.stripeExecutionStatus === 'succeeded'));

    const balance = await reserve('balance', 'payhere');
    const payHerePath = path(balance.id).replace(/stripe-execution$/, 'payhere-execution');
    const submitPayHere = () => fetch(payHerePath, { method: 'POST', headers: admin.headers, body: '{}' });
    const refundGatewayKey = createHmac('sha256', Buffer.from(config.AUTH_JWT_SECRET, 'hex')).update('payhere').digest('hex');
    for (const method of ['FRIMI', undefined]) {
      payHereMethod = method;
      const ineligible = await submitPayHere();
      assert.equal(ineligible.status, 409, 'Booking refunds require authenticated card evidence');
      assert.equal((await ineligible.json()).code, 'PAYHERE_CARD_PAYMENT_REQUIRED');
    }
    assert.equal(payHereSubmissions, 0);
    assert.equal((await (await fetch(payHerePath, admin)).json()).execution, null);
    assert.equal(await postedBalance(deps.db, balance.accountId), 150001n);
    await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${refundGatewayKey}`);
    payHereMethod = 'VISA';
    const accepted = await submitPayHere();
    assert.equal(accepted.status, 200);
    assert.equal((await accepted.json()).state, 'pending');
    assert.equal(payHereSubmissions, 1);
    assert.equal(await postedBalance(deps.db, balance.accountId), 150001n);
    payHereStatus = 'REFUND PROCESSING';
    assert.equal((await (await submitPayHere()).json()).state, 'pending');
    assert.equal((await dashboard()).settled.refundedMinor, '300002');

    payHereStatus = 'REFUNDED';
    payHereMethod = 'FRIMI';
    assert.equal((await (await submitPayHere()).json()).state, 'pending');
    assert.equal(await postedBalance(deps.db, balance.accountId), 150001n);
    await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${refundGatewayKey}`);
    payHereMethod = 'VISA';
    const payHereSettled = await (await submitPayHere()).json();
    assert.equal(payHereSettled.state, 'succeeded');
    assert.equal(payHereSubmissions, 1);
    assert.equal(await postedBalance(deps.db, balance.accountId), 0n);
    assert.deepEqual(await (await submitPayHere()).json(), payHereSettled);
    assert.equal((await dashboard()).settled.refundedMinor, '450003');
    const completedPayHere = await deps.db.payHereRefundExecution.findUniqueOrThrow({
      where: { id: payHereSettled.id }, include: { settlement: true },
    });
    assert.equal(completedPayHere.paymentId, paymentId);
    assert.equal(completedPayHere.providerRefundId, String(firstProviderRefundId));
    assert.equal(completedPayHere.settlement?.source, 'payhere.sandbox.refund.settle');
    await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${refundGatewayKey}`);
    const payHereEvidence = await (await audited('payhere', completedPayHere.id)).json();
    assert.deepEqual(payHereEvidence, {
      executionId: completedPayHere.id, gateway: 'payhere', environment: 'sandbox', currency: 'LKR', amountMinor: 150001,
      source: 'provider', providerStatus: 'confirmed', checks: verifiedChecks, receiptPdfIntegrity: 'not_ready', passed: true,
    });
    payHereMethod = undefined;
    assert.deepEqual(await (await audited('payhere', completedPayHere.id)).json(), { ...payHereEvidence, providerStatus: 'unconfirmed', passed: false });
    payHereMethod = 'VISA';
    payHereStatus = 'CHARGEBACKED';
    assert.deepEqual(await (await audited('payhere', completedPayHere.id)).json(), { ...payHereEvidence, providerStatus: 'unconfirmed', passed: false });
    payHereStatus = 'REFUNDED';
    assert.equal(payHereSubmissions, 1);
    await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${refundGatewayKey}`);
    const payHereReceipt = await refundReceipt(completedPayHere.id);
    assert.deepEqual(payHereReceipt.snapshot, {
      version: 2, kind: 'receipt', issuedAt: completedPayHere.settlement!.postedAt!.toISOString(),
      orderId: balance.id, purpose: 'balance', amountMinor: 150001, gateway: 'PayHere',
      disposition: 'refunded', refundExecutionId: completedPayHere.id, journalId: completedPayHere.settlementId,
      refundContext: 'cancellation', issuer: originalPayHereIssuer,
    });

    const renter = await fixture('renter');
    async function createDamageClaim(deductionMinor: number, capturedPaymentId?: string) {
      const rental = await deps.db.booking.create({ data: {
        customerId: customer.id, providerId: renter.id, requestKey: randomUUID(), requestDigest: '0'.repeat(64),
        targetKind: 'rental', targetId: randomUUID(), targetVersion: 1, startsAt, holdExpiresAt: startsAt,
        endsAt: new Date(startsAt.getTime() + 3600_000), snapshot: {},
      } });
      bookingIds.push(rental.id);
      return deps.db.$transaction(async tx => {
        const order = await tx.paymentOrder.create({ data: {
          bookingId: rental.id, purpose: 'deposit', amountMinor: 150001, status: 'paid',
        } });
        if (capturedPaymentId) await payHereCapture(tx, order, capturedPaymentId);
        else await stripeCapture(tx, order, 'pi_damage');
        const inspection = await tx.equipmentInspection.create({ data: {
          bookingId: rental.id, stage: 'quarantined', revision: 2, accessories: [],
        } });
        await tx.equipmentInspectionReport.create({ data: {
          inspectionId: inspection.id, revision: 2, phase: 'return', evidence: {}, submittedBy: renter.id,
          decidedBy: customer.id, decidedAt: new Date(), decision: 'acknowledged',
        } });
        return tx.damageClaim.create({ data: {
          bookingId: rental.id, inspectionId: inspection.id, reportRevision: 2, depositOrderId: order.id,
          depositMinor: order.amountMinor, proposedMinor: deductionMinor, reason: 'Deposit decision for the acknowledged return.',
        } });
      });
    }
    const claimPath = (claimId: string) => base + 'admin/damage-claims/' + claimId;
    async function resolveDamageClaim(claimId: string, mismatchedDepositId?: string) {
      const acceptedClaim = await fetch(base + 'damage-claims/' + claimId + '/respond', {
        method: 'POST', headers: customer.headers, body: JSON.stringify({ response: 'accepted' }),
      });
      assert.equal(acceptedClaim.status, 200);
      const resolve = () => fetch(claimPath(claimId) + '/resolve', {
        method: 'POST', headers: admin.headers, body: JSON.stringify({ approveDeduction: true, reason: 'Approve the reviewed deposit allocation.' }),
      });
      if (mismatchedDepositId) {
        const row = await deps.db.damageClaim.findUniqueOrThrow({ where: { id: claimId } });
        assert.ok(row.depositOrderId);
        await swapPayHereCaptures(row.depositOrderId, mismatchedDepositId);
        const rejected = await resolve();
        assert.equal(rejected.status, 409);
        assert.equal((await rejected.json()).code, 'DEPOSIT_NOT_ELIGIBLE');
        assert.equal((await deps.db.damageClaim.findUniqueOrThrow({ where: { id: claimId } })).reservationId, null);
        await swapPayHereCaptures(row.depositOrderId, mismatchedDepositId);
      }
      const resolved = await resolve();
      assert.equal(resolved.status, 200);
      return resolved.json();
    }
    const fund = { kind: 'reserved', currency: 'LKR', purpose: 'deposit' } as const;
    const reserveAccount = (claimId: string, recipient: 'customer' | 'provider') => deps.db.financialAccount.findFirstOrThrow({
      where: { ...fund, scope: 'sandbox:damage:' + claimId + ':' + recipient },
    });

    const deductionMinor = 30000;
    const claim = await createDamageClaim(deductionMinor);
    const damagePath = claimPath(claim.id);
    const executeDamage = (actor = admin) => fetch(damagePath + '/stripe-refund', { method: 'POST', headers: actor.headers, body: '{}' });
    const readDamage = () => fetch(damagePath + '/stripe-refund', admin);
    assert.equal((await executeDamage(customer)).status, 403);
    assert.equal((await (await executeDamage(old)).json()).code, 'RECENT_LOGIN_REQUIRED');
    assert.equal((await (await executeDamage()).json()).code, 'STRIPE_REFUND_NOT_ELIGIBLE');
    assert.equal((await (await readDamage()).json()).execution, null);
    assert.equal((await resolveDamageClaim(claim.id)).refundMinor, damageRefundMinor);
    const customerReserve = await reserveAccount(claim.id, 'customer');
    const providerReserve = await reserveAccount(claim.id, 'provider');
    unmatchedRefunds.set('pi_damage', 20000);
    const mismatchedDamage = await executeDamage();
    assert.equal(mismatchedDamage.status, 409);
    assert.equal((await mismatchedDamage.json()).code, 'STRIPE_REFUND_NOT_ELIGIBLE');
    assert.equal((await (await readDamage()).json()).execution, null);
    assert.deepEqual(submissions, ['pi_service', 'pi_deposit']);
    assert.equal(await postedBalance(deps.db, customerReserve.id), BigInt(damageRefundMinor));
    assert.equal(await postedBalance(deps.db, providerReserve.id), BigInt(deductionMinor));
    unmatchedRefunds.delete('pi_damage');
    assert.equal((await (await executeDamage()).json()).state, 'uncertain');
    assert.equal(await postedBalance(deps.db, customerReserve.id), BigInt(damageRefundMinor));
    const damageSettlement = await (await executeDamage()).json();
    assert.equal(damageSettlement.state, 'succeeded');
    assert.equal(damageSettlement.claimId, claim.id);
    assert.equal(damageSettlement.amountMinor, damageRefundMinor);
    assert.equal(((await refundReceipt(damageSettlement.id)).snapshot as { refundContext: string }).refundContext, 'deposit_claim');
    assert.deepEqual(await (await executeDamage()).json(), damageSettlement);
    assert.deepEqual((await (await readDamage()).json()).execution, damageSettlement);
    assert.deepEqual(submissions, ['pi_service', 'pi_deposit', 'pi_damage']);
    assert.equal(await postedBalance(deps.db, customerReserve.id), 0n);
    assert.equal(await postedBalance(deps.db, providerReserve.id), BigInt(deductionMinor));
    await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${stripeGatewayKey}`);
    const damageAudit = await (await audited('stripe', damageSettlement.id)).json();
    assert.deepEqual(damageAudit.checks, verifiedChecks);
    assert.equal(damageAudit.passed, true);
    try {
      unmatchedRefunds.set('pi_damage', 1000);
      assert.deepEqual(await (await audited('stripe', damageSettlement.id)).json(), {
        ...damageAudit, providerStatus: 'unconfirmed', passed: false,
      });
    } finally {
      unmatchedRefunds.delete('pi_damage');
    }
    assert.equal((await dashboard(renter)).settled.refundedMinor, String(damageRefundMinor));
    const participantView = await fetch(base + 'bookings/' + claim.bookingId + '/damage-claim', customer);
    assert.equal((await participantView.json()).claim.stripeRefundState, 'succeeded');

    // Simulate the next gateway rate-limit window after the cancellation scenario.
    const gatewayKey = createHmac('sha256', Buffer.from(config.AUTH_JWT_SECRET, 'hex')).update('payhere').digest('hex');
    await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${gatewayKey}`);

    const payHereClaimPath = (claimId: string) => claimPath(claimId) + '/payhere-refund';
    const executePayHereClaim = (claimId: string, actor = admin) => fetch(payHereClaimPath(claimId), {
      method: 'POST', headers: actor.headers, body: '{}',
    });
    const beforeDeposit = payHereReads;
    const partial = await createDamageClaim(deductionMinor, '320025071279');
    assert.equal((await resolveDamageClaim(partial.id)).refundMinor, damageRefundMinor);
    assert.equal((await (await executePayHereClaim(partial.id)).json()).code, 'PAYHERE_PARTIAL_REFUND_UNAVAILABLE');
    assert.equal(await postedBalance(deps.db, (await reserveAccount(partial.id, 'customer')).id), BigInt(damageRefundMinor));
    assert.equal(await postedBalance(deps.db, (await reserveAccount(partial.id, 'provider')).id), BigInt(deductionMinor));
    assert.equal((await (await executePayHereClaim(claim.id)).json()).code, 'PAYHERE_REFUND_NOT_ELIGIBLE');

    const full = await createDamageClaim(0, '320025071280');
    assert.equal((await executePayHereClaim(full.id, customer)).status, 403);
    assert.equal((await (await executePayHereClaim(full.id)).json()).code, 'PAYHERE_REFUND_NOT_ELIGIBLE');
    assert.equal(payHereReads, beforeDeposit);
    assert.equal(payHereSubmissions, 1);
    assert.ok(partial.depositOrderId);
    assert.equal((await resolveDamageClaim(full.id, partial.depositOrderId)).refundMinor, 150001);
    const fullReserve = await reserveAccount(full.id, 'customer');
    payHereStatus = 'RECEIVED';
    payHereMethod = 'FRIMI';
    providerRefundId = firstProviderRefundId + 1;
    assert.equal((await (await executePayHereClaim(full.id)).json()).code, 'PAYHERE_CARD_PAYMENT_REQUIRED');
    assert.equal((await (await fetch(payHereClaimPath(full.id), admin)).json()).execution, null);
    assert.equal(payHereSubmissions, 1);

    payHereMethod = 'VISA';
    const pending = await (await executePayHereClaim(full.id)).json();
    assert.equal(pending.state, 'pending');
    assert.equal(pending.claimId, full.id);
    assert.equal(pending.amountMinor, 150001);
    assert.equal(await postedBalance(deps.db, fullReserve.id), 150001n);
    payHereStatus = 'REFUNDED';
    const confirmed = await (await executePayHereClaim(full.id)).json();
    assert.equal(confirmed.state, 'succeeded');
    assert.deepEqual(await (await executePayHereClaim(full.id)).json(), confirmed);
    assert.deepEqual((await (await fetch(payHereClaimPath(full.id), admin)).json()).execution, confirmed);
    assert.equal(payHereSubmissions, 2);
    assert.equal(await postedBalance(deps.db, fullReserve.id), 0n);
    assert.equal((await dashboard(renter)).settled.refundedMinor, String(damageRefundMinor + 150001));
    const depositView = await (await fetch(base + 'bookings/' + full.bookingId + '/damage-claim', customer)).json();
    assert.equal(depositView.claim.payHereRefundState, 'succeeded');

    const arbitrationAdmin = await fixture('admin');
    const arbitrationProvider = await fixture('artist');
    const reviewedAt = new Date();
    const destination = { userId: arbitrationProvider.id, revision: 1, accountLast4: '1234', sealedDetails: 'fixture', status: 'approved' };
    await deps.db.payoutDestination.create({ data: destination });
    await deps.db.payoutDestinationVersion.create({ data: {
      ...destination, reviewerId: arbitrationAdmin.id, reviewedAt, reviewReason: 'Verified fixture payout destination.',
    } });
    await deps.db.verificationCase.create({ data: {
      providerId: arbitrationProvider.id, kind: 'artist', requestKey: randomUUID(), version: 1,
      subject: 'Arbitration provider identity', body: 'Verified fixture provider identity documents.',
      status: 'approved', createdAt: reviewedAt, decidedBy: arbitrationAdmin.id, decidedAt: reviewedAt, reason: 'Independent fixture identity review.',
    } });

    async function arbitration(refundMinor: number, gateway: 'stripe' | 'payhere' | 'mixed' = 'stripe') {
      const booking = await deps.db.booking.create({ data: {
        customerId: customer.id, providerId: arbitrationProvider.id, requestKey: randomUUID(), requestDigest: '0'.repeat(64),
        targetKind: 'gig', targetId: randomUUID(), targetVersion: 1, startsAt, holdExpiresAt: startsAt,
        endsAt: new Date(startsAt.getTime() + 3600_000), agreedAt: reviewedAt, snapshot: {},
      } });
      bookingIds.push(booking.id);
      const quotation = await deps.db.bookingQuotation.create({ data: {
        bookingId: booking.id, version: 1, authorId: arbitrationProvider.id, lines: [], terms: 'Fixture agreement.', totalMinor: 300002,
      } });
      const artifact = JSON.stringify({ version: 1, currency: 'LKR', totalMinor: 300002, serviceAdvanceMinor: 150001, depositMinor: 0 });
      await deps.db.bookingAgreement.create({ data: {
        bookingId: booking.id, quotationId: quotation.id, artifact, digest: createHash('sha256').update(artifact).digest('hex'),
      } });
      const orders = [];
      let remaining = refundMinor;
      for (const purpose of ['advance', 'balance'] as const) {
        const order = await deps.db.$transaction(async tx => {
          const order = await tx.paymentOrder.create({ data: { bookingId: booking.id, purpose, amountMinor: 150001, status: 'paid' } });
          const intent = 'pi_arbitration_' + order.id.replaceAll('-', '');
          if (gateway === 'payhere' || gateway === 'mixed' && purpose === 'balance') await payHereCapture(tx, order, String(nextPayHerePaymentId++));
          else {
            await stripeCapture(tx, order, intent);
            refundAmounts.set(intent, Math.min(remaining, order.amountMinor));
          }
          remaining -= Math.min(remaining, order.amountMinor);
          return order;
        });
        orders.push(order);
      }
      const dispute = await fetch(base + 'bookings/' + booking.id + '/disputes', {
        method: 'POST', headers: customer.headers, body: JSON.stringify({ subject: 'Booking payment review', body: 'Please review the captured service payments for this booking.' }),
      });
      assert.equal(dispute.status, 200);
      const disputeId = (await dispute.json()).id;
      const mode = refundMinor === 300002 ? 'refund' : refundMinor === 0 ? 'provider' : 'split';
      const decision = await fetch(base + 'admin/disputes/' + disputeId + '/decisions', {
        method: 'POST', headers: arbitrationAdmin.headers,
        body: JSON.stringify({ mode, expectedHeldMinor: 300002, refundMinor, destinationRevision: 300002 - refundMinor > 15000 ? 1 : null,
          reason: 'Reviewed the captured payments and approved this allocation.', evidenceReviewed: true }),
      });
      assert.equal(decision.status, 200, await decision.clone().text());
      return { decision: await decision.json(), orders, bookingId: booking.id };
    }
    const arbitrationPath = (id: string, orderId: string) => base + 'admin/arbitrations/' + id + '/items/' + orderId + '/stripe-refund';
    const executeArbitration = (id: string, orderId: string, actor = arbitrationAdmin) => fetch(arbitrationPath(id, orderId), {
      method: 'POST', headers: actor.headers, body: '{}',
    });
    const reserveBalance = async (id: string, recipient: string) => {
      const account = await deps.db.financialAccount.findFirstOrThrow({
        where: { scope: 'sandbox:arbitration:' + id + ':' + recipient, purpose: 'service', kind: 'reserved' },
      });
      return postedBalance(deps.db, account.id);
    };
    const split = await arbitration(200001);
    const [first, second] = split.orders;
    assert.ok(first && second);
    assert.equal((await executeArbitration(split.decision.id, first.id, customer)).status, 403);
    assert.equal((await (await executeArbitration(split.decision.id, first.id, old)).json()).code, 'RECENT_LOGIN_REQUIRED');
    assert.equal((await executeArbitration(split.decision.id, advance.id)).status, 404);
    const initialView = await fetch(base + 'arbitrations/' + split.decision.id, customer);
    assert.ok((await initialView.json()).refundItems.every((item: { stripeRefundState: string | null }) => item.stripeRefundState === null));
    const initialExecutions = await Promise.all(split.orders.map(order => executeArbitration(split.decision.id, order.id)));
    assert.ok((await Promise.all(initialExecutions.map(response => response.json()))).every(value => value.state === 'uncertain'));
    assert.equal(await reserveBalance(split.decision.id, 'customer'), 200001n);
    const settlements = await Promise.all([first, second, first].map(order => executeArbitration(split.decision.id, order.id)));
    assert.ok((await Promise.all(settlements.map(response => response.json()))).every(value => value.state === 'succeeded' || value.state === 'processing'));
    assert.equal(await reserveBalance(split.decision.id, 'customer'), 0n);
    assert.equal(await reserveBalance(split.decision.id, 'fee'), BigInt(split.decision.feeMinor));
    assert.equal(await reserveBalance(split.decision.id, 'provider'), BigInt(split.decision.payoutMinor));
    const saved = await (await executeArbitration(split.decision.id, first.id)).json();
    assert.equal(saved.arbitrationId, split.decision.id);
    assert.deepEqual((await (await fetch(arbitrationPath(split.decision.id, first.id), arbitrationAdmin)).json()).execution, saved);
    const finalView = await (await fetch(base + 'arbitrations/' + split.decision.id, customer)).json();
    assert.ok(finalView.refundItems.every((item: { stripeRefundState: string }) => item.stripeRefundState === 'succeeded'));
    assert.equal((await fetch(base + 'arbitrations/' + split.decision.id, outsider)).status, 404);
    const arbitrationRows = await deps.db.stripeRefundExecution.findMany({ where: { arbitrationId: split.decision.id }, include: { settlement: true } });
    assert.equal(arbitrationRows.length, 2);
    assert.deepEqual(arbitrationRows.map(row => row.amountMinor).sort((a, b) => a - b), [50000, 150001]);
    assert.ok(arbitrationRows.every(row => row.settlement?.source === 'stripe.test.refund.settle'));
    for (const row of arbitrationRows) {
      const receipt = await refundReceipt(row.id);
      assert.equal(receipt.sourceId, row.settlementId);
      assert.deepEqual(receipt.snapshot, {
        version: 2, kind: 'receipt', issuedAt: row.settlement!.postedAt!.toISOString(),
        orderId: row.orderId, purpose: row.orderId === first.id ? 'advance' : 'balance',
        amountMinor: row.amountMinor, gateway: 'Stripe', disposition: 'refunded',
        refundExecutionId: row.id, journalId: row.settlementId, refundContext: 'arbitration',
      });
    }
    assert.equal((await dashboard(arbitrationProvider)).settled.refundedMinor, '200001');

    const complete = await arbitration(300002);
    for (const order of complete.orders) {
      assert.equal((await (await executeArbitration(complete.decision.id, order.id)).json()).state, 'uncertain');
      assert.equal((await (await executeArbitration(complete.decision.id, order.id)).json()).state, 'succeeded');
    }
    assert.equal(await reserveBalance(complete.decision.id, 'customer'), 0n);
    assert.equal(await deps.db.stripeRefundExecution.count({ where: { arbitrationId: complete.decision.id } }), 2);
    const completedAllocation = () => fetch(base + 'arbitrations/' + complete.decision.id, customer).then(response => response.json());
    assert.equal((await completedAllocation()).execution, 'settled');
    const mismatchedRefund = await deps.db.stripeRefundExecution.findFirstOrThrow({ where: { arbitrationId: complete.decision.id } });
    const beforeMismatch = BigInt((await dashboard(arbitrationProvider)).settled.refundedMinor);
    try {
      await deps.db.stripeRefundExecution.update({
        where: { id: mismatchedRefund.id }, data: { amountMinor: mismatchedRefund.amountMinor - 1 },
      });
      assert.equal((await completedAllocation()).execution, 'review_required');
      assert.equal(BigInt((await dashboard(arbitrationProvider)).settled.refundedMinor),
        beforeMismatch - BigInt(mismatchedRefund.amountMinor));
    } finally {
      await deps.db.stripeRefundExecution.update({
        where: { id: mismatchedRefund.id }, data: { amountMinor: mismatchedRefund.amountMinor },
      });
    }
    assert.equal((await completedAllocation()).execution, 'settled');
    assert.equal(BigInt((await dashboard(arbitrationProvider)).settled.refundedMinor), beforeMismatch);
    const providerOnly = await arbitration(0);
    const countBeforeZero = submissions.length;
    for (const order of providerOnly.orders) {
      assert.equal((await (await executeArbitration(providerOnly.decision.id, order.id)).json()).code, 'STRIPE_REFUND_NOT_ELIGIBLE');
    }
    assert.equal(submissions.length, countBeforeZero);
    assert.equal(await reserveBalance(providerOnly.decision.id, 'provider'), BigInt(providerOnly.decision.payoutMinor));

    const feeAward = await arbitration(290002);
    assert.equal(feeAward.decision.feeMinor, 10000);
    assert.equal(feeAward.decision.payoutMinor, 0);
    const feePath = base + 'admin/arbitrations/' + feeAward.decision.id + '/stripe-fee';
    const feeAuditPath = feePath + '/audit';
    const settleFee = (actor = arbitrationAdmin) => fetch(feePath, { method: 'POST', headers: actor.headers, body: '{}' });
    assert.equal((await settleFee(customer)).status, 403);
    assert.equal((await fetch(feeAuditPath)).status, 401);
    assert.equal((await fetch(feeAuditPath, customer)).status, 403);
    assert.equal((await fetch(feeAuditPath, arbitrationAdmin)).status, 404);
    assert.equal((await (await settleFee(old)).json()).code, 'RECENT_LOGIN_REQUIRED');
    assert.equal((await settleFee()).status, 409);
    const refundAdmin = await fixture('admin');
    for (const order of feeAward.orders) {
      assert.equal((await (await executeArbitration(feeAward.decision.id, order.id, refundAdmin)).json()).state, 'uncertain');
      assert.equal((await (await executeArbitration(feeAward.decision.id, order.id, refundAdmin)).json()).state, 'succeeded');
    }
    feeEvidenceUnavailable = true;
    assert.deepEqual(await (await settleFee()).json(), { evidence: 'unavailable', settlement: null });
    assert.equal(await reserveBalance(feeAward.decision.id, 'fee'), 10000n);
    feeEvidenceUnavailable = false;
    const holdPath = base + 'admin/bookings/' + feeAward.bookingId + '/holds';
    const hold = async (expectedRevision: number, held: boolean) => fetch(holdPath, {
      method: 'POST', headers: arbitrationAdmin.headers, body: JSON.stringify({ expectedRevision, held, reason: 'Review the retained arbitration fee.' }),
    });
    assert.equal((await hold(0, true)).status, 200);
    assert.equal((await settleFee()).status, 409);
    assert.equal((await hold(1, false)).status, 200);
    const beforeFee = await dashboard(arbitrationProvider);
    const feeResults = await Promise.all([settleFee(), settleFee()]);
    assert.ok(feeResults.every(response => response.status === 200));
    const [fee, duplicateFee] = await Promise.all(feeResults.map(response => response.json()));
    assert.deepEqual(fee, duplicateFee);
    assert.equal(fee.evidence, 'verified');
    assert.equal(fee.settlement.state, 'settled');
    assert.equal(fee.settlement.amountMinor, 10000);
    assert.equal(await reserveBalance(feeAward.decision.id, 'fee'), 0n);
    assert.deepEqual((await (await fetch(feePath, arbitrationAdmin)).json()).settlement, fee.settlement);
    const feeView = () => fetch(base + 'arbitrations/' + feeAward.decision.id, customer).then(response => response.json());
    assert.equal((await feeView()).execution, 'settled');
    assert.equal((await feeView()).stripeFeeState, 'settled');
    assert.equal((await dashboard(arbitrationProvider)).settled.feeRevenueMinor, '10000');
    assert.equal((await dashboard(arbitrationProvider)).settled.paidOutMinor, beforeFee.settled.paidOutMinor);
    feeEvidenceUnavailable = true;
    const feeChecks = {
      administratorsOutsideBooking: true, recordedCaptureAndRefunds: true, feeOnlyAllocation: true,
      originalPosting: true, currentReserve: true, reversalPosting: null,
    };
    const readsBeforeAudit = feeProviderReads;
    const audit = await fetch(feeAuditPath, arbitrationAdmin);
    assert.equal(audit.status, 200);
    assert.equal(audit.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await audit.json(), { environment: 'sandbox', state: 'settled', passed: true, checks: feeChecks });
    assert.equal(feeProviderReads, readsBeforeAudit);
    const feeRow = { where: { arbitrationId: feeAward.decision.id } };
    await deps.db.stripeArbitrationFeeSettlement.update({ ...feeRow, data: { amountMinor: 10001 } });
    try {
      const mismatch = await (await fetch(feeAuditPath, arbitrationAdmin)).json();
      assert.equal(mismatch.passed, false);
      assert.equal(mismatch.checks.originalPosting, false);
      assert.equal((await feeView()).stripeFeeState, 'review_required');
      assert.equal((await feeView()).execution, 'review_required');
      assert.equal((await dashboard(arbitrationProvider)).settled.feeRevenueMinor, beforeFee.settled.feeRevenueMinor);
    } finally {
      await deps.db.stripeArbitrationFeeSettlement.update({ ...feeRow, data: { amountMinor: 10000 } });
    }
    assert.deepEqual(await (await settleFee()).json(), { evidence: 'unavailable', settlement: fee.settlement });
    feeEvidenceUnavailable = false;
    feeChargeDisputed = true;
    const reversedFee = await (await settleFee()).json();
    assert.equal(reversedFee.evidence, 'review_required');
    assert.equal(reversedFee.settlement.state, 'review_required');
    assert.ok(reversedFee.settlement.reversalJournalId);
    assert.deepEqual(await (await settleFee()).json(), reversedFee);
    assert.equal(await reserveBalance(feeAward.decision.id, 'fee'), 10000n);
    assert.equal((await feeView()).execution, 'review_required');
    assert.equal((await dashboard(arbitrationProvider)).settled.feeRevenueMinor, '0');
    assert.equal(await deps.db.payoutOrder.count({ where: { arbitrationId: feeAward.decision.id } }), 0);
    const readsBeforeReversalAudit = feeProviderReads;
    assert.deepEqual(await (await fetch(feeAuditPath, arbitrationAdmin)).json(), {
      environment: 'sandbox', state: 'reversed', passed: true, checks: { ...feeChecks, reversalPosting: true },
    });
    assert.equal(feeProviderReads, readsBeforeReversalAudit);

    const payHereAdmin = await fixture('admin');
    const payHereArbitrationPath = (id: string, orderId: string) => arbitrationPath(id, orderId).replace(/stripe-refund$/, 'payhere-refund');
    const executePayHereArbitration = (id: string, orderId: string, actor = payHereAdmin) => fetch(payHereArbitrationPath(id, orderId), {
      method: 'POST', headers: actor.headers, body: '{}',
    });
    async function selectPayHerePayment(orderId: string) {
      const attempt = await deps.db.payHereAttempt.findUniqueOrThrow({
        where: { orderId }, include: { events: { where: { statusCode: '2' } } },
      });
      payHereAttemptId = attempt.id;
      activePayHerePaymentId = attempt.events[0]!.reportedPaymentId;
      payHereStatus = 'RECEIVED';
      payHereMethod = 'VISA';
      providerRefundId++;
      await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${gatewayKey}`);
    }
    const payHereFull = await arbitration(300002, 'payhere');
    const firstPayHereOrder = payHereFull.orders[0]!;
    const beforePayHereArbitration = await dashboard(arbitrationProvider);
    const initialPayHereSubmissions = payHereSubmissions;
    assert.equal((await executePayHereArbitration(payHereFull.decision.id, firstPayHereOrder.id, customer)).status, 403);
    assert.equal((await (await executePayHereArbitration(payHereFull.decision.id, firstPayHereOrder.id, old)).json()).code, 'RECENT_LOGIN_REQUIRED');
    assert.equal((await executePayHereArbitration(payHereFull.decision.id, advance.id)).status, 404);
    assert.equal((await (await executeArbitration(payHereFull.decision.id, firstPayHereOrder.id)).json()).code, 'STRIPE_REFUND_NOT_ELIGIBLE');
    await selectPayHerePayment(firstPayHereOrder.id);
    payHereMethod = 'FRIMI';
    assert.equal((await (await executePayHereArbitration(payHereFull.decision.id, firstPayHereOrder.id)).json()).code, 'PAYHERE_CARD_PAYMENT_REQUIRED');
    assert.equal(payHereSubmissions, initialPayHereSubmissions);
    assert.equal((await (await fetch(payHereArbitrationPath(payHereFull.decision.id, firstPayHereOrder.id), payHereAdmin)).json()).execution, null);
    const payHerePartial = await arbitration(200001, 'payhere');
    const partialSource = payHerePartial.orders.find(order => order.purpose === 'balance')!;
    const readsBeforePartial = payHereReads;
    assert.equal((await (await executePayHereArbitration(payHerePartial.decision.id, partialSource.id)).json()).code, 'PAYHERE_PARTIAL_REFUND_UNAVAILABLE');
    assert.equal(payHereReads, readsBeforePartial);
    assert.equal(await reserveBalance(payHerePartial.decision.id, 'customer'), 200001n);

    for (const order of payHereFull.orders) {
      await selectPayHerePayment(order.id);
      if (order.id === firstPayHereOrder.id) {
        let refundReceived!: () => void;
        let releaseRefund!: () => void;
        const received = new Promise<void>(resolve => { refundReceived = resolve; });
        payHereResponseGate = new Promise<void>(resolve => { releaseRefund = resolve; });
        payHereSubmitted = refundReceived;
        const sending = executePayHereArbitration(payHereFull.decision.id, order.id);
        await Promise.race([received, sending.then(async response => assert.fail(await response.clone().text()))]);
        try {
          assert.equal((await (await executePayHereArbitration(payHereFull.decision.id, order.id)).json()).state, 'uncertain');
        } finally { releaseRefund(); }
        assert.equal((await (await sending).json()).state, 'pending');
        payHereResponseGate = undefined;
        payHereSubmitted = undefined;
      } else {
        assert.equal((await (await executePayHereArbitration(payHereFull.decision.id, order.id)).json()).state, 'pending');
      }
      payHereStatus = 'REFUND PROCESSING';
      assert.equal((await (await executePayHereArbitration(payHereFull.decision.id, order.id)).json()).state, 'pending');
      payHereStatus = 'REFUNDED';
      const settled = await (await executePayHereArbitration(payHereFull.decision.id, order.id)).json();
      assert.equal(settled.state, 'succeeded');
      assert.equal(settled.arbitrationId, payHereFull.decision.id);
      assert.deepEqual(await (await executePayHereArbitration(payHereFull.decision.id, order.id)).json(), settled);
    }
    assert.equal(payHereSubmissions - initialPayHereSubmissions, 2);
    assert.equal(await reserveBalance(payHereFull.decision.id, 'customer'), 0n);
    const payHereView = await (await fetch(base + 'arbitrations/' + payHereFull.decision.id, customer)).json();
    assert.equal(payHereView.execution, 'settled');
    assert.ok(payHereView.refundItems.every((item: { payHereRefundState: string }) => item.payHereRefundState === 'succeeded'));
    const payHereRows = await deps.db.payHereRefundExecution.findMany({ where: { arbitrationId: payHereFull.decision.id }, include: { settlement: true } });
    assert.equal(payHereRows.length, 2);
    assert.ok(payHereRows.every(row => row.settlement?.source === 'payhere.sandbox.refund.settle'));
    assert.equal(BigInt((await dashboard(arbitrationProvider)).settled.refundedMinor) - BigInt(beforePayHereArbitration.settled.refundedMinor), 300002n);

    const uncertainPayHere = await arbitration(150001, 'payhere');
    const uncertainSource = uncertainPayHere.orders.find(order => order.purpose === 'advance')!;
    const zeroSource = uncertainPayHere.orders.find(order => order.purpose === 'balance')!;
    assert.equal((await (await executePayHereArbitration(uncertainPayHere.decision.id, zeroSource.id)).json()).code, 'PAYHERE_REFUND_NOT_ELIGIBLE');
    await selectPayHerePayment(uncertainSource.id);
    losePayHereResponse = true;
    const beforeSubmission = await databaseNow(deps.db);
    const uncertain = await serverClock(120_000, async () =>
      (await executePayHereArbitration(uncertainPayHere.decision.id, uncertainSource.id)).json());
    assert.equal(uncertain.state, 'uncertain');
    const submittedAt = new Date(uncertain.createdAt);
    const uncertainAt = new Date(uncertain.updatedAt);
    assert.ok(submittedAt >= beforeSubmission && submittedAt <= uncertainAt && uncertainAt <= await databaseNow(deps.db));
    const afterUncertainSubmission = payHereSubmissions;
    assert.deepEqual(await (await executePayHereArbitration(uncertainPayHere.decision.id, uncertainSource.id)).json(), uncertain);
    assert.equal(payHereSubmissions, afterUncertainSubmission);
    assert.equal(await reserveBalance(uncertainPayHere.decision.id, 'customer'), 150001n);

    const recoveryAdmin = await fixture('admin');
    const recoveryPath = (id: string) => base + 'admin/payhere-refund-executions/' + id;
    const recoveryCommand = { requestKey: randomUUID(), expectedUpdatedAt: uncertain.updatedAt, reason: 'Reconcile the full refund after a lost gateway response.' };
    const recoverPayHere = (id: string, command = recoveryCommand, actor = recoveryAdmin) => fetch(recoveryPath(id) + '/recover', {
      method: 'POST', headers: actor.headers, body: JSON.stringify(command),
    });
    const resetPayHereLimit = () => deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${gatewayKey}`);
    assert.equal((await recoverPayHere(uncertain.id, recoveryCommand, customer)).status, 403);
    assert.equal((await (await recoverPayHere(uncertain.id, recoveryCommand, old)).json()).code, 'RECENT_LOGIN_REQUIRED');
    assert.equal((await recoverPayHere(uncertain.id, recoveryCommand, { ...recoveryAdmin, headers: { ...recoveryAdmin.headers, Origin: 'https://other.test' } })).status, 403);
    assert.equal((await recoverPayHere(uncertain.id, recoveryCommand, { ...recoveryAdmin, headers: { ...recoveryAdmin.headers, 'X-CSRF-Token': 'incorrect' } })).status, 403);
    assert.equal((await recoverPayHere(uncertain.id, { ...recoveryCommand, reason: 'short' })).status, 400);
    assert.equal((await recoverPayHere(randomUUID())).status, 404);
    assert.equal((await fetch(recoveryPath(uncertain.id) + '/recovery', customer)).status, 403);
    assert.equal((await (await fetch(recoveryPath(uncertain.id) + '/recovery', recoveryAdmin)).json()).recovery, null);
    const readsBeforeStale = payHereReads;
    assert.equal((await (await recoverPayHere(uncertain.id, { ...recoveryCommand, expectedUpdatedAt: new Date(0).toISOString() })).json()).code, 'PAYHERE_RECOVERY_NOT_ELIGIBLE');
    assert.equal(payHereReads, readsBeforeStale);
    for (const scenario of ['captured', 'wrong_payment', 'non_card', 'wrong_amount', 'chargeback']) {
      await resetPayHereLimit();
      const originalPaymentId = activePayHerePaymentId;
      payHereStatus = scenario === 'captured' ? 'RECEIVED' : scenario === 'chargeback' ? 'CHARGEBACKED' : 'REFUNDED';
      if (scenario === 'wrong_payment') activePayHerePaymentId = '999999999999';
      if (scenario === 'non_card') payHereMethod = 'FRIMI';
      if (scenario === 'wrong_amount') payHereAmount = '1500.00';
      const rejected = await recoverPayHere(uncertain.id);
      assert.equal((await rejected.json()).code, 'PAYHERE_REFUND_NOT_CONFIRMED', scenario);
      activePayHerePaymentId = originalPaymentId;
      payHereMethod = 'VISA';
      payHereAmount = '1500.01';
      assert.equal(await reserveBalance(uncertainPayHere.decision.id, 'customer'), 150001n);
      assert.equal(await deps.db.payHereRefundRecovery.count({ where: { executionId: uncertain.id } }), 0);
    }
    await resetPayHereLimit();
    payHereStatus = 'REFUNDED';
    const beforePayHereRecovery = BigInt((await dashboard(arbitrationProvider)).settled.refundedMinor);
    const beforeRecovery = await databaseNow(deps.db);
    const recoveredResponses = await serverClock(-120_000, () =>
      Promise.all([recoverPayHere(uncertain.id), recoverPayHere(uncertain.id)]));
    for (const response of recoveredResponses) assert.equal(response.status, 200, await response.clone().text());
    const recoveries = await Promise.all(recoveredResponses.map(response => response.json()));
    assert.deepEqual(recoveries[0], recoveries[1]);
    const recovery = recoveries[0];
    assert.equal(recovery.actorId, recoveryAdmin.id);
    assert.equal(recovery.paymentId, activePayHerePaymentId);
    assert.equal(recovery.amountMinor, 150001);
    const observedAt = new Date(recovery.observedAt);
    const recoveredAt = new Date(recovery.createdAt);
    assert.ok(observedAt >= beforeRecovery && observedAt <= recoveredAt && recoveredAt <= await databaseNow(deps.db));
    assert.deepEqual(await (await recoverPayHere(uncertain.id)).json(), recovery);
    assert.deepEqual((await (await fetch(recoveryPath(uncertain.id) + '/recovery', recoveryAdmin)).json()).recovery, recovery);
    assert.equal((await (await recoverPayHere(uncertain.id, { ...recoveryCommand, reason: 'Changed reason for the recorded command.' })).json()).code, 'REQUEST_KEY_REUSED');
    assert.equal((await (await recoverPayHere(uncertain.id, { ...recoveryCommand, requestKey: randomUUID() })).json()).code, 'REQUEST_KEY_REUSED');
    const recoveredExecution = await deps.db.payHereRefundExecution.findUniqueOrThrow({ where: { id: uncertain.id }, include: { settlement: true } });
    assert.equal(recoveredExecution.status, 'succeeded');
    assert.equal(recoveredExecution.providerRefundId, null);
    assert.equal(recoveredExecution.settlementId, recovery.journalId);
    assert.equal(recoveredExecution.updatedAt.toISOString(), recovery.createdAt);
    assert.equal(recoveredExecution.settlement?.reference, 'recovery:' + uncertain.id);
    assert.equal(BigInt((await dashboard(arbitrationProvider)).settled.refundedMinor),
      beforePayHereRecovery + BigInt(recoveredExecution.amountMinor));
    await resetPayHereLimit();
    assert.deepEqual(await (await audited('payhere', uncertain.id)).json(), {
      ...payHereEvidence, executionId: uncertain.id, source: 'audited_recovery',
    });
    await resetPayHereLimit();
    payHereStatus = 'REFUND PROCESSING';
    const recoveryAuditReader = await fixture('admin');
    const freshRecoveryAudit = await fetch(auditPath('payhere', uncertain.id), recoveryAuditReader);
    assert.equal(freshRecoveryAudit.status, 200, await freshRecoveryAudit.clone().text());
    assert.deepEqual(await freshRecoveryAudit.json(), {
      ...payHereEvidence, executionId: uncertain.id, source: 'audited_recovery', providerStatus: 'unconfirmed', passed: false,
    });
    payHereStatus = 'REFUNDED';
    const recoveredReceipt = await refundReceipt(uncertain.id);
    assert.equal(recoveredReceipt.sourceId, recovery.journalId);
    // Rebuild a synthetic receipt using the routine shared by the trigger and historical backfill.
    await deps.db.$transaction(async tx => {
      const where = { bookingId: recoveredReceipt.bookingId, kind: 'receipt' as const, sourceId: recovery.journalId };
      const rebuild = (amountAdjustment: number) => tx.$queryRaw`
        SELECT record_sandbox_refund_receipt(
          id, order_id, settlement_id, amount_minor + ${amountAdjustment}::integer, 'payhere', damage_claim_id,
          arbitration_id, COALESCE(provider_refund_id, 'recovery:' || id::text)
        )::text FROM payhere_refund_executions WHERE id = ${uncertain.id}::uuid
      `;
      await tx.bookingDocument.delete({ where: { id: recoveredReceipt.id } });
      await rebuild(1);
      assert.equal(await tx.bookingDocument.count({ where }), 0);
      await rebuild(0);
      await rebuild(0);
      const matches = await tx.bookingDocument.findMany({ where });
      assert.equal(matches.length, 1);
      assert.deepEqual(matches[0]!.snapshot, recoveredReceipt.snapshot);
    });
    assert.equal(await reserveBalance(uncertainPayHere.decision.id, 'customer'), 0n);
    assert.equal(await deps.db.payHereRefundRecovery.count({ where: { executionId: uncertain.id } }), 1);
    await assert.rejects(deps.db.$executeRaw`
      UPDATE payhere_refund_recoveries SET payment_id = '999999999999' WHERE execution_id = ${uncertain.id}::uuid
    `, error => hasJournalSqlState(error, '23514'));
    await assert.rejects(deps.db.$executeRaw`
      DELETE FROM payhere_refund_recoveries WHERE execution_id = ${uncertain.id}::uuid
    `, error => hasJournalSqlState(error, '23514'));
    assert.equal(payHereSubmissions, afterUncertainSubmission);
    assert.equal((await (await executePayHereArbitration(uncertainPayHere.decision.id, uncertainSource.id)).json()).state, 'succeeded');
    assert.equal((await (await fetch(base + 'arbitrations/' + uncertainPayHere.decision.id, customer)).json()).refundItems.find((item: { orderId: string }) => item.orderId === uncertainSource.id).payHereRefundState, 'succeeded');
    assert.equal((await (await recoverPayHere(payHereRows[0]!.id, { ...recoveryCommand, expectedUpdatedAt: payHereRows[0]!.updatedAt.toISOString() })).json()).code, 'PAYHERE_RECOVERY_NOT_ELIGIBLE');

    const otherRecoveryAdmin = await fixture('admin');
    const lostDeposit = await createDamageClaim(0, String(nextPayHerePaymentId++));
    await resolveDamageClaim(lostDeposit.id);
    assert.ok(lostDeposit.depositOrderId);
    await selectPayHerePayment(lostDeposit.depositOrderId);
    const lostDepositExecution = await (await executePayHereClaim(lostDeposit.id, otherRecoveryAdmin)).json();
    assert.equal(lostDepositExecution.state, 'uncertain');
    const depositReservation = await deps.db.damageClaim.findUniqueOrThrow({ where: { id: lostDeposit.id } });
    await assert.rejects(deps.db.$executeRaw`
      UPDATE payhere_refund_executions SET status = 'succeeded', settlement_id = ${depositReservation.reservationId}::uuid
      WHERE id = ${lostDepositExecution.id}::uuid
    `, error => hasJournalSqlState(error, '23514'));
    payHereStatus = 'REFUNDED';
    const depositRecovery = await recoverPayHere(lostDepositExecution.id, {
      ...recoveryCommand, requestKey: randomUUID(), expectedUpdatedAt: lostDepositExecution.updatedAt,
    }, otherRecoveryAdmin);
    assert.equal(depositRecovery.status, 200);
    assert.equal(await postedBalance(deps.db, (await reserveAccount(lostDeposit.id, 'customer')).id), 0n);
    assert.equal((await (await fetch(base + 'bookings/' + lostDeposit.bookingId + '/damage-claim', customer)).json()).claim.payHereRefundState, 'succeeded');

    const cancelledBooking = await deps.db.booking.create({ data: {
      customerId: customer.id, providerId: artist.id, requestKey: randomUUID(), requestDigest: '0'.repeat(64),
      targetKind: 'gig', targetId: randomUUID(), targetVersion: 1, startsAt, holdExpiresAt: startsAt,
      endsAt: new Date(startsAt.getTime() + 3600_000), agreedAt: new Date(), snapshot: {},
    } });
    bookingIds.push(cancelledBooking.id);
    const cancelledPayment = await deps.db.$transaction(async tx => {
      const order = await tx.paymentOrder.create({ data: {
        bookingId: cancelledBooking.id, purpose: 'advance', amountMinor: 150001, status: 'paid',
      } });
      await payHereCapture(tx, order, String(nextPayHerePaymentId++));
      return order;
    });
    const requestCancellation = () => fetch(base + 'bookings/' + cancelledBooking.id + '/refund-requests', {
      method: 'POST', headers: customer.headers, body: JSON.stringify({ reason: 'Recover a cancelled booking refund.' }),
    });
    await swapPayHereCaptures(cancelledPayment.id, balance.id);
    const rejectedRequest = await requestCancellation();
    assert.equal(rejectedRequest.status, 409);
    assert.equal((await rejectedRequest.json()).code, 'REFUND_NOT_ELIGIBLE');
    await swapPayHereCaptures(cancelledPayment.id, balance.id);
    const requested = await requestCancellation();
    assert.equal(requested.status, 200);
    const cancelledRefund = await requested.json();
    const approveCancellation = () => fetch(base + 'admin/refund-requests/' + cancelledRefund.id + '/decisions', {
      method: 'POST', headers: admin.headers, body: JSON.stringify({ decision: 'approved', reason: 'Approved complete cancellation refund.' }),
    });
    await swapPayHereCaptures(cancelledPayment.id, balance.id);
    const rejectedApproval = await approveCancellation();
    assert.equal(rejectedApproval.status, 409);
    assert.equal((await rejectedApproval.json()).code, 'REFUND_NOT_ELIGIBLE');
    assert.equal((await deps.db.refundRequest.findUniqueOrThrow({ where: { id: cancelledRefund.id } })).status, 'requested');
    await swapPayHereCaptures(cancelledPayment.id, balance.id);
    assert.equal((await approveCancellation()).status, 200);
    const cancelledReserve = await deps.db.financialAccount.findFirstOrThrow({ where: {
      scope: 'sandbox:refund:' + cancelledRefund.id + ':' + cancelledPayment.id, purpose: 'service', kind: 'reserved',
    } });
    await selectPayHerePayment(cancelledPayment.id);
    const cancelledPath = base + 'admin/refund-requests/' + cancelledRefund.id + '/items/' + cancelledPayment.id + '/payhere-execution';
    const lostCancellation = await (await fetch(cancelledPath, { method: 'POST', headers: otherRecoveryAdmin.headers, body: '{}' })).json();
    assert.equal(lostCancellation.state, 'uncertain');
    payHereStatus = 'REFUNDED';
    assert.equal((await recoverPayHere(lostCancellation.id, {
      ...recoveryCommand, requestKey: randomUUID(), expectedUpdatedAt: lostCancellation.updatedAt,
    }, otherRecoveryAdmin)).status, 200);
    assert.equal(await postedBalance(deps.db, cancelledReserve.id), 0n);

    // A delayed submission response must preserve a recovery that settled while it was in flight.
    const racingAward = await arbitration(150001, 'payhere');
    const racingOrder = racingAward.orders.find(order => order.purpose === 'advance')!;
    await selectPayHerePayment(racingOrder.id);
    losePayHereResponse = false;
    let racingSubmitted!: () => void;
    let releaseRacing!: () => void;
    const racingReceived = new Promise<void>(resolve => { racingSubmitted = resolve; });
    payHereResponseGate = new Promise<void>(resolve => { releaseRacing = resolve; });
    payHereSubmitted = racingSubmitted;
    const racingSubmission = executePayHereArbitration(racingAward.decision.id, racingOrder.id, otherRecoveryAdmin);
    await Promise.race([racingReceived, racingSubmission.then(async response => assert.fail(await response.clone().text()))]);
    try {
      const racingExecution = (await (await fetch(payHereArbitrationPath(racingAward.decision.id, racingOrder.id), otherRecoveryAdmin)).json()).execution;
      assert.equal(racingExecution.state, 'uncertain');
      payHereStatus = 'REFUNDED';
      assert.equal((await recoverPayHere(racingExecution.id, {
        ...recoveryCommand, requestKey: randomUUID(), expectedUpdatedAt: racingExecution.updatedAt,
      }, otherRecoveryAdmin)).status, 200);
      assert.equal(await reserveBalance(racingAward.decision.id, 'customer'), 0n);
    } finally { releaseRacing(); }
    assert.equal((await (await racingSubmission).json()).state, 'succeeded');
    const racingRow = await deps.db.payHereRefundExecution.findUniqueOrThrow({ where: { arbitrationId_orderId: { arbitrationId: racingAward.decision.id, orderId: racingOrder.id } } });
    assert.equal(racingRow.status, 'succeeded');
    assert.equal(racingRow.providerRefundId, null);
    assert.ok(racingRow.settlementId);

    const manualRecorder = await fixture('admin');
    const manualReviewer = await fixture('admin');
    async function withSyntheticRefundParty(bookingId: string, customerId: string, check: () => Promise<void>) {
      const booking = await deps.db.booking.findUniqueOrThrow({ where: { id: bookingId }, select: { customerId: true } });
      await deps.db.booking.update({ where: { id: bookingId }, data: { customerId } });
      try {
        await check();
      } finally {
        await deps.db.booking.update({ where: { id: bookingId }, data: { customerId: booking.customerId } });
      }
    }

    const manualPath = (orderId: string) => base + 'admin/payment-orders/' + orderId + '/manual-payhere-refunds';
    const auditManual = (orderId: string, evidenceId: string, actor = manualReviewer) =>
      fetch(manualPath(orderId) + '/' + evidenceId + '/audit', actor);
    const recordManual = (orderId: string, body: object, actor = manualRecorder) => fetch(manualPath(orderId), {
      method: 'POST', headers: actor.headers, body: JSON.stringify(body),
    });
    const reviewManual = (orderId: string, body: object, actor = manualReviewer) => fetch(manualPath(orderId) + '/review', {
      method: 'POST', headers: actor.headers, body: JSON.stringify(body),
    });
    const depositOrderId = partial.depositOrderId!;
    const renterDestination = { ...destination, userId: renter.id };
    await deps.db.payoutDestination.create({ data: renterDestination });
    await deps.db.payoutDestinationVersion.create({ data: {
      ...renterDestination, reviewerId: arbitrationAdmin.id, reviewedAt, reviewReason: 'Verified sandbox rental provider destination.',
    } });
    await deps.db.verificationCase.create({ data: {
      providerId: renter.id, kind: 'renter', requestKey: randomUUID(), version: 1, subject: 'Rental provider identity',
      body: 'Verified fictional rental provider identity evidence.', status: 'approved', createdAt: reviewedAt, decidedBy: arbitrationAdmin.id,
      decidedAt: reviewedAt, reason: 'Independent review of the sandbox provider.',
    } });
    const mark = (route: string, body: object, actor = manualRecorder) => fetch(base + route, {
      method: 'POST', headers: actor.headers, body: JSON.stringify(body),
    });
    const reserveDeduction = (claimId: string) => mark('admin/damage-claims/' + claimId + '/payout', { destinationRevision: 1 });
    const reserveAward = (id: string) => mark('admin/arbitrations/' + id + '/payout', { destinationRevision: 1 });
    assert.equal((await reserveDeduction(partial.id)).status, 409);
    const depositCommand = {
      target: { kind: 'deposit_claim', claimId: partial.id }, requestKey: randomUUID(), recipientId: customer.id,
      amountMinor: damageRefundMinor, transferReference: 'fixture-' + randomUUID(),
    };
    const beforeManual = await dashboard(renter);
    const gatewaySubmissionsBeforeManual = payHereSubmissions;
    assert.equal((await recordManual(depositOrderId, depositCommand, customer)).status, 403);
    assert.equal((await recordManual(depositOrderId, depositCommand, old)).status, 403);
    assert.equal((await recordManual(depositOrderId, { ...depositCommand, amountMinor: damageRefundMinor + 1 })).status, 409);
    assert.equal((await recordManual(depositOrderId, { ...depositCommand, recipientId: renter.id })).status, 409);
    assert.equal((await recordManual(confirmed.orderId, {
      ...depositCommand, target: { kind: 'deposit_claim', claimId: full.id }, amountMinor: 150001,
    })).status, 409);
    const firstRecord = await recordManual(depositOrderId, depositCommand);
    assert.equal(firstRecord.status, 200, await firstRecord.clone().text());
    const firstEvidence = await firstRecord.json();
    assert.equal(firstEvidence.state, 'awaiting_review');
    assert.equal((await auditManual(depositOrderId, firstEvidence.id, customer)).status, 403);
    assert.equal((await auditManual(depositOrderId, firstEvidence.id, old)).status, 403);
    const pendingAudit = await (await auditManual(depositOrderId, firstEvidence.id)).json();
    assert.equal(pendingAudit.passed, false);
    assert.equal(pendingAudit.receiptPdfIntegrity, 'not_ready');
    assert.deepEqual(pendingAudit.checks, {
      approvedAllocation: true, independentReview: false, originalReservation: true, settlementPosted: false, receiptLinked: false,
    });
    assert.deepEqual(await (await recordManual(depositOrderId, depositCommand)).json(), firstEvidence);
    const flagged = { evidenceId: firstEvidence.id, decision: 'flagged', reason: 'The fictional transfer reference needs correction.' };
    assert.equal((await reviewManual(depositOrderId, flagged, manualRecorder)).status, 403);
    assert.equal((await (await reviewManual(depositOrderId, flagged)).json()).state, 'review_required');
    assert.equal(await postedBalance(deps.db, (await reserveAccount(partial.id, 'customer')).id), BigInt(damageRefundMinor));
    assert.equal((await recordManual(depositOrderId, { ...depositCommand, requestKey: randomUUID() })).status, 409);

    const correctedCommand = { ...depositCommand, requestKey: randomUUID(), transferReference: 'fixture-' + randomUUID() };
    const correctedResponse = await recordManual(depositOrderId, correctedCommand);
    assert.equal(correctedResponse.status, 200, await correctedResponse.clone().text());
    const evidence = await correctedResponse.json();
    assert.equal(evidence.revision, 2);
    const confirmManual = { evidenceId: evidence.id, decision: 'confirmed', reason: 'Matched the fictional transfer reference, recipient and amount.' };
    assert.equal((await reviewManual(depositOrderId, { ...confirmManual, evidenceId: firstEvidence.id })).status, 409);
    assert.equal((await fetch(manualPath(depositOrderId), customer)).status, 403);
    await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${gatewayKey}`);
    await selectPayHerePayment(depositOrderId);
    payHereStatus = 'REFUNDED';
    assert.equal((await reviewManual(depositOrderId, confirmManual)).status, 409);
    assert.equal(await postedBalance(deps.db, (await reserveAccount(partial.id, 'customer')).id), BigInt(damageRefundMinor));
    payHereStatus = 'RECEIVED';
    const manualConfirmations = await Promise.all([reviewManual(depositOrderId, confirmManual), reviewManual(depositOrderId, confirmManual)]);
    for (const response of manualConfirmations) assert.equal(response.status, 200, await response.clone().text());
    const [settledManual, repeatedManual] = await Promise.all(manualConfirmations.map(response => response.json()));
    assert.deepEqual(settledManual, repeatedManual);
    assert.equal(settledManual.state, 'settled');
    assert.equal((await auditManual(confirmed.orderId, evidence.id)).status, 404);
    const depositAuditResponse = await auditManual(depositOrderId, evidence.id);
    assert.equal(depositAuditResponse.status, 200);
    assert.equal(depositAuditResponse.headers.get('cache-control'), 'private, no-store');
    const depositAudit = await depositAuditResponse.json();
    assert.deepEqual(depositAudit, {
      evidenceId: evidence.id, orderId: depositOrderId, bookingId: partial.bookingId, claimId: partial.id, arbitrationId: null,
      amountMinor: damageRefundMinor, currency: 'LKR', mode: 'sandbox', passed: true, receiptPdfIntegrity: 'not_ready',
      checks: { approvedAllocation: true, independentReview: true, originalReservation: true, settlementPosted: true, receiptLinked: true },
    });
    assert.ok(!JSON.stringify(depositAudit).includes(correctedCommand.transferReference));
    assert.equal(await postedBalance(deps.db, (await reserveAccount(partial.id, 'customer')).id), 0n);
    assert.equal(await postedBalance(deps.db, (await reserveAccount(partial.id, 'provider')).id), BigInt(deductionMinor));
    const history = await fetch(manualPath(depositOrderId), manualReviewer);
    assert.equal(history.headers.get('cache-control'), 'no-store');
    assert.deepEqual((await history.json()).items.map((item: { state: string }) => item.state), ['settled', 'review_required']);
    assert.equal((await (await fetch(manualPath(depositOrderId) + '?beforeRevision=2', manualReviewer)).json()).items[0].id, firstEvidence.id);
    assert.equal((await (await executePayHereClaim(partial.id)).json()).code, 'PAYHERE_PARTIAL_REFUND_UNAVAILABLE');
    const manualReceipt = await refundReceipt(evidence.id);
    assert.equal(manualReceipt.sourceId, settledManual.settlementId);
    const originalManualSnapshot = manualReceipt.snapshot as { amountMinor: number; issuer: typeof originalPayHereIssuer };
    const { issuer: _issuer, ...withoutIssuer } = originalManualSnapshot;
    try {
      for (const snapshot of [
        { ...originalManualSnapshot, amountMinor: damageRefundMinor + 1 },
        withoutIssuer,
        { ...originalManualSnapshot, stripeAmount: { currency: 'USD', amountMinor: 1000 } },
      ]) {
        await deps.db.bookingDocument.update({ where: { id: manualReceipt.id }, data: { snapshot } });
        const wrongReceipt = await (await auditManual(depositOrderId, evidence.id)).json();
        assert.equal(wrongReceipt.passed, false);
        assert.equal(wrongReceipt.checks.settlementPosted, true);
        assert.equal(wrongReceipt.checks.receiptLinked, false);
      }
    } finally {
      await deps.db.bookingDocument.update({ where: { id: manualReceipt.id }, data: { snapshot: originalManualSnapshot } });
    }
    assert.deepEqual({ ...(manualReceipt.snapshot as object) }, {
      version: 2, kind: 'receipt', issuedAt: (await deps.db.journalTransaction.findUniqueOrThrow({
        where: { id: settledManual.settlementId },
      })).postedAt!.toISOString(), purpose: 'deposit', amountMinor: damageRefundMinor, gateway: 'PayHere',
      orderId: depositOrderId, disposition: 'refunded', refundExecutionId: evidence.id, journalId: settledManual.settlementId,
      refundContext: 'deposit_claim', refundMethod: 'manual_bank', issuer: originalPayHereIssuer,
    });
    assert.match((await renderBookingDocument(manualReceipt)).toString('latin1'), /^%PDF-/);
    const manualDepositView = await (await fetch(base + 'bookings/' + partial.bookingId + '/damage-claim', customer)).json();
    assert.equal(manualDepositView.claim.manualPayHereRefundState, 'settled');
    assert.equal(manualDepositView.claim.payHereRefundState, null);
    assert.doesNotMatch(JSON.stringify(manualDepositView), /fixture-/i);
    assert.equal(BigInt((await dashboard(renter)).settled.refundedMinor) - BigInt(beforeManual.settled.refundedMinor), BigInt(damageRefundMinor));
    const discardRefundConflict = new Error('Discard the synthetic manual refund review conflict');
    const adminBeforeConflict = BigInt((await readAnalytics(deps.db, reportPeriod)).settled.refundedMinor!);
    for (const conflict of ['recorder', 'reviewer', 'capture_time'] as const) {
      await assert.rejects(deps.db.$transaction(async tx => {
        if (conflict === 'capture_time') {
          // Create a legacy fixture without mutating a completed review in place.
          const record = await tx.manualPayHereRefundEvidence.delete({ where: { id: evidence.id } });
          await tx.manualPayHereRefundEvidence.create({
            data: { ...record, captureObservedAt: new Date(record.recordedAt.getTime() - 1) },
          });
        } else {
          await tx.booking.update({
            where: { id: partial.bookingId }, data: { customerId: conflict === 'recorder' ? manualRecorder.id : manualReviewer.id },
          });
        }
        assert.equal((await readAnalytics(tx, reportPeriod, renter.id)).settled.refundedMinor, beforeManual.settled.refundedMinor);
        const administrator = (await readAnalytics(tx, reportPeriod)).settled;
        assert.equal(adminBeforeConflict - BigInt(administrator.refundedMinor!), BigInt(damageRefundMinor));
        throw discardRefundConflict;
      }), error => error === discardRefundConflict);
    }
    const discardAllocationMismatch = new Error('Discard the synthetic refund allocation mismatch');
    await assert.rejects(deps.db.$transaction(async tx => {
      const administratorTotals = (await readAnalytics(tx, reportPeriod)).settled;
      await tx.damageClaim.update({
        where: { id: partial.id }, data: { refundMinor: damageRefundMinor + deductionMinor, deductionMinor: 0 },
      });
      assert.equal((await readAnalytics(tx, reportPeriod, renter.id)).settled.refundedMinor, beforeManual.settled.refundedMinor);
      assert.equal(BigInt((await readAnalytics(tx, reportPeriod)).settled.refundedMinor!) + BigInt(damageRefundMinor),
        BigInt(administratorTotals.refundedMinor!));
      throw discardAllocationMismatch;
    }), error => error === discardAllocationMismatch);
    await assert.rejects(deps.db.$executeRaw`
      UPDATE manual_payhere_refund_evidence SET amount_minor = amount_minor + 1 WHERE id = ${evidence.id}::uuid
    `, error => hasJournalSqlState(error, '23514'));

    const awardCommand = {
      ...depositCommand, target: { kind: 'arbitration', arbitrationId: payHerePartial.decision.id },
      requestKey: randomUUID(), amountMinor: 50000, transferReference: correctedCommand.transferReference,
    };
    assert.equal((await (await recordManual(partialSource.id, awardCommand)).json()).code, 'MANUAL_PAYHERE_REFERENCE_USED');
    const awardResponse = await recordManual(partialSource.id, { ...awardCommand, transferReference: 'fixture-' + randomUUID() });
    assert.equal(awardResponse.status, 200, await awardResponse.clone().text());
    const awardEvidence = await awardResponse.json();
    await selectPayHerePayment(partialSource.id);
    await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${gatewayKey}`);
    const awardReview = await reviewManual(partialSource.id, { ...confirmManual, evidenceId: awardEvidence.id });
    assert.equal(awardReview.status, 200, await awardReview.clone().text());
    const awardAudit = await (await auditManual(partialSource.id, awardEvidence.id)).json();
    assert.equal(awardAudit.passed, true);
    assert.equal(awardAudit.arbitrationId, payHerePartial.decision.id);
    assert.equal(awardAudit.claimId, null);
    assert.equal(awardAudit.amountMinor, 50_000);
    assert.equal(await reserveBalance(payHerePartial.decision.id, 'customer'), 150001n);
    const awardView = await (await fetch(base + 'arbitrations/' + payHerePartial.decision.id, customer)).json();
    assert.equal(awardView.refundItems.find((item: { orderId: string }) => item.orderId === partialSource.id).manualPayHereRefundState, 'settled');
    assert.equal(awardView.execution, 'awaiting_gateway');
    assert.equal(payHereSubmissions, gatewaySubmissionsBeforeManual);

    async function settlePayout(payout: { id: string; netMinor: number }, amount = payout.netMinor) {
      const route = 'admin/payouts/' + payout.id + '/manual-sandbox-settlement';
      const command = {
        testReference: 'SBX-' + randomUUID(), amountMinor: amount, destinationRevision: 1,
        reason: 'Recorded the fictional provider transfer for this approved allocation.',
      };
      assert.equal((await mark(route, { ...command, amountMinor: amount + 1 })).status, 409);
      const recorded = await mark(route, command);
      assert.equal(recorded.status, 200, await recorded.clone().text());
      assert.equal((await recorded.json()).state, 'awaiting_review');
      const review = { decision: 'confirm', reason: 'Independently checked the fictional transfer and its approved destination.' };
      assert.equal((await mark(route + '/review', review)).status, 403);
      assert.equal((await (await mark('admin/payouts/' + payout.id + '/stripe-transfer', {})).json()).code, 'MANUAL_SANDBOX_PAYOUT_STARTED');
      const results = await Promise.all([
        mark(route + '/review', review, manualReviewer), mark(route + '/review', review, manualReviewer),
      ]);
      for (const result of results) assert.equal(result.status, 200, await result.clone().text());
      const [settled, same] = await Promise.all(results.map(result => result.json()));
      assert.deepEqual(settled, same);
      assert.equal(settled.state, 'settled');
      return { route, settled };
    }
    await withSyntheticRefundParty(partial.bookingId, manualRecorder.id, async () => {
      assert.equal(await approvedManualPayHereDeduction(deps.db, partial.id, partial.bookingId), null,
        'a rental refund recorded by a booking participant is not independent');
      const review = await (await auditManual(depositOrderId, evidence.id)).json();
      assert.equal(review.passed, false);
      assert.equal(review.checks.independentReview, false);
      const claim = await (await fetch(base + 'bookings/' + partial.bookingId + '/damage-claim', renter)).json();
      assert.equal(claim.claim.manualPayHereRefundState, 'review_required');
      const blocked = await mark('admin/damage-claims/' + partial.id + '/payout', { destinationRevision: 1 }, admin);
      assert.equal(blocked.status, 409);
      assert.equal((await blocked.json()).code, 'PAYOUT_NOT_ELIGIBLE');
      assert.equal(await deps.db.payoutOrder.count({ where: { damageClaimId: partial.id } }), 0);
    });
    const deductionResponse = await reserveDeduction(partial.id);
    assert.equal(deductionResponse.status, 200, await deductionResponse.clone().text());
    const deductionPayout = await deductionResponse.json();
    assert.equal(deductionPayout.netMinor, deductionMinor);
    const deductionTransfer = await settlePayout(deductionPayout);
    assert.equal(await postedBalance(deps.db, (await reserveAccount(partial.id, 'provider')).id), 0n);
    const deductionStatement = await deps.db.bookingDocument.findFirstOrThrow({
      where: { sourceId: deductionTransfer.settled.journalId },
    });
    assert.equal((deductionStatement.snapshot as { damageClaimId: string }).damageClaimId, partial.id);
    assert.equal((await dashboard(renter)).settled.paidOutMinor, String(deductionMinor));

    assert.equal((await reserveAward(payHerePartial.decision.id)).status, 409);
    const fullAwardSource = payHerePartial.orders.find(order => order.purpose === 'advance')!;
    await selectPayHerePayment(fullAwardSource.id);
    payHereStatus = 'RECEIVED';
    payHereMethod = 'VISA';
    providerRefundId = firstProviderRefundId + 1000;
    const awardGatewayAdmin = await fixture('admin');
    await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${gatewayKey}`);
    assert.equal((await (await executePayHereArbitration(payHerePartial.decision.id, fullAwardSource.id, awardGatewayAdmin)).json()).state, 'pending');
    payHereStatus = 'REFUNDED';
    assert.equal((await (await executePayHereArbitration(payHerePartial.decision.id, fullAwardSource.id, awardGatewayAdmin)).json()).state, 'succeeded');
    const discardWrongPayHereSettlement = new Error('Discard the synthetic PayHere settlement');
    await assert.rejects(deps.db.$transaction(async tx => {
      const execution = await tx.payHereRefundExecution.findUniqueOrThrow({
        where: { arbitrationId_orderId: { arbitrationId: payHerePartial.decision.id, orderId: fullAwardSource.id } },
      });
      const fund = { currency: 'LKR', purpose: 'service' } as const;
      const unrelated = await openAccount(tx, { ...fund, kind: 'clearing', scope: 'test:award-refund:' + execution.id });
      const gateway = await openAccount(tx, { ...fund, kind: 'clearing', scope: 'gateway:payhere:sandbox' });
      const reference = String(providerRefundId + 1);
      const settlementId = await postJournal(tx, { ...fund, source: 'payhere.sandbox.refund.settle', reference }, [
        { accountId: unrelated.id, amountMinor: -BigInt(execution.amountMinor) },
        { accountId: gateway.id, amountMinor: BigInt(execution.amountMinor) },
      ]);
      await tx.payHereRefundExecution.update({ where: { id: execution.id }, data: { providerRefundId: reference, settlementId } });
      assert.equal(await approvedManualPayHereArbitration(tx, payHerePartial.decision.id, fullAwardSource.bookingId), null,
        'the gateway refund must debit the approved arbitration reserve');
      throw discardWrongPayHereSettlement;
    }), error => error === discardWrongPayHereSettlement);
    await withSyntheticRefundParty(payHerePartial.bookingId, manualReviewer.id, async () => {
      assert.equal(await approvedManualPayHereArbitration(deps.db, payHerePartial.decision.id, payHerePartial.bookingId), null,
        'an arbitration refund reviewed by a booking participant is not independent');
      const award = await (await fetch(base + 'arbitrations/' + payHerePartial.decision.id, arbitrationProvider)).json();
      assert.equal(award.execution, 'review_required');
      assert.equal(award.refundItems.find((item: { orderId: string }) => item.orderId === partialSource.id).manualPayHereRefundState,
        'review_required');
      assert.equal((await reserveAward(payHerePartial.decision.id)).status, 409);
    });
    const awardPayoutResponse = await reserveAward(payHerePartial.decision.id);
    assert.equal(awardPayoutResponse.status, 200, await awardPayoutResponse.clone().text());
    const awardPayout = await awardPayoutResponse.json();
    assert.equal(awardPayout.netMinor, payHerePartial.decision.payoutMinor);
    assert.equal(awardPayout.platformFeeMinor, payHerePartial.decision.feeMinor);
    const beforeAwardPayout = (await dashboard(arbitrationProvider)).settled;
    const incorrectManualSettlement = await deps.db.$transaction(async tx => {
      const fund = { currency: 'LKR', purpose: 'service' } as const;
      const wrongDebit = await openAccount(tx, { ...fund, kind: 'clearing', scope: 'test:wrong-debit:' + awardPayout.id });
      const wrongPayee = await openAccount(tx, { ...fund, kind: 'clearing', scope: 'test:wrong-payee:' + awardPayout.id });
      const id = randomUUID();
      const journalId = await postJournal(tx, { ...fund, source: 'payout.sandbox.manual.settle', reference: id }, [
        { accountId: wrongDebit.id, amountMinor: -BigInt(awardPayout.netMinor) },
        { accountId: wrongPayee.id, amountMinor: BigInt(awardPayout.netMinor) },
      ]);
      return tx.manualSandboxPayout.create({
        data: { id, payoutId: awardPayout.id, journalId, testReference: 'SBX-' + randomUUID().toUpperCase(), amountMinor: awardPayout.netMinor,
          destinationRevision: awardPayout.destinationRevision, recordedBy: admin.id, reviewedBy: manualReviewer.id,
          reviewedAt: new Date(), recordReason: 'Synthetic transfer with an unrelated debit.',
          reviewReason: 'Synthetic independent review of the fixture.',
        },
      });
    });
    try {
      const mismatched = await fetch(base + 'arbitrations/' + payHerePartial.decision.id, customer);
      assert.equal(mismatched.status, 200);
      const state = await mismatched.json();
      assert.equal(state.execution, 'review_required');
      assert.equal(state.manualSandboxPayoutState, 'review_required');
    } finally {
      await deps.db.$transaction([
        deps.db.bookingDocument.deleteMany({ where: { sourceId: incorrectManualSettlement.journalId! } }),
        deps.db.manualSandboxPayout.delete({ where: { id: incorrectManualSettlement.id } }),
      ]);
    }
    const awardTransfer = await settlePayout(awardPayout);
    const afterAwardPayout = (await dashboard(arbitrationProvider)).settled;
    assert.equal(BigInt(afterAwardPayout.paidOutMinor) - BigInt(beforeAwardPayout.paidOutMinor), BigInt(awardPayout.netMinor));
    assert.equal(BigInt(afterAwardPayout.feeRevenueMinor) - BigInt(beforeAwardPayout.feeRevenueMinor), BigInt(awardPayout.platformFeeMinor));
    const providerDecision = () => fetch(base + 'arbitrations/' + payHerePartial.decision.id, customer).then(value => value.json());
    assert.equal((await providerDecision()).execution, 'settled');
    const reversal = await mark(awardTransfer.route + '/reversals', {
      expectedRevision: 1, requestKey: randomUUID(), reason: 'Confirmed the fictional transfer and fee reversal.',
    });
    assert.equal(reversal.status, 200, await reversal.clone().text());
    const reversedAward = await reversal.json();
    assert.equal((await providerDecision()).manualSandboxPayoutState, 'reversed');
    assert.equal((await providerDecision()).execution, 'review_required');
    const reversedTotals = (await dashboard(arbitrationProvider)).settled;
    assert.equal(reversedTotals.paidOutMinor, beforeAwardPayout.paidOutMinor);
    assert.equal(reversedTotals.feeRevenueMinor, beforeAwardPayout.feeRevenueMinor);

    const statementFor = (journalId: string) => deps.db.bookingDocument.findFirstOrThrow({ where: { sourceId: journalId } });
    const awardStatement = await statementFor(awardTransfer.settled.journalId);
    const reversalStatement = await statementFor(reversedAward.reversal.journalId);
    const replacementEvidence = await mark(awardTransfer.route + '/corrections', {
      expectedRevision: 1, testReference: 'SBX-' + randomUUID().toUpperCase(),
      reason: 'Record a replacement for the reversed fictional arbitration payout.',
    });
    assert.equal(replacementEvidence.status, 200, await replacementEvidence.clone().text());
    assert.equal((await replacementEvidence.json()).state, 'awaiting_review');
    const replaced = await mark(awardTransfer.route + '/review', {
      expectedRevision: 2, decision: 'confirm', reason: 'Independently confirm the replacement arbitration settlement.',
    }, manualReviewer);
    assert.equal(replaced.status, 200, await replaced.clone().text());
    assert.equal((await providerDecision()).execution, 'settled');
    assert.equal((await providerDecision()).manualSandboxPayoutState, 'settled');
    const pendingDocuments = await deps.db.bookingDocument.count({ where: { status: 'pending' } });
    for (let index = 0; index < Math.ceil(pendingDocuments / 4); index++) await processBookingDocuments(deps.db, store);
    await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${gatewayKey}`);
    for (const item of [
      {
        bookingId: partial.bookingId, payoutId: deductionPayout.id, documentId: deductionStatement.id, provider: renter,
        settings: { STAGELINK_SMOKE_DAMAGE_CLAIM_ID: partial.id },
      },
      {
        bookingId: payHerePartial.bookingId, payoutId: awardPayout.id, documentId: awardStatement.id, provider: arbitrationProvider,
        settings: { STAGELINK_SMOKE_ARBITRATION_ID: payHerePartial.decision.id, STAGELINK_SMOKE_PAYOUT_REVERSAL_DOCUMENT_ID: reversalStatement.id },
      },
    ]) {
      const accessToken = (actor: typeof customer) => actor.headers.Authorization.slice('Bearer '.length);
      const smoke = payoutStatementSmokeConfig({
        STAGELINK_SMOKE_ORIGIN: 'https://stage.test', STAGELINK_SMOKE_BOOKING_ID: item.bookingId,
        STAGELINK_SMOKE_PAYOUT_ORDER_ID: item.payoutId, STAGELINK_SMOKE_PAYOUT_SETTLEMENT_DOCUMENT_ID: item.documentId,
        ...item.settings,
      }, { admin: accessToken(manualReviewer), customer: accessToken(customer), provider: accessToken(item.provider) });
      const checkTransport: typeof fetch = (input, init) => {
        const url = new URL(String(input));
        assert.equal(url.origin, smoke.origin);
        assert.equal(init?.method, 'GET');
        assert.equal(init?.redirect, 'error');
        return localFetch(new URL(url.pathname, base), init);
      };
      const report = await runPayoutStatementSmoke(smoke, checkTransport);
      assert.equal(report.passed, true, JSON.stringify(report));
      assert.deepEqual(report.checks.find(check => check.check === 'payout_ledger_matches_document'),
        { check: 'payout_ledger_matches_document', passed: true });
      const wrongAmount = await runPayoutStatementSmoke(smoke, async (input, init) => {
        const url = new URL(String(input));
        const response = await localFetch(new URL(url.pathname, base), init);
        if (!url.pathname.includes('/manual-payhere-refunds/') || !url.pathname.endsWith('/audit')) return response;
        const actual = await response.json();
        return Response.json({ ...actual, amountMinor: actual.amountMinor + 1, transferReference: 'private-audit-fixture' }, {
          headers: { 'Cache-Control': 'private, no-store' },
        });
      });
      assert.equal(wrongAmount.passed, false);
      assert.deepEqual(wrongAmount.checks.filter(check => !check.passed),
        [{ check: 'manual_payhere_refunds_match_allocation', passed: false }]);
      assert.doesNotMatch(JSON.stringify(wrongAmount), /private-audit-fixture/);
      assert.deepEqual(report.checks.find(check => check.check === 'manual_payhere_refunds_match_allocation'),
        { check: 'manual_payhere_refunds_match_allocation', passed: true });
      if (item.payoutId === deductionPayout.id) {
        const readyReceipt = await deps.db.bookingDocument.findUniqueOrThrow({ where: { id: manualReceipt.id } });
        assert.ok(readyReceipt.renderId && readyReceipt.pdfByteLength);
        const key = documentKey(readyReceipt.id, readyReceipt.renderId);
        const originalPdf = await store.get(key, readyReceipt.pdfByteLength);
        try {
          await store.put(key, Buffer.from('%PDF-Modified refund evidence'), 'application/pdf');
          const modified = await (await auditManual(depositOrderId, evidence.id)).json();
          assert.equal(modified.passed, true);
          assert.equal(modified.receiptPdfIntegrity, 'mismatch');
          const corrupted = await runPayoutStatementSmoke(smoke, checkTransport);
          assert.equal(corrupted.passed, false);
          assert.deepEqual(corrupted.checks.filter(check => !check.passed), [
            { check: 'manual_payhere_refunds_match_allocation', passed: false },
          ]);
        } finally {
          await store.put(key, originalPdf, 'application/pdf');
        }
      }
      if (item.payoutId === awardPayout.id) {
        assert.deepEqual(report.checks.find(check => check.check === 'gateway_refunds_match_allocation'),
          { check: 'gateway_refunds_match_allocation', passed: true });
        payHereStatus = 'REFUND PROCESSING';
        try {
          const staleGateway = await runPayoutStatementSmoke(smoke, checkTransport);
          assert.equal(staleGateway.passed, false);
          assert.deepEqual(staleGateway.checks.filter(check => !check.passed), [
            { check: 'gateway_refunds_match_allocation', passed: false },
          ]);
        } finally {
          payHereStatus = 'REFUNDED';
        }
      }
    }

    const mixed = await arbitration(0, 'mixed');
    const mixedResponse = await reserveAward(mixed.decision.id);
    assert.equal(mixedResponse.status, 200, await mixedResponse.clone().text());
    await settlePayout(await mixedResponse.json());

    const feeOnlyPayHere = await arbitration(298002, 'payhere');
    const feeDecision = feeOnlyPayHere.decision;
    assert.equal(feeDecision.payoutMinor, 0);
    assert.equal(feeDecision.feeMinor, 2000);
    const feeRoute = 'admin/arbitrations/' + feeDecision.id + '/manual-sandbox-fee';
    const feeOperator = await fixture('admin');
    const feeReverser = await fixture('admin');
    const manualFeeView = () => fetch(base + 'arbitrations/' + feeDecision.id, arbitrationProvider).then(response => response.json());
    const auditFee = (actor = manualReviewer) => fetch(base + feeRoute + '/audit', actor);
    assert.equal((await auditFee()).status, 404);
    assert.equal((await auditFee(customer)).status, 403);
    assert.equal((await fetch(base + feeRoute + '/audit')).status, 401);
    const feeCommand = { requestKey: randomUUID(), expectedFeeMinor: 2000, reason: 'Checked the fictional PayHere arbitration captures and refunds.' };
    assert.equal((await mark(feeRoute, feeCommand)).status, 409);
    assert.equal((await mark(feeRoute, feeCommand, customer)).status, 403);
    assert.equal((await mark(feeRoute, feeCommand, arbitrationAdmin)).status, 403);
    const fullFeeSource = feeOnlyPayHere.orders.find(order => order.purpose === 'advance')!;
    await selectPayHerePayment(fullFeeSource.id);
    payHereStatus = 'RECEIVED';
    payHereMethod = 'VISA';
    providerRefundId = firstProviderRefundId + 1001;
    const feeGatewayAdmin = await fixture('admin');
    await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${gatewayKey}`);
    assert.equal((await (await executePayHereArbitration(feeDecision.id, fullFeeSource.id, feeGatewayAdmin)).json()).state, 'pending');
    payHereStatus = 'REFUNDED';
    assert.equal((await (await executePayHereArbitration(feeDecision.id, fullFeeSource.id, feeGatewayAdmin)).json()).state, 'succeeded');
    const partialFeeSource = feeOnlyPayHere.orders.find(order => order.purpose === 'balance')!;
    const manualFeeRefund = await recordManual(partialFeeSource.id, {
      ...awardCommand, target: { kind: 'arbitration', arbitrationId: feeDecision.id }, amountMinor: 148001,
      requestKey: randomUUID(), transferReference: 'fixture-' + randomUUID(),
    });
    assert.equal(manualFeeRefund.status, 200, await manualFeeRefund.clone().text());
    await selectPayHerePayment(partialFeeSource.id);
    const confirmFeeRefund = await reviewManual(partialFeeSource.id, { ...confirmManual, evidenceId: (await manualFeeRefund.json()).id });
    assert.equal(confirmFeeRefund.status, 200, await confirmFeeRefund.clone().text());
    await withSyntheticRefundParty(feeOnlyPayHere.bookingId, manualReviewer.id, async () => {
      assert.equal((await mark(feeRoute, feeCommand)).status, 409);
      assert.equal(await deps.db.manualArbitrationFeeSettlement.count({ where: { arbitrationId: feeDecision.id } }), 0);
    });
    assert.equal((await reserveAward(feeDecision.id)).status, 409);
    assert.equal((await mark(feeRoute, { ...feeCommand, expectedFeeMinor: 2001 })).status, 409);
    const feeBaseline = (await dashboard(arbitrationProvider)).settled;
    const feePosts = await Promise.all([mark(feeRoute, feeCommand, feeOperator), mark(feeRoute, feeCommand, feeOperator)]);
    for (const feePost of feePosts) assert.equal(feePost.status, 200, await feePost.clone().text());
    const [savedFee, repeatedFee] = await Promise.all(feePosts.map(value => value.json()));
    assert.deepEqual(savedFee, repeatedFee);
    assert.equal(savedFee.state, 'settled');
    assert.equal(await reserveBalance(feeDecision.id, 'fee'), 0n);
    assert.equal(await deps.db.payoutOrder.count({ where: { arbitrationId: feeDecision.id } }), 0);
    const feePosted = (await dashboard(arbitrationProvider)).settled;
    assert.equal(BigInt(feePosted.feeRevenueMinor) - BigInt(feeBaseline.feeRevenueMinor), 2000n);
    assert.equal(feePosted.paidOutMinor, feeBaseline.paidOutMinor);
    const postedAudit = await auditFee();
    assert.equal(postedAudit.status, 200);
    assert.equal(postedAudit.headers.get('cache-control'), 'private, no-store');
    const auditedFee = await postedAudit.json();
    assert.deepEqual(auditedFee, {
      environment: 'sandbox', state: 'settled', passed: true, checks: {
        independentlyReviewed: true, confirmedRefunds: true, feeOnlyAllocation: true,
        originalPosting: true, currentReserve: true, reversalPosting: null,
      },
    });
    const adminFeePosted = (await readAnalytics(deps.db, reportPeriod)).settled;
    await withSyntheticRefundParty(feeOnlyPayHere.bookingId, feeOperator.id, async () => {
      const audit = await (await auditFee()).json();
      assert.equal(audit.checks.confirmedRefunds, true);
      assert.equal(audit.checks.independentlyReviewed, false);
      assert.equal(audit.passed, false);
      assert.equal((await manualFeeView()).manualSandboxFeeState, 'review_required');
      assert.equal((await manualFeeView()).execution, 'review_required');
      assert.equal((await dashboard(arbitrationProvider)).settled.feeRevenueMinor, feeBaseline.feeRevenueMinor);
      const adminFeeConflict = (await readAnalytics(deps.db, reportPeriod)).settled;
      assert.equal(BigInt(adminFeePosted.feeRevenueMinor!) - BigInt(adminFeeConflict.feeRevenueMinor!), 2000n);
    });
    const feeReserve = await deps.db.financialAccount.findFirstOrThrow({ where: {
      scope: 'sandbox:arbitration:' + feeDecision.id + ':fee', kind: 'reserved', purpose: 'service', currency: 'LKR',
    } });
    const addReserve = (amountMinor: bigint) => deps.db.$transaction(async tx => {
      const clearing = await openAccount(tx, { scope: 'test:fee-audit:' + feeDecision.id, currency: 'LKR', purpose: 'service', kind: 'clearing' });
      return postJournal(tx, { source: 'test.fee.audit.reserve', reference: randomUUID(), currency: 'LKR', purpose: 'service' }, [
        { accountId: clearing.id, amountMinor: -amountMinor }, { accountId: feeReserve.id, amountMinor },
      ]);
    });
    await addReserve(1n);
    assert.deepEqual(await (await auditFee()).json(), {
      ...auditedFee, passed: false, checks: { ...auditedFee.checks, currentReserve: false },
    });
    await addReserve(-1n);
    const discardWrongReversal = new Error('Discard the synthetic fee reversal');
    await assert.rejects(deps.db.$transaction(async tx => {
      const administratorTotals = (await readAnalytics(tx, reportPeriod)).settled;
      const fund = { currency: 'LKR', purpose: 'service' as const };
      const wrongDebit = await openAccount(tx, { ...fund, scope: 'test:fee-reversal:' + feeDecision.id, kind: 'clearing' });
      const reversalJournalId = await postJournal(tx, { ...fund, source: 'arbitration.sandbox.manual.fee.reversal', reference: feeDecision.id }, [
        { accountId: wrongDebit.id, amountMinor: -2000n }, { accountId: feeReserve.id, amountMinor: 2000n },
      ]);
      await tx.manualArbitrationFeeSettlement.update({
        where: { arbitrationId: feeDecision.id }, data: { reversalJournalId, reversalRequestKey: randomUUID(),
          reversedBy: manualReviewer.id, reversedAt: await databaseNow(tx), reversalReason: 'Synthetic reversal with an incorrect debit account.' },
      });
      assert.equal((await readAnalytics(tx, reportPeriod, arbitrationProvider.id)).settled.feeRevenueMinor, feePosted.feeRevenueMinor);
      assert.deepEqual((await readAnalytics(tx, reportPeriod)).settled, administratorTotals);
      throw discardWrongReversal;
    }), error => error === discardWrongReversal);
    assert.equal((await manualFeeView()).execution, 'settled');
    const reverseFeeCommand = { requestKey: randomUUID(), reason: 'Independently verified the adjustment to reverse the sandbox fee.' };
    assert.equal((await mark(feeRoute + '/reversals', reverseFeeCommand, feeOperator)).status, 403);
    const feeReversal = await mark(feeRoute + '/reversals', reverseFeeCommand, feeReverser);
    assert.equal(feeReversal.status, 200, await feeReversal.clone().text());
    const reversedManualFee = await feeReversal.json();
    assert.deepEqual(await (await mark(feeRoute + '/reversals', reverseFeeCommand, feeReverser)).json(), reversedManualFee);
    assert.equal(await reserveBalance(feeDecision.id, 'fee'), 2000n);
    assert.deepEqual(await (await auditFee()).json(), {
      ...auditedFee, state: 'reversed', checks: { ...auditedFee.checks, reversalPosting: true },
    });
    assert.equal((await manualFeeView()).manualSandboxFeeState, 'review_required');
    assert.equal((await dashboard(arbitrationProvider)).settled.feeRevenueMinor, feeBaseline.feeRevenueMinor);
    await withSyntheticRefundParty(feeOnlyPayHere.bookingId, feeReverser.id, async () => {
      const audit = await (await auditFee()).json();
      assert.equal(audit.checks.reversalPosting, true);
      assert.equal(audit.checks.independentlyReviewed, false);
      assert.equal(audit.passed, false);
      assert.equal((await dashboard(arbitrationProvider)).settled.feeRevenueMinor, feePosted.feeRevenueMinor);
      assert.equal((await readAnalytics(deps.db, reportPeriod)).settled.feeRevenueMinor, adminFeePosted.feeRevenueMinor);
    });

    const wrongBooking = await deps.db.booking.create({ data: {
      customerId: customer.id, providerId: artist.id, requestKey: randomUUID(), requestDigest: '0'.repeat(64),
      targetKind: 'gig', targetId: randomUUID(), targetVersion: 1, startsAt, holdExpiresAt: startsAt,
      endsAt: new Date(startsAt.getTime() + 3600_000), snapshot: {},
    } });
    bookingIds.push(wrongBooking.id);
    const wrongRefund = await deps.db.refundRequest.create({ data: {
      bookingId: wrongBooking.id, status: 'approved', createdAt: new Date(), decidedAt: new Date(), decidedBy: admin.id,
      reason: 'Verify isolated refund funding', decisionReason: 'Review isolated refund evidence',
    } });
    const wrong = await reserve('advance', 'stripe', wrongBooking, wrongRefund, paymentId, randomUUID());
    const submissionCount = submissions.length;
    const readsBefore = feeProviderReads;
    const rejectedFunding = await fetch(base + 'admin/refund-requests/' + wrongRefund.id + '/items/' + wrong.id + '/stripe-execution', {
      method: 'POST', headers: admin.headers, body: '{}',
    });
    assert.equal(rejectedFunding.status, 409);
    assert.equal((await rejectedFunding.json()).code, 'STRIPE_REFUND_NOT_ELIGIBLE');
    assert.ok(feeProviderReads > readsBefore, 'the provider capture was checked before rejecting the reservation');
    assert.equal(submissions.length, submissionCount);
    assert.equal(await deps.db.stripeRefundExecution.count({ where: { orderId: wrong.id } }), 0);
    assert.equal(await postedBalance(deps.db, wrong.accountId), 150001n);

    const wrongPayHereCapture = await reserve('balance', 'payhere', wrongBooking, wrongRefund,
      String(nextPayHerePaymentId++), undefined, 1);
    await selectPayHerePayment(wrongPayHereCapture.id);
    payHereStatus = 'REFUNDED';
    const beforeWrongPayHere = payHereProviderRequests;
    const beforeWrongPayHereSubmissions = payHereSubmissions;
    const wrongPayHereResponse = await fetch(
      base + 'admin/refund-requests/' + wrongRefund.id + '/items/' + wrongPayHereCapture.id + '/payhere-execution',
      { method: 'POST', headers: admin.headers, body: '{}' },
    );
    assert.equal(wrongPayHereResponse.status, 409, await wrongPayHereResponse.clone().text());
    assert.equal((await wrongPayHereResponse.json()).code, 'PAYHERE_REFUND_NOT_ELIGIBLE');
    assert.equal(await postedBalance(deps.db, wrongPayHereCapture.accountId), 150001n);

    const wrongStripeCapture = await reserve('deposit', 'stripe', wrongBooking, wrongRefund, paymentId, undefined, 1);
    const beforeWrongStripe = stripeProviderRequests;
    const wrongStripeResponse = await fetch(
      base + 'admin/refund-requests/' + wrongRefund.id + '/items/' + wrongStripeCapture.id + '/stripe-execution',
      { method: 'POST', headers: admin.headers, body: '{}' },
    );
    assert.equal(wrongStripeResponse.status, 409, await wrongStripeResponse.clone().text());
    assert.equal((await wrongStripeResponse.json()).code, 'STRIPE_REFUND_NOT_ELIGIBLE');
    assert.equal(await postedBalance(deps.db, wrongStripeCapture.accountId), 150001n);
    assert.equal(payHereProviderRequests, beforeWrongPayHere, 'invalid captures must be rejected before contacting PayHere');
    assert.equal(stripeProviderRequests, beforeWrongStripe, 'invalid captures must be rejected before contacting Stripe');
    assert.equal(payHereSubmissions, beforeWrongPayHereSubmissions);
    assert.equal(submissions.length, submissionCount);
  } finally {
    release();
    try {
      await deps.db.$transaction(async tx => {
        const recoveries = await tx.payHereRefundRecovery.findMany({ where: { actorId: { in: users } }, select: { executionId: true } });
        await tx.payHereRefundRecovery.deleteMany({ where: { actorId: { in: users } } });
        await tx.payHereRefundExecution.deleteMany({ where: { id: { in: recoveries.map(row => row.executionId) } } });
      });
      if (refundId) {
        await deps.db.payHereRefundExecution.deleteMany({ where: { requestId: refundId } });
        await deps.db.stripeRefundExecution.deleteMany({ where: { requestId: refundId } });
        await deps.db.refundItem.deleteMany({ where: { requestId: refundId } });
        await deps.db.refundRequest.delete({ where: { id: refundId } });
      }
      for (const bookingId of bookingIds) {
        await deps.db.manualArbitrationFeeSettlement.deleteMany({ where: { arbitration: { dispute: { bookingId } } } });
        await deps.db.$transaction([
          deps.db.manualSandboxPayoutReversal.deleteMany({ where: { settlement: { payout: { bookingId } } } }),
          deps.db.manualSandboxPayout.deleteMany({ where: { payout: { bookingId } } }),
        ]);
        await deps.db.payoutOrder.deleteMany({ where: { bookingId } });
        await deps.db.manualPayHereRefundEvidence.deleteMany({ where: { order: { bookingId } } });
        await deps.db.payHereRefundExecution.deleteMany({ where: { item: { request: { bookingId } } } });
        await deps.db.stripeRefundExecution.deleteMany({ where: { item: { request: { bookingId } } } });
        await deps.db.refundItem.deleteMany({ where: { request: { bookingId } } });
        await deps.db.refundRequest.deleteMany({ where: { bookingId } });
        const arbitration = { decision: { dispute: { bookingId } } };
        await deps.db.stripeArbitrationFeeSettlement.deleteMany({ where: { arbitration: { dispute: { bookingId } } } });
        await deps.db.payHereRefundExecution.deleteMany({ where: { arbitrationSource: arbitration } });
        await deps.db.stripeRefundExecution.deleteMany({ where: { arbitrationSource: arbitration } });
        await deps.db.arbitrationSource.deleteMany({ where: arbitration });
        await deps.db.arbitrationDecision.deleteMany({ where: { dispute: { bookingId } } });
        await deps.db.bookingDispute.deleteMany({ where: { bookingId } });
        await deps.db.stripeRefundExecution.deleteMany({ where: { damageClaim: { bookingId } } });
        await deps.db.payHereRefundExecution.deleteMany({ where: { damageClaim: { bookingId } } });
        await deps.db.damageClaim.deleteMany({ where: { bookingId } });
        await deps.db.equipmentInspectionReport.deleteMany({ where: { inspection: { bookingId } } });
        await deps.db.equipmentInspection.deleteMany({ where: { bookingId } });
        await deps.db.payHereEvent.deleteMany({ where: { attempt: { order: { bookingId } } } });
        await deps.db.payHereAttempt.deleteMany({ where: { order: { bookingId } } });
        await deps.db.stripeAttempt.deleteMany({ where: { order: { bookingId } } });
        const rendered = await deps.db.bookingDocument.findMany({
          where: { bookingId, renderId: { not: null } }, select: { id: true, renderId: true },
        });
        await Promise.all(rendered.map(row => store.remove(documentKey(row.id, row.renderId!))));
        await deps.db.bookingDocument.deleteMany({ where: { bookingId } });
        await deps.db.bookingAgreement.deleteMany({ where: { bookingId } });
        await deps.db.bookingQuotation.deleteMany({ where: { bookingId } });
        await deps.db.bookingPayoutHold.deleteMany({ where: { bookingId } });
        await deps.db.paymentOrder.deleteMany({ where: { bookingId } });
        await deps.db.outboxEvent.deleteMany({ where: { payload: { path: ['sourceId'], equals: bookingId } } });
        await deps.db.booking.delete({ where: { id: bookingId } });
      }
      await deps.db.verificationCase.deleteMany({ where: { providerId: { in: users } } });
      await deps.db.authUser.deleteMany({ where: { id: { in: users } } });
    } finally { store.close(); await app.close(); }
  }
});
