import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../api/src/app.js';
import { hashPassword } from '../api/src/auth/security.js';
import { captureRecommendationEvaluation } from '../scripts/capture-recommendation-evaluation.js';
import { readConfig } from '../shared/config.js';
import { databaseNow } from '../shared/database-clock.js';
import { resources } from '../shared/resources.js';

// Fictional Sri Lankan listings and prices for a reproducible ranking assessment.
const catalog = [
  { key: 'jazz-trio', name: 'Colombo jazz trio', genre: 'Jazz', city: 'Colombo', lkr: 55_000 },
  { key: 'jazz-solo', name: 'Colombo jazz piano solo', genre: 'Jazz', city: 'Colombo', lkr: 24_000 },
  { key: 'jazz-travel', name: 'Kandy jazz trio', genre: 'Jazz', city: 'Kandy', lkr: 35_000 },
  { key: 'acoustic-kandy', name: 'Kandy acoustic singer', genre: 'Acoustic', city: 'Kandy', lkr: 37_000 },
  { key: 'acoustic-galle', name: 'Galle acoustic duo', genre: 'Acoustic', city: 'Galle', lkr: 46_000 },
  { key: 'acoustic-colombo', name: 'Colombo acoustic duo', genre: 'Acoustic', city: 'Colombo', lkr: 53_000 },
  { key: 'baila-band', name: 'Galle baila band', genre: 'Baila', city: 'Galle', lkr: 48_000 },
  { key: 'baila-solo', name: 'Galle baila solo', genre: 'Baila', city: 'Galle', lkr: 33_000 },
  { key: 'baila-travel', name: 'Colombo baila band', genre: 'Baila', city: 'Colombo', lkr: 61_000 },
  { key: 'dj-local', name: 'Colombo house DJ', genre: 'Electronic', city: 'Colombo', lkr: 52_000 },
  { key: 'dj-travel', name: 'Negombo wedding DJ', genre: 'Electronic', city: 'Negombo', lkr: 36_000 },
  { key: 'dj-extended', name: 'Colombo extended DJ set', genre: 'Electronic', city: 'Colombo', lkr: 72_000 },
  { key: 'drums-kandy', name: 'Kandy traditional drum ensemble', genre: 'Percussion', city: 'Kandy', lkr: 50_000 },
  { key: 'drums-colombo', name: 'Colombo percussion ensemble', genre: 'Percussion', city: 'Colombo', lkr: 65_000 },
] as const;

type ListingKey = typeof catalog[number]['key'];
type Brief = {
  key: string; title: string; city: string; lkr: number; genre: string; description: string;
  grades: Partial<Record<ListingKey, 1 | 2 | 3>>;
};

// Judge fit against the planned event before capturing any ranking. Omitted listings are irrelevant.
const briefs: Brief[] = [
  { key: 'colombo-jazz-gala', title: 'Jazz fundraising dinner', city: 'Colombo', lkr: 65_000, genre: 'Jazz',
    description: 'A local instrumental trio for a formal dinner. A solo set is an acceptable fallback.',
    grades: { 'jazz-trio': 3, 'jazz-solo': 2, 'jazz-travel': 2 } },
  { key: 'kandy-acoustic-retreat', title: 'Acoustic company retreat', city: 'Kandy', lkr: 48_000, genre: 'Acoustic',
    description: 'A local solo singer for a small afternoon retreat. An out-of-town acoustic duo may fit if travel is practical.',
    grades: { 'acoustic-kandy': 3, 'acoustic-galle': 1 } },
  { key: 'galle-baila-wedding', title: 'Coastal wedding reception', city: 'Galle', lkr: 58_000, genre: 'Baila',
    description: 'A local baila band for dancing. A solo performer is a fallback.',
    grades: { 'baila-band': 3, 'baila-solo': 1 } },
  { key: 'colombo-electronic-night', title: 'Colombo dance night', city: 'Colombo', lkr: 59_000, genre: 'Electronic',
    description: 'A house DJ based in Colombo. A wedding DJ would cover an emergency replacement.',
    grades: { 'dj-local': 3, 'dj-travel': 1 } },
  { key: 'kandy-cultural-show', title: 'Traditional cultural showcase', city: 'Kandy', lkr: 62_000, genre: 'Percussion',
    description: 'A local percussion ensemble for a short traditional performance.',
    grades: { 'drums-kandy': 3 } },
];

