import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkStripeCapabilities, supportsAutomaticLkrBankPayout } from '../shared/payments/stripe-capabilities.js';

const platform = { object: 'account', country: 'US', id: 'acct_platform', charges_enabled: true, payouts_enabled: true };
const connected = {
  object: 'account', country: 'LK', id: 'acct_provider', charges_enabled: false, payouts_enabled: false,
  controller: { is_controller: true }, capabilities: { transfers: 'pending' }, email: 'private@example.test',
};
const spec = { object: 'country_spec', supported_payment_currencies: ['lkr'], supported_bank_account_currencies: {} };

test('Stripe capability evidence keeps payment currencies, balances and payout settings distinct', async () => {
  const replies: Record<string, unknown> = {
    '/v1/account': platform,
    '/v1/accounts/acct_provider': connected,
    '/v1/balance': { livemode: false, object: 'balance', available: [{ currency: 'usd', amount: 500 }] },
    '/v1/country_specs/US': { ...spec, id: 'US', supported_transfer_countries: ['US', 'LK'] },
    '/v1/country_specs/LK': { ...spec, id: 'LK', supported_bank_account_currencies: { lkr: ['LK'] } },
  };
  const report = await checkStripeCapabilities('sk_test_fixture', 'acct_provider', async (url, init) => {
    const request = new Request(url, init);
    assert.equal(new URL(request.url).origin, 'https://api.stripe.com');
    assert.equal(request.method, 'GET');
    assert.equal(request.headers.get('authorization'), 'Bearer sk_test_fixture');
    assert.ok(replies[new URL(request.url).pathname]);
    return Response.json(replies[new URL(request.url).pathname]);
  });
  assert.deepEqual(report, {
    status: 'checked',
    platform: { country: 'US', chargesEnabled: true, lkrChargeCurrencyListed: true,
      availableLkrMinor: null, availableLkrCardMinor: null },
    connectedAccount: {
      id: 'acct_provider', country: 'LK', platformControlsAccount: true, transfersCapability: 'pending',
      payoutsEnabled: false, lkrBankCurrencyListed: true, destinationCountryListed: true, automaticLkrBankPayoutReady: false,
    },
  });
});

test('Stripe capabilities require test-mode balance and an exact connected account response', async () => {
  assert.equal((await checkStripeCapabilities('sk_live_fixture', undefined, async () => assert.fail('No live request'))).status, 'unconfigured');
  const unavailable = await checkStripeCapabilities('sk_test_fixture', undefined, async url => Response.json(
    String(url).endsWith('/balance') ? { livemode: true, object: 'balance', available: [] } : platform,
  ));
  assert.equal(unavailable.status, 'unavailable');
  const mismatch = await checkStripeCapabilities('sk_test_fixture', 'acct_mismatch', async url => {
    if (String(url).endsWith('/balance')) {
      return Response.json({ livemode: false, object: 'balance', available: [{ currency: 'lkr', amount: 0 }] });
    }
    if (String(url).endsWith('/account')) return Response.json(platform);
    if (String(url).endsWith('/accounts/acct_mismatch')) return Response.json(connected);
    return new Response(null, { status: 404 });
  });
  assert.equal(mismatch.platform?.availableLkrMinor, '0');
  assert.equal(mismatch.platform?.availableLkrCardMinor, null);
  assert.equal(mismatch.platform?.lkrChargeCurrencyListed, null);
  assert.equal(mismatch.connectedAccount, null);
});

