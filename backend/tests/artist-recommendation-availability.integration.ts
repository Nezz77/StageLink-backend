import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../api/src/app.js';
import { hashPassword } from '../api/src/auth/security.js';
import { readConfig } from '../shared/config.js';
import { databaseNow } from '../shared/database-clock.js';
import { resources } from '../shared/resources.js';
import { serverClock } from './fixtures/server-clock.js';

const config = readConfig({
  ...process.env, AUTH_RATE_PREFIX: 'artist-recommendation-availability-' + randomUUID(),
  WEB_ORIGIN: 'https://web.stagelink.test', AI_SEMANTIC_RECOMMENDATIONS: 'false',
});
if (config.NODE_ENV !== 'test' || !new URL(config.DATABASE_URL).pathname.endsWith('_test')) {
  throw new Error('Artist recommendation availability requires an isolated *_test database.');
}

test('weighted artist matches respect the Sri Lanka start time and active artist reservations', async () => {
  const deps = resources(config);
  const { app } = await createApp(config, deps);
  const users: string[] = [];
  const gigs: string[] = [];
  const bookings: string[] = [];
  const password = 'Artist availability fixture password 24!';

  try {
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl() + '/api/v1/';
    const now = await databaseNow(deps.db);
    const passwordHash = await hashPassword(password);
    async function user(role: 'artist' | 'customer') {
      const account = await deps.db.authUser.create({ data: {
        email: randomUUID() + '@stagelink.test', displayName: 'Artist availability fixture', roles: [role],
        passwordHash, emailVerifiedAt: now,
      } });
      users.push(account.id);
      return account;
    }
    const customer = await user('customer');
    const artist = await user('artist');
    const apiHeaders = { Origin: config.WEB_ORIGIN, 'Content-Type': 'application/json' };
    async function signIn() {
      const login = await fetch(base + 'auth/login', {
        method: 'POST', headers: apiHeaders, body: JSON.stringify({ email: customer.email, password }),
      });
      assert.equal(login.status, 200);
      const { accessToken, csrfToken } = await login.json() as { accessToken: string; csrfToken: string };
      return { ...apiHeaders, Authorization: 'Bearer ' + accessToken, 'X-CSRF-Token': csrfToken };
    }
    const headers = await signIn();

    const priceMinor = 1_000;
    await deps.db.providerProfile.create({ data: {
      userId: artist.id, kind: 'artist', displayName: 'Colombo event performer', city: 'Colombo', bio: '',
      serviceRadiusKm: 30, address: '', category: 'Music', genres: ['Jazz'], experienceYears: 1,
      baseRateMinor: priceMinor, equipmentCategories: [], operatingHours: [], rentalTerms: '',
      approvedRevision: 1, approvedSnapshot: { city: 'Colombo', details: { genres: ['Jazz'] } }, reviewStatus: 'approved',
    } });
    async function gig(title: string, published: boolean) {
      const row = await deps.db.artistGig.create({ data: { ownerId: artist.id } });
      gigs.push(row.id);
      await deps.db.artistGigVersion.create({ data: { gigId: row.id, version: 1, title, description: 'Fixture gig.', priceMinor } });
      if (published) await deps.db.artistGig.update({
        where: { id: row.id }, data: { status: 'published', publishedVersion: 1 },
      });
      return row.id;
    }
    const publicGig = await gig('Jazz performance', true);
    const reservedGig = await gig('Other show with the same performer', false);

    const eventDate = new Date(now.getTime() + 28 * 86_400_000).toISOString().slice(0, 10);
    const at = (localTime: string) => new Date(eventDate + 'T' + localTime + ':00+05:30');
    await deps.db.availabilityCalendar.create({ data: {
      ownerId: artist.id, timezone: 'UTC',
      hours: Array.from({ length: 7 }, (_, day) => ({ day, opens: '05:30', closes: '09:30' })),
    } });
    async function expectMatch(eventTime: string | null, available: boolean, scenario: string, authHeaders = headers) {
      const brief = await fetch(base + 'event-posts', { method: 'POST', headers: authHeaders, body: JSON.stringify({
        title: 'Concert', description: 'A private concert brief.', eventDate, eventTime,
        city: 'Colombo', budgetMinor: 1_100, currency: 'LKR', requirements: [],
      }) });
      assert.equal(brief.status, 200);
      const { id, revision } = await brief.json() as { id: string; revision: number };
      const run = await fetch(base + 'event-posts/' + id + '/recommendations', {
        method: 'POST', headers: authHeaders, body: JSON.stringify({
          expectedRevision: revision, requestKey: randomUUID(), useSemantic: false, genres: ['Jazz'],
        }),
      });
      const data = await run.json() as { method: string; items: { gigId: string }[] };
      assert.equal(run.status, 200, JSON.stringify(data));
      assert.equal(data.method, 'weighted_catalog_v1');
      assert.deepEqual(data.items.map(item => item.gigId), available ? [publicGig] : [], scenario);
    }

    await expectMatch('10:59', false, 'A Sri Lanka start before the provider opens is excluded.');
    await expectMatch('11:00', true, 'An opening-time start is eligible after timezone conversion.');
    await expectMatch('15:00', false, 'The end of provider hours is exclusive.');
    await deps.db.availabilityBlock.create({ data: {
      ownerId: artist.id, startsAt: at('11:15'), endsAt: at('11:45'), reason: 'Fixture blackout.',
    } });
    await expectMatch('11:15', false, 'The start of a blackout is blocked.');
    await expectMatch('11:45', true, 'The end of a blackout is bookable.');

    type State = 'pending' | 'accepted' | 'agreed' | 'expired' | 'cancelled' | 'rejected';
    async function reserve(state: State, start: string, end: string) {
      const clock = await databaseNow(deps.db);
      const decision = state === 'pending' ? null : state === 'rejected' ? 'rejected' : 'accepted';
      const holdExpiresAt = new Date(clock.getTime() + (state === 'expired' || state === 'agreed' ? -60_000 : 60_000));
      const booking = await deps.db.booking.create({ data: {
        customerId: customer.id, providerId: artist.id, requestKey: randomUUID(), requestDigest: 'a'.repeat(64),
        targetKind: 'gig', targetId: reservedGig, targetVersion: 1, snapshot: {},
        startsAt: at(start), endsAt: at(end), holdExpiresAt, agreedAt: state === 'agreed' ? clock : null,
        providerDecision: decision, decidedAt: decision ? clock : null, decisionReason: decision ? 'Fixture decision.' : null,
        cancelledAt: state === 'cancelled' ? clock : null, cancellationReason: state === 'cancelled' ? 'Fixture cancellation.' : null,
        lines: { create: { resource: 'artist', resourceId: artist.id, quantity: 1 } },
      } });
      bookings.push(booking.id);
      return booking.id;
    }

    const pending = await reserve('pending', '12:00', '13:00');
    await serverClock(120_000, () => expectMatch('12:00', false, 'A database-current pending hold blocks the start despite a fast API clock.'));
    await expectMatch(null, true, 'A partial-day hold leaves other open intervals.');
    await deps.db.booking.delete({ where: { id: pending } });

    const accepted = await reserve('accepted', '11:00', '15:00');
    await expectMatch('12:00', false, 'An accepted hold blocks the selected start.');
    await expectMatch(null, false, 'A date-only brief excludes an artist held for all open hours.');
    await deps.db.booking.delete({ where: { id: accepted } });

    const agreement = await reserve('agreed', '12:00', '13:00');
    await expectMatch('12:00', false, 'An agreed booking survives expiry of the hold on another gig by the same artist.');
    await expectMatch('13:00', true, 'An agreed booking end is exclusive.');
    await expectMatch(null, true, 'A partial-day agreed booking leaves other open intervals.');
    await deps.db.booking.delete({ where: { id: agreement } });

    await reserve('expired', '11:00', '15:00');
    await serverClock(-120_000, async () => {
      const slowClockSession = await signIn();
      await expectMatch('12:00', true, 'A database-expired accepted hold does not block the start despite a slow API clock.', slowClockSession);
    });
    await reserve('cancelled', '11:00', '15:00');
    await reserve('rejected', '11:00', '15:00');
    await expectMatch('12:00', true, 'Expired, cancelled, and rejected bookings do not block the selected start.');
    await expectMatch(null, true, 'Expired, cancelled, and rejected bookings do not block date-only matching.');
  } finally {
    try {
      const owned = { in: users };
      await deps.db.recommendationRun.deleteMany({ where: { brief: { ownerId: owned } } });
      await deps.db.eventBrief.deleteMany({ where: { ownerId: owned } });
      await deps.db.booking.deleteMany({ where: { id: { in: bookings } } });
      await deps.db.artistGig.updateMany({ where: { id: { in: gigs } }, data: { publishedVersion: null, status: 'draft' } });
      await deps.db.artistGigVersion.deleteMany({ where: { gigId: { in: gigs } } });
      await deps.db.artistGig.deleteMany({ where: { id: { in: gigs } } });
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
