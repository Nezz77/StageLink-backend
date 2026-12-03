import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAiService, readRedisLookups } from '../api/src/ai/operations.js';

test('AI status reports only the capabilities of the configured service', async () => {
  assert.deepEqual(await checkAiService(undefined), { status: 'unavailable', configured: false, capabilities: [], version: null, readinessLatencyMs: null });
  const origin = 'http://ai:8000';
  const ready: typeof fetch = async (url, options) => {
    assert.equal(String(url), origin + '/health/ready');
    assert.equal(options?.redirect, 'error');
    return Response.json({ status: 'ready', service: 'stagelink-ai', capabilities: ['health-only'], version: '0.1.0' });
  };
  const { readinessLatencyMs, ...status } = await checkAiService(origin, ready);
  assert.ok(readinessLatencyMs !== null && Number.isInteger(readinessLatencyMs) && readinessLatencyMs >= 0);
  assert.deepEqual(status, {
    status: 'ready', configured: true, capabilities: ['health-only'], version: '0.1.0',
  });
  assert.equal((await checkAiService(origin, async () => Response.json({ status: 'ready' }))).status, 'unavailable');
  assert.equal((await checkAiService(origin, async () => { throw new Error('offline'); })).status, 'unavailable');
});

test('AI status reads only sanitized Redis lookups and leaves unavailable data unset', async () => {
  const stats = '# Stats\r\nkeyspace_hits:37\r\nother_key:private\r\nkeyspace_misses:9\r\n';
  assert.deepEqual(await readRedisLookups(async () => stats), { hits: 37, misses: 9 });
  assert.deepEqual(await readRedisLookups(async () => 'keyspace_hits:0\nkeyspace_misses:0'), { hits: 0, misses: 0 });
  assert.equal(await readRedisLookups(async () => 'keyspace_hits:7'), null);
  assert.equal(await readRedisLookups(async () => 'keyspace_hits:99999999999999999999\nkeyspace_misses:1'), null);
  assert.equal(await readRedisLookups(async () => { throw new Error('INFO is disabled'); }), null);
});
