import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { payHerePartialRefundProbeConfig, runPayHerePartialRefundProbe } from '../scripts/payhere-partial-refund-probe.js';

const env = {
  PAYHERE_SANDBOX_RETRIEVAL_APP_ID: 'test-app-id',
  PAYHERE_SANDBOX_RETRIEVAL_APP_SECRET: 'test-app-secret',
  STAGELINK_PROBE_PAYHERE_ORDER_ID: 'partial-refund-1',
  STAGELINK_PROBE_PAYHERE_PAYMENT_ID: '538015026987',
  STAGELINK_PROBE_PAYHERE_CAPTURE_MINOR: '50000',
  STAGELINK_PROBE_PAYHERE_REFUND_MINOR: '10050',
};
const config = payHerePartialRefundProbeConfig(env);

async function probeState(t: TestContext) {
  const stateDir = await mkdtemp(join(tmpdir(), 'stagelink-payhere-probe-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  return { ...config, stateDir };
}

function fixture(options: { payment?: Record<string, unknown>; scope?: string; submissionLost?: boolean } = {}) {
  const calls: string[] = [];
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://sandbox.payhere.lk');
    assert.equal(init?.redirect, 'error');
    calls.push(init?.method + ' ' + url.pathname);
    if (url.pathname.endsWith('/oauth/token')) {
      return Response.json({ access_token: 'test-bearer', token_type: 'bearer', scope: options.scope ?? 'SANDBOX', expires_in: 300 });
    }
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-bearer');
    if (url.pathname.endsWith('/payment/search')) {
      assert.equal(url.searchParams.get('order_id'), config.orderId);
      return Response.json({ status: 1, data: [{
        payment_id: config.paymentId, order_id: config.orderId, currency: 'LKR', amount: '500.00', status: 'RECEIVED',
        payment_method: { method: 'VISA', card_customer_name: 'Private example', card_no: 'Masked fixture' },
        refund_details: { amount: 'Private value' }, ...options.payment,
      }] });
    }
    assert.equal(url.pathname, '/merchant/v1/payment/refund');
    const submission = JSON.parse(String(init?.body));
    assert.equal(submission.payment_id, config.paymentId);
    assert.equal(submission.amount, '100.50');
    assert.match(submission.description, /^StageLink sandbox partial refund probe [\w-]+$/);
    if (options.submissionLost) throw new Error('Transport lost private response');
    return Response.json({ status: 1, data: 560034010257 });
  };
  return { calls, send };
}

test('PayHere probe observes a sandbox card test payment and reports field names without leaking values', async () => {
  const { calls, send } = fixture();
  const report = await runPayHerePartialRefundProbe(config, 'observe', send);
  assert.equal(report.passed, true);
  assert.deepEqual(report.refundFields, ['refund_details']);
  assert.deepEqual(calls, ['POST /merchant/v1/oauth/token', 'GET /merchant/v1/payment/search']);
  assert.doesNotMatch(JSON.stringify(report), /Private|Masked|test-bearer|test-app-secret|538015026987/);
});

test('PayHere probe submits the exact partial amount for the matching captured sandbox card once', async t => {
  for (const submissionLost of [false, true]) {
    const settings = await probeState(t);
    const { calls, send } = fixture({ submissionLost });
    const report = await runPayHerePartialRefundProbe(settings, 'submit', send);
    assert.equal(report.passed, !submissionLost);
    assert.deepEqual(report.submission, submissionLost
      ? { status: 'uncertain', providerRefundId: null }
      : { status: 'pending', providerRefundId: '560034010257' });
    assert.deepEqual(calls, ['POST /merchant/v1/oauth/token', 'GET /merchant/v1/payment/search', 'POST /merchant/v1/payment/refund']);

    const retry = await runPayHerePartialRefundProbe({ ...settings, refundMinor: 11000 }, 'submit', send);
    assert.equal(retry.passed, false);
    assert.ok('submissionBlocked' in retry);
    assert.equal(retry.submissionBlocked, 'previous_attempt');
    assert.equal(retry.submission, null);
    assert.equal(calls.filter(call => call.endsWith('/payment/refund')).length, 1);
    const observed = await runPayHerePartialRefundProbe(settings, 'observe', send);
    assert.equal(observed.passed, true);
    assert.equal(calls.filter(call => call.endsWith('/payment/refund')).length, 1);
  }
});

test('PayHere probe retains the exact submission across observations without claiming partial settlement', async t => {
  const settings = await probeState(t);
  const submission = fixture();
  await runPayHerePartialRefundProbe(settings, 'submit', submission.send);

  const retrieval = fixture({ payment: { status: 'REFUNDED' } });
  const observed = await runPayHerePartialRefundProbe(settings, 'observe', retrieval.send);
  assert.equal(observed.paymentStatus, 'refunded');
  assert.deepEqual(observed.recordedSubmission, {
    status: 'pending', providerRefundId: '560034010257', requestedRefundMinor: 10050,
  });
  assert.equal(observed.evidenceStatus, 'recorded');
  assert.equal(observed.exactPartialSettlementVerified, false);
  const wrongAmount = await runPayHerePartialRefundProbe({ ...settings, refundMinor: 11000 }, 'observe', retrieval.send);
  assert.equal(wrongAmount.passed, false);
  assert.equal(wrongAmount.evidenceStatus, 'fixture_mismatch');
  assert.equal(wrongAmount.recordedSubmission, null);
  assert.equal(retrieval.calls.filter(call => call.endsWith('/payment/refund')).length, 0);
});

test('concurrent PayHere probes reserve one local submission for the payment', async t => {
  const settings = await probeState(t);
  const { calls, send } = fixture();
  const results = await Promise.all([
    runPayHerePartialRefundProbe(settings, 'submit', send),
    runPayHerePartialRefundProbe(settings, 'submit', send),
  ]);
  assert.equal(results.filter(result => result.passed).length, 1);
  assert.equal(results.filter(result => 'submissionBlocked' in result &&
    result.submissionBlocked === 'previous_attempt').length, 1);
  assert.equal(calls.filter(call => call.endsWith('/payment/refund')).length, 1);
  const markers = await readdir(settings.stateDir);
  assert.equal(markers.length, 1);
  assert.match(markers[0]!, /^[a-f0-9]{64}\.attempt$/);
  const marker = await readFile(join(settings.stateDir, markers[0]!), 'utf8');
  const [header, submission] = marker.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.match(header.requestId, /^[a-f0-9-]{36}$/);
  assert.match(header.fixture, /^[a-f0-9]{64}$/);
  assert.equal(header.requestedRefundMinor, 10050);
  assert.deepEqual(submission, { status: 'pending', providerRefundId: '560034010257' });
  assert.doesNotMatch(marker, /test-app-secret|538015026987/);
});

test('PayHere probe preserves the duplicate guard for legacy and incomplete evidence', async t => {
  const settings = await probeState(t);
  const { calls, send } = fixture();
  const key = createHash('sha256').update(settings.paymentId).digest('hex');
  const path = join(settings.stateDir, key + '.attempt');
  await writeFile(path, randomUUID() + '\n');
  const legacy = await runPayHerePartialRefundProbe(settings, 'observe', send);
  assert.equal(legacy.evidenceStatus, 'legacy_attempt');
  assert.equal(legacy.recordedSubmission, null);
  const legacyRetry = await runPayHerePartialRefundProbe(settings, 'submit', send);
  assert.ok('submissionBlocked' in legacyRetry);
  assert.equal(legacyRetry.submissionBlocked, 'previous_attempt');
  const fixtureKey = createHash('sha256').update(JSON.stringify([
    settings.orderId, settings.paymentId, settings.captureMinor, settings.refundMinor,
  ])).digest('hex');
  await writeFile(path, JSON.stringify({ requestId: randomUUID(), fixture: fixtureKey, requestedRefundMinor: 10050 }) + '\n');
  const incomplete = await runPayHerePartialRefundProbe(settings, 'observe', send);
  assert.equal(incomplete.evidenceStatus, 'outcome_unrecorded');
  assert.equal(incomplete.exactPartialSettlementVerified, false);
  const incompleteRetry = await runPayHerePartialRefundProbe(settings, 'submit', send);
  assert.ok('submissionBlocked' in incompleteRetry);
  assert.equal(incompleteRetry.submissionBlocked, 'previous_attempt');
  assert.ok(!calls.some(call => call.endsWith('/payment/refund')));
});
test('PayHere probe requires a saved submission marker before sending a refund', async t => {
  const settings = await probeState(t);
  const file = join(settings.stateDir, 'not-a-directory');
  await writeFile(file, '');
  const { calls, send } = fixture();
  await assert.rejects(runPayHerePartialRefundProbe({ ...settings, stateDir: file }, 'submit', send));
  assert.ok(!calls.some(call => call.endsWith('/payment/refund')));
});

test('PayHere probe rejects an ineligible capture, unexpected payment or non-sandbox token before submitting', async t => {
  const settings = await probeState(t);
  for (const options of [
    { payment: { payment_id: '12345' } }, { payment: { amount: '700.00' } }, { payment: { status: 'REFUNDED' } },
    { payment: { payment_method: { method: 'ezcash' } } }, { scope: 'LIVE' },
  ]) {
    const { calls, send } = fixture(options);
    assert.equal((await runPayHerePartialRefundProbe(settings, 'submit', send)).passed, false);
    assert.ok(!calls.some(call => call.endsWith('/payment/refund')));
  }
  assert.deepEqual(await readdir(settings.stateDir), []);
  assert.throws(() => payHerePartialRefundProbeConfig({ ...env, STAGELINK_PROBE_PAYHERE_REFUND_MINOR: '50000' }));
});
