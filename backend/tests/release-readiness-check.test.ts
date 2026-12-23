import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUILD_FINGERPRINT, MIGRATION } from '../generated/migration-version.js';
import { checkReleaseReadiness, releaseReadinessConfig } from '../scripts/release-readiness-check.js';

const env = {
  STAGELINK_RELEASE_API_ORIGIN: 'https://staging-api.example.test/',
  STAGELINK_RELEASE_WORKER_ORIGIN: 'http://127.0.0.1:4001',
};
const config = releaseReadinessConfig(env);
const reporter = { status: 'ready', dependencies: { postgres: 'up', redis: 'up' }, schemaVersion: MIGRATION, buildFingerprint: BUILD_FINGERPRINT };
const healthy = { ...reporter, dependencies: { ...reporter.dependencies, storage: 'up' } };
const aiEnv = { ...env, STAGELINK_RELEASE_AI_ORIGIN: 'http://ai:8000/' };
const aiHealth = { status: 'ready', service: 'stagelink-ai', version: '0.1.0' };
const readyWorker = () => Response.json({ ...healthy, dispatcher: 'up' });

function transport(worker: () => Response, api = () => Response.json(healthy), ai?: () => Response): typeof fetch {
  return async (input, init) => {
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).has('Authorization'), false);
    if (String(input) === 'https://staging-api.example.test/api/v1/health/ready?verifyStorage=true') return api();
    if (ai && String(input) === 'http://ai:8000/health/ready') return ai();
    assert.equal(String(input), 'http://127.0.0.1:4001/health/ready?verifyStorage=true');
    return worker();
  };
}

test('release check requires both services and the schema bundled with this build', async () => {
  const result = await checkReleaseReadiness(config, transport(readyWorker));
  assert.deepEqual(result, { passed: true, expectedSchemaVersion: MIGRATION, expectedBuildFingerprint: BUILD_FINGERPRINT, checks: [
    { service: 'api', passed: true, httpStatus: 200 }, { service: 'worker', passed: true, httpStatus: 200 },
  ] });
});

test('release check requires private storage evidence from both services', async () => {
  for (const storage of [undefined, 'down']) {
    for (const api of [true, false]) {
      const unverified = { ...reporter, dependencies: { ...reporter.dependencies, storage } };
      const result = await checkReleaseReadiness(config, transport(
        () => Response.json({ ...(api ? healthy : unverified), dispatcher: 'up' }),
        () => Response.json(api ? unverified : healthy),
      ));
      assert.equal(result.passed, false);
      assert.deepEqual(result.checks.find(row => row.service === (api ? 'api' : 'worker')), {
        service: api ? 'api' : 'worker', passed: false, httpStatus: 200, reason: 'storage_not_verified',
      });
    }
  }
});

test('release check rejects services with matching schema and an older or missing build fingerprint', async () => {
  const otherBuild = '0'.repeat(64);
  const result = await checkReleaseReadiness(config, transport(
    () => Response.json({ ...healthy, dispatcher: 'up', buildFingerprint: otherBuild }),
    () => Response.json({ ...healthy, buildFingerprint: undefined }),
  ));
  assert.equal(result.passed, false);
  assert.deepEqual(result.checks, [
    { service: 'api', passed: false, httpStatus: 200, reason: 'build_mismatch' },
    { service: 'worker', passed: false, httpStatus: 200, reason: 'build_mismatch' },
  ]);
});

