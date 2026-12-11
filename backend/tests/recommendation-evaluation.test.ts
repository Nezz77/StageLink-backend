import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureRecommendationEvaluation } from '../scripts/capture-recommendation-evaluation.js';
import { evaluateRecommendations } from '../scripts/evaluate-recommendations.js';

const id = (value: number) => '00000000-0000-4000-8000-' + String(value).padStart(12, '0');
const item = (value: number) => ({ gigId: id(value), version: 1, currentVersion: true });
const expectedModel = 'text-embedding-3-small';
const pair = {
  key: 'jazz-dinner',
  judgments: [
    { gigId: id(1), relevance: 0 }, { gigId: id(2), relevance: 1 },
    { gigId: id(3), relevance: 3 }, { gigId: id(4), relevance: 2 },
  ],
  weighted: {
    id: id(10), briefId: id(12), briefRevision: 2, weightsRevision: 4,
    method: 'weighted_catalog_v1', items: [item(1), item(2), item(3)],
  },
  semantic: {
    id: id(11), briefId: id(12), briefRevision: 2, weightsRevision: 4,
    method: 'semantic_hybrid_v1', items: [item(3), item(2), item(1)],
    semantic: { model: expectedModel, listingInputVersion: 'published_gig_v1', briefInputVersion: 'brief_title_description_v1', semanticWeight: 30 },
  },
};
const evaluate = (...cases: unknown[]) => evaluateRecommendations({ version: 1, expectedModel, cases });

test('graded ranking evaluation accounts for relevant judgments missing from both top-three results', () => {
  const report = evaluate(pair);
  assert.equal(report.complete, true);
  assert.deepEqual(report.counts, { total: 1, compared: 1, fallback: 0, excluded: 0, improved: 1, regressed: 0, unchanged: 0 });
  const ideal = 7 + 3 / Math.log2(3) + 1 / 2;
  assert.deepEqual(report.mean, {
    weighted: { reciprocalRankAt3: 0.5, ndcgAt3: (1 / Math.log2(3) + 7 / 2) / ideal, judgedRecallAt3: 2 / 3 },
    semantic: { reciprocalRankAt3: 1, ndcgAt3: (7 + 1 / Math.log2(3)) / ideal, judgedRecallAt3: 2 / 3 },
  });
  assert.doesNotMatch(JSON.stringify(report), /00000000-0000-4000/);
});

test('semantic fallback and incompatible snapshots are omitted from paired quality averages', () => {
  const report = evaluate(
    pair,
    { ...pair, key: 'fallback', semantic: { ...pair.semantic, method: 'weighted_catalog_v1', semantic: undefined } },
    { ...pair, key: 'different-weights', semantic: { ...pair.semantic, weightsRevision: 7 } },
    { ...pair, key: 'different-brief', semantic: { ...pair.semantic, briefRevision: 7 } },
    { ...pair, key: 'stale', semantic: { ...pair.semantic, items: [{ ...item(3), currentVersion: false }] } },
    { ...pair, key: 'different-listing-version', semantic: { ...pair.semantic, items: [{ ...item(3), version: 2 }] } },
    { ...pair, key: 'different-model', semantic: { ...pair.semantic, semantic: { ...pair.semantic.semantic, model: 'text-embedding-3-large' } } },
    { ...pair, key: 'unjudged', semantic: { ...pair.semantic, items: [item(5), item(3), item(1)] } },
  );
  assert.equal(report.complete, false);
  assert.deepEqual(report.counts, { total: 8, compared: 1, fallback: 1, excluded: 6, improved: 1, regressed: 0, unchanged: 0 });
  assert.deepEqual(report.mean, evaluate(pair).mean);
  assert.deepEqual(report.cases.slice(1).map(row => 'reason' in row && row.reason), [
    'semantic_returned_weighted_results', 'weight_revision_mismatch', 'brief_mismatch', 'listing_revision_changed',
    'listing_revision_changed', 'embedding_provenance_mismatch', 'unjudged_result',
  ]);
});

test('quality regressions are reported without marking the paired data incomplete', () => {
  const report = evaluate(pair, {
    ...pair, key: 'regression', weighted: { ...pair.weighted, items: pair.semantic.items },
    semantic: { ...pair.semantic, items: pair.weighted.items },
  });
  assert.equal(report.complete, true);
  assert.equal(report.counts.improved, 1);
  assert.equal(report.counts.regressed, 1);
  assert.deepEqual(report.mean.weighted, report.mean.semantic);
  assert.throws(() => evaluate(pair, pair));
  assert.throws(() => evaluate({ ...pair, judgments: [{ gigId: id(1), relevance: 0 }] }));
});

