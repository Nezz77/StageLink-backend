import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { embeddingProvider } from '../shared/config.js';
import {
  caseKey, evaluateRecommendations, evaluateRentalRecommendations, evaluateWeightedRecommendations, evaluationModel,
  judgments, recommendationRun, rentalJudgments,
} from './evaluate-recommendations.js';

const httpsOrigin = z.url({ protocol: /^https$/ }).refine(raw => {
  const { origin } = new URL(raw);
  return raw === origin || raw === origin + '/';
}).transform(raw => new URL(raw).origin);
const uuid = z.uuid().transform(value => value.toLowerCase());
const weightedCase = z.object({
  key: caseKey,
  briefId: uuid,
  briefRevision: z.number().int().positive().max(2_147_483_647),
  genres: z.array(z.string().trim().min(1).max(40)).max(10).optional(),
  weightedRequestKey: uuid,
  judgments,
}).strict();
const pairedCase = weightedCase.extend({ semanticRequestKey: uuid });
const pairedPlan = z.object({
  version: z.literal(1),
  expectedModel: evaluationModel,
  cases: z.array(pairedCase).min(1).max(5).refine(cases => {
    const requestKeys = cases.flatMap(item => [item.weightedRequestKey, item.semanticRequestKey]);
    return new Set(cases.map(item => item.key)).size === cases.length && new Set(requestKeys).size === requestKeys.length;
  }, 'Use distinct case keys and request keys.'),
}).strict();
const weightedPlan = z.object({
  version: z.literal(1),
  mode: z.literal('weighted'),
  cases: z.array(weightedCase).min(1).max(5).refine(cases =>
    new Set(cases.map(item => item.key)).size === cases.length &&
    new Set(cases.map(item => item.weightedRequestKey)).size === cases.length,
  'Use distinct case keys and request keys.'),
}).strict();
const rentalPlan = weightedPlan.extend({
  mode: z.literal('weighted-rentals'),
  cases: z.array(weightedCase.omit({ genres: true }).extend({ judgments: rentalJudgments })).min(1).max(5).refine(cases =>
    new Set(cases.map(item => item.key)).size === cases.length &&
    new Set(cases.map(item => item.weightedRequestKey)).size === cases.length,
  'Use distinct case keys and request keys.'),
});
const settings = z.object({
  origin: httpsOrigin,
  webOrigin: httpsOrigin,
  session: z.object({
    accessToken: z.string().max(2048).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
    csrfToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }).strict(),
  plan: z.union([pairedPlan, weightedPlan, rentalPlan]),
});

type Run = z.infer<typeof recommendationRun>;

function savedSnapshot({ items, rentalItems, ...run }: Run) {
  // Publication status can change between requests. The saved ranking cannot.
  return {
    ...run,
    items: items.map(({ currentVersion: _current, ...item }) => item),
    rentalItems: rentalItems?.map(({ currentVersion: _current, ...item }) => item),
  };
}

function verifySavedRun(created: Run, saved: Run): Run {
  if (!isDeepStrictEqual(savedSnapshot(created), savedSnapshot(saved))) throw new Error('RECOMMENDATION_RUN_MISMATCH');
  return {
    ...saved,
    items: saved.items.map((item, index) => ({ ...item, currentVersion: item.currentVersion && created.items[index]?.currentVersion === true })),
    rentalItems: saved.rentalItems?.map((item, index) => ({
      ...item, currentVersion: item.currentVersion && created.rentalItems?.[index]?.currentVersion === true,
    })),
  };
}

export async function captureRecommendationEvaluation(raw: unknown, send = fetch) {
  const config = settings.parse(raw);
  const semanticProvider = 'expectedModel' in config.plan ? embeddingProvider(config.plan.expectedModel) : undefined;
  const authorization = { Authorization: 'Bearer ' + config.session.accessToken };
  const commandHeaders = {
    ...authorization, 'Content-Type': 'application/json',
    Origin: config.webOrigin, 'X-CSRF-Token': config.session.csrfToken,
  };
  const cases = [];
  for (const item of config.plan.cases) {
    const path = '/api/v1/event-posts/' + item.briefId + '/recommendations';
    const command = { expectedRevision: item.briefRevision, ...('genres' in item ? { genres: item.genres } : {}) };
    let stage: 'create_weighted' | 'create_semantic' | 'read_weighted' | 'read_semantic' = 'create_weighted';
    let httpStatus: number | undefined;
    async function request(endpoint: string, options: RequestInit) {
      httpStatus = undefined;
      const response = await send(new URL(endpoint, config.origin), {
        ...options, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
      });
      httpStatus = response.status;
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new Error('RECOMMENDATION_CAPTURE_FAILED');
      }
      const run = recommendationRun.parse(await response.json());
      if (run.briefId !== item.briefId || run.briefRevision !== item.briefRevision) {
        throw new Error('RECOMMENDATION_BRIEF_MISMATCH');
      }
      return run;
    }
    try {
      const baseline = await request(path, {
        method: 'POST', headers: commandHeaders,
        body: JSON.stringify({ ...command, requestKey: item.weightedRequestKey, useSemantic: false }),
      });
      if (baseline.method !== 'weighted_catalog_v1') throw new Error('WEIGHTED_RECOMMENDATION_REQUIRED');
      let hybrid: Run | undefined;
      if ('semanticRequestKey' in item) {
        stage = 'create_semantic';
        hybrid = await request(path, {
          method: 'POST', headers: commandHeaders,
          body: JSON.stringify({ ...command, requestKey: item.semanticRequestKey, useSemantic: true, semanticProvider }),
        });
      }
      stage = 'read_weighted';
      const weighted = verifySavedRun(baseline, await request('/api/v1/recommendations/' + baseline.id, { headers: authorization }));
      const captured = { key: item.key, judgments: item.judgments, weighted };
      if (hybrid) {
        stage = 'read_semantic';
        const semantic = verifySavedRun(hybrid, await request('/api/v1/recommendations/' + hybrid.id, { headers: authorization }));
        cases.push({ ...captured, semantic });
      } else {
        cases.push(captured);
      }
    } catch {
      return { captured: false as const, failedCase: item.key, stage, httpStatus };
    }
  }
  return {
    captured: true as const,
    evaluation: 'expectedModel' in config.plan
      ? evaluateRecommendations({ version: 1, expectedModel: config.plan.expectedModel, cases })
      : config.plan.mode === 'weighted-rentals'
        ? evaluateRentalRecommendations({ version: 1, mode: config.plan.mode, cases })
        : evaluateWeightedRecommendations({ version: 1, mode: config.plan.mode, cases }),
  };
}

if (import.meta.main) {
  async function main() {
    const [planPath, ...extra] = process.argv.slice(2);
    if (!planPath || extra.length || process.stdin.isTTY) throw new Error('RECOMMENDATION_CAPTURE_SETTINGS_REQUIRED');
    const report = await captureRecommendationEvaluation({
      origin: process.env.STAGELINK_SMOKE_ORIGIN, webOrigin: process.env.STAGELINK_SMOKE_WEB_ORIGIN,
      plan: JSON.parse(readFileSync(planPath, 'utf8')),
      session: JSON.parse(readFileSync(0, 'utf8')),
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.captured || !report.evaluation.complete) process.exitCode = 1;
  }
  main().catch(() => {
    console.error('Provide a valid evaluation plan, staging HTTPS origins, and customer session JSON through protected stdin.');
    process.exitCode = 1;
  });
}
