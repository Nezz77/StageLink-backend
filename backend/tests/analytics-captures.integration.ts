import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { analyticsPeriod, readAnalytics } from '../api/src/operations/analytics.js';
import { captureGateways, recordCapture } from '../api/src/payments/capture.js';
import { readConfig } from '../shared/config.js';
import { databaseNow } from '../shared/database-clock.js';
import { openAccount, postJournal } from '../shared/payments/journal.js';
import { createDb } from '../shared/resources.js';

const config = readConfig();
if (config.NODE_ENV !== 'test' || !new URL(config.DATABASE_URL).pathname.endsWith('_test')) {
  throw new Error('Capture reporting integration requires an isolated *_test database.');
}

test('capture reports reconcile the linked payment and both ledger postings', async () => {
  const db = createDb(config);
  const rollback = new Error('Roll back capture reporting fixtures');

  try {
    await assert.rejects(db.$transaction(async tx => {
      const now = await databaseNow(tx);
      const day = now.toISOString().slice(0, 10);
      const throughDay = new Date(now.getTime() + 2 * 86_400_000).toISOString().slice(0, 10);
      const period = analyticsPeriod({ from: day, to: throughDay });
      const existing = await readAnalytics(tx, period);
      async function user(role: 'customer' | 'artist') {
        return tx.authUser.create({ data: {
          roles: [role], email: randomUUID() + '@stagelink.test',
          emailVerifiedAt: now, displayName: 'Capture report fixture', passwordHash: 'unused',
        } });
      }
      const customer = await user('customer');
      const provider = await user('artist');
      const outsider = await user('artist');
      const startsAt = new Date(now.getTime() + 3_600_000);
      const expiresAt = new Date(now.getTime() + 1_800_000);

      async function createOrder(purpose: 'advance' | 'deposit' | 'balance', status: 'paid' | 'review') {
        const booking = await tx.booking.create({ data: {
          customerId: customer.id, providerId: provider.id, targetKind: 'gig', targetVersion: 1,
          requestKey: randomUUID(), requestDigest: '0'.repeat(64), targetId: randomUUID(),
          startsAt, holdExpiresAt: startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000), snapshot: {},
        } });
        return tx.paymentOrder.create({ data: { bookingId: booking.id, purpose, status, amountMinor: 650_001 } });
      }

      const service = await createOrder('advance', 'paid');
      const serviceSession = 'cs_test_' + randomUUID().replaceAll('-', '');
      const stripeCharge = { chargeCurrency: 'USD', chargeAmountMinor: 2010 };
      const serviceJournal = await recordCapture(tx, service, 'stripe', serviceSession, 'paid', now, undefined, stripeCharge);
      await tx.stripeAttempt.create({ data: {
        orderId: service.id, sessionId: serviceSession, journalId: serviceJournal, createdAt: now, expiresAt,
        returnUrl: config.WEB_ORIGIN, ...stripeCharge, currencyRateUpdatedAt: now,
      } });

      const deposit = await createOrder('deposit', 'paid');
      const depositAttempt = await tx.payHereAttempt.create({ data: { orderId: deposit.id, createdAt: now, expiresAt } });
      const depositJournal = await recordCapture(tx, deposit, 'payhere', depositAttempt.id, 'paid', now);
      await tx.payHereEvent.create({ data: {
        attemptId: depositAttempt.id, statusCode: '2', reportedPaymentId: '123456789', journalId: depositJournal,
      } });

      const underReview = await createOrder('balance', 'review');
      const reviewAttempt = await tx.payHereAttempt.create({ data: { orderId: underReview.id, createdAt: now, expiresAt } });
      const reviewJournal = await recordCapture(tx, underReview, 'payhere', reviewAttempt.id, 'review', now);
      await tx.payHereEvent.create({ data: {
        attemptId: reviewAttempt.id, statusCode: '2', reportedPaymentId: '123456790', source: 'retrieval', journalId: reviewJournal,
      } });

      const captureMetrics = ['serviceCapturedMinor', 'depositCapturedMinor', 'captureReviewMinor'] as const;
      const validReport = await readAnalytics(tx, period, provider.id);
      for (const key of captureMetrics) {
        assert.equal(validReport.money?.[key], '650001', key);
      }

      for (const mismatch of ['reference', 'amount', 'clearing', 'purpose', 'extra entry'] as const) {
        const order = await createOrder(mismatch === 'purpose' ? 'deposit' : 'advance', 'paid');
        const sessionId = 'cs_test_' + randomUUID().replaceAll('-', '');
        const fund = { currency: 'LKR', purpose: 'service' as const };
        const clearing = await openAccount(tx, {
          ...fund, kind: 'clearing',
          scope: captureGateways[mismatch === 'clearing' ? 'payhere' : 'stripe'].clearingScope,
        });
        const available = await openAccount(tx, { ...fund, kind: 'available', scope: 'sandbox:booking:' + order.bookingId });
        const amount = BigInt(order.amountMinor) + (mismatch === 'amount' ? 1n : 0n);
        const postings = [
          { accountId: clearing.id, amountMinor: -amount },
          { accountId: available.id, amountMinor: amount },
        ];
        if (mismatch === 'extra entry') {
          const otherClearing = await openAccount(tx, { ...fund, kind: 'clearing', scope: 'fixture:' + order.id });
          postings[0]!.amountMinor -= 1n;
          postings.push({ accountId: otherClearing.id, amountMinor: 1n });
        }
        const journalId = await postJournal(tx, {
          ...fund, source: captureGateways.stripe.journalSource,
          reference: mismatch === 'reference' ? 'fixture:' + sessionId : sessionId,
        }, postings);
        await tx.stripeAttempt.create({ data: {
          orderId: order.id, sessionId, journalId, createdAt: now, expiresAt, returnUrl: config.WEB_ORIGIN,
        } });
      }

      const payHereMismatch = await createOrder('advance', 'paid');
      const mismatchAttempt = await tx.payHereAttempt.create({ data: { orderId: payHereMismatch.id, createdAt: now, expiresAt } });
      const wrongReference = await recordCapture(tx, payHereMismatch, 'payhere', randomUUID(), 'paid', now);
      await tx.payHereEvent.create({ data: {
        attemptId: mismatchAttempt.id, statusCode: '2', reportedPaymentId: '123456791', journalId: wrongReference,
      } });

      const providerReport = await readAnalytics(tx, period, provider.id);
      const adminReport = await readAnalytics(tx, period);
      const outsiderReport = await readAnalytics(tx, period, outsider.id);
      for (const key of captureMetrics) {
        assert.equal(providerReport.money?.[key], '650001', key);
        const dailyTotal = providerReport.days.reduce((total, row) => total + BigInt(row.money?.[key] ?? ''), 0n);
        assert.equal(dailyTotal, 650001n, key);
        assert.equal(BigInt(adminReport.money?.[key] ?? '') - BigInt(existing.money?.[key] ?? ''), 650001n, key);
        assert.equal(outsiderReport.money?.[key], '0', key);
      }
      throw rollback;
    }, { isolationLevel: 'RepeatableRead', timeout: 20_000 }), error => error === rollback);
  } finally {
    await db.$disconnect();
  }
});