const captureCase = {
  key: pair.key, briefId: pair.weighted.briefId, briefRevision: pair.weighted.briefRevision, genres: ['Jazz'],
  weightedRequestKey: id(20), semanticRequestKey: id(21), judgments: pair.judgments,
};
const captureSettings = {
  origin: 'https://api.staging.test', webOrigin: 'https://web.staging.test',
  session: { accessToken: 'staging.session.fixture', csrfToken: 'B'.repeat(43) },
  plan: { version: 1, expectedModel, cases: [captureCase] },
};

test('staging capture pairs both commands and rereads the resulting snapshots', async () => {
  const postPath = '/api/v1/event-posts/' + captureCase.briefId + '/recommendations';
  const requests: { path: string; body?: unknown }[] = [];
  const report = await captureRecommendationEvaluation(captureSettings, async (url, init) => {
    const target = new URL(String(url));
    assert.equal(target.origin, captureSettings.origin);
    assert.equal(init?.redirect, 'error');
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), 'Bearer ' + captureSettings.session.accessToken);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ path: target.pathname, ...(body && { body }) });
    if (body) {
      assert.equal(headers.get('origin'), captureSettings.webOrigin);
      assert.equal(headers.get('x-csrf-token'), captureSettings.session.csrfToken);
      assert.equal(init?.method, 'POST');
      return Response.json(body.useSemantic ? pair.semantic : pair.weighted);
    }
    assert.equal(headers.has('x-csrf-token'), false);
    return Response.json(target.pathname.endsWith(pair.weighted.id) ? pair.weighted : {
      ...pair.semantic, items: pair.semantic.items.map(row => ({ ...row, currentVersion: row.gigId !== id(3) })),
    });
  });
  const input = { expectedRevision: captureCase.briefRevision, genres: captureCase.genres };
  assert.deepEqual(requests, [
    { path: postPath, body: { ...input, requestKey: captureCase.weightedRequestKey, useSemantic: false } },
    { path: postPath, body: { ...input, requestKey: captureCase.semanticRequestKey, useSemantic: true, semanticProvider: 'openai' } },
    { path: '/api/v1/recommendations/' + pair.weighted.id },
    { path: '/api/v1/recommendations/' + pair.semantic.id },
  ]);
  assert.ok(report.captured);
  assert.equal(report.evaluation.complete, false);
  assert.deepEqual(report.evaluation.cases, [{ key: pair.key, status: 'excluded', reason: 'listing_revision_changed' }]);
  assert.doesNotMatch(JSON.stringify(report), /00000000-0000-4000|staging\.session\.fixture/);
});

test('staging capture validates unique request keys and stops on mismatched brief evidence', async () => {
  await assert.rejects(captureRecommendationEvaluation({
    ...captureSettings,
    plan: { ...captureSettings.plan, cases: [{ ...captureCase, semanticRequestKey: captureCase.weightedRequestKey }] },
  }, async () => assert.fail('Invalid capture plan must fail before sending requests')));

  let calls = 0;
  const report = await captureRecommendationEvaluation(captureSettings, async () => {
    calls++;
    return Response.json({ ...pair.weighted, briefId: id(99) });
  });
  assert.equal(calls, 1);
  assert.deepEqual(report, { captured: false, failedCase: pair.key, stage: 'create_weighted', httpStatus: 200 });
});

test('a listing stale at creation stays excluded when the saved response reports it current', async () => {
  const staleHybrid = { ...pair.semantic, items: pair.semantic.items.map(row => ({ ...row, currentVersion: row.gigId !== id(3) })) };
  const report = await captureRecommendationEvaluation(captureSettings, async (url, options) => {
    if (options?.body) return Response.json(JSON.parse(String(options.body)).useSemantic ? staleHybrid : pair.weighted);
    return Response.json(new URL(String(url)).pathname.endsWith(pair.weighted.id) ? pair.weighted : pair.semantic);
  });
  assert.ok(report.captured);
  assert.equal(report.evaluation.complete, false);
  assert.deepEqual(report.evaluation.cases, [{ key: pair.key, status: 'excluded', reason: 'listing_revision_changed' }]);
});

test('staging capture rejects changes to a saved ranking or its model provenance', async () => {
  const rentals = [{ listingId: id(40), version: 1, currentVersion: true }];
  const baseline = { ...pair.weighted, rentalItems: rentals };
  const hybrid = { ...pair.semantic, rentalItems: rentals };
  for (const [stage, weighted, semantic] of [
    ['read_weighted', { ...baseline, items: [...baseline.items].reverse() }, hybrid],
    ['read_weighted', { ...baseline, rentalItems: [{ listingId: id(40), version: 2, currentVersion: true }] }, hybrid],
    ['read_semantic', baseline, { ...hybrid, semantic: { ...hybrid.semantic, model: 'text-embedding-3-large' } }],
    ['read_semantic', baseline, { ...hybrid, weightsRevision: 5 }],
  ] as const) {
    const report = await captureRecommendationEvaluation(captureSettings, async (url, options) => {
      if (options?.body) return Response.json(JSON.parse(String(options.body)).useSemantic ? hybrid : baseline);
      return Response.json(new URL(String(url)).pathname.endsWith(baseline.id) ? weighted : semantic);
    });
    assert.deepEqual(report, { captured: false, failedCase: pair.key, stage, httpStatus: 200 });
  }
});

