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

const merchantId = '1210000';
const merchantSecret = 'fixture-checkout-secret';
const config = readConfig({
  ...process.env, AUTH_RATE_PREFIX: 'checkout-clock-test-' + randomUUID(),
  STRIPE_TEST_SECRET_KEY: 'sk_test_checkout_clock', STRIPE_TEST_WEBHOOK_SECRET: 'whsec_checkout_clock',
  STRIPE_TEST_FOREIGN_CURRENCIES: 'true',
  PAYHERE_SANDBOX_CHECKOUT_ENABLED: 'true',
  PAYHERE_SANDBOX_MERCHANT_ID: merchantId, PAYHERE_SANDBOX_MERCHANT_SECRET: merchantSecret,
  PAYHERE_SANDBOX_NOTIFY_URL: 'https://staging.test/api/v1/payments/webhooks/payhere',
  PAYHERE_SANDBOX_RETRIEVAL_APP_ID: 'fixture-app', PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET: 'fixture-secret',
});
if (config.NODE_ENV !== 'test' || !new URL(config.DATABASE_URL).pathname.endsWith('_test')) {
  throw new Error('Checkout timing requires an isolated *_test database.');
}

test('checkout deadlines and PayHere capture timing follow PostgreSQL across API clocks', async t => {
  const localFetch = globalThis.fetch;
  const stripeExpiries: number[] = [];
  const embeddedSessions = new Map<string, Record<string, unknown>>();
  let ratesReads = 0;
  const rateUpdated = Math.floor(Date.now() / 1000);
  const payHereCaptures = new Map<string, { amount: string; payment_id: string }>();
  let beforeStripeResponse: (() => Promise<void>) | undefined;
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === 'https://open.er-api.com/v6/latest/LKR') {
      ratesReads++;
      return Response.json({
        result: 'success', base_code: 'LKR', rates: { SGD: 0.0042, USD: 0.0032 },
        time_last_update_unix: rateUpdated, time_next_update_unix: rateUpdated + 86_400,
      });
    }
    if (url.hostname === 'sandbox.payhere.lk') {
      if (url.pathname.endsWith('/oauth/token')) {
        assert.equal(init?.method, 'POST');
        return Response.json({ access_token: 'fixture-token', token_type: 'bearer', expires_in: 599, scope: 'SANDBOX' });
      }
      assert.equal(url.pathname, '/merchant/v1/payment/search');
      assert.equal(init?.method, 'GET');
      const orderId = url.searchParams.get('order_id')!;
      assert.ok(payHereCaptures.has(orderId));
      return Response.json({ status: 1, data: [{ ...payHereCaptures.get(orderId), order_id: orderId, currency: 'LKR', status: 'RECEIVED' }] });
    }
    if (url.hostname !== 'api.stripe.com') return localFetch(input, init);
    if (init?.method !== 'POST') {
      const embedded = embeddedSessions.get(url.pathname.split('/').at(-1)!);
      assert.ok(embedded);
      return Response.json(embedded);
    }
    assert.equal(url.pathname, '/v1/checkout/sessions');
    const body = init.body as URLSearchParams;
    const expiresAt = Number(body.get('expires_at'));
    stripeExpiries.push(expiresAt);
    await beforeStripeResponse?.();
    const id = 'cs_test_' + randomUUID().replaceAll('-', '');
    const embedded = body.get('ui_mode') === 'custom';
    const session = {
      object: 'checkout.session', id, livemode: false,
      client_reference_id: body.get('client_reference_id'), amount_total: Number(body.get('line_items[0][price_data][unit_amount]')),
      currency: body.get('line_items[0][price_data][currency]'), mode: 'payment', status: 'open', payment_status: 'unpaid',
      expires_at: expiresAt, url: embedded ? null : 'https://checkout.stripe.com/pay/test_session',
      ...(embedded ? { client_secret: id + '_secret_token%23fixture' } : {}),
    };
    if (embedded) embeddedSessions.set(id, session);
    return Response.json(session);
  });

  const deps = resources(config);
  const { app } = await createApp(config, deps);
  const userIds: string[] = [];
  const bookingIds: string[] = [];
  const billing = {
    firstName: 'Test', lastName: 'Customer', phone: '0771234567',
    address: 'Main Street', city: 'Colombo', country: 'Sri Lanka',
  };
  const terms = { version: 1, currency: 'LKR', totalMinor: 10000, serviceAdvanceMinor: 5000, depositMinor: 2500 };

  try {
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl() + '/api/v1/';
    async function member(role: 'customer' | 'artist' | 'admin') {
      const user = await deps.db.authUser.create({ data: {
        roles: [role], email: randomUUID() + '@stagelink.test', emailVerifiedAt: new Date(),
        displayName: 'Checkout clock fixture', passwordHash: 'unused',
      } });
      userIds.push(user.id);
      return user.id;
    }
    const customerId = await member('customer');
    const providerId = await member('artist');
    async function authHeaders(userId: string, activeRole: 'customer' | 'artist' | 'admin') {
      const session = await deps.db.authSession.create({ data: {
        userId, activeRole, expiresAt: new Date(Date.now() + 600_000),
      } });
      const accessToken = await new SignJWT({ sid: session.id }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setSubject(userId).setIssuer('stagelink-api').setAudience('stagelink-web')
        .setIssuedAt(Math.floor(Date.now() / 1000) - 180).setExpirationTime('10m')
        .sign(Buffer.from(config.AUTH_JWT_SECRET, 'hex'));
      return {
        Authorization: 'Bearer ' + accessToken, Origin: config.WEB_ORIGIN,
        'Content-Type': 'application/json', 'X-CSRF-Token': csrfFor(config.AUTH_JWT_SECRET, session.id),
      };
    }
    const customerHeaders = await authHeaders(customerId, 'customer');
    async function request(path: string, body?: object, headers = customerHeaders) {
      const response = await fetch(base + path, {
        headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, body: await response.json(), cacheControl: response.headers.get('cache-control') };
    }
    async function bookingAt(offsetMs: number) {
      const now = await databaseNow(deps.db);
      const startsAt = new Date(now.getTime() + offsetMs);
      const booking = await deps.db.booking.create({ data: {
        customerId, providerId, startsAt, endsAt: new Date(startsAt.getTime() + 3600_000),
        requestKey: randomUUID(), requestDigest: '0'.repeat(64), agreedAt: new Date(now.getTime() - 120_000),
        targetKind: 'gig', targetId: randomUUID(), targetVersion: 1, holdExpiresAt: startsAt, snapshot: {},
      } });
      bookingIds.push(booking.id);
      const quotation = await deps.db.bookingQuotation.create({ data: {
        bookingId: booking.id, version: 1, authorId: providerId, lines: [], terms: 'Checkout clock fixture',
        totalMinor: terms.totalMinor, decidedAt: booking.agreedAt, decision: 'accepted', decidedBy: customerId,
      } });
      const artifact = JSON.stringify(terms);
      await deps.db.bookingAgreement.create({ data: {
        bookingId: booking.id, quotationId: quotation.id, artifact,
        digest: createHash('sha256').update(artifact).digest('hex'),
      } });
      return booking;
    }
    const orderPath = (bookingId: string) => 'bookings/' + bookingId + '/payment-orders';
    const newOptionsPath = (bookingId: string) => 'bookings/' + bookingId + '/payment-order-options';
    const paymentPath = (orderId: string) => 'payment-orders/' + orderId;
    const optionsPath = (orderId: string) => paymentPath(orderId) + '/checkout-options';
    const order = async (bookingId: string, purpose: 'advance' | 'deposit') => {
      const result = await request(orderPath(bookingId), { purpose });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      return result.body.id as string;
    };
    async function notify(fields: { order_id: string; amount: string }, providerId: string) {
      const md5 = (value: string) => createHash('md5').update(value).digest('hex').toUpperCase();
      const hashed = md5(merchantId + fields.order_id + fields.amount + 'LKR2' + md5(merchantSecret));
      const body = new URLSearchParams({
        merchant_id: merchantId, order_id: fields.order_id, payment_id: providerId, payhere_amount: fields.amount,
        payhere_currency: 'LKR', status_code: '2', md5sig: hashed,
      });
      const response = await fetch(base + 'payments/webhooks/payhere', { method: 'POST', body });
      assert.equal(response.status, 200);
      payHereCaptures.set(fields.order_id, { amount: fields.amount, payment_id: providerId });
    }

    const near = await bookingAt(60_000);
    const payhere = await serverClock(120_000, async () => {
      const before = await request(newOptionsPath(near.id));
      assert.equal(before.status, 200);
      assert.equal(before.cacheControl, 'private, no-store');
      assert.equal(before.body.bookingId, near.id);
      assert.equal(before.body.currency, 'LKR');
      assert.ok(Date.parse(before.body.checkedAt) < near.startsAt.getTime());
      assert.deepEqual(before.body.items, [
        { purpose: 'advance', amountMinor: terms.serviceAdvanceMinor },
        { purpose: 'deposit', amountMinor: terms.depositMinor },
      ]);
      assert.equal(await deps.db.paymentOrder.count({ where: { bookingId: near.id } }), 0);
      const advance = await order(near.id, 'advance');
      assert.deepEqual((await request(newOptionsPath(near.id))).body.items, [{ purpose: 'deposit', amountMinor: terms.depositMinor }]);
      const deposit = await order(near.id, 'deposit');
      assert.deepEqual((await request(newOptionsPath(near.id))).body.items, []);
      const options = await request(optionsPath(advance));
      assert.equal(options.status, 200);
      assert.equal(options.cacheControl, 'private, no-store');
      assert.equal(options.body.selectedGateway, null);
      assert.deepEqual(options.body.gateways, [
        { gateway: 'stripe', available: false, attemptExpiresAt: null, unavailableReasons: ['INSUFFICIENT_CHECKOUT_TIME'] },
        { gateway: 'payhere', available: true, attemptExpiresAt: null, unavailableReasons: [] },
      ]);
      assert.equal(await deps.db.payHereAttempt.count({ where: { orderId: advance } }), 0);
      assert.equal(await deps.db.stripeAttempt.count({ where: { orderId: advance } }), 0);
      const providerHeaders = await authHeaders(providerId, 'artist');
      const otherCustomerHeaders = await authHeaders(await member('customer'), 'customer');
      assert.equal((await request(newOptionsPath(near.id), undefined, providerHeaders)).status, 404);
      assert.equal((await request(newOptionsPath(near.id), undefined, otherCustomerHeaders)).status, 404);
      assert.equal((await request(optionsPath(advance), undefined, providerHeaders)).status, 404);
      assert.equal((await request(optionsPath(advance), undefined, otherCustomerHeaders)).status, 404);
      const advanceCheckout = await request(paymentPath(advance) + '/sessions', billing);
      const depositCheckout = await request(paymentPath(deposit) + '/sessions', billing);
      assert.equal(advanceCheckout.status, 200);
      assert.equal(depositCheckout.status, 200);
      assert.equal(advanceCheckout.body.expiresAt, near.startsAt.toISOString());
      assert.equal(depositCheckout.body.expiresAt, near.startsAt.toISOString());
      const locked = (await request(optionsPath(deposit))).body;
      assert.equal(locked.selectedGateway, 'payhere');
      assert.deepEqual(locked.gateways[1], {
        gateway: 'payhere', available: true, attemptExpiresAt: depositCheckout.body.expiresAt, unavailableReasons: [],
      });
      assert.equal(locked.gateways[0].available, false);
      assert.ok(locked.gateways[0].unavailableReasons.includes('CHECKOUT_GATEWAY_SELECTED'));
      await notify(advanceCheckout.body.fields, '320025071279');
      assert.equal((await request(paymentPath(advance))).body.status, 'paid');
      const adminHeaders = await authHeaders(await member('admin'), 'admin');
      const reconciled = await request('admin/payment-orders/' + advance + '/reconciliation', undefined, adminHeaders);
      assert.equal(reconciled.status, 200);
      assert.equal(reconciled.body.captureEvidence, 'signed_callback');
      assert.equal(reconciled.body.assessment, 'consistent');
      assert.doesNotMatch(JSON.stringify(reconciled.body), /320025071279/);
      const receipt = await request('admin/payment-orders/' + advance + '/capture-receipt-audit', undefined, adminHeaders);
      assert.equal(receipt.status, 200);
      assert.equal(receipt.body.captureEvidence, 'signed_callback');
      assert.equal(receipt.body.checks.receiptMatchesCapture, true);
      assert.equal(receipt.body.checks.pdfIntegrity, 'not_ready');
      assert.deepEqual((await request(newOptionsPath(near.id))).body.items, []);
      await deps.db.bookingCompletion.create({ data: {
        bookingId: near.id, reportedBy: providerId, reportedAt: await databaseNow(deps.db),
        originalMinor: terms.totalMinor, advanceMinor: terms.serviceAdvanceMinor, overtimeMinor: 0,
        overtimeMinutes: 0, balanceMinor: 5000, platformFeeMinor: 500,
      } });
      assert.deepEqual((await request(newOptionsPath(near.id))).body.items, [{ purpose: 'balance', amountMinor: 5000 }]);
      const balance = await request(orderPath(near.id), { purpose: 'balance' });
      assert.equal(balance.status, 200);
      assert.equal(balance.body.amountMinor, 5000);
      assert.deepEqual((await request(newOptionsPath(near.id))).body.items, []);
      assert.ok((await request(optionsPath(advance))).body.gateways.every(
        (option: { available: boolean; unavailableReasons: string[] }) => !option.available && option.unavailableReasons.includes('CHECKOUT_NOT_ELIGIBLE'),
      ));
      return { deposit, fields: depositCheckout.body.fields };
    });
    const now = await databaseNow(deps.db);
    await deps.db.payHereAttempt.update({
      where: { orderId: payhere.deposit },
      data: { createdAt: new Date(now.getTime() - 30_000), expiresAt: new Date(now.getTime() - 1000) },
    });
    await serverClock(-120_000, async () => {
      const expired = (await request(optionsPath(payhere.deposit))).body;
      assert.deepEqual(expired.gateways[1].unavailableReasons, ['CHECKOUT_EXPIRED']);
      assert.equal((await request(paymentPath(payhere.deposit) + '/sessions', billing)).body.code, 'CHECKOUT_EXPIRED');
      await notify(payhere.fields, '320025071280');
      await notify(payhere.fields, '320025071280');
      assert.equal((await request(paymentPath(payhere.deposit))).body.status, 'review');
    });
    const lateEvent = await deps.db.payHereEvent.findMany({ where: { attemptId: payhere.fields.order_id } });
    assert.equal(lateEvent.length, 1);
    assert.ok(lateEvent[0]?.journalId);
    assert.ok(lateEvent[0].receivedAt >= now);
    const credited = await deps.db.journalEntry.findFirstOrThrow({
      where: { transactionId: lateEvent[0].journalId, amountMinor: 2500n }, include: { account: true },
    });
    assert.equal(credited.account.scope, 'sandbox:review:' + payhere.deposit);

    const stripeBooking = await bookingAt(31 * 60_000);
    const stripeOrder = await order(stripeBooking.id, 'advance');
    const stripePath = paymentPath(stripeOrder) + '/sessions/stripe';
    const freshStripeOptions = (await request(optionsPath(stripeOrder))).body;
    assert.ok(freshStripeOptions.gateways.every((option: { available: boolean }) => option.available));
    const stripe = await serverClock(120_000, () => request(stripePath, {}));
    assert.equal(stripe.status, 200);
    assert.deepEqual(stripeExpiries, [Math.floor(stripeBooking.startsAt.getTime() / 1000)]);
    assert.equal(stripe.body.expiresAt, new Date(stripeExpiries[0]! * 1000).toISOString());
    assert.deepEqual(await request(stripePath, {}), stripe);
    const selectedStripe = (await request(optionsPath(stripeOrder))).body;
    assert.equal(selectedStripe.selectedGateway, 'stripe');
    assert.deepEqual(selectedStripe.gateways[0], {
      gateway: 'stripe', available: true, attemptExpiresAt: stripe.body.expiresAt, unavailableReasons: [],
    });
    assert.deepEqual(selectedStripe.gateways[1].unavailableReasons, ['CHECKOUT_GATEWAY_SELECTED']);
    assert.equal(stripeExpiries.length, 1);

    const stripeDeposit = await order(stripeBooking.id, 'deposit');
    beforeStripeResponse = async () => {
      const observedAt = await databaseNow(deps.db);
      const startsAt = new Date(observedAt.getTime() - 1000);
      await deps.db.booking.update({
        where: { id: stripeBooking.id }, data: { startsAt, holdExpiresAt: startsAt },
      });
    };
    const lateStripe = await serverClock(-120_000, () => request(paymentPath(stripeDeposit) + '/sessions/stripe', {}));
    assert.equal(lateStripe.status, 409);
    assert.equal(lateStripe.body.code, 'CHECKOUT_NOT_ELIGIBLE');
    const needsReconciliation = await deps.db.stripeAttempt.findUniqueOrThrow({ where: { orderId: stripeDeposit } });
    assert.ok(needsReconciliation.sessionId);
    assert.equal(needsReconciliation.checkoutUrl, null);

    beforeStripeResponse = undefined;
    const regionalBooking = await bookingAt(35 * 60_000);
    const regionalOrder = await deps.db.paymentOrder.create({
      data: { bookingId: regionalBooking.id, purpose: 'advance', amountMinor: 600_000 },
    });
    const regionalPath = paymentPath(regionalOrder.id);
    const currencyPath = regionalPath + '/stripe-currency-options';
    const sessionPath = regionalPath + '/sessions/stripe';
    const unrelated = await authHeaders(await member('customer'), 'customer');
    assert.equal((await request(currencyPath, undefined, unrelated)).status, 404);
    assert.equal(ratesReads, 0);
    const quote = await request(currencyPath);
    assert.equal(quote.status, 200);
    assert.equal(quote.cacheControl, 'private, no-store');
    assert.deepEqual(quote.body.options, [
      { currency: 'LKR', amountMinor: 600_000 },
      { currency: 'SGD', amountMinor: 2_520 },
      { currency: 'USD', amountMinor: 1_920 },
    ]);
    const staleQuote = await request(sessionPath, { currency: 'SGD', amountMinor: 2_521 });
    assert.equal(staleQuote.status, 409);
    assert.equal(staleQuote.body.code, 'STRIPE_CURRENCY_QUOTE_CHANGED');
    assert.equal(await deps.db.stripeAttempt.count({ where: { orderId: regionalOrder.id } }), 0);
    const regionalChoice = { currency: 'SGD', amountMinor: 2_520 };
    const regional = await request(sessionPath, regionalChoice);
    assert.equal(regional.status, 200, JSON.stringify(regional.body));
    const locked = await request(currencyPath);
    assert.deepEqual(locked.body, { options: [regionalChoice], rateUpdatedAt: quote.body.rateUpdatedAt });
    assert.deepEqual(await request(sessionPath, {}), regional);
    assert.equal((await request(sessionPath, { currency: 'USD', amountMinor: 1_920 })).status, 409);
    assert.equal((await deps.db.paymentOrder.findUniqueOrThrow({ where: { id: regionalOrder.id } })).amountMinor, 600_000);
    assert.equal(ratesReads, 1);

    const embeddedBooking = await bookingAt(35 * 60_000);
    const embeddedOrder = await order(embeddedBooking.id, 'advance');
    const embeddedPath = paymentPath(embeddedOrder) + '/sessions/stripe';
    const embeddedSelection = { embedded: true, currency: 'LKR', amountMinor: terms.serviceAdvanceMinor };
    const embeddedCheckout = await request(embeddedPath, embeddedSelection);
    assert.equal(embeddedCheckout.status, 200);
    assert.equal(embeddedCheckout.cacheControl, 'private, no-store');
    assert.equal(embeddedCheckout.body.url, undefined);
    const embeddedAttempt = await deps.db.stripeAttempt.findUniqueOrThrow({ where: { orderId: embeddedOrder } });
    assert.equal(embeddedAttempt.embedded, true);
    assert.equal(embeddedCheckout.body.clientSecret, embeddedAttempt.sessionId + '_secret_token%23fixture');
    assert.deepEqual(await request(embeddedPath, embeddedSelection), embeddedCheckout);
    assert.equal((await request(embeddedPath, {})).body.code, 'STRIPE_CHECKOUT_MODE_LOCKED');
    assert.equal((await request(paymentPath(embeddedOrder))).body.status, 'pending');

    const stripeSession = embeddedSessions.get(embeddedAttempt.sessionId!);
    assert.ok(stripeSession);
    const receivedAt = Math.floor(Date.now() / 1000);
    const eventId = 'evt_' + randomUUID().replaceAll('-', '');
    const payload = JSON.stringify({
      id: eventId, object: 'event', type: 'checkout.session.completed', livemode: false, created: receivedAt,
      data: { object: { ...stripeSession, status: 'complete', payment_status: 'paid', client_secret: null } },
    });
    const signature = createHmac('sha256', config.STRIPE_TEST_WEBHOOK_SECRET!).update(receivedAt + '.' + payload).digest('hex');
    for (let delivery = 0; delivery < 2; delivery++) {
      const response = await fetch(base + 'payments/webhooks/stripe', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${receivedAt},v1=${signature}` }, body: payload,
      });
      assert.equal(response.status, 200, await response.text());
    }
    assert.equal(await deps.db.stripeEvent.count({ where: { attemptId: embeddedAttempt.id } }), 1);
    assert.equal((await request(paymentPath(embeddedOrder))).body.status, 'paid');
    assert.equal((await request('bookings/' + embeddedBooking.id + '/journey')).body.advancePaid, true);

    const past = await bookingAt(-60_000);
    assert.deepEqual((await serverClock(-120_000, () => request(newOptionsPath(past.id)))).body.items, []);
    const rejected = await serverClock(-120_000, () => request(orderPath(past.id), { purpose: 'advance' }));
    assert.equal(rejected.status, 409);
    assert.equal(rejected.body.code, 'PAYMENT_NOT_ELIGIBLE');
    assert.equal(await deps.db.paymentOrder.count({ where: { bookingId: past.id } }), 0);
  } finally {
    try {
      const bookings = { bookingId: { in: bookingIds } };
      await deps.db.payHereEvent.deleteMany({ where: { attempt: { order: bookings } } });
      await deps.db.payHereAttempt.deleteMany({ where: { order: bookings } });
      await deps.db.stripeEvent.deleteMany({ where: { attempt: { order: bookings } } });
      await deps.db.stripeAttempt.deleteMany({ where: { order: bookings } });
      await deps.db.bookingDocument.deleteMany({ where: bookings });
      await deps.db.paymentOrder.deleteMany({ where: bookings });
      await deps.db.bookingCompletion.deleteMany({ where: bookings });
      await deps.db.bookingAgreement.deleteMany({ where: bookings });
      await deps.db.bookingQuotation.deleteMany({ where: bookings });
      await deps.db.outboxEvent.deleteMany({ where: { OR: bookingIds.map(id => ({ payload: { path: ['sourceId'], equals: id } })) } });
      await deps.db.booking.deleteMany({ where: { id: { in: bookingIds } } });
      await deps.db.authUser.deleteMany({ where: { id: { in: userIds } } });
    } finally {
      await app.close();
    }
  }
});
