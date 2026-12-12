import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeStripeCurrencyRates, stripeCurrencyOptions, stripeRefundShare } from '../shared/payments/stripe-currencies.js';

test('Stripe regional choices use one fresh rate request and fall back to LKR when rates expire', async () => {
  const now = Date.parse('2026-12-12T00:00:00Z');
  const hour = 3_600_000;
  let clock = now;
  let requests = 0;
  const load = makeStripeCurrencyRates(async (url) => {
    assert.equal(url, 'https://open.er-api.com/v6/latest/LKR');
    if (++requests > 1) return new Response(null, { status: 503 });
    return Response.json({
      result: 'success', base_code: 'LKR', rates: { SGD: 0.0042, USD: 0.0032 },
      time_last_update_unix: now / 1000, time_next_update_unix: now / 1000 + 86_400,
    });
  }, () => clock);
  const [rates, same] = await Promise.all([load(), load()]);
  assert.equal(rates, same);
  assert.equal(requests, 1);
  assert.deepEqual(stripeCurrencyOptions(600_000, rates), {
    options: [{ currency: 'LKR', amountMinor: 600_000 }, { currency: 'SGD', amountMinor: 2520 }, { currency: 'USD', amountMinor: 1920 }],
    rateUpdatedAt: new Date(now).toISOString(),
  });
  assert.deepEqual(stripeCurrencyOptions(100, rates).options, [{ currency: 'LKR', amountMinor: 100 }]);
  clock += 25 * hour;
  assert.equal(await load(), rates);
  clock += 12 * hour;
  assert.deepEqual(stripeCurrencyOptions(600_000, await load()), {
    options: [{ currency: 'LKR', amountMinor: 600_000 }], rateUpdatedAt: null,
  });
});

test('cumulative foreign refunds return exactly the original charge across partial refunds', () => {
  const allocation = (prior: number, amount: number) => stripeRefundShare(1001, 101, prior, amount);
  const parts = [allocation(0, 300), allocation(300, 300), allocation(600, 401)];
  assert.deepEqual(parts, [30, 31, 40]);
  assert.equal(parts.reduce((sum, amount) => sum + amount, 0), 101);
  assert.equal(allocation(1000, 2), 0);
});
