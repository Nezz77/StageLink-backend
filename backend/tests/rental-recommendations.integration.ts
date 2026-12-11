import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../api/src/app.js';
import { hashPassword } from '../api/src/auth/security.js';
import { readConfig } from '../shared/config.js';
import { databaseNow } from '../shared/database-clock.js';
import { resources } from '../shared/resources.js';
import { captureRecommendationEvaluation } from '../scripts/capture-recommendation-evaluation.js';

const config = readConfig({
  ...process.env, AUTH_RATE_PREFIX: 'rental-recommendations-' + randomUUID(),
  WEB_ORIGIN: 'https://web.stagelink.test', AI_SEMANTIC_RECOMMENDATIONS: 'false',
});
if (config.NODE_ENV !== 'test' || !new URL(config.DATABASE_URL).pathname.endsWith('_test')) {
  throw new Error('Rental recommendation integration requires an isolated *_test database.');
}

type RentalItem = {
  listingId: string;
  version: number;
  currentVersion: boolean;
  title: string;
  kind: 'equipment' | 'bundle';
  score: number;
  priceMinor: number;
  quantity: number;
  matchedRequirements: number;
  city: string;
  rating: number | null;
  reviewCount: number;
};
type Run = { id: string; briefId: string; briefRevision: number; method: string; currency: string; rentalItems: RentalItem[] };

