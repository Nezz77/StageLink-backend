import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAiModelSmoke } from '../scripts/ai-model-smoke.js';

const config = {
  origin: 'https://staging-api.example.test', webOrigin: 'https://staging.example.test',
  session: { accessToken: 'synthetic.fixture.signature', csrfToken: 'a'.repeat(43) },
};

test('AI model smoke skips unavailable previews and requires evidence from its own request', async () => {
  let requested = 0;
  const unavailable = await runAiModelSmoke(config, async () => {
    requested++;
    return Response.json({ configured: true, status: 'ready', capabilities: ['health-only'] });
  });
  assert.equal(requested, 1);
  assert.deepEqual(unavailable.checks, [{ check: 'model_preview_ready', passed: false, status: 200 }]);

  let generated = 0;
  const missingEvidence = await runAiModelSmoke(config, async (input, options) => {
    const url = new URL(String(input));
    assert.equal(url.origin, config.origin);
    assert.equal(options?.redirect, 'error');
    if (url.pathname.endsWith('/status')) {
      return Response.json({ configured: true, status: 'ready', capabilities: ['prompt-preview'] });
    }
    assert.equal(url.pathname, '/api/v1/admin/ai/prompts/bio/preview');
    generated++;
    assert.equal(options?.method, 'POST');
    const headers = new Headers(options?.headers);
    assert.equal(headers.get('Origin'), config.webOrigin);
    assert.equal(headers.get('X-CSRF-Token'), config.session.csrfToken);
    return Response.json({ modelStatus: 'succeeded', output: 'Synthetic private output' });
  });
  assert.equal(generated, 1);
  assert.equal(missingEvidence.passed, false);
  assert.deepEqual(missingEvidence.checks.at(-1), { check: 'preview_usage_recorded', passed: false, status: 200 });
  assert.doesNotMatch(JSON.stringify(missingEvidence), /Synthetic private output|fixture.signature/);
});

test('pinned AI model smoke verifies the observed provider, model and single attempt', async () => {
  const expectedModel = { provider: 'gemini' as const, model: 'gemini-fixture' };
  const valid = { ...expectedModel, attempts: 1 };
  for (const [evidence, passed] of [
    [valid, true],
    [{ ...valid, provider: 'openai' }, false],
    [{ ...valid, model: 'gemini-fixture-other' }, false],
    [{ ...valid, attempts: 2 }, false],
  ] as const) {
    const calls: string[] = [];
    const report = await runAiModelSmoke({ ...config, expectedModel }, async input => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      if (url.pathname.endsWith('/status')) {
        return Response.json({ configured: true, status: 'ready', capabilities: ['prompt-preview'] });
      }
      return Response.json({ modelStatus: 'succeeded', output: 'Synthetic private output', modelEvidence: evidence });
    });
    assert.deepEqual(calls, ['/api/v1/admin/ai/status', '/api/v1/admin/ai/prompts/bio/preview']);
    assert.equal(report.passed, passed);
    assert.deepEqual(report.modelEvidence, evidence);
    assert.deepEqual(report.checks.at(-1), { check: 'expected_model_without_fallback', passed });
    assert.doesNotMatch(JSON.stringify(report), /Synthetic private output|fixture.signature/);
  }
});