test('release check rejects an older schema, failed dependency, unavailable service and malformed response', async () => {
  for (const [response, reason] of [
    [() => Response.json({ ...healthy, dispatcher: 'up', schemaVersion: '20261101010000_previous' }), 'schema_mismatch'],
    [() => Response.json({ ...healthy, dispatcher: 'down' }), 'invalid_health_response'],
    [() => new Response('Private error from a proxy', { status: 503 }), 'not_ready'],
    [() => new Response('A proxy page', { status: 200 }), 'invalid_health_response'],
    [() => { throw new Error('Private connection details'); }, 'request_failed'],
  ] as const) {
    const result = await checkReleaseReadiness(config, transport(response));
    assert.equal(result.passed, false);
    const worker = result.checks.find(row => row.service === 'worker');
    assert.ok(worker && !worker.passed);
    assert.equal(worker.reason, reason);
    assert.doesNotMatch(JSON.stringify(result), /Private|proxy page|20261101010000/);
  }
  assert.throws(() => releaseReadinessConfig({ ...env, STAGELINK_RELEASE_API_ORIGIN: 'file:///tmp/ready' }));
  assert.throws(() => releaseReadinessConfig({ ...env, STAGELINK_RELEASE_API_ORIGIN: env.STAGELINK_RELEASE_API_ORIGIN + 'api' }));
});

test('release check accepts health-only AI unless a configured capability is required', async () => {
  const healthOnly = () => Response.json({ ...aiHealth, capabilities: ['health-only'] });
  const optional = await checkReleaseReadiness(releaseReadinessConfig(aiEnv), transport(readyWorker, undefined, healthOnly));
  assert.equal(optional.passed, true);
  assert.deepEqual(optional.checks.at(-1), { service: 'ai', passed: true, httpStatus: 200 });

  const required = releaseReadinessConfig({ ...aiEnv, STAGELINK_RELEASE_AI_CAPABILITIES: 'prompt-preview, listing-embeddings' });
  const partial = await checkReleaseReadiness(required, transport(readyWorker, undefined,
    () => Response.json({ ...aiHealth, capabilities: ['prompt-preview'] }),
  ));
  assert.equal(partial.passed, false);
  assert.deepEqual(partial.checks.at(-1), {
    service: 'ai', passed: false, httpStatus: 200, reason: 'missing_ai_capabilities', missingCapabilities: ['listing-embeddings'],
  });
  const ready = await checkReleaseReadiness(required, transport(readyWorker, undefined,
    () => Response.json({ ...aiHealth, capabilities: ['prompt-preview', 'listing-embeddings'] }),
  ));
  assert.equal(ready.passed, true);
});

test('release check fails when the requested AI service is unavailable or its configuration is invalid', async () => {
  const configured = releaseReadinessConfig(aiEnv);
  for (const [ai, reason] of [
    [() => new Response('Private upstream error', { status: 503 }), 'not_ready'],
    [() => Response.json(healthy), 'invalid_health_response'],
    [() => { throw new Error('Private URL'); }, 'request_failed'],
  ] as const) {
    const result = await checkReleaseReadiness(configured, transport(readyWorker, undefined, ai));
    assert.equal(result.passed, false);
    const check = result.checks.at(-1);
    assert.ok(check?.service === 'ai' && !check.passed);
    assert.equal(check.reason, reason);
    assert.doesNotMatch(JSON.stringify(result), /Private/);
  }
  assert.throws(() => releaseReadinessConfig({ ...env, STAGELINK_RELEASE_AI_CAPABILITIES: 'prompt-preview' }), /STAGELINK_RELEASE_AI_ORIGIN/);
  assert.throws(() => releaseReadinessConfig({ ...aiEnv, STAGELINK_RELEASE_AI_CAPABILITIES: 'unknown' }), /STAGELINK_RELEASE_AI_CAPABILITIES/);
  assert.throws(() => releaseReadinessConfig({ ...aiEnv, STAGELINK_RELEASE_AI_ORIGIN: 'http://ai:8000/health/ready' }), /STAGELINK_RELEASE_AI_ORIGIN/);
});

