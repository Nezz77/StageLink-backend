import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {readConfig} from '../shared/config.js';
import {paymentCapabilities} from '../shared/payments/capabilities.js';
import { paymentPreflight } from '../scripts/payment-preflight.js';
const base={AUTH_JWT_SECRET:'01'.repeat(32),AUTH_MAIL_KEY:'02'.repeat(32),PAYOUT_DATA_KEY:'03'.repeat(32),DATABASE_URL:'postgresql://unused:unused@localhost/test',REDIS_URL:'redis://localhost:6379'};
const admin={customerMembership:true,emailVerified:true,adminViewer:true};
test('payment capabilities default to disabled sandbox routes without promoting unsupported live or bank features',()=>{
 const view=paymentCapabilities(readConfig(base),admin);
 assert.ok(view.checkout.gateways.every(row=>!row.configured&&!row.availableToAccount&&row.unavailableReasons.includes('GATEWAY_NOT_CONFIGURED')));
 assert.equal(view.liveMoneyMovementEnabled,false);assert.equal(view.merchantEligibilityChecked,false);assert.equal(view.bookingEligibilityChecked,false);
 assert.ok(Object.values(view.adminExecution!).every(value=>value===false));
});
test('payment capability configuration and account requirements remain separate from booking and merchant eligibility',()=>{
 const config=readConfig({...base,STRIPE_TEST_SECRET_KEY:'sk_test_fixture',STRIPE_TEST_WEBHOOK_SECRET:'whsec_fixture',STRIPE_TEST_REFUND_EXECUTION:'true',STRIPE_TEST_PAYOUT_TRANSFERS:'true',PAYHERE_SANDBOX_CHECKOUT_ENABLED:'true',PAYHERE_SANDBOX_MERCHANT_ID:'1210000',PAYHERE_SANDBOX_MERCHANT_SECRET:'fixture-merchant-secret',PAYHERE_SANDBOX_NOTIFY_URL:'https://staging.example.test/api/v1/payments/webhooks/payhere'});
 const view=paymentCapabilities(config,admin);
 assert.ok(view.checkout.gateways.every(row=>row.configured&&row.availableToAccount));assert.equal(view.adminExecution!.stripeTestRefundsEnabled,true);assert.equal(view.adminExecution!.stripeTestTransfersEnabled,true);assert.equal(view.adminExecution!.payhereFullSandboxRefundsEnabled,false);
 const denied=paymentCapabilities(config,{customerMembership:false,emailVerified:false,adminViewer:false});assert.equal(denied.adminExecution,null);assert.ok(denied.checkout.gateways.every(row=>row.unavailableReasons.includes('EMAIL_VERIFICATION_REQUIRED')&&row.unavailableReasons.includes('CUSTOMER_MEMBERSHIP_REQUIRED')));
 assert.doesNotMatch(JSON.stringify(view),/sk_test_fixture|whsec_fixture|fixture-merchant-secret|staging.example.test/);
});
test('historical PayHere refund execution configuration does not require checkout credentials or enable partial refunds',()=>{
 const config=readConfig({...base,PAYHERE_SANDBOX_REFUND_EXECUTION:'true',PAYHERE_SANDBOX_RETRIEVAL_APP_ID:'fixture-app',PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET:'fixture-secret'});
 const view=paymentCapabilities(config,admin);assert.equal(view.checkout.gateways.find(row=>row.gateway==='payhere')!.configured,false);assert.equal(view.adminExecution!.payhereFullSandboxRefundsEnabled,true);assert.equal(view.adminExecution!.payherePartialSandboxRefundsEnabled,false);
});
test('manual PayHere refund reconciliation requires sandbox retrieval and keeps gateway partial refunds disabled', () => {
 const toggle = { PAYHERE_SANDBOX_MANUAL_REFUND_RECONCILIATION: 'true' };
 assert.throws(() => readConfig({ ...base, ...toggle }), /PAYHERE_SANDBOX_MANUAL_REFUND_RECONCILIATION/);
 const config = readConfig({ ...base, ...toggle, PAYHERE_SANDBOX_RETRIEVAL_APP_ID: 'fixture-app', PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET: 'fixture-secret' });
 const { adminExecution, liveMoneyMovementEnabled } = paymentCapabilities(config, admin);
 assert.equal(adminExecution?.payhereManualSandboxRefundReconciliationEnabled, true);
 assert.equal(adminExecution?.payherePartialSandboxRefundsEnabled, false);
 assert.equal(liveMoneyMovementEnabled, false);
});

