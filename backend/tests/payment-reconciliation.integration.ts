import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { SignJWT } from 'jose';
import { createApp } from '../api/src/app.js';
import { csrfFor } from '../api/src/auth/security.js';
import { documentKey, processBookingDocuments } from '../shared/booking-documents.js';
import { readConfig } from '../shared/config.js';
import { MediaStore } from '../shared/media-store.js';
import { postedBalance } from '../shared/payments/journal.js';
import { resources } from '../shared/resources.js';

if (process.env.NODE_ENV !== 'test' || !new URL(process.env.DATABASE_URL ?? 'postgresql://localhost/').pathname.endsWith('_test')) {
  throw new Error('Payment reconciliation requires an isolated *_test database.');
}

for (const currency of ['LKR', 'SGD'] as const) test(`administrator reconciliation matches signed ${currency} captures and LKR accounting`, async t => {
  const config = readConfig({
    ...process.env, STRIPE_TEST_SECRET_KEY: 'sk_test_reconciliation', STRIPE_TEST_WEBHOOK_SECRET: 'whsec_reconciliation',
    BOOKING_DOCUMENT_ISSUER: JSON.stringify({ legalName: 'StageLink Test Issuer', registeredAddress: 'Example Road, Colombo' }),
    AUTH_RATE_PREFIX: 'payment-reconciliation-test-' + randomUUID(),
  });
  const originalFetch = globalThis.fetch;
  let matches = true;
  let gatewayReads = 0;
  let capabilitiesReads = 0;
  let chargeDisputed = false;
  let refundedMinor = 0;
  const deps = resources(config);
  const store = new MediaStore(config);
  const users: string[] = [];
  let bookingId: string | undefined;
  let orderId: string | undefined;
  let reviewedBookingId: string | undefined;
  let reviewedOrderId: string | undefined;
  let stripePayload: object = {};
  let sessionId = 'cs_test_reconciliation_' + randomUUID().replaceAll('-', '');
  const refundId = 're_review_' + randomUUID().replaceAll('-', '');
  let refundChargeId = 'ch_unrelated';
  const expectedAmount = currency === 'LKR' ? 150_000 : 630;
  t.mock.method(globalThis, 'fetch', (input: string | URL | Request, init?: RequestInit) => {
    if (typeof input === 'string' && input === 'https://api.stripe.com/v1/checkout/sessions/' + sessionId) {
      gatewayReads++;
      assert.equal(init?.method, 'GET');
      return Promise.resolve(Response.json({ ...stripePayload, amount_total: matches ? expectedAmount : 100 }));
    }
    if (typeof input === 'string' && input.startsWith('https://api.stripe.com/v1/payment_intents/pi_reconciliation?')) {
      assert.equal(init?.method, 'GET');
      const providerCurrency = currency.toLowerCase();
      return Promise.resolve(Response.json({
        id: 'pi_reconciliation', object: 'payment_intent', livemode: false, currency: providerCurrency,
        amount_received: expectedAmount, status: 'succeeded',
        latest_charge: {
          id: 'ch_review_capture', object: 'charge', payment_intent: 'pi_reconciliation', livemode: false, currency: providerCurrency,
          paid: true, captured: true, disputed: chargeDisputed, amount_captured: expectedAmount, amount_refunded: refundedMinor,
        },
      }));
    }
    if (input === 'https://api.stripe.com/v1/refunds/' + refundId) {
      assert.equal(init?.method, 'GET');
      return Promise.resolve(Response.json({ object: 'refund', id: refundId, payment_intent: 'pi_reconciliation',
        charge: refundChargeId, amount: expectedAmount, currency: currency.toLowerCase(), status: 'succeeded' }));
    }
    if (typeof input === 'string' && input.startsWith('https://api.stripe.com/v1/')) {
      capabilitiesReads++;
      assert.equal(init?.method, 'GET');
      if (input.endsWith('/account')) return Promise.resolve(Response.json({
        object: 'account', id: 'acct_platform', country: 'US', charges_enabled: true, payouts_enabled: true,
      }));
      if (input.endsWith('/balance')) return Promise.resolve(Response.json({
        object: 'balance', livemode: false, available: [{ currency: 'lkr', amount: 250000, source_types: { card: 175000 } }],
      }));
      if (input.endsWith('/country_specs/US')) return Promise.resolve(Response.json({
        object: 'country_spec', id: 'US', supported_payment_currencies: ['lkr'], supported_bank_account_currencies: {},
      }));
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    return originalFetch(input, init);
  });
  const { app } = await createApp(config, deps);

  try {
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl() + '/api/v1/admin/payment-orders/';
    async function fixture(role: 'admin' | 'customer' | 'artist', verified = true) {
      const user = await deps.db.authUser.create({ data: {
        roles: [role], email: randomUUID() + '@stagelink.test', emailVerifiedAt: verified ? new Date() : null,
        displayName: 'Reconciliation fixture', passwordHash: 'unused',
      } });
      users.push(user.id);
      const session = await deps.db.authSession.create({ data: {
        userId: user.id, activeRole: role, expiresAt: new Date(Date.now() + 600_000),
      } });
      const accessToken = await new SignJWT({ sid: session.id })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' }).setSubject(user.id)
        .setIssuer('stagelink-api').setAudience('stagelink-web').setIssuedAt().setExpirationTime('10m')
        .sign(Buffer.from(config.AUTH_JWT_SECRET, 'hex'));
      return { userId: user.id, headers: { Authorization: 'Bearer ' + accessToken, Origin: config.WEB_ORIGIN,
        'Content-Type': 'application/json', 'X-CSRF-Token': csrfFor(config.AUTH_JWT_SECRET, session.id) } };
    }

    const admin = await fixture('admin');
    const unverified = await fixture('admin', false);
    const customer = await fixture('customer');
    const artist = await fixture('artist');
    const startsAt = new Date(Date.now() + 60_000);
    const booking = await deps.db.booking.create({ data: {
      customerId: customer.userId, providerId: artist.userId, requestKey: randomUUID(), requestDigest: '0'.repeat(64),
      targetKind: 'gig', targetId: randomUUID(), targetVersion: 1, startsAt, endsAt: new Date(Date.now() + 120_000),
      holdExpiresAt: startsAt, snapshot: {},
    } });
    bookingId = booking.id;
    const order = await deps.db.paymentOrder.create({ data: { bookingId, purpose: 'advance', amountMinor: 150000 } });
    orderId = order.id;
    const endpoint = base + order.id + '/reconciliation';
    const readiness = (await app.getUrl()) + '/api/v1/admin/payments/stripe-capabilities';
    const anonymousCapabilities = await fetch(readiness);
    assert.equal(anonymousCapabilities.status, 401);
    assert.equal(anonymousCapabilities.headers.get('cache-control'), 'private, no-store');
    assert.equal((await fetch(readiness, customer)).status, 403);
    assert.equal((await fetch(readiness, unverified)).status, 403);
    assert.equal((await fetch(readiness + '?connectedAccountId=invalid', admin)).status, 400);
    assert.equal(capabilitiesReads, 0);
    const capabilities = await fetch(readiness, admin);
    assert.equal(capabilities.status, 200);
    assert.equal(capabilities.headers.get('cache-control'), 'private, no-store');
    const evidence = await capabilities.json();
    assert.equal(evidence.status, 'checked');
    assert.deepEqual(evidence.platform, {
      country: 'US', chargesEnabled: true, lkrChargeCurrencyListed: true, availableLkrMinor: '250000', availableLkrCardMinor: '175000',
    });
    assert.equal(evidence.connectedAccount, null);
    assert.equal(capabilitiesReads, 3);
    assert.equal((await fetch(endpoint)).status, 401);
    assert.equal((await fetch(endpoint, customer)).status, 403);
    assert.equal((await fetch(endpoint, unverified)).status, 403);
    assert.equal((await fetch(base + randomUUID() + '/reconciliation', admin)).status, 404);
    const empty = await fetch(endpoint, admin);
    assert.equal(empty.status, 200);
    assert.equal((await empty.json()).providerStatus, 'not_started');
    assert.equal(gatewayReads, 0);

    await deps.db.paymentOrder.update({ where: { id: order.id }, data: { status: 'pending' } });
    const expiresAt = new Date(Math.floor(Date.now() / 1000 + 2100) * 1000);
    const attempt = await deps.db.stripeAttempt.create({ data: {
      orderId, createdAt: new Date(), expiresAt, sessionId, returnUrl: 'https://stage.test',
      ...(currency !== 'LKR' ? { chargeCurrency: currency, chargeAmountMinor: expectedAmount, currencyRateUpdatedAt: new Date() } : {}),
    } });
    stripePayload = {
      id: attempt.sessionId, client_reference_id: attempt.id, object: 'checkout.session', livemode: false,
      mode: 'payment', currency: currency.toLowerCase(), status: 'complete', payment_status: 'paid',
      expires_at: expiresAt.getTime() / 1000, url: null, payment_intent: 'pi_reconciliation',
      customer_details: { email: 'private@example.test' },
    };
    const observed = await fetch(endpoint, admin);
    assert.equal(observed.status, 200);
    const data = await observed.json();
    assert.deepEqual({ ...data, checkedAt: undefined }, {
      orderId, gateway: 'stripe', localStatus: 'pending', localCaptureRecorded: false,
      captureEvidence: null, recoveryCaptureVerified: false, stripeChargeCurrency: currency,
      providerStatus: 'captured', assessment: 'needs_review', checkedAt: undefined,
    });
    assert.ok(!JSON.stringify(data).includes('private@example.test'));
    matches = false;
    assert.equal((await (await fetch(endpoint, admin)).json()).providerStatus, 'mismatch');
    assert.equal(gatewayReads, 2);
    assert.equal((await deps.db.paymentOrder.findUniqueOrThrow({ where: { id: orderId } })).status, 'pending');
    assert.equal((await deps.db.stripeAttempt.findUniqueOrThrow({ where: { id: attempt.id } })).journalId, null);
    assert.equal(await deps.db.stripeEvent.count({ where: { attemptId: attempt.id } }), 0);

    const signedNotice = (id: string, paymentStatus: 'paid' | 'unpaid', valid = true, amount = expectedAmount) => {
      const now = Math.floor(Date.now() / 1000);
      const body = JSON.stringify({ id, object: 'event', type: 'checkout.session.completed', created: now, livemode: false,
        data: { object: { ...stripePayload, amount_total: amount, payment_status: paymentStatus } } });
      const signature = valid ? createHmac('sha256', config.STRIPE_TEST_WEBHOOK_SECRET!).update(now + '.' + body).digest('hex') : '0'.repeat(64);
      return fetch(new URL('/api/v1/payments/webhooks/stripe', base), {
        method: 'POST', body, headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${now},v1=${signature}` },
      });
    };
    const unpaidEvent = 'evt_' + randomUUID().replaceAll('-', '');
    const paidEvent = 'evt_' + randomUUID().replaceAll('-', '');
    assert.equal((await signedNotice(paidEvent, 'paid', false)).status, 401);
    assert.equal((await signedNotice(paidEvent, 'paid', true, expectedAmount + 1)).status, 409);
    assert.equal((await signedNotice(unpaidEvent, 'unpaid')).status, 200);
    assert.equal((await deps.db.stripeEvent.findUniqueOrThrow({ where: { id: unpaidEvent } })).captureJournalId, null);
    assert.equal((await signedNotice(paidEvent, 'paid')).status, 200);
    matches = true;
    const paid = await (await fetch(endpoint, admin)).json();
    assert.equal(paid.localStatus, 'paid');
    assert.equal(paid.captureEvidence, 'signed_callback');
    assert.equal(paid.stripeChargeCurrency, currency);
    assert.equal(paid.recoveryCaptureVerified, false);
    assert.equal(paid.providerStatus, 'captured');
    assert.equal(paid.assessment, 'consistent');
    const storedEvent = await deps.db.stripeEvent.findUniqueOrThrow({ where: { id: paidEvent } });
    const storedAttempt = await deps.db.stripeAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
    assert.ok(storedEvent.captureJournalId);
    assert.equal(storedEvent.captureJournalId, storedAttempt.journalId);
    const posting = await deps.db.journalTransaction.findUniqueOrThrow({
      where: { id: storedEvent.captureJournalId }, include: { entries: true },
    });
    assert.equal(posting.currency, 'LKR');
    assert.ok(posting.entries.some(entry => entry.amountMinor === BigInt(order.amountMinor)));
    const receipt = await deps.db.bookingDocument.findFirstOrThrow({ where: { bookingId, sourceId: posting.id } });
    const documentUrl = new URL('/api/v1/documents/' + receipt.id, base);
    const document = await (await fetch(documentUrl, customer)).json();
    assert.equal(document.currency, 'LKR');
    assert.equal(document.snapshot.amountMinor, order.amountMinor);
    assert.deepEqual(document.snapshot.stripeAmount, currency === 'LKR' ? undefined : { currency, amountMinor: expectedAmount });
    assert.doesNotMatch(JSON.stringify(paid), new RegExp([paidEvent, storedEvent.captureJournalId, 'private@example.test'].join('|')));

    const auditPath = base + order.id + '/capture-receipt-audit';
    const readsBeforeReceiptAudit = gatewayReads;
    assert.equal((await fetch(auditPath)).status, 401);
    assert.equal((await fetch(auditPath, customer)).status, 403);
    assert.equal((await (await fetch(auditPath, admin)).json()).checks.pdfIntegrity, 'not_ready');
    for (const _ of [0, 1, 2]) await processBookingDocuments(deps.db, store);
    const auditResponse = await fetch(auditPath, admin);
    assert.equal(auditResponse.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await auditResponse.json(), {
      orderId: order.id, receiptId: receipt.id, gateway: 'stripe', environment: 'sandbox', captureEvidence: 'signed_callback',
      passed: true, checks: { captureVerified: true, receiptMatchesCapture: true, issuerRecorded: true, pdfIntegrity: 'verified' },
    });
    await deps.db.bookingDocument.update({ where: { id: receipt.id }, data: {
      snapshot: { ...document.snapshot, issuer: { ...document.snapshot.issuer, legalName: 'Different Test Issuer' } },
    } });
    try {
      const changedIssuer = await (await fetch(auditPath, admin)).json();
      assert.equal(changedIssuer.checks.captureVerified, true);
      assert.equal(changedIssuer.checks.issuerRecorded, true);
      assert.equal(changedIssuer.checks.pdfIntegrity, 'mismatch');
      assert.equal(changedIssuer.passed, false);
      const download = await fetch(documentUrl + '/download', customer);
      assert.equal(download.status, 503);
      assert.equal((await download.json()).code, 'DOCUMENT_INTEGRITY_MISMATCH');
    } finally {
      await deps.db.bookingDocument.update({ where: { id: receipt.id }, data: { snapshot: document.snapshot } });
    }
    await deps.db.bookingDocument.update({ where: { id: receipt.id }, data: {
      snapshot: { ...document.snapshot, stripeAmount: { currency: 'SGD', amountMinor: expectedAmount + 1 } },
    } });
    try {
      const mismatch = await (await fetch(auditPath, admin)).json();
      assert.equal(mismatch.passed, false);
      assert.equal(mismatch.checks.receiptMatchesCapture, false);
      assert.equal(mismatch.checks.pdfIntegrity, 'mismatch');
    } finally {
      await deps.db.bookingDocument.update({ where: { id: receipt.id }, data: { snapshot: document.snapshot } });
    }
    const file = await deps.db.bookingDocument.findUniqueOrThrow({ where: { id: receipt.id } });
    assert.match(file.pdfSnapshotSha256!, /^[a-f0-9]{64}$/);
    await deps.db.bookingDocument.update({ where: { id: receipt.id }, data: { pdfSnapshotSha256: null } });
    try {
      const legacy = await (await fetch(auditPath, admin)).json();
      assert.equal(legacy.checks.pdfIntegrity, 'legacy_unverified');
      assert.equal(legacy.passed, false);
      const legacyDownload = await fetch(documentUrl + '/download', customer);
      assert.equal(legacyDownload.status, 200);
      assert.equal(legacyDownload.headers.get('Content-Digest'), null);
      await legacyDownload.body?.cancel();
    } finally {
      await deps.db.bookingDocument.update({ where: { id: receipt.id }, data: { pdfSnapshotSha256: file.pdfSnapshotSha256 } });
    }
    assert.equal(gatewayReads, readsBeforeReceiptAudit);

    // Existing captures can lack an event-to-journal link and still retain their accounting history.
    await deps.db.stripeEvent.update({ where: { id: paidEvent }, data: { captureJournalId: null } });
    const legacyReceipt = await (await fetch(auditPath, admin)).json();
    assert.equal(legacyReceipt.passed, false);
    assert.equal(legacyReceipt.checks.captureVerified, false);
    chargeDisputed = currency === 'LKR';
    refundedMinor = currency === 'SGD' ? 120 : 0;
    const historical = await (await fetch(endpoint, admin)).json();
    assert.equal(historical.captureEvidence, 'unverified');
    assert.equal(historical.localCaptureRecorded, true);
    assert.equal(historical.providerStatus, chargeDisputed ? 'chargeback' : 'mismatch');
    assert.equal(historical.assessment, 'needs_review');
    assert.equal(historical.localStatus, 'paid');

    if (currency === 'SGD') {
      const lateBooking = await deps.db.booking.create({ data: {
        customerId: customer.userId, providerId: artist.userId, requestKey: randomUUID(), requestDigest: '0'.repeat(64),
        targetKind: 'gig', targetId: randomUUID(), targetVersion: 1, startsAt, endsAt: new Date(Date.now() + 120_000),
        holdExpiresAt: startsAt, cancelledAt: new Date(), cancellationReason: 'Cancelled before payment callback', snapshot: {},
      } });
      reviewedBookingId = lateBooking.id;
      const lateOrder = await deps.db.paymentOrder.create({ data: {
        bookingId: lateBooking.id, purpose: 'advance', amountMinor: 150000, status: 'cancelled',
      } });
      reviewedOrderId = lateOrder.id;
      sessionId = 'cs_test_late_' + randomUUID().replaceAll('-', '');
      const lateAttempt = await deps.db.stripeAttempt.create({ data: { orderId: lateOrder.id, sessionId, expiresAt, createdAt: new Date(),
        returnUrl: 'https://stage.test', chargeCurrency: 'SGD', chargeAmountMinor: expectedAmount, currencyRateUpdatedAt: new Date() } });
      stripePayload = { ...stripePayload, id: sessionId, client_reference_id: lateAttempt.id };
      assert.equal((await signedNotice('evt_late_' + randomUUID().replaceAll('-', ''), 'paid')).status, 200);
      const capture = await deps.db.stripeAttempt.findUniqueOrThrow({ where: { id: lateAttempt.id } });
      assert.ok(capture.journalId);
      const held = await deps.db.financialAccount.findFirstOrThrow({ where: { scope: 'sandbox:review:' + lateOrder.id } });
      assert.equal(await postedBalance(deps.db, held.id), 150000n);
      const url = base + lateOrder.id + '/reconciliation/stripe-review-refund';
      const receiptAuditUrl = url + '/receipt-audit';
      const command = { refundId, reason: 'Stripe dashboard confirmed the full late capture refund.' };
      const reconcile = (actor = admin, body = command) => fetch(url, { ...actor, method: 'POST', body: JSON.stringify(body) });
      assert.equal((await reconcile(customer)).status, 403);
      assert.deepEqual(await (await fetch(url, admin)).json(), { refund: null });
      assert.equal((await fetch(receiptAuditUrl)).status, 401);
      assert.equal((await fetch(receiptAuditUrl, customer)).status, 403);
      assert.deepEqual(await (await fetch(receiptAuditUrl, admin)).json(), { orderId: lateOrder.id, environment: 'sandbox', refund: null });
      const gatewayLimit = createHmac('sha256', Buffer.from(config.AUTH_JWT_SECRET, 'hex')).update('stripe').digest('hex');
      const gatewayLimitKey = `${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${gatewayLimit}`;
      await deps.redis.del(gatewayLimitKey);
      refundedMinor = 0;
      await deps.db.paymentOrder.update({ where: { id: lateOrder.id }, data: { status: 'paid' } });
      try {
        const mislabeled = await fetch(base + lateOrder.id + '/reconciliation', admin);
        assert.equal(mislabeled.status, 200);
        const state = await mislabeled.json();
        assert.equal(state.localStatus, 'paid');
        assert.equal(state.providerStatus, 'captured');
        assert.equal(state.localCaptureRecorded, true);
        assert.equal(state.captureEvidence, 'signed_callback');
        assert.equal(state.assessment, 'needs_review');

        const captureReceipt = await fetch(base + lateOrder.id + '/capture-receipt-audit', admin);
        assert.equal(captureReceipt.status, 200);
        const audit = await captureReceipt.json();
        assert.equal(audit.checks.captureVerified, false);
        assert.equal(audit.checks.receiptMatchesCapture, false);
      } finally {
        await deps.db.paymentOrder.update({ where: { id: lateOrder.id }, data: { status: 'review' } });
        await deps.redis.del(gatewayLimitKey);
      }
      refundedMinor = expectedAmount;
      assert.equal((await reconcile()).status, 409);
      assert.equal(await postedBalance(deps.db, held.id), 150000n);
      refundChargeId = 'ch_review_capture';
      const replies = await Promise.all([reconcile(), reconcile()]);
      assert.ok(replies.every(reply => reply.status === 200));
      const [first, duplicate] = await Promise.all(replies.map(reply => reply.json()));
      assert.deepEqual(first, duplicate);
      assert.deepEqual(await (await fetch(url, admin)).json(), { refund: first });
      assert.equal(first.captureId, capture.journalId);
      assert.equal(first.chargeCurrency, 'SGD');
      assert.equal(first.chargeAmountMinor, expectedAmount);
      assert.equal(first.amountMinor, 150000);
      assert.equal(await deps.db.stripeReviewedCaptureRefund.count({ where: { orderId: lateOrder.id } }), 1);
      assert.equal(await postedBalance(deps.db, held.id), 0n);
      assert.equal((await reconcile(admin, { refundId, reason: 'A different reason cannot replace the original.' })).status, 409);
      assert.equal((await deps.db.paymentOrder.findUniqueOrThrow({ where: { id: lateOrder.id } })).status, 'review');
      await deps.redis.del(`${config.AUTH_RATE_PREFIX}:reconciliation-gateway:${gatewayLimit}`);
      const statusAdmin = await fixture('admin');
      const lateStatus = async () => {
        const response = await fetch(base + lateOrder.id + '/reconciliation', statusAdmin);
        assert.equal(response.status, 200);
        return response.json();
      };
      const reviewed = await lateStatus();
      assert.equal(reviewed.localStatus, 'review');
      assert.equal(reviewed.providerStatus, 'refunded');
      assert.equal(reviewed.assessment, 'consistent');
      assert.deepEqual(reviewed.reviewRefund, { id: first.id, settlementVerified: true });
      refundChargeId = 'ch_unrelated';
      const wrongProvider = await lateStatus();
      assert.equal(wrongProvider.providerStatus, 'refunded');
      assert.equal(wrongProvider.assessment, 'needs_review');
      assert.deepEqual(wrongProvider.reviewRefund, { id: first.id, settlementVerified: false });
      refundChargeId = 'ch_review_capture';
      try {
        await deps.db.stripeReviewedCaptureRefund.update({ where: { orderId: lateOrder.id }, data: { captureId: storedEvent.captureJournalId } });
        const wrongPosting = await lateStatus();
        assert.equal(wrongPosting.assessment, 'needs_review');
        assert.deepEqual(wrongPosting.reviewRefund, { id: first.id, settlementVerified: false });
      } finally {
        await deps.db.stripeReviewedCaptureRefund.update({ where: { orderId: lateOrder.id }, data: { captureId: capture.journalId } });
      }
      const receipt = await deps.db.bookingDocument.findFirstOrThrow({ where: { bookingId: lateBooking.id, sourceId: first.journalId } });
      assert.match(JSON.stringify(receipt.snapshot), /"refundContext":"capture_review"/);
      assert.match(JSON.stringify(receipt.snapshot), /StageLink Test Issuer/);
      const readsBeforeReviewReceiptAudit = gatewayReads;
      assert.equal((await (await fetch(receiptAuditUrl, admin)).json()).refund.pdfIntegrity, 'not_ready');
      for (const _ of [0, 1, 2]) await processBookingDocuments(deps.db, store);
      const verifiedAudit = await fetch(receiptAuditUrl, admin);
      assert.equal(verifiedAudit.headers.get('Cache-Control'), 'private, no-store');
      assert.deepEqual(await verifiedAudit.json(), {
        orderId: lateOrder.id, environment: 'sandbox', refund: {
          id: first.id, currency: 'LKR', amountMinor: 150000, chargeCurrency: 'SGD', chargeAmountMinor: expectedAmount,
          receiptId: receipt.id, receiptLinked: true, pdfIntegrity: 'verified',
        },
      });
      const storedReceipt = await deps.db.bookingDocument.findUniqueOrThrow({ where: { id: receipt.id } });
      const snapshot = storedReceipt.snapshot;
      assert.ok(snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot));
      try {
        await deps.db.bookingDocument.update({ where: { id: receipt.id }, data: {
          pdfSha256: '0'.repeat(64),
        } });
        const corruptedPdf = (await (await fetch(receiptAuditUrl, admin)).json()).refund;
        assert.equal(corruptedPdf.receiptLinked, true);
        assert.equal(corruptedPdf.pdfIntegrity, 'mismatch');
        await deps.db.bookingDocument.update({ where: { id: receipt.id }, data: {
          pdfSha256: storedReceipt.pdfSha256,
          snapshot: { ...snapshot, stripeAmount: { currency: 'SGD', amountMinor: expectedAmount + 1 } },
        } });
        const mismatchedReceipt = (await (await fetch(receiptAuditUrl, admin)).json()).refund;
        assert.equal(mismatchedReceipt.receiptLinked, false);
        assert.equal(mismatchedReceipt.pdfIntegrity, 'not_ready');
      } finally {
        await deps.db.bookingDocument.update({ where: { id: receipt.id }, data: { snapshot, pdfSha256: storedReceipt.pdfSha256 } });
      }
      assert.equal(gatewayReads, readsBeforeReviewReceiptAudit);
      const documents = new URL(`/api/v1/documents/${receipt.id}/download`, base);
      const pdf = await fetch(documents, customer);
      assert.equal(pdf.status, 200);
      assert.equal(pdf.headers.get('Content-Type'), 'application/pdf');
      await pdf.body?.cancel();
      assert.equal((await fetch(documents, artist)).status, 404);
      const analytics = await (await fetch(new URL('/api/v1/admin/analytics', base), admin)).json();
      assert.ok(BigInt(analytics.settled.refundedMinor) >= 150000n);
    }
  } finally {
    try {
      if (reviewedOrderId && reviewedBookingId) {
        await deps.db.stripeReviewedCaptureRefund.deleteMany({ where: { orderId: reviewedOrderId } });
        await deps.db.stripeEvent.deleteMany({ where: { attempt: { orderId: reviewedOrderId } } });
        await deps.db.stripeAttempt.deleteMany({ where: { orderId: reviewedOrderId } });
        await deps.db.paymentOrder.delete({ where: { id: reviewedOrderId } });
        const rendered = await deps.db.bookingDocument.findMany({ where: { bookingId: reviewedBookingId, renderId: { not: null } } });
        await Promise.all(rendered.map(row => store.remove(documentKey(row.id, row.renderId!))));
        await deps.db.bookingDocument.deleteMany({ where: { bookingId: reviewedBookingId } });
        await deps.db.booking.delete({ where: { id: reviewedBookingId } });
      }
      if (orderId) {
        await deps.db.stripeEvent.deleteMany({ where: { attempt: { orderId } } });
        await deps.db.stripeAttempt.deleteMany({ where: { orderId } });
        await deps.db.paymentOrder.delete({ where: { id: orderId } });
      }
      if (bookingId) {
        const rendered = await deps.db.bookingDocument.findMany({ where: { bookingId, renderId: { not: null } } });
        await Promise.all(rendered.map(row => store.remove(documentKey(row.id, row.renderId!))));
        await deps.db.bookingDocument.deleteMany({ where: { bookingId } });
        await deps.db.booking.delete({ where: { id: bookingId } });
      }
      await deps.db.authUser.deleteMany({ where: { id: { in: users } } });
    } finally {
      store.close();
      await app.close();
    }
  }
});