test('release check verifies the public HTTPS gateway and fails if a protected route is exposed', async () => {
  const ingressOrigin = 'https://staging-gateway.example.test';
  const config = releaseReadinessConfig({ ...env, STAGELINK_RELEASE_INGRESS_ORIGIN: ingressOrigin + '/' });
  const internal = transport(readyWorker);
  const unauthorized = (cache = 'private, no-store') => Response.json({ statusCode: 401, code: 'UNAUTHORIZED' },
    { status: 401, headers: { 'Cache-Control': cache } });
  const adminPath = '/api/v1/admin/analytics';
  const downloadPath = '/api/v1/documents/00000000-0000-4000-8000-000000000000/download';
  const payoutAuditPath = '/api/v1/admin/payouts/00000000-0000-4000-8000-000000000000/manual-sandbox-settlement/00000000-0000-4000-8000-000000000000/audit';
  const reconciliationPath = '/api/v1/admin/payment-orders/00000000-0000-4000-8000-000000000000/reconciliation';
  const recoveryHistoryPath = '/api/v1/admin/payment-orders/00000000-0000-4000-8000-000000000000/reconciliation/recoveries';
  const captureReceiptPath = '/api/v1/admin/payment-orders/00000000-0000-4000-8000-000000000000/capture-receipt-audit';
  const stripeCapabilitiesPath = '/api/v1/admin/payments/stripe-capabilities';
  const stripeDestinationPath = '/api/v1/admin/providers/00000000-0000-4000-8000-000000000000/stripe-destination';
  const campaignReceiptPath = '/api/v1/me/sms-campaign-deliveries/00000000-0000-4000-8000-000000000000';
  const internalPaths = {
    '/health/ready': 'ingress-internal-readiness',
    '/api/docs': 'ingress-api-docs',
    '/api/docs-json': 'ingress-openapi',
  };
  function gateway(health: () => Response, overrides: Record<string, () => Response> = {}): typeof fetch {
    return async (url, init) => {
      if (!String(url).startsWith(ingressOrigin + '/')) return internal(url, init);
      const headers = new Headers(init?.headers);
      assert.equal(headers.has('Authorization'), false);
      assert.equal(headers.has('Cookie'), false);
      assert.equal(init?.method, 'GET');
      assert.equal(init?.redirect, 'error');
      const path = new URL(String(url)).pathname;
      if (path === '/api/v1/health/ready') return health();
      const override = overrides[path];
      if (override) return override();
      if ([adminPath, downloadPath, payoutAuditPath, reconciliationPath, recoveryHistoryPath,
        captureReceiptPath, stripeCapabilitiesPath, stripeDestinationPath, campaignReceiptPath].includes(path)) return unauthorized();
      assert.ok(Object.hasOwn(internalPaths, path), 'Unexpected gateway request: ' + path);
      return new Response('Not found', { status: 404 });
    };
  }
  const healthyGateway = () => Response.json(reporter);
  const passed = await checkReleaseReadiness(config, gateway(healthyGateway));
  assert.equal(passed.passed, true);
  assert.deepEqual(passed.checks.slice(2), [
    { service: 'ingress', passed: true, httpStatus: 200 },
    { service: 'ingress-admin', passed: true, httpStatus: 401 },
    { service: 'ingress-document-download', passed: true, httpStatus: 401 },
    { service: 'ingress-manual-payout-audit', passed: true, httpStatus: 401 },
    { service: 'ingress-payment-reconciliation', passed: true, httpStatus: 401 },
    { service: 'ingress-payment-recovery-history', passed: true, httpStatus: 401 },
    { service: 'ingress-capture-receipt-audit', passed: true, httpStatus: 401 },
    { service: 'ingress-stripe-capabilities', passed: true, httpStatus: 401 },
    { service: 'ingress-stripe-destination', passed: true, httpStatus: 401 },
    { service: 'ingress-sms-campaign-receipt', passed: true, httpStatus: 401 },
    ...Object.values(internalPaths).map(service => ({ service, passed: true, httpStatus: 404 })),
  ]);
  const stale = await checkReleaseReadiness(config, gateway(() => Response.json({ ...healthy, buildFingerprint: 'a'.repeat(64) })));
  assert.equal(stale.passed, false);
  assert.deepEqual(stale.checks.find(check => check.service === 'ingress'), {
    service: 'ingress', passed: false, reason: 'build_mismatch', httpStatus: 200,
  });
  for (const [admin, reason] of [
    [() => Response.json({ private: 'fixture details' }), 'unexpected_admin_response'],
    [() => new Response('Sign in at a proxy', { status: 401, headers: { 'Cache-Control': 'private, no-store' } }), 'unexpected_admin_response'],
    [() => unauthorized('public, private, no-store'), 'unsafe_cache_policy'],
    [() => unauthorized('private, max-age=60'), 'unsafe_cache_policy'],
    [() => { throw new Error('Private connection details'); }, 'request_failed'],
  ] as const) {
    const result = await checkReleaseReadiness(config, gateway(healthyGateway, { [adminPath]: admin }));
    assert.equal(result.passed, false);
    const check = result.checks.find(check => check.service === 'ingress-admin');
    assert.ok(check?.service === 'ingress-admin' && !check.passed);
    assert.equal(check.reason, reason);
    assert.doesNotMatch(JSON.stringify(result), /fixture details|Sign in at a proxy|Private connection details/);
  }
  const documentMissing = await checkReleaseReadiness(config, gateway(healthyGateway, {
    [downloadPath]: () => new Response('Not found', { status: 404 }),
  }));
  assert.equal(documentMissing.passed, false);
  assert.deepEqual(documentMissing.checks.find(check => check.service === 'ingress-document-download'), {
    service: 'ingress-document-download', passed: false, reason: 'unexpected_document_response', httpStatus: 404,
  });
  const cacheableDownload = await checkReleaseReadiness(config, gateway(healthyGateway, {
    [downloadPath]: () => unauthorized('public, max-age=60'),
  }));
  assert.equal(cacheableDownload.passed, false);
  assert.deepEqual(cacheableDownload.checks.find(check => check.service === 'ingress-document-download'), {
    service: 'ingress-document-download', passed: false, reason: 'unsafe_cache_policy', httpStatus: 401,
  });
  for (const [path, service, unexpected] of [
    [payoutAuditPath, 'ingress-manual-payout-audit', 'unexpected_payout_audit_response'],
    [reconciliationPath, 'ingress-payment-reconciliation', 'unexpected_payment_reconciliation_response'],
    [recoveryHistoryPath, 'ingress-payment-recovery-history', 'unexpected_payment_recovery_history_response'],
    [captureReceiptPath, 'ingress-capture-receipt-audit', 'unexpected_capture_receipt_audit_response'],
    [stripeCapabilitiesPath, 'ingress-stripe-capabilities', 'unexpected_stripe_capabilities_response'],
    [stripeDestinationPath, 'ingress-stripe-destination', 'unexpected_stripe_destination_response'],
    [campaignReceiptPath, 'ingress-sms-campaign-receipt', 'unexpected_campaign_receipt_response'],
  ] as const) {
    for (const [response, reason, httpStatus] of [
      [() => Response.json({ private: 'fixture record' }), unexpected, 200],
      [() => new Response('Upstream sign-in', { status: 401, headers: { 'Cache-Control': 'private, no-store' } }), unexpected, 401],
      [() => unauthorized('private, max-age=60'), 'unsafe_cache_policy', 401],
    ] as const) {
      const result = await checkReleaseReadiness(config, gateway(healthyGateway, { [path]: response }));
      assert.equal(result.passed, false);
      assert.deepEqual(result.checks.find(check => check.service === service), { service, passed: false, reason, httpStatus });
      assert.doesNotMatch(JSON.stringify(result), /fixture record|Upstream sign-in/);
    }
  }
  for (const [path, service] of Object.entries(internalPaths)) {
    const exposed = await checkReleaseReadiness(config, gateway(healthyGateway, { [path]: () => new Response('Exposed content') }));
    assert.equal(exposed.passed, false);
    assert.deepEqual(exposed.checks.find(check => check.service === service), {
      service, passed: false, reason: 'unexpected_internal_response', httpStatus: 200,
    });
    assert.doesNotMatch(JSON.stringify(exposed), /Exposed content/);
  }
  assert.throws(() => releaseReadinessConfig({ ...env, STAGELINK_RELEASE_INGRESS_ORIGIN: 'http://staging-gateway.example.test' }),
    /STAGELINK_RELEASE_INGRESS_ORIGIN/);
});

