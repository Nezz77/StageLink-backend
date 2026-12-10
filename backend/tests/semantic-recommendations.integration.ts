import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { SignJWT } from 'jose';
import { createApp } from '../api/src/app.js';
import { csrfFor } from '../api/src/auth/security.js';
import { listingEmbeddingInput, type EmbeddingModel } from '../api/src/ai/embedding-client.js';
import { captureRecommendationEvaluation } from '../scripts/capture-recommendation-evaluation.js';
import { embeddingProvider, geminiEmbeddingModel, readConfig } from '../shared/config.js';
import { databaseNow } from '../shared/database-clock.js';
import { resources } from '../shared/resources.js';
import { serverClock } from './fixtures/server-clock.js';

const capability = 'semantic-recommendation';
const query = [1, ...Array<number>(255).fill(0)];
const offTopic = [0, 1, ...Array<number>(254).fill(0)];

function responseGate() {
  let notifyStarted!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { notifyStarted = resolve; });
  const proceed = new Promise<void>(resolve => { release = resolve; });
  return { started, notifyStarted, proceed, release };
}

async function semanticRecommendationIntegration(model: EmbeddingModel) {
  const gemini = model === geminiEmbeddingModel;
  const optIn = { useSemantic: true, ...(gemini ? { semanticProvider: 'gemini' } : {}) };
  const config = readConfig({
    ...process.env, AUTH_RATE_PREFIX: 'recommendation-test-' + randomUUID(),
    WEB_ORIGIN: 'https://web.stagelink.test',
    AI_EMBEDDING_MODEL: model, AI_INTERNAL_TOKEN: 'ab'.repeat(32),
    AI_SEMANTIC_RECOMMENDATIONS: 'true', AI_SEMANTIC_DAILY_LIMIT: '3',
  });
  if (config.NODE_ENV !== 'test' || !new URL(config.DATABASE_URL).pathname.endsWith('_test')) {
    throw new Error('Semantic recommendation integration requires an isolated *_test database.');
  }
  const calls: unknown[] = [];
  const first = responseGate(), late = responseGate();
  const service = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks).toString()));
    const gate = calls.length === 1 ? first : calls.length === 3 ? late : undefined;
    if (gate) {
      gate.notifyStarted();
      await gate.proceed;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({
      model, outcome: gate ? 'succeeded' : 'failed', vector: gate ? query : null, latencyMs: 12, inputTokens: 8,
    }));
  });
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  const address = service.address();
  assert.ok(address && typeof address === 'object');
  const deps = resources(config);
  const { app } = await createApp({ ...config, AI_SERVICE_ORIGIN: 'http://127.0.0.1:' + address.port }, deps);
  const users: string[] = [];
  const gigs: string[] = [];
  const since = await databaseNow(deps.db);

  try {
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl() + '/api/v1/';
    async function user(role: 'artist' | 'customer') {
      const row = await deps.db.authUser.create({ data: {
        email: randomUUID() + '@stagelink.test', displayName: 'Recommendation fixture', roles: [role],
        passwordHash: 'unused', emailVerifiedAt: new Date(),
      } });
      users.push(row.id);
      return row.id;
    }
    async function session(ownerId: string, role: 'customer' | 'artist' = 'customer') {
      const row = await deps.db.authSession.create({ data: {
        userId: ownerId, activeRole: role, expiresAt: new Date(Date.now() + 600_000),
      } });
      const token = await new SignJWT({ sid: row.id }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setIssuer('stagelink-api').setAudience('stagelink-web').setSubject(ownerId)
        .setIssuedAt(Math.floor(Date.now() / 1000) - 180).setExpirationTime('10m').sign(Buffer.from(config.AUTH_JWT_SECRET, 'hex'));
      return {
        Authorization: 'Bearer ' + token, 'X-CSRF-Token': csrfFor(config.AUTH_JWT_SECRET, row.id),
        Origin: config.WEB_ORIGIN, 'Content-Type': 'application/json',
      };
    }
    async function listing(priceMinor: number, vector: number[], currentVersion = 1) {
      const ownerId = await user('artist');
      await deps.db.providerProfile.create({ data: {
        userId: ownerId, kind: 'artist', displayName: 'Artist fixture', city: 'Colombo', bio: '',
        serviceRadiusKm: 30, address: 'Private address', category: 'Band', genres: ['Jazz'], experienceYears: 1,
        baseRateMinor: priceMinor, equipmentCategories: [], operatingHours: [], rentalTerms: '', approvedRevision: 1,
        approvedSnapshot: { city: 'Colombo', details: { genres: ['Jazz'] } }, reviewStatus: 'approved',
      } });
      const { id } = await deps.db.artistGig.create({ data: { ownerId } });
      gigs.push(id);
      for (let version = 1; version <= currentVersion; version++) {
        await deps.db.artistGigVersion.create({ data: { gigId: id, version, title: 'Show', description: 'Public listing', priceMinor } });
      }
      await deps.db.artistGig.update({
        where: { id }, data: { status: 'published', revision: currentVersion, publishedVersion: currentVersion },
      });
      await deps.db.listingEmbedding.create({ data: {
        gigId: id, gigVersion: 1, model, inputVersion: listingEmbeddingInput, state: 'ready',
        vector, attemptId: randomUUID(), startedAt: new Date(), indexedAt: new Date(),
      } });
      return { id, ownerId };
    }
    const ownerId = await user('customer');
    const owner = await session(ownerId);
    const other = await session(await user('customer'));
    const capabilitiesPath = base + 'recommendations/capabilities';
    const configured = await fetch(capabilitiesPath, { headers: owner });
    assert.equal(configured.status, 200);
    assert.equal(configured.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await configured.json(), { semanticProvider: embeddingProvider(model) });
    assert.equal((await fetch(capabilitiesPath)).status, 401);
    assert.equal((await fetch(capabilitiesPath, { headers: await session(await user('artist'), 'artist') })).status, 403);
    const unverified = await user('customer');
    await deps.db.authUser.update({ where: { id: unverified }, data: { emailVerifiedAt: null } });
    assert.equal((await fetch(capabilitiesPath, { headers: await session(unverified) })).status, 403);
    assert.equal(calls.length, 0);
    const brief = await deps.db.eventBrief.create({ data: {
      ownerId, city: 'Colombo', eventDate: new Date('2080-02-29'), budgetMinor: 1000,
      title: 'Jazz reception', description: 'Instrumental small-band sound',
      requirements: [{ category: 'venue', description: 'Private venue detail', quantity: 1 }],
    } });
    const path = 'event-posts/' + brief.id + '/recommendations';
    const relevant = await listing(800, query);
    const cheap = await listing(200, offTopic);
    const stale = await listing(400, query, 2);
    if (gemini) {
      await deps.db.listingEmbedding.create({ data: {
        gigId: stale.id, gigVersion: 2, model: 'text-embedding-3-small', inputVersion: listingEmbeddingInput,
        state: 'ready', vector: query, attemptId: randomUUID(), startedAt: new Date(), indexedAt: new Date(),
      } });
    }
    const paused = await listing(50, query);
    const expensive = await listing(1100, query);
    const blocked = await listing(100, query);
    await deps.db.availabilityCalendar.create({ data: { ownerId: blocked.ownerId, timezone: 'Asia/Colombo', hours: [] } });
    await deps.db.availabilityBlock.create({ data: {
      ownerId: blocked.ownerId, startsAt: new Date('2080-02-28T00:00:00+05:30'),
      endsAt: new Date('2080-03-02T00:00:00+05:30'), reason: 'Fixture blackout',
    } });
    const closed = await listing(60, query);
    const coveredHours = await listing(70, query);
    const outsideEventDay = await listing(80, query);
    const eventWeekday = brief.eventDate.getUTCDay();
    const previousWeekday = (eventWeekday + 6) % 7;
    async function operatingHours(ownerId: string, timezone: string, weekday: number, opens: string, closes: string) {
      await deps.db.availabilityCalendar.create({ data: {
        ownerId, timezone, hours: Array.from({ length: 7 }, (_, day) => ({
          day, opens: day === weekday ? opens : null, closes: day === weekday ? closes : null,
        })),
      } });
    }
    const addBlackout = (ownerId: string, startsAt: string, endsAt: string) => deps.db.availabilityBlock.create({
      data: { ownerId, startsAt: new Date(startsAt), endsAt: new Date(endsAt), reason: 'Fixture blackout' },
    });
    await operatingHours(closed.ownerId, 'Asia/Colombo', (eventWeekday + 1) % 7, '09:00', '17:00');
    await operatingHours(coveredHours.ownerId, 'Asia/Colombo', eventWeekday, '09:00', '17:00');
    await addBlackout(coveredHours.ownerId, '2080-02-29T09:00:00+05:30', '2080-02-29T13:00:00+05:30');
    await addBlackout(coveredHours.ownerId, '2080-02-29T13:00:00+05:30', '2080-02-29T17:00:00+05:30');
    await operatingHours(outsideEventDay.ownerId, 'America/New_York', previousWeekday, '08:00', '09:00');
    await operatingHours(relevant.ownerId, 'america/new_york', previousWeekday, '14:00', '15:00');
    await addBlackout(relevant.ownerId, '2080-02-28T14:00:00-05:00', '2080-02-28T14:30:00-05:00');
    const calendarExcluded = [blocked.id, closed.id, coveredHours.id, outsideEventDay.id];

    async function request(headers: Record<string, string>, relative: string, command?: object, method = command ? 'POST' : 'GET') {
      const response = await fetch(base + relative, {
        method, headers, body: command ? JSON.stringify(command) : undefined,
      });
      return { status: response.status, data: await response.json() };
    }
    const command = () => ({ requestKey: randomUUID(), expectedRevision: brief.revision });
    const baseline = await request(owner, path, command());
    assert.equal(baseline.status, 200);
    assert.equal(baseline.data.method, 'weighted_catalog_v1');
    assert.deepEqual(baseline.data.items.map((item: { gigId: string }) => item.gigId), [paused.id, cheap.id, stale.id]);
    assert.equal(calls.length, 0);

    if (gemini) {
      const missing = await request(owner, path, { ...command(), useSemantic: true });
      assert.equal(missing.data.code, 'SEMANTIC_PROVIDER_CONFIRMATION_REQUIRED');
      const wrong = await request(owner, path, { ...command(), useSemantic: true, semanticProvider: 'openai' });
      assert.equal(wrong.data.code, 'SEMANTIC_PROVIDER_CONFIRMATION_REQUIRED');
      assert.equal(calls.length, 0);
    }
    const optedIn = { ...command(), ...optIn };
    assert.equal((await request(other, path, optedIn)).status, 404);
    const hybrid = await serverClock(120_000, async () => {
      const running = request(owner, path, optedIn);
      await Promise.race([first.started, running.then(result => assert.fail(JSON.stringify(result)))]);
      try {
        const pending = await deps.db.recommendationRun.findUniqueOrThrow({
          where: { briefId_requestKey: { briefId: brief.id, requestKey: optedIn.requestKey } },
        });
        assert.ok(pending.semanticPendingUntil);
        const remaining = pending.semanticPendingUntil.getTime() - (await databaseNow(deps.db)).getTime();
        assert.ok(remaining > 0 && remaining <= 30_000);
        assert.equal((await request(owner, 'recommendations/' + pending.id)).data.code, 'RECOMMENDATION_PROCESSING');
        assert.equal((await request(owner, path, optedIn)).data.code, 'RECOMMENDATION_PROCESSING');
        assert.equal((await request(owner, path, { ...optedIn, useSemantic: false, semanticProvider: undefined })).data.code, 'REQUEST_KEY_REUSED');
        await deps.db.artistGig.update({ where: { id: paused.id }, data: { status: 'paused' } });
      } finally {
        first.release();
      }
      return running;
    });
    assert.equal(hybrid.status, 200);
    assert.equal(hybrid.data.method, 'semantic_hybrid_v1');
    assert.deepEqual(hybrid.data.items.map((item: { gigId: string }) => item.gigId), [relevant.id, stale.id, cheap.id],
      JSON.stringify({ relevant, stale, cheap, paused, expensive, blocked, items: hybrid.data.items }));
    assert.deepEqual(hybrid.data.semantic, {
      model, listingInputVersion: listingEmbeddingInput, briefInputVersion: 'brief_title_description_v1', semanticWeight: 30,
    });
    assert.deepEqual(calls, [{ model, text: brief.title + '\n\n' + brief.description, ...(gemini ? { kind: 'brief' } : {}) }]);
    assert.deepEqual(await request(owner, path, optedIn), hybrid);
    assert.deepEqual(await request(owner, 'recommendations/' + hybrid.data.id), hybrid);
    assert.equal((await request(other, 'recommendations/' + hybrid.data.id)).status, 404);

    const report = await captureRecommendationEvaluation({
      origin: 'https://api.stagelink.test', webOrigin: config.WEB_ORIGIN,
      session: {
        accessToken: owner.Authorization!.slice('Bearer '.length), csrfToken: owner['X-CSRF-Token'],
      },
      plan: { version: 1, expectedModel: model, cases: [{
        key: 'catalog-fixture', briefId: brief.id, briefRevision: brief.revision,
        weightedRequestKey: randomUUID(), semanticRequestKey: optedIn.requestKey,
        judgments: [
          { gigId: relevant.id, relevance: 3 }, { gigId: stale.id, relevance: 1 }, { gigId: cheap.id, relevance: 0 },
        ],
      }] },
    }, (url, options) => fetch(new URL(new URL(String(url)).pathname, base), options));
    assert.ok(report.captured, JSON.stringify(report));
    assert.equal(report.evaluation.complete, true, JSON.stringify(report));
    assert.ok('improved' in report.evaluation.counts);
    assert.equal(report.evaluation.counts.improved, 1);
    assert.equal(calls.length, 1);

    const stored = await deps.db.recommendationRun.findUniqueOrThrow({ where: { id: hybrid.data.id } });
    const proof = stored.semanticProvenance as { candidates: { gigId: string; version: number; embeddingAttemptId: string | null }[] };
    assert.ok(proof.candidates.find(candidate => candidate.gigId === relevant.id)?.embeddingAttemptId);
    assert.ok(proof.candidates.some(candidate => candidate.gigId === stale.id && candidate.version === 2 && candidate.embeddingAttemptId === null));
    assert.ok(!proof.candidates.some(candidate => [paused.id, expensive.id, ...calendarExcluded].includes(candidate.gigId)));
    assert.ok(!JSON.stringify(stored).includes(brief.description));

    const failed = await request(owner, path, { ...command(), ...optIn });
    assert.equal(failed.status, 200);
    assert.equal(failed.data.method, 'weighted_catalog_v1');
    assert.equal(failed.data.items[0].gigId, cheap.id);
    assert.equal('semantic' in failed.data, false);

    const lateCommand = { ...command(), ...optIn };
    await serverClock(-120_000, async () => {
      const running = request(owner, path, lateCommand);
      await Promise.race([late.started, running.then(result => assert.fail(JSON.stringify(result)))]);
      try {
        const pending = await deps.db.recommendationRun.findUniqueOrThrow({
          where: { briefId_requestKey: { briefId: brief.id, requestKey: lateCommand.requestKey } },
        });
        const read = 'recommendations/' + pending.id;
        const now = await databaseNow(deps.db);
        await deps.db.recommendationRun.update({
          where: { id: pending.id }, data: { semanticPendingUntil: new Date(now.getTime() - 1000) },
        });
        const fallback = await request(owner, read);
        assert.equal(fallback.status, 200);
        assert.equal(fallback.data.method, 'weighted_catalog_v1');
        assert.equal(fallback.data.items[0].gigId, cheap.id);
        assert.equal('semantic' in fallback.data, false);
        assert.deepEqual(await request(owner, path, lateCommand), fallback);
        late.release();
        assert.deepEqual(await running, fallback);
        assert.deepEqual(await request(owner, read), fallback);
      } finally {
        late.release();
      }
    });

    assert.equal((await request(owner, path, { ...command(), ...optIn })).data.method, 'weighted_catalog_v1');
    assert.equal(calls.length, 3);

    await deps.db.artistGig.update({ where: { id: relevant.id }, data: { status: 'paused' } });
    const noCoverage = await request(owner, path, { ...command(), ...optIn });
    assert.equal(noCoverage.data.method, 'weighted_catalog_v1');
    assert.equal(calls.length, 3);

    const usage = await deps.db.aiModelCall.findMany({ where: { model, capability, createdAt: { gte: since } } });
    assert.deepEqual(usage.map(item => item.outcome).sort(), ['failed', 'succeeded', 'succeeded']);
    assert.ok(usage.every(item => item.inputTokens === 8));
    assert.ok(usage.every(item => item.provider === embeddingProvider(model)));
    const finishedAt = await databaseNow(deps.db);
    assert.ok(usage.every(item => item.createdAt <= finishedAt));

    await deps.db.artistGig.update({ where: { id: relevant.id }, data: { status: 'published' } });
    await deps.db.providerProfile.update({ where: { userId_kind: { userId: relevant.ownerId, kind: 'artist' } }, data: {
      approvedLatitude: 6.93, approvedLongitude: 79.86,
      approvedSnapshot: { city: 'Nearby municipality', details: { genres: ['Jazz'] } },
    } });
    await deps.db.providerProfile.update({ where: { userId_kind: { userId: cheap.ownerId, kind: 'artist' } }, data: {
      approvedLatitude: 7.29, approvedLongitude: 80.63,
    } });
    await deps.db.providerProfile.update({ where: { userId_kind: { userId: stale.ownerId, kind: 'artist' } }, data: {
      latitude: 6.93, longitude: 79.86,
    } });
    const location = { latitude: 6.9271, longitude: 79.8612, radiusKm: 3 };
    const briefFields = {
      title: brief.title, description: brief.description, eventDate: '2080-02-29', city: brief.city,
      budgetMinor: brief.budgetMinor, currency: 'LKR', requirements: brief.requirements,
    };
    assert.equal((await request(owner, 'event-posts', { ...briefFields, location: { latitude: 6.93 } })).status, 400);
    assert.equal((await request(owner, 'event-posts', { ...briefFields, location: { ...location, radiusKm: 501 } })).status, 400);
    const draft = await request(owner, 'me/drafts/nearby-event', {
      expected: null, payload: { kind: 'event_brief', fields: { title: brief.title, location } },
    }, 'PUT');
    assert.equal(draft.status, 200);
    assert.deepEqual(draft.data.payload.fields.location, location);
    const created = await request(owner, 'event-posts', { ...briefFields, location,
      draft: { id: draft.data.id, revision: draft.data.revision, key: draft.data.key },
    });
    assert.equal(created.status, 200);
    assert.deepEqual(created.data.location, location);
    assert.equal((await request(owner, 'me/drafts/nearby-event')).status, 404);
    const located = 'event-posts/' + created.data.id;
    assert.deepEqual((await request(owner, located)).data.location, location);
    assert.equal((await request(other, located)).status, 404);
    assert.equal('location' in (await request(owner, 'event-posts/' + brief.id)).data, false);

    const radiusCommand = { requestKey: randomUUID(), expectedRevision: created.data.revision };
    const nearby = await request(owner, located + '/recommendations', radiusCommand);
    assert.equal(nearby.status, 200);
    assert.deepEqual(nearby.data.items.map((item: { gigId: string }) => item.gigId), [relevant.id, cheap.id, stale.id]);
    assert.doesNotMatch(JSON.stringify(nearby.data), /latitude|longitude|6\.9271|79\.8612/);
    const beforeWeightedEvaluation = calls.length;
    const approvedJudgments = [
      { gigId: relevant.id, relevance: 3 }, { gigId: stale.id, relevance: 1 }, { gigId: cheap.id, relevance: 0 },
    ];
    const weighted = await captureRecommendationEvaluation({
      origin: 'https://api.stagelink.test', webOrigin: config.WEB_ORIGIN,
      session: { accessToken: owner.Authorization!.slice('Bearer '.length), csrfToken: owner['X-CSRF-Token'] },
      plan: { version: 1, mode: 'weighted', cases: [
        { key: 'matching-radius', briefId: created.data.id, briefRevision: created.data.revision,
          weightedRequestKey: randomUUID(), judgments: approvedJudgments },
        { key: 'city-budget', briefId: brief.id, briefRevision: brief.revision,
          weightedRequestKey: randomUUID(), judgments: approvedJudgments },
      ] },
    }, (url, options) => fetch(new URL(new URL(String(url)).pathname, base), options));
    assert.ok(weighted.captured && 'mode' in weighted.evaluation, JSON.stringify(weighted));
    assert.equal(weighted.evaluation.complete, true, JSON.stringify(weighted));
    assert.deepEqual(weighted.evaluation.counts, { total: 2, scored: 2, excluded: 0 });
    assert.equal(weighted.evaluation.mean.weighted?.judgedRecallAt3, 1);
    const [radiusResult, cityResult] = weighted.evaluation.cases;
    assert.ok(radiusResult?.status === 'scored' && cityResult?.status === 'scored');
    assert.ok(radiusResult.weighted.ndcgAt3 > cityResult.weighted.ndcgAt3);
    assert.equal(calls.length, beforeWeightedEvaluation);

    const cleared = await request(owner, located, { revision: created.data.revision, location: null }, 'PATCH');
    assert.equal(cleared.status, 200);
    assert.equal('location' in cleared.data, false);
    const cityRank = await request(owner, located + '/recommendations', { requestKey: randomUUID(), expectedRevision: cleared.data.revision });
    assert.equal(cityRank.status, 200);
    assert.deepEqual(cityRank.data.items.map((item: { gigId: string }) => item.gigId), [cheap.id, stale.id, relevant.id]);
    const rerun = await request(owner, located + '/recommendations', { ...radiusCommand, expectedRevision: cleared.data.revision });
    assert.equal(rerun.data.code, 'REQUEST_KEY_REUSED');
    assert.deepEqual(await request(owner, 'recommendations/' + nearby.data.id), nearby);
  } finally {
    first.release();
    late.release();
    try {
      await deps.db.aiModelCall.deleteMany({ where: { model, capability, createdAt: { gte: since } } });
      await deps.db.artistGig.updateMany({ where: { id: { in: gigs } }, data: { publishedVersion: null, status: 'draft' } });
      await deps.db.artistGigVersion.deleteMany({ where: { gigId: { in: gigs } } });
      await deps.db.artistGig.deleteMany({ where: { id: { in: gigs } } });
      await deps.db.authUser.deleteMany({ where: { id: { in: users } } });
    } finally {
      await app.close();
      await new Promise<void>((resolve, reject) => service.close(error => error ? reject(error) : resolve()));
    }
  }
}

test('OpenAI recommendations preserve eligibility, consent, provenance, and weighted fallback', () =>
  semanticRecommendationIntegration('text-embedding-3-small'));
test('Gemini recommendations require provider consent and matching-version vectors', () =>
  semanticRecommendationIntegration(geminiEmbeddingModel));
