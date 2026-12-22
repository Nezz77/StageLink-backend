import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { SignJWT } from 'jose';
import { createApp } from '../api/src/app.js';
import { csrfFor } from '../api/src/auth/security.js';
import { readConfig } from '../shared/config.js';
import { databaseNow } from '../shared/database-clock.js';
import { resources } from '../shared/resources.js';
import { serverClock } from './fixtures/server-clock.js';

const issuer = { legalName: 'StageLink Recovery Test Issuer', registeredAddress: 'Example Road, Colombo' };
const fixtureConfig = readConfig({
  ...process.env,
  BOOKING_DOCUMENT_ISSUER: JSON.stringify(issuer),
  STRIPE_TEST_SECRET_KEY: 'sk_test_recovery', STRIPE_TEST_WEBHOOK_SECRET: 'whsec_recovery',
  PAYHERE_SANDBOX_MERCHANT_ID: '1210000', PAYHERE_SANDBOX_MERCHANT_SECRET: 'fixture-secret',
  PAYHERE_SANDBOX_NOTIFY_URL: 'https://staging.test/api/v1/payments/webhooks/payhere',
  PAYHERE_SANDBOX_RETRIEVAL_APP_ID: 'fixture-app', PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET: 'fixture-secret',
});
if (fixtureConfig.NODE_ENV !== 'test' || !new URL(fixtureConfig.DATABASE_URL).pathname.endsWith('_test')) {
  throw new Error('Payment recovery requires an isolated *_test database.');
}