test('rental recommendations match the equipment brief and store private, versioned daily estimates', async () => {
  const deps = resources(config);
  const { app } = await createApp(config, deps);
  const users: string[] = [];
  const listings: string[] = [];
  const bookings: string[] = [];
  const password = 'Private rental fixture password 12!';
  type Session = { accessToken: string; csrfToken: string };
  type BundleItem = { listingId: string; version: number; title: string; quantity: number };

  try {
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl() + '/api/v1/';
    const now = await databaseNow(deps.db);
    const passwordHash = await hashPassword(password);
    async function call<T = unknown>(path: string, session?: Session, body?: object) {
      const response = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          'Content-Type': 'application/json', Origin: config.WEB_ORIGIN,
          ...(session ? { Authorization: 'Bearer ' + session.accessToken, 'X-CSRF-Token': session.csrfToken } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, data: await response.json() as T };
    }
    async function user(role: 'customer' | 'renter') {
      const account = await deps.db.authUser.create({ data: {
        email: randomUUID() + '@stagelink.test', displayName: 'Rental recommendation fixture', roles: [role],
        passwordHash, emailVerifiedAt: now,
      } });
      users.push(account.id);
      return account;
    }
    async function login(account: Awaited<ReturnType<typeof user>>) {
      const session = await call<Session>('auth/login', undefined, { email: account.email, password });
      assert.equal(session.status, 200);
      return session.data;
    }
    const owner = await user('customer');
    const other = await user('customer');
    const renter = await user('renter');
    const ownerSession = await login(owner);
    const otherSession = await login(other);
    assert.deepEqual(await call('recommendations/capabilities', ownerSession), {
      status: 200, data: { semanticProvider: null },
    });
    const operatingHours = Array.from({ length: 7 }, (_, day) => ({ day, opens: '09:00', closes: '17:00' }));
    const profile = { userId: renter.id, kind: 'renter' as const, displayName: 'Colombo event audio',
      city: 'Colombo', bio: 'Public audio-equipment hire.', serviceRadiusKm: 30 };
    const details = { equipmentCategories: ['Sound'], operatingHours,
      rentalTerms: 'Equipment must be returned by the agreed time.', deliveryOffered: false };
    await deps.db.providerProfile.create({ data: {
      ...profile, ...details, address: 'Private pickup address', category: '', genres: [], experienceYears: 0,
      baseRateMinor: 0, approvedRevision: 1, approvedSnapshot: { ...profile, revision: 1, details }, reviewStatus: 'approved',
    } });

    async function listing(title: string, dailyRateMinor: number, options: {
      kind?: 'equipment' | 'bundle' | 'venue'; category?: string; bundleItems?: BundleItem[]; deposit?: number;
    } = {}) {
      const { kind = 'equipment', category = 'Sound', bundleItems = [], deposit } = options;
      const row = await deps.db.rentalListing.create({ data: { kind, ownerId: renter.id } });
      listings.push(row.id);
      await deps.db.rentalListingVersion.create({ data: {
        listingId: row.id, version: 1, title, description: 'Public fixture listing.', category, dailyRateMinor,
        stockQuantity: kind === 'equipment' ? 2 : kind === 'venue' ? 1 : 0,
        venueCapacity: kind === 'venue' ? 40 : null, bundleItems,
        ...(deposit === undefined ? {} : {
          depositPolicy: { mode: 'fixed', amountMinor: deposit, currency: 'LKR', terms: 'Refunded after check-in.' },
        }),
      } });
      await deps.db.rentalListing.update({ where: { id: row.id }, data: { status: 'published', publishedVersion: 1 } });
      return { id: row.id, title };
    }
    const speakers = await listing('PA Speaker', 175_000, { deposit: 400_000 });
    const bundleSpeaker = await listing('Premium PA Speaker', 310_000);
    const bundle = await listing('Concert hire kit', 450_000, {
      kind: 'bundle', category: 'Other',
      bundleItems: [{ listingId: bundleSpeaker.id, title: bundleSpeaker.title, version: 1, quantity: 2 }],
    });
    const reserved = await listing('Compact PA Speakers', 125_000);
    const reservedBundle = await listing('Compact hire kit', 275_000, {
      kind: 'bundle', category: 'Other',
      bundleItems: [{ listingId: reserved.id, title: reserved.title, version: 1, quantity: 2 }],
    });
    const maintenance = await listing('Portable PA Speakers', 100_000);
    await deps.db.inventoryUnit.createMany({ data: [
      { ownerId: renter.id, listingId: maintenance.id, serial: 'PORTABLE-1', status: 'available' },
      { ownerId: renter.id, listingId: maintenance.id, serial: 'PORTABLE-2', status: 'maintenance' },
    ] });
    await listing('LED lighting bars', 65_000, { category: 'Lighting' });
    await listing('Venue with speakers', 150_000, { kind: 'venue' });

    const eventDate = new Date(now.getTime() + 28 * 86_400_000).toISOString().slice(0, 10);
    const dayStart = Date.parse(eventDate + 'T00:00:00+05:30');
    const minute = 60_000;
    async function hold(listingId: string, startOffset: number, endOffset: number, quantity: number) {
      const { id } = await deps.db.booking.create({ data: {
        customerId: other.id, providerId: renter.id, requestKey: randomUUID(), requestDigest: 'a'.repeat(64),
        targetKind: 'rental', targetId: listingId, targetVersion: 1, snapshot: {},
        startsAt: new Date(dayStart + startOffset * minute), endsAt: new Date(dayStart + endOffset * minute),
        holdExpiresAt: new Date(now.getTime() + 15 * minute),
        lines: { create: { resource: 'equipment', resourceId: listingId, quantity } },
      } });
      bookings.push(id);
      return id;
    }
    // Both holds start before UTC midnight. Only the second overlaps the Sri Lanka event day.
    await hold(speakers.id, -60, 0, 2);
    const reservedHold = await hold(reserved.id, 15, 75, 1);

    const brief = await call<{ id: string; revision: number }>('event-posts', ownerSession, {
      title: 'School concert', description: 'Private school concert brief', eventDate, city: 'Colombo',
      budgetMinor: 600_000, currency: 'LKR', requirements: [{ category: 'equipment', description: 'speakers', quantity: 2 }],
    });
    assert.equal(brief.status, 200);
    const path = 'event-posts/' + brief.data.id + '/recommendations';
    const command = { expectedRevision: brief.data.revision, requestKey: randomUUID(), useSemantic: false };
    assert.equal((await call(path, otherSession, command)).status, 404);

    const first = await call<Run>(path, ownerSession, command);
    assert.equal(first.status, 200);
    assert.equal(first.data.briefId, brief.data.id);
    assert.equal(first.data.briefRevision, brief.data.revision);
    assert.equal(first.data.method, 'weighted_catalog_v1');
    assert.equal(first.data.currency, 'LKR');
    const estimates = new Map(first.data.rentalItems.map(({ score, ...item }) => {
      assert.ok(Number.isFinite(score) && score >= 0 && score <= 100);
      return [item.listingId, item];
    }));
    assert.equal(first.data.rentalItems.length, 2, 'Exclude unrelated, over-budget, reserved and unbookable rentals');
    assert.deepEqual(estimates.get(speakers.id), {
      listingId: speakers.id, version: 1, currentVersion: true, title: speakers.title, kind: 'equipment',
      priceMinor: 350_000, quantity: 2, matchedRequirements: 1, city: 'Colombo', rating: null, reviewCount: 0,
    });
    assert.deepEqual(estimates.get(bundle.id), {
      listingId: bundle.id, version: 1, currentVersion: true, title: bundle.title, kind: 'bundle',
      priceMinor: 450_000, quantity: 1, matchedRequirements: 1, city: 'Colombo', rating: null, reviewCount: 0,
    });
    const publicRental = await call<Record<string, unknown>>('rentals/' + speakers.id);
    assert.equal(publicRental.status, 200);
    assert.equal(publicRental.data.id, speakers.id);
    assert.equal(publicRental.data.version, 1);
    assert.equal(publicRental.data.stockQuantity, undefined);

    const saved = 'recommendations/' + first.data.id;
    assert.equal((await call(saved)).status, 401);
    assert.equal((await call(saved, otherSession)).status, 404);
    assert.deepEqual(await call(saved, ownerSession), first);
    assert.deepEqual(await call(path, ownerSession, command), first);

    await deps.db.booking.update({ where: { id: reservedHold }, data: { holdExpiresAt: new Date(now.getTime() - minute) } });
    await deps.db.rentalListing.update({ where: { id: speakers.id }, data: { status: 'paused' } });
    assert.equal((await call('rentals/' + speakers.id)).status, 404);
    const stale = { ...first.data, rentalItems: first.data.rentalItems.map(item =>
      item.listingId === speakers.id ? { ...item, currentVersion: false } : item) };
    assert.deepEqual(await call(saved, ownerSession), { status: 200, data: stale });
    assert.deepEqual(await call(path, ownerSession, command), { status: 200, data: stale });

    const fresh = await call<Run>(path, ownerSession, { ...command, requestKey: randomUUID() });
    assert.equal(fresh.status, 200);
    assert.notEqual(fresh.data.id, first.data.id);
    assert.deepEqual(fresh.data.rentalItems.map(item => item.listingId).sort(), [bundle.id, reserved.id, reservedBundle.id].sort());
    assert.ok(fresh.data.rentalItems.every(item => item.currentVersion));

    const hours = Array.from({ length: 7 }, (_, day) => ({ day, opens: '03:30', closes: '11:30' }));
    await deps.db.availabilityCalendar.create({ data: { ownerId: renter.id, timezone: 'UTC', hours } });
    async function blackout(fromHour: number, untilHour: number) {
      await deps.db.availabilityBlock.create({ data: {
        ownerId: renter.id, reason: 'Fixture blackout',
        startsAt: new Date(dayStart + fromHour * 60 * minute),
        endsAt: new Date(dayStart + untilHour * 60 * minute),
      } });
    }
    const rerank = () => call<Run>(path, ownerSession, { ...command, requestKey: randomUUID() });
    await blackout(9, 13);
    const afternoon = await rerank();
    assert.equal(afternoon.status, 200);
    assert.deepEqual(afternoon.data.rentalItems, fresh.data.rentalItems, 'A partial blackout leaves open rental hours');

    await blackout(13, 17);
    const blocked = await rerank();
    assert.equal(blocked.status, 200);
    assert.deepEqual(blocked.data.rentalItems, [], 'Adjacent blackouts covering open hours exclude the provider');
    assert.deepEqual(await call('recommendations/' + afternoon.data.id, ownerSession), afternoon, 'Saved estimates remain a snapshot');

    await deps.db.availabilityBlock.deleteMany({ where: { ownerId: renter.id } });
    await deps.db.availabilityCalendar.update({ where: { ownerId: renter.id }, data: {
      hours: hours.map(day => day.day === new Date(dayStart + 12 * 60 * minute).getUTCDay()
        ? { day: day.day, opens: null, closes: null } : day),
    } });
    const closed = await rerank();
    assert.equal(closed.status, 200);
    assert.deepEqual(closed.data.rentalItems, [], 'A closed day excludes the provider');

    await deps.db.availabilityCalendar.update({ where: { ownerId: renter.id }, data: { hours } });
    const lavalier = await listing('Wireless Lavalier Microphone', 90_000);
    const handheld = await listing('Wireless Handheld Mic', 70_000);
    const wired = await listing('Wired Lavalier Microphone', 35_000);
    const mixer = await listing('Digital Mixer', 85_000);
    const speechBundle = await listing('Speech Audio Kit', 500_000, {
      kind: 'bundle', category: 'Other', bundleItems: [
        { listingId: lavalier.id, title: lavalier.title, version: 1, quantity: 2 },
        { listingId: mixer.id, title: mixer.title, version: 1, quantity: 1 },
      ],
    });
    const speech = await call<{ id: string; revision: number }>('event-posts', ownerSession, {
      title: 'Awards ceremony', description: 'An awards ceremony and speeches', eventDate, city: 'Colombo',
      budgetMinor: 520_000, currency: 'LKR', requirements: [
        { category: 'equipment', description: 'Wireless lapel mics for awards speeches', quantity: 2 },
        { category: 'equipment', description: 'Digital mixing console for music cues', quantity: 1 },
      ],
    });
    assert.equal(speech.status, 200);
    const speechMatches = await call<Run>('event-posts/' + speech.data.id + '/recommendations', ownerSession, {
      ...command, expectedRevision: speech.data.revision, requestKey: randomUUID(),
    });
    assert.equal(speechMatches.status, 200);
    assert.deepEqual(speechMatches.data.rentalItems.map(item => item.listingId), [speechBundle.id, mixer.id, lavalier.id]);
    const [complete, partial] = speechMatches.data.rentalItems;
    assert.ok(complete && partial);
    assert.equal(complete.matchedRequirements, 2);
    assert.equal(complete.quantity, 1);
    assert.equal(partial.matchedRequirements, 1);
    assert.ok(partial.score > complete.score, 'Keep the weighted scores while preferring complete coverage');

    const evaluation = await captureRecommendationEvaluation({
      origin: 'https://api.stagelink.test', webOrigin: config.WEB_ORIGIN,
      session: { accessToken: ownerSession.accessToken, csrfToken: ownerSession.csrfToken },
      plan: {
        version: 1, mode: 'weighted-rentals',
        cases: [{
          key: 'concert-speakers', briefId: brief.data.id, briefRevision: brief.data.revision,
          weightedRequestKey: randomUUID(),
          judgments: [
            { listingId: reserved.id, relevance: 3 }, { listingId: reservedBundle.id, relevance: 1 },
            { listingId: bundle.id, relevance: 1 }, { listingId: speakers.id, relevance: 0 },
            { listingId: maintenance.id, relevance: 0 },
          ],
        }, {
          key: 'ceremony-audio', briefId: speech.data.id, briefRevision: speech.data.revision,
          weightedRequestKey: randomUUID(),
          judgments: [
            { listingId: speechBundle.id, relevance: 3 }, { listingId: lavalier.id, relevance: 1 },
            { listingId: mixer.id, relevance: 1 }, { listingId: wired.id, relevance: 0 },
            { listingId: handheld.id, relevance: 0 },
          ],
        }],
      },
    }, async (url, options) => fetch(new URL(String(url)).pathname.replace('/api/v1/', base), options));
    assert.ok(evaluation.captured && 'mode' in evaluation.evaluation);
    assert.equal(evaluation.evaluation.complete, true);
    assert.equal(evaluation.evaluation.mode, 'weighted-rentals');
    assert.deepEqual(evaluation.evaluation.counts, { total: 2, scored: 2, excluded: 0 });
    assert.deepEqual(evaluation.evaluation.mean.weighted, { reciprocalRankAt3: 1, ndcgAt3: 1, judgedRecallAt3: 1 });

    await deps.db.rentalListing.update({ where: { id: speechBundle.id }, data: { status: 'paused' } });
    const partialMatches = await call<Run>('event-posts/' + speech.data.id + '/recommendations', ownerSession, {
      ...command, expectedRevision: speech.data.revision, requestKey: randomUUID(),
    });
    assert.equal(partialMatches.status, 200);
    assert.deepEqual(partialMatches.data.rentalItems.map(item => item.listingId), [mixer.id, lavalier.id]);
    const savedCoverage = await call<Run>('recommendations/' + speechMatches.data.id, ownerSession);
    assert.equal(savedCoverage.status, 200);
    assert.deepEqual(savedCoverage.data, { ...speechMatches.data, rentalItems: [
      { ...complete, currentVersion: false }, ...speechMatches.data.rentalItems.slice(1),
    ] });
  } finally {
    try {
      const owned = { in: users };
      await deps.db.recommendationRun.deleteMany({ where: { brief: { ownerId: owned } } });
      await deps.db.eventBrief.deleteMany({ where: { ownerId: owned } });
      await deps.db.booking.deleteMany({ where: { id: { in: bookings } } });
      await deps.db.inventoryUnit.deleteMany({ where: { listingId: { in: listings } } });
      await deps.db.rentalListing.updateMany({ where: { id: { in: listings } }, data: { status: 'draft', publishedVersion: null } });
      await deps.db.rentalListingVersion.deleteMany({ where: { listingId: { in: listings } } });
      await deps.db.rentalListing.deleteMany({ where: { id: { in: listings } } });
      await deps.db.authUser.deleteMany({ where: { id: owned } });
      let cursor = '0';
      do {
        const [next, keys] = await deps.redis.scan(cursor, 'MATCH', config.AUTH_RATE_PREFIX + ':*', 'COUNT', 100);
        cursor = next;
        if (keys.length) await deps.redis.del(...keys);
      } while (cursor !== '0');
    } finally {
      await app.close();
    }
  }
});