test('weighted-only capture scores the saved baseline without opting into a model', async () => {
  const { semanticRequestKey: _unused, ...weightedCase } = captureCase;
  const settings = { ...captureSettings, plan: { version: 1, mode: 'weighted', cases: [weightedCase] } };
  let requests = 0;
  const report = await captureRecommendationEvaluation(settings, async (url, options) => {
    requests++;
    const path = new URL(String(url)).pathname;
    if (requests === 1) {
      assert.equal(path, '/api/v1/event-posts/' + weightedCase.briefId + '/recommendations');
      assert.equal(options?.method, 'POST');
      assert.deepEqual(JSON.parse(String(options?.body)), {
        expectedRevision: weightedCase.briefRevision, genres: ['Jazz'], requestKey: weightedCase.weightedRequestKey,
        useSemantic: false,
      });
    } else {
      assert.equal(path, '/api/v1/recommendations/' + pair.weighted.id);
      assert.equal(options?.body, undefined);
    }
    return Response.json(pair.weighted);
  });
  assert.equal(requests, 2);
  assert.ok(report.captured && 'mode' in report.evaluation);
  assert.equal(report.evaluation.complete, true);
  assert.deepEqual(report.evaluation.counts, { total: 1, scored: 1, excluded: 0 });
  assert.deepEqual(report.evaluation.mean.weighted, evaluate(pair).mean.weighted);
  assert.doesNotMatch(JSON.stringify(report), /00000000-0000-4000|staging\.session\.fixture/);

  for (const [reason, items] of [
    ['listing_revision_changed', [{ ...item(1), currentVersion: false }]],
    ['unjudged_result', [item(99)]],
  ] as const) {
    const partial = await captureRecommendationEvaluation(settings, async (_url, options) =>
      Response.json({ ...pair.weighted, items: options?.body ? items.map(row => ({ ...row, currentVersion: true })) : items }));
    assert.ok(partial.captured && 'mode' in partial.evaluation);
    assert.equal(partial.evaluation.complete, false);
    assert.deepEqual(partial.evaluation.cases, [{ key: weightedCase.key, status: 'excluded', reason }]);
    assert.equal(partial.evaluation.mean.weighted, null);
  }
});

test('rental capture judges the saved equipment results and distinguishes missing evidence from an empty ranking', async () => {
  const scenario = {
    key: 'speech-audio', briefId: captureCase.briefId, briefRevision: captureCase.briefRevision,
    weightedRequestKey: captureCase.weightedRequestKey,
    judgments: [{ listingId: id(40), relevance: 3 }, { listingId: id(41), relevance: 0 }],
  };
  const options = { ...captureSettings, plan: { version: 1, mode: 'weighted-rentals', cases: [scenario] } };
  const item = { listingId: id(40), version: 1, currentVersion: true };
  async function score(rentalItems?: (typeof item)[]) {
    let calls = 0;
    const report = await captureRecommendationEvaluation(options, async (_url, input) => {
      calls++;
      if (input?.method === 'POST') {
        assert.deepEqual(JSON.parse(String(input.body)), {
          expectedRevision: scenario.briefRevision, requestKey: scenario.weightedRequestKey, useSemantic: false,
        });
      }
      return Response.json({ ...pair.weighted, rentalItems });
    });
    assert.equal(calls, 2);
    assert.ok(report.captured && 'mode' in report.evaluation);
    assert.equal(report.evaluation.mode, 'weighted-rentals');
    assert.doesNotMatch(JSON.stringify(report), /00000000-0000-4000|staging\.session\.fixture/);
    return report.evaluation;
  }
  assert.deepEqual((await score([item])).mean.weighted, { reciprocalRankAt3: 1, ndcgAt3: 1, judgedRecallAt3: 1 });
  assert.deepEqual((await score([])).mean.weighted, { reciprocalRankAt3: 0, ndcgAt3: 0, judgedRecallAt3: 0 });
  assert.deepEqual((await score()).cases, [{ key: scenario.key, status: 'excluded', reason: 'rental_snapshot_missing' }]);
  assert.deepEqual((await score([{ ...item, currentVersion: false }])).cases,
    [{ key: scenario.key, status: 'excluded', reason: 'listing_revision_changed' }]);
  assert.deepEqual((await score([{ ...item, listingId: id(99) }])).cases,
    [{ key: scenario.key, status: 'excluded', reason: 'unjudged_result' }]);
});