for (const blockedCause of ['session amount mismatch', 'partial refund', 'disputed charge', 'unavailable charge'] as const)
test(`sandbox recovery rejects ${blockedCause} and remains idempotent once evidence is confirmed`, async t => {
  const config = { ...fixtureConfig, AUTH_RATE_PREFIX: 'payment-recovery-test-' + randomUUID() };
  const localFetch = globalThis.fetch;
  const stripeSessions = new Map<string, Record<string, unknown>>();
  const stripeCharges = new Map<string, { currency: string; amount: number }>();
  const payHereAmounts = new Map<string, string>();
  let payHerePaymentId = '320025071278';
  let payHereStatus = 'RECEIVED';
  let cleanEvidence = false;
  let stripeReads = 0;
  const deps = resources(config);
  const ids: string[] = [];
  let bookingId: string | undefined;
  t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'api.stripe.com') {
      assert.equal(init?.method, 'GET');
      const id = url.pathname.split('/').at(-1)!;
      if (url.pathname.startsWith('/v1/payment_intents/')) {
        if (!cleanEvidence && blockedCause === 'unavailable charge') return Promise.resolve(new Response(null, { status: 503 }));
        const charge = stripeCharges.get(id);
        assert.ok(charge);
        return Promise.resolve(Response.json({
          id, object: 'payment_intent', livemode: false, currency: charge.currency, amount_received: charge.amount, status: 'succeeded',
          latest_charge: {
            object: 'charge', payment_intent: id, livemode: false, currency: charge.currency,
            paid: true, captured: true, disputed: !cleanEvidence && blockedCause === 'disputed charge',
            amount_captured: charge.amount, amount_refunded: !cleanEvidence && blockedCause === 'partial refund' ? 1 : 0,
          },
        }));
      }
      const session = stripeSessions.get(id);
      assert.ok(session);
      stripeReads++;
      const deduction = !cleanEvidence && blockedCause === 'session amount mismatch' ? 1 : 0;
      return Promise.resolve(Response.json({ ...session, amount_total: Number(session.amount_total) - deduction }));
    }
    if (url.hostname === 'sandbox.payhere.lk') {
      if (url.pathname.endsWith('/oauth/token')) {
        return Promise.resolve(Response.json({ access_token: 'fixture', token_type: 'bearer', expires_in: 599, scope: 'SANDBOX' }));
      }
      assert.equal(init?.method, 'GET');
      const orderId = url.searchParams.get('order_id')!;
      assert.ok(payHereAmounts.has(orderId));
      return Promise.resolve(Response.json({ status: 1, data: [{
        payment_id: payHerePaymentId, order_id: orderId, status: payHereStatus, currency: 'LKR', amount: payHereAmounts.get(orderId),
      }] }));
    }
    return localFetch(input, init);
  });
  const { app } = await createApp(config, deps);

  try {
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl() + '/api/v1/';
    type Role = 'admin' | 'customer' | 'artist';
    async function sessionFor(userId: string, role: Role) {
      const session = await deps.db.authSession.create({ data: {
        userId, activeRole: role, expiresAt: new Date(Date.now() + 600_000),
      } });
      const token = await new SignJWT({ sid: session.id }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setSubject(userId)
        .setIssuer('stagelink-api').setAudience('stagelink-web').setIssuedAt().setExpirationTime('10m')
        .sign(Buffer.from(config.AUTH_JWT_SECRET, 'hex'));
      return {
        userId,
        headers: {
          Authorization: 'Bearer ' + token, Origin: config.WEB_ORIGIN, 'Content-Type': 'application/json',
          'X-CSRF-Token': csrfFor(config.AUTH_JWT_SECRET, session.id),
        },
      };
    }
    async function fixture(role: Role) {
      const user = await deps.db.authUser.create({ data: {
        roles: [role], email: randomUUID() + '@stagelink.test', emailVerifiedAt: new Date(),
        displayName: 'Recovery fixture', passwordHash: 'unused',
      } });
      ids.push(user.id);
      return sessionFor(user.id, role);
    }
    const admin = await fixture('admin');
    const customer = await fixture('customer');
    const artist = await fixture('artist');
    const startsAt = new Date(Date.now() + 60_000);
    const booking = await deps.db.booking.create({ data: {
      customerId: customer.userId, providerId: artist.userId, requestKey: randomUUID(), requestDigest: '0'.repeat(64),
      targetKind: 'gig', targetId: randomUUID(), targetVersion: 1, startsAt, endsAt: new Date(Date.now() + 120_000),
      holdExpiresAt: startsAt, snapshot: {},
    } });
    bookingId = booking.id;
    async function order(purpose: 'advance' | 'deposit' | 'balance') {
      return deps.db.paymentOrder.create({ data: { bookingId: booking.id, purpose, amountMinor: 150001, status: 'pending' } });
    }
    async function stripe(orderId: string, paid: boolean, currency: 'LKR' | 'USD' = 'LKR') {
      const sessionId = 'cs_test_' + randomUUID().replaceAll('-', '');
      const createdAt = new Date(Date.now() - 3600_000);
      const expiresAt = new Date(Math.floor(Date.now() / 1000 - 60) * 1000);
      const attempt = await deps.db.stripeAttempt.create({ data: {
        orderId, sessionId, createdAt, expiresAt, returnUrl: 'https://staging.test',
        ...(currency === 'USD' ? { chargeCurrency: currency, chargeAmountMinor: 421, currencyRateUpdatedAt: createdAt } : {}),
      } });
      const object = {
        id: sessionId, client_reference_id: attempt.id, object: 'checkout.session', livemode: false,
        mode: 'payment', amount_total: attempt.chargeAmountMinor ?? 150001, currency: currency.toLowerCase(), status: paid ? 'complete' : 'expired',
        payment_status: paid ? 'paid' : 'unpaid', expires_at: expiresAt.getTime() / 1000, url: null,
        payment_intent: paid ? 'pi_' + randomUUID().replaceAll('-', '') : null,
      };
      if (object.payment_intent) stripeCharges.set(object.payment_intent, { currency: object.currency, amount: object.amount_total });
      stripeSessions.set(sessionId, object);
      return { attempt, object };
    }
    const recon = (id: string) => base + 'admin/payment-orders/' + id + '/reconciliation';
    const capture = { requestKey: randomUUID(), expectedOutcome: 'captured', reason: 'Gateway receipt verified after the callback was missed.' };
    const recover = (id: string, command: object, actor = admin) => fetch(recon(id) + '/recover', {
      method: 'POST', headers: actor.headers, body: JSON.stringify(command),
    });

    async function assertRecoveryClock(action: { observedAt: string; createdAt: string }, before: Date) {
      const observed = new Date(action.observedAt);
      const recorded = new Date(action.createdAt);
      const after = await databaseNow(deps.db);
      assert.ok(before <= observed && observed <= recorded && recorded <= after,
        `Expected database time order, got ${before.toISOString()}, ${action.observedAt}, ${action.createdAt}, ${after.toISOString()}`);
    }

    const advance = await order('advance');
    const checkout = await stripe(advance.id, true, 'USD');
    assert.equal((await recover(advance.id, capture, customer)).status, 403);
    assert.equal((await recover(advance.id, capture, { ...admin, headers: { ...admin.headers, 'X-CSRF-Token': 'bad' } })).status, 403);
    assert.equal((await recover(advance.id, capture)).status, 409);
    assert.equal(await deps.db.paymentRecoveryAction.count({ where: { orderId: advance.id } }), 0);
    assert.equal((await deps.db.stripeAttempt.findUniqueOrThrow({ where: { id: checkout.attempt.id } })).journalId, null);
    assert.equal(await deps.db.bookingDocument.count({ where: { bookingId: booking.id } }), 0);

    cleanEvidence = true;
    const beforeAdvance = await databaseNow(deps.db);
    const responses = await serverClock(120_000, () => Promise.all([
      recover(advance.id, capture), recover(advance.id, capture),
    ]));
    assert.deepEqual(responses.map(response => response.status), [200, 200]);
    const actions = await Promise.all(responses.map(response => response.json()));
    const saved = actions[0];
    await assertRecoveryClock(saved, beforeAdvance);
    assert.deepEqual(actions[1], saved);
    assert.equal(saved.actorId, admin.userId);
    assert.equal(saved.previousStatus, 'pending');
    assert.equal(saved.outcome, 'captured');
    assert.ok(saved.journalId);
    assert.equal(await deps.db.paymentRecoveryAction.count({ where: { orderId: advance.id } }), 1);
    assert.deepEqual(await (await recover(advance.id, capture)).json(), saved);
    assert.equal((await recover(advance.id, { ...capture, reason: 'A different reason using the same key.' })).status, 409);
    assert.ok(stripeReads === 2 || stripeReads === 3);
    assert.deepEqual(await (await fetch(recon(advance.id) + '/recoveries', admin)).json(), { items: [saved] });

    const raw = JSON.stringify({
      id: 'evt_' + randomUUID().replaceAll('-', ''), type: 'checkout.session.completed',
      object: 'event', livemode: false, created: Math.floor(Date.now() / 1000), data: { object: checkout.object },
    });
    const now = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', config.STRIPE_TEST_WEBHOOK_SECRET!).update(now + '.' + raw).digest('hex');
    const delivered = await fetch(base + 'payments/webhooks/stripe', {
      method: 'POST', body: raw,
      headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 't=' + now + ',v1=' + signature },
    });
    assert.equal(delivered.status, 200);
    const stripeRow = await deps.db.stripeAttempt.findUniqueOrThrow({ where: { id: checkout.attempt.id } });
    assert.equal(stripeRow.journalId, saved.journalId);
    assert.equal(await deps.db.stripeEvent.count({ where: { attemptId: stripeRow.id } }), 1);
    assert.equal(await deps.db.stripeEvent.count({ where: { attemptId: stripeRow.id, captureJournalId: { not: null } } }), 0);

    const deposit = await order('deposit');
    const payhere = await deps.db.payHereAttempt.create({ data: {
      orderId: deposit.id, createdAt: new Date(), expiresAt: new Date(Date.now() + 60_000),
    } });
    payHereAmounts.set(payhere.id, '1500.01');
    const beforeDeposit = await databaseNow(deps.db);
    const recoveredDeposit = await serverClock(-120_000, async () => {
      const skewedSession = await sessionFor(admin.userId, 'admin');
      return recover(deposit.id, capture, skewedSession);
    });
    assert.equal(recoveredDeposit.status, 200);
    const deposited = await recoveredDeposit.json();
    await assertRecoveryClock(deposited, beforeDeposit);
    const signedFields = ['1210000', payhere.id, '1500.01', 'LKR', '2'];
    const md5 = (value: string) => createHash('md5').update(value).digest('hex').toUpperCase();
    const form = new URLSearchParams({
      merchant_id: signedFields[0]!, order_id: payhere.id, payhere_amount: signedFields[2]!, payhere_currency: 'LKR',
      payment_id: '320025071278', status_code: '2', md5sig: md5(signedFields.join('') + md5('fixture-secret')),
    });
    assert.equal((await fetch(base + 'payments/webhooks/payhere', { method: 'POST', body: form })).status, 200);
    const events = await deps.db.payHereEvent.findMany({ where: { attemptId: payhere.id } });
    assert.equal(events.length, 1);
    assert.equal(events[0]?.source, 'retrieval');
    assert.equal(events[0]?.journalId, deposited.journalId);
    const beforeCheck = await databaseNow(deps.db);
    const currentDeposit = await serverClock(120_000, async () => {
      const response = await fetch(recon(deposit.id), admin);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      return response.json();
    });
    const checked = new Date(currentDeposit.checkedAt);
    assert.ok(beforeCheck <= checked && checked <= await databaseNow(deps.db),
      'The reconciliation report uses the database clock');
    assert.equal(currentDeposit.captureEvidence, 'audited_recovery');
    assert.equal(currentDeposit.recoveryCaptureVerified, true);
    assert.equal(currentDeposit.localStatus, 'review');
    assert.equal(currentDeposit.assessment, 'needs_review');
    assert.doesNotMatch(JSON.stringify(currentDeposit), /320025071278/);
    const history = await fetch(recon(deposit.id) + '/recoveries', admin);
    assert.equal(history.status, 200);
    assert.equal(history.headers.get('cache-control'), 'private, no-store');
    assert.deepEqual((await history.json()).items, [deposited]);

    if (blockedCause === 'partial refund') {
      const reconciliationAdmin = await fixture('admin');
      await deps.db.paymentOrder.update({ where: { id: deposit.id }, data: { status: 'paid' } });
      try {
        const mislabeled = await fetch(recon(deposit.id), reconciliationAdmin);
        assert.equal(mislabeled.status, 200);
        const state = await mislabeled.json();
        assert.equal(state.providerStatus, 'captured');
        assert.equal(state.captureEvidence, 'audited_recovery');
        assert.equal(state.assessment, 'needs_review');
        assert.equal(state.recoveryCaptureVerified, false);
      } finally {
        await deps.db.paymentOrder.update({ where: { id: deposit.id }, data: { status: 'review' } });
        const payHereLimit = createHmac('sha256', Buffer.from(config.AUTH_JWT_SECRET, 'hex')).update('payhere').digest('hex');
        await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${payHereLimit}`);
      }
    }

    payHerePaymentId = '320025071279';
    const mismatchedDeposit = await (await fetch(recon(deposit.id), admin)).json();
    assert.equal(mismatchedDeposit.captureEvidence, 'audited_recovery');
    assert.equal(mismatchedDeposit.recoveryCaptureVerified, false);
    payHerePaymentId = '320025071278';
    payHereStatus = 'REFUNDED';
    const refundedDeposit = await (await fetch(recon(deposit.id), admin)).json();
    assert.equal(refundedDeposit.providerStatus, 'refunded');
    assert.equal(refundedDeposit.recoveryCaptureVerified, false);

    const balance = await order('balance');
    await stripe(balance.id, false);
    const beforeExpiry = await databaseNow(deps.db);
    const expired = await serverClock(120_000, () => recover(balance.id, { ...capture, expectedOutcome: 'expired' }));
    assert.equal(expired.status, 200);
    const expiredAction = await expired.json();
    assert.equal(expiredAction.journalId, null);
    await assertRecoveryClock(expiredAction, beforeExpiry);

    if (blockedCause === 'partial refund') {
      // Start a new request window in this fixture's isolated rate-limit namespace.
      const stripeLimit = createHmac('sha256', Buffer.from(config.AUTH_JWT_SECRET, 'hex')).update('stripe').digest('hex');
      await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${stripeLimit}`);
      const currentAdvance = await (await fetch(recon(advance.id), admin)).json();
      assert.equal(currentAdvance.captureEvidence, 'audited_recovery');
      assert.equal(currentAdvance.recoveryCaptureVerified, true);
      assert.equal(currentAdvance.localStatus, 'review');
      cleanEvidence = false;
      const refundedAdvance = await (await fetch(recon(advance.id), admin)).json();
      assert.equal(refundedAdvance.providerStatus, 'mismatch');
      assert.equal(refundedAdvance.recoveryCaptureVerified, false);
    }
    const recoveredOrders = await deps.db.paymentOrder.findMany({ where: { bookingId: booking.id } });
    const states = new Map(recoveredOrders.map(item => [item.purpose, item.status]));
    assert.deepEqual(states, new Map([['advance', 'review'], ['deposit', 'review'], ['balance', 'cancelled']]));

    const postings = await deps.db.journalEntry.findMany({
      where: { transactionId: { in: [saved.journalId, deposited.journalId] }, amountMinor: { gt: 0n } },
      include: { account: true },
    });
    assert.equal(postings.length, 2);
    assert.deepEqual(postings.map(item => item.account.scope).sort(), [advance.id, deposit.id].sort().map(id => 'sandbox:review:' + id));
    const receipts = await fetch(base + 'bookings/' + booking.id + '/documents', customer);
    assert.equal(receipts.status, 200);
    const providerDocuments = await fetch(base + 'bookings/' + booking.id + '/documents', artist);
    assert.equal(providerDocuments.status, 200);
    assert.deepEqual((await providerDocuments.json()).items, []);
    const documents = (await receipts.json()).items;
    assert.equal(documents.length, 2);
    for (const document of documents) {
      assert.equal(document.environment, 'sandbox');
      assert.equal(document.snapshot.kind, 'receipt');
      assert.equal(document.snapshot.disposition, 'review');
      assert.deepEqual(document.snapshot.issuer, issuer);
      assert.equal(document.snapshot.amountMinor, 150001);
      assert.equal(document.snapshot.issuedAt, document.snapshot.orderId === advance.id ? saved.observedAt : deposited.observedAt);
      assert.deepEqual(document.snapshot.stripeAmount,
        document.snapshot.gateway === 'Stripe' ? { currency: 'USD', amountMinor: 421 } : undefined);
      assert.equal((await fetch(base + 'documents/' + document.id, artist)).status, 404);
      const review = await (await fetch(base + 'admin/payment-orders/' + document.snapshot.orderId + '/capture-receipt-audit', admin)).json();
      assert.equal(review.receiptId, document.id);
      assert.equal(review.captureEvidence, 'audited_recovery');
      assert.deepEqual(review.checks, {
        captureVerified: true, receiptMatchesCapture: true, issuerRecorded: true, pdfIntegrity: 'not_ready',
      });
    }

    if (blockedCause === 'partial refund') {
      const orderPath = 'admin/payment-orders/' + deposit.id;
      for (const route of [
        'admin/analytics', 'me/analytics', orderPath + '/reconciliation',
        orderPath + '/reconciliation/recoveries', orderPath + '/capture-receipt-audit',
      ]) {
        for (const [actor, status] of [[undefined, 401], [customer, 403]] as const) {
          const denied = await fetch(base + route, actor);
          assert.equal(denied.status, status);
          assert.equal(denied.headers.get('cache-control'), 'private, no-store');
          await denied.body?.cancel();
        }
      }
    }

    const dayMs = 86_400_000;
    const nextUtcDay = new Date((await databaseNow(deps.db)).getTime() + dayMs).toISOString().slice(0, 10);
    await serverClock(31 * dayMs, async () => {
      const providerSession = await sessionFor(artist.userId, 'artist');
      const response = await fetch(base + 'me/analytics', providerSession);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const providerReport = await response.json();
      assert.equal(providerReport.money.captureReviewMinor, '300002');
      assert.equal(providerReport.money.serviceCapturedMinor, '0');
      assert.equal(providerReport.money.depositCapturedMinor, '0');
      assert.equal(providerReport.to, nextUtcDay);

      const adminSession = await sessionFor(admin.userId, 'admin');
      const adminResponse = await fetch(base + 'admin/analytics', adminSession);
      assert.equal(adminResponse.status, 200);
      assert.equal(adminResponse.headers.get('cache-control'), 'private, no-store');
      assert.equal((await adminResponse.json()).to, nextUtcDay);
    });
  } finally {
    try {
      if (bookingId) {
        const orders = { bookingId };
        await deps.db.paymentRecoveryAction.deleteMany({ where: { order: orders } });
        await deps.db.stripeEvent.deleteMany({ where: { attempt: { order: orders } } });
        await deps.db.stripeAttempt.deleteMany({ where: { order: orders } });
        await deps.db.payHereEvent.deleteMany({ where: { attempt: { order: orders } } });
        await deps.db.payHereAttempt.deleteMany({ where: { order: orders } });
        await deps.db.bookingDocument.deleteMany({ where: { bookingId } });
        await deps.db.paymentOrder.deleteMany({ where: orders });
        await deps.db.outboxEvent.deleteMany({ where: { payload: { path: ['sourceId'], equals: bookingId } } });
        await deps.db.booking.delete({ where: { id: bookingId } });
      }
      await deps.db.authUser.deleteMany({ where: { id: { in: ids } } });
    } finally {
      await app.close();
    }
  }
});