test('weighted ranking scores a representative set of event briefs', async context => {
  const config = readConfig({
    ...process.env,
    AUTH_RATE_PREFIX: 'representative-ranking-' + randomUUID(),
    WEB_ORIGIN: 'https://web.stagelink.test',
    AI_SEMANTIC_RECOMMENDATIONS: 'false',
  });
  assert.equal(config.NODE_ENV, 'test');
  assert.ok(new URL(config.DATABASE_URL).pathname.endsWith('_test'), 'Use an isolated test database.');
  const deps = resources(config);
  const { app } = await createApp(config, deps);
  const customers: string[] = [];
  const artists: string[] = [];
  const gigs = new Map<ListingKey, string>();
  const password = 'Representative ranking sample 48!';
  const passwordHash = await hashPassword(password);

  try {
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    const fixture = async (role: 'artist' | 'customer', displayName: string) => {
      const account = await deps.db.authUser.create({ data: {
        email: randomUUID() + '@stagelink.test', displayName, roles: [role], passwordHash, emailVerifiedAt: new Date(),
      } });
      (role === 'artist' ? artists : customers).push(account.id);
      return account;
    };
    const caller = await fixture('customer', 'Ranking evaluation customer');
    const login = await fetch(base + '/api/v1/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: config.WEB_ORIGIN },
      body: JSON.stringify({ email: caller.email, password }),
    });
    assert.equal(login.status, 200);
    const { accessToken, csrfToken } = await login.json() as { accessToken: string; csrfToken: string };

    for (const item of catalog) {
      const owner = await fixture('artist', item.name);
      const rate = item.lkr * 100;
      await deps.db.providerProfile.create({ data: {
        userId: owner.id, kind: 'artist', displayName: item.name, city: item.city, bio: '',
        serviceRadiusKm: 30, address: '', category: 'Music', genres: [item.genre], experienceYears: 1,
        baseRateMinor: rate, equipmentCategories: [], operatingHours: [], rentalTerms: '',
        approvedRevision: 1, approvedSnapshot: { city: item.city, details: { genres: [item.genre] } }, reviewStatus: 'approved',
      } });
      const listing = await deps.db.artistGig.create({ data: { ownerId: owner.id } });
      gigs.set(item.key, listing.id);
      await deps.db.artistGigVersion.create({ data: {
        gigId: listing.id, version: 1, title: item.name, description: item.name + ' performance listing.', priceMinor: rate,
      } });
      await deps.db.artistGig.update({ where: { id: listing.id }, data: { status: 'published', revision: 1, publishedVersion: 1 } });
    }

    const cases = [];
    const eventDate = await databaseNow(deps.db);
    eventDate.setUTCDate(eventDate.getUTCDate() + 28);
    for (const item of briefs) {
      const brief = await deps.db.eventBrief.create({ data: {
        ownerId: caller.id, city: item.city, eventDate, budgetMinor: item.lkr * 100, title: item.title,
        description: item.description, requirements: [],
      } });
      const judgments = catalog.map(({ key }) => ({ gigId: gigs.get(key)!, relevance: item.grades[key] ?? 0 }));
      cases.push({ key: item.key, briefId: brief.id, briefRevision: brief.revision, genres: [item.genre],
        weightedRequestKey: randomUUID(), judgments });
    }
    const report = await captureRecommendationEvaluation({
      origin: 'https://api.stagelink.test', webOrigin: config.WEB_ORIGIN, session: { accessToken, csrfToken },
      plan: { version: 1, mode: 'weighted', cases },
    }, (url, options) => fetch(new URL(new URL(String(url)).pathname, base), options));
    assert.ok(report.captured && 'mode' in report.evaluation, JSON.stringify(report));
    assert.ok(report.evaluation.complete, JSON.stringify(report));
    assert.deepEqual(report.evaluation.counts, { total: briefs.length, scored: briefs.length, excluded: 0 });
    assert.ok(report.evaluation.mean.weighted);
    context.diagnostic(JSON.stringify(report.evaluation));
  } finally {
    try {
      const listingIds = [...gigs.values()];
      await deps.db.recommendationRun.deleteMany({ where: { brief: { ownerId: { in: customers } } } });
      await deps.db.eventBrief.deleteMany({ where: { ownerId: { in: customers } } });
      await deps.db.artistGig.updateMany({ where: { id: { in: listingIds } }, data: { publishedVersion: null, status: 'draft' } });
      await deps.db.artistGigVersion.deleteMany({ where: { gigId: { in: listingIds } } });
      await deps.db.artistGig.deleteMany({ where: { id: { in: listingIds } } });
      await deps.db.authUser.deleteMany({ where: { id: { in: [...artists, ...customers] } } });
    } finally {
      await app.close();
    }
  }
});