test('payment preflight stops a receipt rehearsal with no issuer before checking any order', () => {
  const stripe = { STRIPE_TEST_SECRET_KEY: 'sk_test_fixture', STRIPE_TEST_WEBHOOK_SECRET: 'whsec_fixture' };
  const report = paymentPreflight(readConfig({ ...base, ...stripe }), 'stripe', false);
  assert.equal(report.passed, false);
  assert.deepEqual(report.checks, [
    { check: 'receipt_issuer_configured', passed: false },
    { check: 'stripe_checkout_and_callback_configured', passed: true },
  ]);
});

test('payment preflight reports PayHere retrieval and optional refund settings without exposing configuration values', () => {
  const checkout = {
    ...base, BOOKING_DOCUMENT_ISSUER: '{"legalName":"Private Fixture","registeredAddress":"Example Road"}',
    PAYHERE_SANDBOX_CHECKOUT_ENABLED: 'true',
    PAYHERE_SANDBOX_MERCHANT_ID: '1210000', PAYHERE_SANDBOX_MERCHANT_SECRET: 'fixture-merchant-secret',
    PAYHERE_SANDBOX_NOTIFY_URL: 'https://staging.example.test/api/v1/payments/webhooks/payhere',
  };
  const noRetrieval = paymentPreflight(readConfig(checkout), 'payhere', false);
  assert.deepEqual(noRetrieval.checks.filter(check => !check.passed).map(check => check.check), ['payhere_retrieval_configured']);
  const config = readConfig({ ...checkout, PAYHERE_SANDBOX_RETRIEVAL_APP_ID: 'fixture-app', PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET: 'fixture-secret' });
  assert.equal(paymentPreflight(config, 'payhere', false).passed, true);
  assert.equal(paymentPreflight(config, 'both', false).passed, false);
  const refund = paymentPreflight(config, 'payhere', true);
  assert.deepEqual(refund.checks.filter(check => !check.passed).map(check => check.check), ['payhere_refund_execution_configured']);
  assert.doesNotMatch(JSON.stringify(refund), /Private Fixture|fixture-secret|fixture-merchant-secret|staging\.example/);
});

test('checkout-only preflight defaults to Stripe and still allows explicitly checking both providers', () => {
  const script = fileURLToPath(new URL('../scripts/payment-preflight.js', import.meta.url));
  const env = { ...base, STRIPE_TEST_SECRET_KEY: 'sk_test_fixture', STRIPE_TEST_WEBHOOK_SECRET: 'whsec_fixture' };
  const stripe = spawnSync(process.execPath, [script, '--checkout-only'], { env, encoding: 'utf8' });
  assert.equal(stripe.status, 0, stripe.stderr);
  assert.deepEqual(JSON.parse(stripe.stdout).checks, [
    { check: 'stripe_checkout_and_callback_configured', passed: true },
  ]);

  const both = spawnSync(process.execPath, [script, '--checkout-only', '--gateway=both'], { env, encoding: 'utf8' });
  assert.equal(both.status, 1);
  assert.deepEqual(JSON.parse(both.stdout).checks.filter((check: { passed: boolean }) => !check.passed), [
    { check: 'payhere_checkout_and_callback_configured', passed: false },
  ]);

  const refund = spawnSync(process.execPath, [script, '--checkout-only', '--require-refund'], { env, encoding: 'utf8' });
  assert.equal(refund.status, 1);
  assert.match(refund.stderr, /Choose either --checkout-only or --require-refund/);
});
