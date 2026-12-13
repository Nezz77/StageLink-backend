import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUILD_FINGERPRINT, MIGRATION } from '../generated/migration-version.js';
import { checkReleaseReadiness, releaseReadinessConfig } from '../scripts/release-readiness-check.js';

const env = {
  STAGELINK_RELEASE_API_ORIGIN: 'https://staging-api.example.test/',
  STAGELINK_RELEASE_WORKER_ORIGIN: 'http://127.0.0.1:4001',
};
const config = releaseReadinessConfig(env);
const healthy = { status: 'ready', dependencies: { postgres: 'up', redis: 'up' }, schemaVersion: MIGRATION, buildFingerprint: BUILD_FINGERPRINT };
const aiEnv = { ...env, STAGELINK_RELEASE_AI_ORIGIN: 'http://ai:8000/' };
const aiHealth = { status: 'ready', service: 'stagelink-ai', version: '0.1.0' };
const readyWorker = () => Response.json({ ...healthy, dispatcher: 'up' });

function transport(worker: () => Response, api = () => Response.json(healthy), ai?: () => Response): typeof fetch {
  return async (input, init) => {
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).has('Authorization'), false);
    if (String(input) === 'https://staging-api.example.test/api/v1/health/ready') return api();
    if (ai && String(input) === 'http://ai:8000/health/ready') return ai();
    assert.equal(String(input), 'http://127.0.0.1:4001/health/ready');
    return worker();
  };
}

test('release check requires both services and the schema bundled with this build', async () => {
  const result = await checkReleaseReadiness(config, transport(readyWorker));
  assert.deepEqual(result, { passed: true, expectedSchemaVersion: MIGRATION, expectedBuildFingerprint: BUILD_FINGERPRINT, checks: [
    { service: 'api', passed: true, httpStatus: 200 }, { service: 'worker', passed: true, httpStatus: 200 },
  ] });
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

test('release check verifies the same backend through the public HTTPS gateway and requires a private StageLink denial', async () => {
  const ingressOrigin = 'https://staging-gateway.example.test';
  const config = releaseReadinessConfig({ ...env, STAGELINK_RELEASE_INGRESS_ORIGIN: ingressOrigin + '/' });
  const internal = transport(readyWorker);
  const unauthorized = (cache = 'private, no-store') => Response.json({ statusCode: 401, code: 'UNAUTHORIZED' },
    { status: 401, headers: { 'Cache-Control': cache } });
  function gateway(health: () => Response, admin: () => Response): typeof fetch {
    return async (url, init) => {
      if (!String(url).startsWith(ingressOrigin + '/')) return internal(url, init);
      const headers = new Headers(init?.headers);
      assert.equal(headers.has('Authorization'), false);
      assert.equal(headers.has('Cookie'), false);
      assert.equal(init?.method, 'GET');
      assert.equal(init?.redirect, 'error');
      const path = new URL(String(url)).pathname;
      if (path === '/api/v1/health/ready') return health();
      assert.equal(path, '/api/v1/admin/analytics');
      return admin();
    };
  }
  const healthyGateway = () => Response.json(healthy);
  const passed = await checkReleaseReadiness(config, gateway(healthyGateway, unauthorized));
  assert.equal(passed.passed, true);
  assert.deepEqual(passed.checks.slice(-2), [
    { service: 'ingress', passed: true, httpStatus: 200 }, { service: 'ingress-admin', passed: true, httpStatus: 401 },
  ]);
  const stale = await checkReleaseReadiness(config, gateway(() => Response.json({ ...healthy, buildFingerprint: 'a'.repeat(64) }), unauthorized));
  assert.equal(stale.passed, false);
  assert.deepEqual(stale.checks.at(-2), { service: 'ingress', passed: false, reason: 'build_mismatch', httpStatus: 200 });
  for (const [admin, reason] of [
    [() => Response.json({ private: 'fixture details' }), 'unexpected_admin_response'],
    [() => new Response('Sign in at a proxy', { status: 401, headers: { 'Cache-Control': 'private, no-store' } }), 'unexpected_admin_response'],
    [() => unauthorized('public, private, no-store'), 'unsafe_cache_policy'],
    [() => unauthorized('private, max-age=60'), 'unsafe_cache_policy'],
    [() => { throw new Error('Private connection details'); }, 'request_failed'],
  ] as const) {
    const result = await checkReleaseReadiness(config, gateway(healthyGateway, admin));
    assert.equal(result.passed, false);
    const check = result.checks.at(-1);
    assert.ok(check?.service === 'ingress-admin' && !check.passed);
    assert.equal(check.reason, reason);
    assert.doesNotMatch(JSON.stringify(result), /fixture details|Sign in at a proxy|Private connection details/);
  }
  assert.throws(() => releaseReadinessConfig({ ...env, STAGELINK_RELEASE_INGRESS_ORIGIN: 'http://staging-gateway.example.test' }),
    /STAGELINK_RELEASE_INGRESS_ORIGIN/);
});