test('automatic LKR payouts require an allowed route and the default standard LKR bank account', async () => {
  const destination = {
    ...connected, object: 'account' as const, payouts_enabled: true,
    settings: { payouts: { schedule: { interval: 'weekly' } } },
  };
  const bank = {
    id: 'ba_provider', object: 'bank_account', account: destination.id, country: 'LK', currency: 'lkr',
    default_for_currency: true, status: 'new', available_payout_methods: ['standard'],
  };
  const send = (originCountries: string[], candidate = bank): typeof fetch => async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, 'https://api.stripe.com');
    assert.equal(request.method, 'GET');
    if (url.pathname === '/v1/country_specs/US') {
      return Response.json({ ...spec, id: 'US', supported_transfer_countries: originCountries });
    }
    if (url.pathname === '/v1/country_specs/LK') {
      return Response.json({ ...spec, id: 'LK', supported_bank_account_currencies: { lkr: ['LK'] } });
    }
    assert.equal(url.pathname, '/v1/accounts/acct_provider/external_accounts');
    assert.equal(url.searchParams.get('object'), 'bank_account');
    const cursor = url.searchParams.get('starting_after');
    if (!cursor) {
      return Response.json({ object: 'list', has_more: true, data: [{ ...bank, id: 'ba_usd', currency: 'usd' }] });
    }
    assert.equal(cursor, 'ba_usd');
    return Response.json({ object: 'list', has_more: false, data: [candidate] });
  };
  assert.equal(await supportsAutomaticLkrBankPayout('sk_test_fixture', 'US', destination, send(['LK'])), true);
  assert.equal(await supportsAutomaticLkrBankPayout('sk_test_fixture', 'US', destination, send(['US'])), false);
  for (const candidate of [
    { ...bank, default_for_currency: false }, { ...bank, country: 'US' },
    { ...bank, account: 'acct_other' }, { ...bank, status: 'errored' },
    { ...bank, available_payout_methods: ['instant'] },
  ]) {
    assert.equal(await supportsAutomaticLkrBankPayout('sk_test_fixture', 'US', destination, send(['LK'], candidate)), false);
  }
  const unexpectedRequest = async () => assert.fail('Unexpected Stripe request');
  assert.equal(await supportsAutomaticLkrBankPayout('sk_live_fixture', 'US', destination, unexpectedRequest), false);
  assert.equal(await supportsAutomaticLkrBankPayout('sk_test_fixture', 'US', {
    ...destination, payouts_enabled: false,
  }, unexpectedRequest), false);
  assert.equal(await supportsAutomaticLkrBankPayout('sk_test_fixture', 'US', {
    ...destination, settings: { payouts: { schedule: { interval: 'manual' } } },
  }, unexpectedRequest), false);
});

test('capability evidence checks the connected bank on a domestic route without a cross-border listing', async () => {
  const destination = {
    ...connected, country: 'US', payouts_enabled: true, capabilities: { transfers: 'active' },
    settings: { payouts: { schedule: { interval: 'daily' } } },
  };
  const bank = {
    id: 'ba_provider', object: 'bank_account', account: destination.id, country: 'US', currency: 'lkr',
    default_for_currency: true, status: 'new', available_payout_methods: ['standard'],
  };
  for (const [bankResponse, expected] of [
    [Response.json({ object: 'list', has_more: false, data: [bank] }), true],
    [Response.json({ object: 'list', has_more: false, data: [{ ...bank, default_for_currency: false }] }), false],
    [new Response(null, { status: 403 }), null],
  ] as const) {
    const report = await checkStripeCapabilities('sk_test_fixture', destination.id, async input => {
      switch (new URL(String(input)).pathname) {
        case '/v1/account': return Response.json(platform);
        case '/v1/accounts/acct_provider': return Response.json(destination);
        case '/v1/balance': return Response.json({ livemode: false, object: 'balance', available: [] });
        case '/v1/country_specs/US': return Response.json({ ...spec, id: 'US', supported_bank_account_currencies: { lkr: ['US'] } });
        case '/v1/accounts/acct_provider/external_accounts': return bankResponse;
        default: return assert.fail('Unexpected Stripe request');
      }
    });
    assert.equal(report.connectedAccount?.destinationCountryListed, true);
    assert.equal(report.connectedAccount?.automaticLkrBankPayoutReady, expected);
    assert.doesNotMatch(JSON.stringify(report), /ba_provider|private@example.test/);
  }
});