test('release check independently verifies the public frontend API rewrite', async () => {
  const frontend = 'https://staging-web.example.test';
  const ingress = 'https://staging-gateway.example.test';
  const config = releaseReadinessConfig({
    ...env, STAGELINK_RELEASE_FRONTEND_ORIGIN: frontend + '/', STAGELINK_RELEASE_INGRESS_ORIGIN: ingress,
  });
  const internal = transport(readyWorker);
  const unauthorized = () => Response.json({ statusCode: 401, code: 'UNAUTHORIZED' },
    { status: 401, headers: { 'Cache-Control': 'private, no-store' } });
  const readinessPath = '/api/v1/health/ready';
  const privatePath = '/api/v1/admin/analytics';

  function withFrontend(overrides: Record<string, () => Response> = {}): typeof fetch {
    return async (input, init) => {
      const url = new URL(String(input));
      if (url.origin !== frontend && url.origin !== ingress) return internal(input, init);
      assert.equal(init?.redirect, 'error');
      const headers = new Headers(init?.headers);
      assert.equal(headers.has('Authorization'), false);
      assert.equal(headers.has('Cookie'), false);
      const override = url.origin === frontend ? overrides[url.pathname] : undefined;
      if (override) return override();
      if (url.pathname === readinessPath) return Response.json(reporter);
      if (url.pathname.startsWith('/api/v1/')) return unauthorized();
      assert.equal(url.origin, ingress);
      return new Response(null, { status: 404 });
    };
  }

  const ready = await checkReleaseReadiness(config, withFrontend());
  assert.equal(ready.passed, true);
  assert.deepEqual(ready.checks.filter(check => check.service.startsWith('frontend')), [
    { service: 'frontend', passed: true, httpStatus: 200 },
    { service: 'frontend-admin', passed: true, httpStatus: 401 },
    { service: 'frontend-document-download', passed: true, httpStatus: 401 },
    { service: 'frontend-manual-payout-audit', passed: true, httpStatus: 401 },
    { service: 'frontend-payment-reconciliation', passed: true, httpStatus: 401 },
    { service: 'frontend-payment-recovery-history', passed: true, httpStatus: 401 },
    { service: 'frontend-capture-receipt-audit', passed: true, httpStatus: 401 },
    { service: 'frontend-stripe-capabilities', passed: true, httpStatus: 401 },
    { service: 'frontend-stripe-destination', passed: true, httpStatus: 401 },
    { service: 'frontend-sms-campaign-receipt', passed: true, httpStatus: 401 },
  ]);

  for (const [path, service, response, reason] of [
    [readinessPath, 'frontend', () => Response.json({ ...healthy, buildFingerprint: '0'.repeat(64) }), 'build_mismatch'],
    [readinessPath, 'frontend', () => new Response('<html>SPA fallback</html>'), 'invalid_health_response'],
    [privatePath, 'frontend-admin', () => new Response('Proxy authentication page', { status: 401, headers: { 'Cache-Control': 'private, no-store' } }), 'unexpected_admin_response'],
    [privatePath, 'frontend-admin', () => Response.json({ statusCode: 401, code: 'UNAUTHORIZED' }, { status: 401 }), 'unsafe_cache_policy'],
  ] as const) {
    const result = await checkReleaseReadiness(config, withFrontend({ [path]: response }));
    assert.equal(result.passed, false);
    assert.ok(result.checks.find(check => check.service === 'ingress')?.passed);
    const failure = result.checks.find(check => check.service === service);
    assert.ok(failure && !failure.passed);
    assert.equal(failure.reason, reason);
    assert.doesNotMatch(JSON.stringify(result), /SPA fallback|Proxy authentication page/);
  }

  for (const value of ['http://staging-web.example.test', frontend + '/api', 'https://name:token@staging-web.example.test']) {
    assert.throws(() => releaseReadinessConfig({ ...env, STAGELINK_RELEASE_FRONTEND_ORIGIN: value }),
      /STAGELINK_RELEASE_FRONTEND_ORIGIN/);
  }
});
