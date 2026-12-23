import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { createApp } from '../api/src/app.js';
import { hashPassword } from '../api/src/auth/security.js';
import { readConfig } from '../shared/config.js';
import { databaseNow } from '../shared/database-clock.js';
import { resources } from '../shared/resources.js';
import { MediaStore, derivativeKey, originalKey } from '../shared/media-store.js';
import { documentKey, processBookingDocuments } from '../shared/booking-documents.js';
import { processMediaBatch } from '../shared/media-processing.js';
import { NOTIFICATION_TOPIC } from '../shared/notifications.js';
import { consume } from '../shared/outbox.js';
import { bookingInvoiceSmokeConfig, runBookingInvoiceSmoke } from '../scripts/booking-invoice-smoke.js';
import { serverClock } from './fixtures/server-clock.js';

const merchantId = '1210000';
const merchantSecret = 'sandbox-fixture-secret';
const stripeSigningSecret = 'whsec_stage_fixture';
const issuer = { legalName: 'StageLink Test Issuer', registeredAddress: 'Example Road, Colombo',
  registrationNumber: 'REG-FIXTURE', taxRegistration: 'TAX-FIXTURE' };
const config = readConfig({
  ...process.env, AUTH_RATE_PREFIX: 'rentals-test-' + randomUUID(),
  BOOKING_DOCUMENT_ISSUER: JSON.stringify(issuer),
  PAYHERE_SANDBOX_CHECKOUT_ENABLED: 'true',
  PAYHERE_SANDBOX_MERCHANT_ID: merchantId, PAYHERE_SANDBOX_MERCHANT_SECRET: merchantSecret,
  STRIPE_TEST_SECRET_KEY: 'sk_test_stage_fixture', STRIPE_TEST_WEBHOOK_SECRET: stripeSigningSecret,
  PAYHERE_SANDBOX_NOTIFY_URL: 'https://stage.test/api/v1/payments/webhooks/payhere',
});
if (config.NODE_ENV !== 'test' || !new URL(config.DATABASE_URL).pathname.endsWith('_test') || !config.S3_BUCKET.endsWith('-test')) {
  throw new Error('Equipment listing integration requires an isolated *_test database.');
}

test('renter owns revisions and public browse only shows approved published equipment', async t => {
  const deps = resources(config);
  const { app } = await createApp(config, deps);
  const ids: string[] = [];
  const attachmentAssets: string[] = [];
  const renderedDocuments: string[] = [];
  const store = new MediaStore(config);
  const announcements: string[] = [];
  const password = 'A private fixture password 12!';
  type Login = { accessToken: string; csrfToken: string; user: { id: string } };

  try {
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();
    async function call(path: string, body?: unknown, login?: Login, method = body === undefined ? 'GET' : 'POST', origin = base) {
      const response = await fetch(origin + '/api/v1/' + path, {
        method, headers: {
          'Content-Type': 'application/json', Origin: config.WEB_ORIGIN,
          ...(login ? { Authorization: 'Bearer ' + login.accessToken, 'X-CSRF-Token': login.csrfToken } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, data: await response.json() };
    }

    async function fixture(role: 'renter' | 'admin' | 'customer'): Promise<Login> {
      const user = await deps.db.authUser.create({ data: {
        email: randomUUID() + '@stagelink.test', displayName: 'Equipment fixture', roles: [role],
        passwordHash: await hashPassword(password), emailVerifiedAt: new Date(),
      } });
      ids.push(user.id);
      const result = await call('auth/login', { email: user.email, password });
      assert.equal(result.status, 200);
      return result.data;
    }

    const renter = await fixture('renter');
    const other = await fixture('renter');
    const admin = await fixture('admin');
    const fields = {
      title: 'Powered speaker', description: 'Speaker for indoor events', category: 'Sound',
      dailyRateMinor: 200000, stockQuantity: 4, specs: { specWattage: '1100', specWeight: '22.50' },
    };
    assert.equal((await call('me/rentals', fields, admin)).status, 403);
    assert.equal((await call('me/rentals', { ...fields, stockQuantity: -1 }, renter)).status, 400);
    assert.equal((await call('me/rentals', { ...fields, specs: { specSpl: '251' } }, renter)).status, 400);
    const created = await call('me/rentals', fields, renter);
    assert.equal(created.status, 200);
    const noDeposit = { mode: 'none', currency: 'LKR' };
    assert.deepEqual(created.data.depositPolicy, noDeposit);
    const id = created.data.id;
    const verificationAssets = await Promise.all(['identity.webp', 'business.webp'].map(filename => deps.db.asset.create({
      data: {
        ownerId: renter.user.id, purpose: 'verification', status: 'ready', filename,
        mime: 'image/webp', bytes: 32, sha256: '0'.repeat(64), expiresAt: new Date(Date.now() + 3600_000),
        variants: { display: { mime: 'image/webp', bytes: 32 } },
      },
    })));
    const verificationInput = {
      kind: 'renter', requestKey: randomUUID(), subject: 'Storefront verification', body: 'Please review the two evidence images.',
      assetIds: verificationAssets.map(asset => asset.id),
    };
    assert.equal((await call('verification-cases', verificationInput, other)).data.code, 'VERIFICATION_EVIDENCE_UNAVAILABLE');
    const verification = await call('verification-cases', verificationInput, renter);
    assert.equal(verification.status, 200);
    assert.equal((await call('verification-cases', verificationInput, renter)).data.id, verification.data.id);
    assert.equal((await call('me/verification', undefined, other)).data.items.length, 0);
    const verificationPhoto = 'assets/' + verificationAssets[0]!.id + '/access';
    assert.equal((await call(verificationPhoto, { variant: 'display' }, other)).status, 404);
    assert.equal((await call(verificationPhoto, { variant: 'display' }, admin)).status, 200);
    const reviewPath = 'admin/verification-cases/' + verification.data.id + '/decisions';
    const rejection = { status: 'rejected', reason: 'Please provide a clearer photo.', documentsReviewed: true };
    assert.equal((await call(reviewPath, rejection, admin)).data.status, 'rejected');
    assert.equal((await call(verificationPhoto, { variant: 'display' }, admin)).status, 404);
    const resubmitted = await call('verification-cases', { ...verificationInput, requestKey: randomUUID() }, renter);
    assert.equal(resubmitted.data.version, 2);

    const savedPath = 'me/saved-items/rental/' + id;
    assert.equal((await call(savedPath, {}, other, 'PUT')).status, 404);
    const path = 'me/rentals/' + id;
    async function publicItem() {
      const page = await call('rentals');
      assert.equal(page.status, 200);
      return page.data.items.find((item: { id: string }) => item.id === id);
    }
    assert.equal(await publicItem(), undefined);
    const beforePublish = await call('public/feed');
    assert.equal(beforePublish.status, 200);
    assert.ok(!beforePublish.data.rentals.some((item: { id: string }) => item.id === id));
    const now = Date.now();
    const notice = { title: 'Catalog fixture', body: 'A public catalog announcement' };
    for (const schedule of [
      { publishedAt: new Date(now - 10000), startsAt: new Date(now - 10000), endsAt: null },
      { publishedAt: null, startsAt: new Date(now - 10000), endsAt: null },
      { publishedAt: new Date(now - 10000), startsAt: new Date(now + 86400000), endsAt: null },
      { publishedAt: new Date(now - 10000), startsAt: new Date(now - 10000), endsAt: new Date(now - 1000) },
    ]) {
      const announcement = await deps.db.publicAnnouncement.create({ data: { ...notice, ...schedule } });
      announcements.push(announcement.id);
    }
    const notices = await call('public/announcements');
    assert.equal(notices.status, 200);
    assert.deepEqual(notices.data.items.filter((item: { id: string }) => announcements.includes(item.id))
      .map((item: { id: string }) => item.id), [announcements[0]]);
    assert.equal((await call(path, { ...fields, revision: 1 }, other, 'PATCH')).status, 404);
    assert.equal((await call(path + '/status', { revision: 1, action: 'publish' }, renter)).status, 409);

    const storefront = {
      revision: 0, displayName: 'Audio rentals', bio: 'Sound equipment for indoor events.', city: 'Colombo',
      serviceRadiusKm: 40, address: 'Private pickup address', latitude: null, longitude: null,
      details: {
        equipmentCategories: ['Sound'],
        operatingHours: Array.from({ length: 7 }, (_, day) => ({ day, opens: '09:00', closes: '17:00' })),
        rentalTerms: 'Equipment must be returned by the agreed time.', deliveryOffered: true,
      },
    };
    assert.equal((await call('me/providers/renter', storefront, renter, 'PUT')).status, 200);
    assert.equal((await call('me/providers/renter/submit', { revision: 1 }, renter)).status, 200);
    const decision = { revision: 2, approved: true, reason: 'Approved storefront for the catalog fixture' };
    assert.equal((await call(`admin/providers/${renter.user.id}/renter/decision`, decision, admin)).status, 200);
    assert.equal((await call(path + '/status', { revision: 1, action: 'publish' }, renter)).status, 200);

    const edit = { ...fields, revision: 2, dailyRateMinor: 250000, stockQuantity: 2, specs: { specWattage: '1200' } };
    const writes = await Promise.all([call(path, edit, renter, 'PATCH'), call(path, edit, renter, 'PATCH')]);
    assert.deepEqual(writes.map(result => result.status).sort(), [200, 409]);
    const original = await publicItem();
    assert.equal(original.dailyRateMinor, fields.dailyRateMinor);
    assert.deepEqual(original.specs, fields.specs);
    assert.equal('stockQuantity' in original, false);
    assert.deepEqual(original.storefront, { displayName: storefront.displayName, city: storefront.city });
    assert.deepEqual(original.ratingSummary, { average: null, count: 0 });
    assert.equal((await call(path + '/status', { revision: 3, action: 'publish' }, renter)).status, 200);
    assert.deepEqual((await publicItem()).specs, edit.specs);
    assert.equal((await publicItem()).kind, 'equipment');
    assert.equal((await publicItem()).weeklyRateMinor, null);
    const saved = await Promise.all([call(savedPath, {}, other, 'PUT'), call(savedPath, {}, other, 'PUT')]);
    assert.deepEqual(saved.map(result => result.status), [200, 200]);
    assert.equal(saved[0]?.data.id, saved[1]?.data.id);
    assert.deepEqual((await call('me/saved-items', undefined, renter)).data.items, []);
    assert.equal((await call('me/saved-items?kind=rental', undefined, other)).data.items[0].targetId, id);
    const feed = await call('public/feed');
    assert.equal(feed.status, 200);
    assert.equal(feed.data.totals.rentals, beforePublish.data.totals.rentals + 1);
    const summary = feed.data.rentals.find((item: { id: string }) => item.id === id);
    assert.equal(summary.title, fields.title);
    assert.equal(summary.dailyRateMinor, edit.dailyRateMinor);
    assert.equal('stockQuantity' in summary, false);
    assert.equal('specs' in summary, false);
    assert.ok(feed.data.announcements.some((item: { id: string }) => item.id === announcements[0]));

    const asset = await deps.db.asset.create({ data: {
      ownerId: renter.user.id, purpose: 'equipment', filename: 'speaker.png', mime: 'image/png',
      bytes: 128, sha256: 'a'.repeat(64), status: 'ready', expiresAt: new Date(Date.now() + 3600000),
    } });
    const portfolio = await deps.db.portfolioItem.create({ data: {
      ownerId: renter.user.id, kind: 'renter', assetId: asset.id, caption: 'Speaker photo', transcript: '', status: 'pending',
    } });
    const gallery = path + '/media';
    const publicGallery = 'rentals/' + id + '/media';
    const picture = { portfolioItemId: portfolio.id, position: 0, caption: 'Speaker front' };
    assert.equal((await call(gallery, picture, renter)).status, 404);
    await deps.db.portfolioItem.update({ where: { id: portfolio.id }, data: { status: 'approved' } });
    assert.equal((await call(gallery, picture, other)).status, 404);
    const attached = await call(gallery, picture, renter);
    assert.equal(attached.status, 200);
    const link = attached.data.items[0];
    assert.equal((await call(gallery, picture, renter)).status, 409);
    const publishedGallery = await call(publicGallery);
    assert.deepEqual(publishedGallery.data.items, [{ ...picture, mime: 'image/png' }]);
    const linkPath = gallery + '/' + link.id;
    const editedLink = await call(linkPath, { revision: 1, position: 2, caption: 'Front grille' }, renter, 'PATCH');
    assert.equal(editedLink.status, 200);
    assert.equal((await call(linkPath, { revision: 1 }, renter, 'DELETE')).status, 409);
    await deps.db.portfolioItem.update({ where: { id: portfolio.id }, data: { status: 'draft' } });
    assert.deepEqual((await call(publicGallery)).data.items, []);
    assert.equal((await call(gallery, undefined, renter)).data.items[0].publiclyEligible, false);
    assert.equal((await call(linkPath, { revision: 2 }, renter, 'DELETE')).status, 200);
    assert.ok(await deps.db.asset.findUnique({ where: { id: asset.id } }));

    const customer = await fixture('customer');
    const firstRequest = { requestKey: randomUUID(), targetKind: 'rental', targetId: id, message: 'Is a pair available?' };
    const opened = await Promise.all([call('inquiries', firstRequest, customer), call('inquiries', firstRequest, customer)]);
    assert.deepEqual(opened.map(result => result.status), [200, 200]);
    assert.equal(opened[0]?.data.id, opened[1]?.data.id);
    const messages = 'inquiries/' + opened[0]?.data.id + '/messages';
    assert.equal((await call(messages, undefined, other)).status, 404);
    assert.equal((await call('me/conversations', undefined, renter)).data.items[0].targetId, id);
    const reply = { requestKey: randomUUID(), message: 'Yes, two units are listed.' };
    assert.equal((await call(messages, reply, renter)).status, 200);
    assert.equal((await call(messages, { ...reply, message: 'Changed reply' }, renter)).status, 409);
    assert.deepEqual((await call(messages, undefined, customer)).data.items.map((message: { body: string }) => message.body),
      [reply.message, firstRequest.message]);

    const units = 'me/inventory-units';
    const unit = await call(units, { listingId: id, serial: ' sn-01 ' }, renter);
    assert.equal(unit.status, 200);
    assert.equal(unit.data.serial, 'SN-01');
    assert.equal((await call(units, { listingId: id, serial: 'sn-01' }, renter)).status, 409);
    assert.equal((await call(units, { listingId: id, serial: 'sn-02' }, other)).status, 404);
    const unitPath = units + '/' + unit.data.id;
    const dispatch = { revision: 1, status: 'out', reason: 'Released to customer', custodyReference: 'pickup-123',
      dueAt: new Date(Date.now() + 3600000).toISOString() };
    const dispatches = await Promise.all([call(unitPath, dispatch, renter, 'PATCH'), call(unitPath, dispatch, renter, 'PATCH')]);
    assert.deepEqual(dispatches.map(result => result.status).sort(), [200, 409]);
    assert.equal((await call(unitPath, { revision: 2, status: 'available', reason: 'Skip inspection' }, renter, 'PATCH')).status, 409);
    await deps.db.inventoryUnit.update({ where: { id: unit.data.id }, data: { dueAt: new Date(Date.now() - 1000) } });
    const listedUnits = await call(units + '?listingId=' + id, undefined, renter);
    assert.equal(listedUnits.data.items[0].overdue, true);
    assert.equal((await call(unitPath, { revision: 2, status: 'inspection', reason: 'Returned for inspection' }, renter, 'PATCH')).status, 200);
    assert.equal((await call(unitPath, { revision: 3, status: 'quarantined', reason: 'Damaged on return' }, renter, 'PATCH')).status, 200);
    assert.equal((await call(unitPath, { revision: 4, status: 'maintenance', reason: 'Repair underway' }, renter, 'PATCH')).status, 200);
    assert.equal((await call(unitPath, { revision: 5, status: 'available', reason: 'Repair complete' }, renter, 'PATCH')).status, 200);
    const history = await call('me/inventory-movements?unitId=' + unit.data.id, undefined, renter);
    assert.deepEqual(history.data.items.map((item: { toStatus: string }) => item.toStatus),
      ['available', 'maintenance', 'quarantined', 'inspection', 'out', 'available']);
    assert.equal(history.data.items[3].custodyReference, 'pickup-123');
    assert.deepEqual((await call('me/inventory-movements?unitId=' + unit.data.id, undefined, other)).data.items, []);

    const venue = { ...fields, title: 'Event hall', kind: 'venue', venueCapacity: 120, specs: {},
      hourlyRateMinor: 80000, dailyRateMinor: 450000, weeklyRateMinor: 2300000 };
    assert.equal((await call('me/rentals', { ...venue, venueCapacity: 0 }, renter)).status, 400);
    const venueDraft = await call('me/rentals', venue, renter);
    assert.equal(venueDraft.status, 200);
    assert.equal(venueDraft.data.stockQuantity, 1);
    assert.equal((await call(`me/rentals/${venueDraft.data.id}/status`, { revision: 1, action: 'publish' }, renter)).status, 200);
    const listedVenue = (await call('rentals')).data.items.find((item: { id: string }) => item.id === venueDraft.data.id);
    assert.equal(listedVenue.venueCapacity, 120);
    assert.equal(listedVenue.hourlyRateMinor, 80000);
    assert.equal(listedVenue.weeklyRateMinor, 2300000);
    const venues = await call('rentals?kind=venue&q=event&maxPriceMinor=450000');
    assert.equal(venues.status, 200);
    assert.ok(venues.data.items.some((item: { id: string }) => item.id === venueDraft.data.id));
    assert.ok(!venues.data.items.some((item: { id: string }) => item.id === id));
    assert.equal((await call('rentals?kind=invalid')).status, 400);

    const venuePath = `me/rentals/${venueDraft.data.id}`;
    const depositPath = venuePath + '/deposit-policy';
    const terms = 'Refundable after the agreed venue inspection.';
    const fixed = { mode: 'fixed', currency: 'LKR', amountMinor: 300000, terms };
    const percentage = { mode: 'percentage', currency: 'LKR', basis: 'rental_subtotal', basisPoints: 1250, terms };
    async function publicVenuePolicy() {
      const page = await call('rentals');
      return page.data.items.find((item: { id: string }) => item.id === venueDraft.data.id).depositPolicy;
    }
    assert.equal((await call(depositPath, { revision: 2, depositPolicy: fixed }, other, 'PUT')).status, 404);
    assert.equal((await call(depositPath, { revision: 2, depositPolicy: { ...fixed, currency: 'USD' } }, renter, 'PUT')).status, 400);
    const writesToPolicy = await Promise.all([
      call(depositPath, { revision: 2, depositPolicy: fixed }, renter, 'PUT'),
      call(depositPath, { revision: 2, depositPolicy: fixed }, renter, 'PUT'),
    ]);
    assert.deepEqual(writesToPolicy.map(result => result.status).sort(), [200, 409]);
    assert.deepEqual(await publicVenuePolicy(), noDeposit);

    const { kind: _venueKind, ...venueFields } = venue;
    const listingEdit = await call(venuePath, { ...venueFields, title: 'Updated event hall', revision: 3 }, renter, 'PATCH');
    assert.equal(listingEdit.status, 200);
    assert.deepEqual(listingEdit.data.depositPolicy, fixed);
    assert.equal((await call(venuePath + '/status', { revision: 4, action: 'publish' }, renter)).status, 200);
    assert.deepEqual(await publicVenuePolicy(), fixed);

    assert.equal((await call(depositPath, { revision: 5, depositPolicy: percentage }, renter, 'PUT')).status, 200);
    const draftVenue = (await call('me/rentals', undefined, renter)).data.find((item: { id: string }) => item.id === venueDraft.data.id);
    assert.deepEqual(draftVenue.depositPolicy, percentage);
    assert.deepEqual(await publicVenuePolicy(), fixed);
    assert.equal((await call(venuePath + '/status', { revision: 6, action: 'publish' }, renter)).status, 200);
    assert.deepEqual(await publicVenuePolicy(), percentage);

    assert.equal((await call(depositPath, { revision: 7, depositPolicy: noDeposit }, renter, 'PUT')).status, 200);
    assert.equal((await call(venuePath + '/status', { revision: 8, action: 'publish' }, renter)).status, 200);
    assert.deepEqual(await publicVenuePolicy(), noDeposit);
    const retainedVersion = await deps.db.rentalListingVersion.findUniqueOrThrow({
      where: { listingId_version: { listingId: venueDraft.data.id, version: 4 } },
    });
    assert.deepEqual(retainedVersion.depositPolicy, fixed);

    const bundle = { ...fields, title: 'Speaker pair', kind: 'bundle', specs: {}, bundleItems: [{ listingId: id, quantity: 2 }] };
    assert.equal((await call('me/rentals', bundle, other)).status, 409);
    assert.equal((await call('me/rentals', { ...bundle, bundleItems: [{ listingId: id, quantity: 3 }] }, renter)).status, 409);
    assert.equal((await call('me/rentals', { ...bundle, bundleItems: [{ listingId: venueDraft.data.id, quantity: 1 }] }, renter)).status, 409);
    const bundleDraft = await call('me/rentals', bundle, renter);
    assert.equal(bundleDraft.status, 200);
    assert.deepEqual(bundleDraft.data.bundleItems, [{ listingId: id, quantity: 2, title: fields.title, version: 3 }]);
    assert.equal((await call(`me/rentals/${bundleDraft.data.id}/status`, { revision: 1, action: 'publish' }, renter)).status, 200);
    const secondCustomer = await fixture('customer');
    const bookingFields = {
      targetKind: 'rental', targetId: id, targetVersion: 3, quantity: 1, rateUnit: 'day',
      startsAt: '2090-03-01T09:00:00Z', endsAt: '2090-03-03T09:00:00Z',
    };
    function equipmentAvailability(quantity = 1, origin = base, window = bookingFields) {
      const query = new URLSearchParams({
        targetKind: bookingFields.targetKind, targetVersion: String(bookingFields.targetVersion), quantity: String(quantity),
        rateUnit: bookingFields.rateUnit, startsAt: window.startsAt, endsAt: window.endsAt,
      });
      return call(`listings/${id}/availability?` + query, undefined, undefined, 'GET', origin);
    }
    assert.deepEqual(await equipmentAvailability(2), {
      status: 200, data: { available: false, stock: { totalUnits: 1, reservedUnits: 0, availableUnits: 1 } },
    });
    assert.equal((await call(units, { listingId: id, serial: 'SN-02' }, renter)).status, 200);
    assert.deepEqual(await equipmentAvailability(2), {
      status: 200, data: { available: true, stock: { totalUnits: 2, reservedUnits: 0, availableUnits: 2 } },
    });
    const bookingRequest = { ...bookingFields, requestKey: randomUUID(), inquiryId: opened[0]?.data.id };
    const fastClock = 5 * 60000;
    const beforeHold = await databaseNow(deps.db);
    const booked = await serverClock(fastClock, () => call('bookings', bookingRequest, customer));
    assert.equal(booked.status, 200);
    const initialDeadline = Date.parse(booked.data.holdExpiresAt);
    assert.ok(initialDeadline >= beforeHold.getTime() + 15 * 60000);
    assert.ok(initialDeadline <= (await databaseNow(deps.db)).getTime() + 15 * 60000);
    assert.equal(booked.data.snapshot.subtotalMinor, 500000);
    assert.equal(booked.data.snapshot.depositMinor, 0);
    assert.deepEqual((await equipmentAvailability()).data, {
      available: true, stock: { totalUnits: 2, reservedUnits: 1, availableUnits: 1 },
    });
    assert.equal((await call('bookings', bookingRequest, customer)).data.id, booked.data.id);
    assert.equal((await call('bookings', { ...bookingRequest, quantity: 2 }, customer)).status, 409);
    assert.equal((await call('bookings/' + booked.data.id, undefined, other)).status, 404);
    assert.equal((await call('bookings/' + booked.data.id, undefined, renter)).status, 200);

    const bundleRequest = { ...bookingFields, targetId: bundleDraft.data.id, targetVersion: 1, requestKey: randomUUID() };
    assert.equal((await call('bookings', bundleRequest, secondCustomer)).status, 409);
    const availabilityQuery = new URLSearchParams({
      targetKind: 'rental', targetVersion: '1', quantity: '1', rateUnit: 'day',
      startsAt: bookingFields.startsAt, endsAt: bookingFields.endsAt,
    });
    const availabilityPath = 'listings/' + bundleDraft.data.id + '/availability?' + availabilityQuery;
    assert.deepEqual((await call(availabilityPath)).data, { available: false });
    const shortDeadline = new Date((await databaseNow(deps.db)).getTime() + 60000);
    await deps.db.booking.update({ where: { id: booked.data.id }, data: { holdExpiresAt: shortDeadline } });
    await serverClock(fastClock, async () => {
      const current = await call('bookings/' + booked.data.id, undefined, customer);
      assert.equal(current.data.state, 'held');
      assert.deepEqual((await call(availabilityPath)).data, { available: false });
      assert.equal((await call('bookings', bundleRequest, secondCustomer)).data.code, 'RESERVATION_UNAVAILABLE');
    });
    const expiredDeadline = new Date((await databaseNow(deps.db)).getTime() - 1000);
    await deps.db.booking.update({ where: { id: booked.data.id }, data: { holdExpiresAt: expiredDeadline } });
    await serverClock(-fastClock, async () => {
      assert.deepEqual((await call(availabilityPath)).data, { available: true });
    });
    const beforeRenewal = await databaseNow(deps.db);
    const renewed = await serverClock(fastClock, () => call('bookings/' + booked.data.id + '/reservation-renewals', {
      expectedHoldExpiresAt: expiredDeadline.toISOString(),
    }, customer));
    assert.equal(renewed.status, 200);
    const renewedDeadline = Date.parse(renewed.data.holdExpiresAt);
    assert.ok(renewedDeadline >= beforeRenewal.getTime() + 15 * 60000);
    assert.ok(renewedDeadline <= (await databaseNow(deps.db)).getTime() + 15 * 60000);
    await deps.db.booking.update({ where: { id: booked.data.id }, data: { holdExpiresAt: expiredDeadline } });
    assert.deepEqual((await call(availabilityPath)).data, { available: true });
    assert.deepEqual((await equipmentAvailability()).data, {
      available: true, stock: { totalUnits: 2, reservedUnits: 0, availableUnits: 2 },
    });
    const { app: replica } = await createApp(config);
    t.after(() => replica.close());
    await replica.listen(0, '127.0.0.1');
    const replicaOrigin = await replica.getUrl();
    const competing = await Promise.all([
      call('bookings', bundleRequest, secondCustomer),
      call('bookings', { ...bookingFields, quantity: 2, requestKey: randomUUID() }, customer, 'POST', replicaOrigin),
    ]);
    assert.deepEqual(competing.map(result => result.status).sort(), [200, 409]);
    assert.equal(competing.find(result => result.status === 409)?.data.code, 'RESERVATION_UNAVAILABLE');
    const soldOut = { available: false, stock: { totalUnits: 2, reservedUnits: 2, availableUnits: 0 } };
    assert.deepEqual((await equipmentAvailability()).data, soldOut);
    assert.deepEqual((await equipmentAvailability(1, replicaOrigin)).data, soldOut);
    assert.equal((await call('bookings/' + booked.data.id + '/reservation-renewals', {
      expectedHoldExpiresAt: (await call('bookings/' + booked.data.id, undefined, customer)).data.holdExpiresAt,
    }, customer)).status, 409);
    const winner = competing.find(result => result.status === 200)!.data;
    const decisions = 'bookings/' + winner.id + '/provider-decisions';
    const accept = { revision: 1, decision: 'accepted' };
    assert.equal((await call(decisions, accept, other)).status, 404);
    await deps.db.booking.update({ where: { id: winner.id }, data: { holdExpiresAt: shortDeadline } });
    const decided = await serverClock(fastClock, () => Promise.all([call(decisions, accept, renter), call(decisions, accept, renter)]));
    assert.deepEqual(decided.map(result => result.status).sort(), [200, 409]);
    assert.equal(decided.find(result => result.status === 200)?.data.state, 'accepted');
    const calendar = await call('me/calendar?' + new URLSearchParams({ from: bookingFields.startsAt, to: bookingFields.endsAt }), undefined, renter);
    assert.equal(calendar.status, 200);
    assert.ok(calendar.data.items.some((item: { id: string }) => item.id === winner.id));
    assert.equal((await call('me/bookings?status=expired', undefined, customer)).data.items[0].id, booked.data.id);
    const winnerCustomer = winner.customerId === customer.user.id ? customer : secondCustomer;
    const quotations = 'bookings/' + winner.id + '/quotations';
    const quoteTerms = 'Two units for the agreed dates.';
    const offer = { revision: 2, terms: quoteTerms, lines: [{ description: 'Equipment hire', quantity: 2, unitPriceMinor: 200000 }] };
    assert.equal((await call(quotations, offer, winnerCustomer)).status, 403);
    await deps.db.booking.update({ where: { id: winner.id }, data: { holdExpiresAt: shortDeadline } });
    const proposed = await serverClock(fastClock, () => call(quotations, offer, renter));
    assert.equal(proposed.status, 200);
    assert.equal(proposed.data.quotation.totalMinor, 400000);
    assert.equal((await call(quotations, offer, renter)).status, 409);
    await serverClock(fastClock, async () => {
      const history = await call(quotations, undefined, winnerCustomer);
      assert.equal(history.status, 200);
      assert.equal(history.data.items[0].status, 'pending');
    });
    const firstDecision = 'quotations/' + proposed.data.quotation.id + '/decisions';
    assert.equal((await call(firstDecision, { revision: 3, decision: 'accepted' }, renter)).status, 403);
    const countered = await call(quotations, { ...offer, revision: 3, lines: [{ ...offer.lines[0], unitPriceMinor: 175000 }] }, winnerCustomer);
    assert.equal(countered.status, 200);
    assert.equal((await call(firstDecision, { revision: 4, decision: 'accepted' }, winnerCustomer)).status, 409);
    const counterDecision = 'quotations/' + countered.data.quotation.id + '/decisions';
    assert.equal((await call(counterDecision, { revision: 4, decision: 'accepted' }, other)).status, 404);
    const decline = { revision: countered.data.bookingRevision, decision: 'declined' };
    const declined = await call(counterDecision, decline, renter);
    assert.equal(declined.status, 200);
    assert.equal(declined.data.quotation.status, 'declined');
    assert.equal((await call(counterDecision, decline, renter)).status, 409);
    const replacement = await call(quotations, {
      ...offer, revision: declined.data.bookingRevision, lines: countered.data.quotation.lines,
    }, winnerCustomer);
    assert.equal(replacement.status, 200);
    const replacementPath = 'quotations/' + replacement.data.quotation.id + '/decisions';
    const acceptReplacement = { revision: replacement.data.bookingRevision, decision: 'accepted' };
    const acceptances = await serverClock(fastClock, () => Promise.all([
      call(replacementPath, acceptReplacement, renter),
      call(replacementPath, acceptReplacement, renter),
    ]));
    assert.deepEqual(acceptances.map(item => item.status).sort(), [200, 409]);
    const agreed = acceptances.find(item => item.status === 200)!.data;

    const expectedNotifications = [
      { kind: 'booking_request', recipient: renter.user.id, sourceId: booked.data.id, eventKey: booked.data.id },
      { kind: 'booking_request', recipient: renter.user.id, sourceId: winner.id, eventKey: winner.id },
      { kind: 'provider_decision', recipient: winnerCustomer.user.id, sourceId: winner.id, eventKey: winner.id },
      { kind: 'quotation', recipient: winnerCustomer.user.id, sourceId: winner.id, eventKey: proposed.data.quotation.id },
      { kind: 'quotation', recipient: renter.user.id, sourceId: winner.id, eventKey: countered.data.quotation.id },
      { kind: 'quotation', recipient: winnerCustomer.user.id, sourceId: winner.id, eventKey: countered.data.quotation.id + ':declined' },
      { kind: 'quotation', recipient: renter.user.id, sourceId: winner.id, eventKey: replacement.data.quotation.id },
      { kind: 'agreement', recipient: winnerCustomer.user.id, sourceId: winner.id, eventKey: agreed.agreement.id },
    ];
    const events = await deps.db.outboxEvent.findMany({
      where: {
        topic: NOTIFICATION_TOPIC,
        OR: [booked.data.id, winner.id].map(id => ({ payload: { path: ['sourceId'], equals: id } })),
      },
    });
    assert.equal(events.length, expectedNotifications.length, 'Retries and rejected commands do not enqueue extra notifications');
    for (const { recipient, ...expected } of expectedNotifications) {
      const event = events.find(({ payload }) => {
        const data = payload as { kind: string; eventKey: string };
        return data.kind === expected.kind && data.eventKey === expected.eventKey;
      });
      assert.ok(event, 'Missing booking notification for ' + expected.kind);
      assert.deepEqual(event.payload, { ...expected, recipients: [recipient] });
      assert.deepEqual(await consume(deps.db, event.id), [recipient]);
      assert.deepEqual(await consume(deps.db, event.id), []);
    }
    for (const actor of [winnerCustomer, renter, other]) {
      const expected = expectedNotifications.filter(notification => notification.recipient === actor.user.id)
        .map(({ kind, sourceId }) => kind + ':' + sourceId).sort();
      const inbox = await call('me/notifications?filter=unread', undefined, actor);
      assert.equal(inbox.status, 200);
      assert.equal(inbox.data.unread, expected.length);
      assert.deepEqual(inbox.data.items.map(({ kind, sourceId }: { kind: string; sourceId: string }) =>
        kind + ':' + sourceId).sort(), expected);
      assert.doesNotMatch(JSON.stringify(inbox.data), /Two units for the agreed dates|Equipment hire/);
    }

    const agreement = await call('bookings/' + winner.id + '/agreement', undefined, winnerCustomer);
    assert.equal(agreement.data.id, agreed.agreement.id);
    const artifactPath = 'agreements/' + agreement.data.id + '/artifact';
    assert.equal((await call(artifactPath, undefined, other)).status, 404);
    const artifact = await call(artifactPath, undefined, winnerCustomer);
    assert.equal(createHash('sha256').update(artifact.data.artifact).digest('hex'), agreement.data.digest);
    assert.equal(JSON.parse(artifact.data.artifact).serviceAdvanceMinor, 175000);
    const reviewsPath = 'listings/' + id + '/reviews?targetKind=rental';
    const reviews = await call(reviewsPath);
    assert.equal(reviews.status, 200);
    assert.equal(reviews.data.count, 0);
    assert.equal(reviews.data.average, null);
    const browseRating = await call('rentals?minRating=4');
    assert.equal(browseRating.status, 200);
    assert.equal(browseRating.data.items.some((item: { id: string }) => item.id === id), false);

    const documentsPath = 'bookings/' + winner.id + '/documents';
    assert.equal((await call(documentsPath, undefined, other)).status, 404);
    const documents = await call(documentsPath, undefined, winnerCustomer);
    assert.equal(documents.data.items.length, 1);
    const invoice = documents.data.items[0];
    assert.equal(invoice.snapshot.kind, 'invoice');
    assert.equal(invoice.environment, 'sandbox');
    assert.deepEqual(invoice.snapshot.issuer, issuer);
    assert.equal(invoice.snapshot.agreementDigest, agreement.data.digest);
    const customerHistory = 'me/payment-history';
    const invoiceHistory = await call(customerHistory, undefined, winnerCustomer);
    assert.equal(invoiceHistory.status, 200);
    const invoiceEntry = invoiceHistory.data.items.find((entry: { bookingId: string }) => entry.bookingId === winner.id);
    assert.equal(invoiceEntry.documentCount, 1);
    assert.deepEqual(invoiceEntry.orders, []);
    assert.ok(invoiceEntry.title);
    const unrelatedCustomer = winner.customerId === customer.user.id ? secondCustomer : customer;
    assert.equal((await call(customerHistory, undefined, other)).status, 403);
    assert.equal((await call(customerHistory + '?cursor=' + winner.id, undefined, unrelatedCustomer)).status, 404);
    assert.equal((await call(customerHistory, undefined, unrelatedCustomer)).data.items.some((entry: { bookingId: string }) => entry.bookingId === winner.id), false);
    const documentPath = 'documents/' + invoice.id;
    const invoiceAuditPath = 'admin/' + documentPath + '/invoice-audit';
    assert.equal((await call(invoiceAuditPath)).status, 401);
    assert.equal((await call(invoiceAuditPath, undefined, winnerCustomer)).status, 403);
    assert.equal((await call(invoiceAuditPath, undefined, renter)).status, 403);
    assert.equal((await call(invoiceAuditPath, undefined, admin)).data.checks.pdfIntegrity, 'not_ready');
    assert.equal((await call(documentPath, undefined, other)).status, 404);
    assert.equal((await call(documentPath + '/download', undefined, winnerCustomer)).status, 409);
    await deps.db.bookingDocument.update({ where: { id: invoice.id }, data: { status: 'failed' } });
    assert.equal((await call(documentPath + '/render-retry', {}, winnerCustomer)).data.status, 'pending');
    const priorLeaseId = randomUUID();
    const liveLeaseUntil = new Date((await databaseNow(deps.db)).getTime() + 120_000);
    await deps.db.bookingDocument.update({
      where: { id: invoice.id }, data: { leaseId: priorLeaseId, leaseUntil: liveLeaseUntil },
    });
    const leaseDurations: number[] = [];
    const originalPut = store.put.bind(store);
    let lostAcknowledgement = false;
    const captureDocumentWrites = t.mock.method(store, 'put', async (key: string, bytes: Buffer, mime: string) => {
      if (key.startsWith('booking-documents/' + invoice.id + '/')) {
        renderedDocuments.push(key);
        const claim = await deps.db.bookingDocument.findUniqueOrThrow({ where: { id: invoice.id } });
        leaseDurations.push((claim.leaseUntil?.getTime() ?? 0) - (await databaseNow(deps.db)).getTime());
        if (!lostAcknowledgement) {
          lostAcknowledgement = true;
          await originalPut(key, bytes, mime);
          throw new Error('Simulated timeout while acknowledging a stored PDF.');
        }
      }
      await originalPut(key, bytes, mime);
    });
    try {
      await serverClock(fastClock, () => processBookingDocuments(deps.db, store));
      const stillLeased = await deps.db.bookingDocument.findUniqueOrThrow({ where: { id: invoice.id } });
      assert.equal(stillLeased.status, 'pending');
      assert.equal(stillLeased.leaseId, priorLeaseId);
      assert.deepEqual(leaseDurations, []);

      await deps.db.bookingDocument.update({
        where: { id: invoice.id }, data: { leaseUntil: new Date((await databaseNow(deps.db)).getTime() - 1_000) },
      });
      await processBookingDocuments(deps.db, store);
      const waitingForStorage = await deps.db.bookingDocument.findUniqueOrThrow({ where: { id: invoice.id } });
      assert.equal(waitingForStorage.status, 'pending');
      assert.equal(waitingForStorage.renderId, null);
      assert.equal(waitingForStorage.pdfSha256, null);
      assert.equal(waitingForStorage.pdfByteLength, null);
      assert.ok(waitingForStorage.leaseUntil! > await databaseNow(deps.db));
      assert.equal((await call(documentPath + '/download', undefined, winnerCustomer)).status, 409);
      await assert.rejects(store.get(renderedDocuments.at(-1)!));
      await processBookingDocuments(deps.db, store);
      assert.equal(leaseDurations.length, 1, 'a storage error is delayed until the existing lease expires');

      await deps.db.bookingDocument.update({
        where: { id: invoice.id }, data: { leaseUntil: new Date((await databaseNow(deps.db)).getTime() - 1_000) },
      });
      await serverClock(-fastClock, () => Promise.all([
        processBookingDocuments(deps.db, store), processBookingDocuments(deps.db, store),
      ]));
      assert.equal(leaseDurations.length, 2, 'only one worker retries the upload');
      assert.ok(leaseDurations.every(duration => duration > 0 && duration <= 60_000), 'replacement leases use PostgreSQL time');
    } finally {
      captureDocumentWrites.mock.restore();
    }
    const rendered = await deps.db.bookingDocument.findUniqueOrThrow({ where: { id: invoice.id } });
    assert.equal(rendered.status, 'ready');
    assert.deepEqual(rendered.snapshot, invoice.snapshot);
    assert.ok(rendered.renderId);
    assert.ok(renderedDocuments.includes(documentKey(rendered.id, rendered.renderId)));
    const downloadInvoice = (login: Login) => fetch(base + '/api/v1/' + documentPath + '/download', {
      headers: { Authorization: 'Bearer ' + login.accessToken },
    });
    const pdf = await downloadInvoice(winnerCustomer);
    assert.equal(pdf.status, 200);
    assert.match(pdf.headers.get('Content-Type') ?? '', /^application\/pdf\b/);
    const pdfBytes = Buffer.from(await pdf.arrayBuffer());
    assert.equal(pdfBytes.subarray(0, 5).toString(), '%PDF-');
    assert.equal(rendered.pdfSha256, createHash('sha256').update(pdfBytes).digest('hex'));
    assert.equal(rendered.pdfByteLength, pdfBytes.length);
    assert.deepEqual((await call(documentsPath, undefined, admin)).data.items, [
      { ...invoice, status: 'ready' },
    ]);
    assert.equal((await call(documentPath, undefined, admin)).data.id, invoice.id);
    const adminPdf = await downloadInvoice(admin);
    assert.equal(adminPdf.status, 200);
    assert.equal(adminPdf.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(Buffer.from(await adminPdf.arrayBuffer()), pdfBytes);
    const audited = await fetch(base + '/api/v1/' + invoiceAuditPath, {
      headers: { Authorization: 'Bearer ' + admin.accessToken },
    });
    assert.equal(audited.status, 200);
    assert.equal(audited.headers.get('Cache-Control'), 'private, no-store');
    const originalAudit = await audited.json();
    assert.deepEqual(originalAudit, {
      documentId: invoice.id, bookingId: winner.id, agreementId: agreement.data.id, environment: 'sandbox', passed: true,
      checks: { acceptedAgreement: true, agreementIntegrity: true, invoiceMatchesAgreement: true, issuerRecorded: true, pdfIntegrity: 'verified' },
    });
    assert.doesNotMatch(JSON.stringify(originalAudit), /[a-f0-9]{64}|Registered address|Equipment hire/);

    const invoiceCheck = bookingInvoiceSmokeConfig({
      STAGELINK_SMOKE_ORIGIN: base,
      STAGELINK_SMOKE_BOOKING_ID: winner.id,
      STAGELINK_SMOKE_INVOICE_DOCUMENT_ID: invoice.id,
    }, { admin: admin.accessToken, provider: renter.accessToken,
      customer: winnerCustomer.accessToken, outsider: other.accessToken });
    const invoiceReport = await runBookingInvoiceSmoke(invoiceCheck);
    assert.deepEqual(invoiceReport, {
      passed: true,
      checks: [
        { check: 'invoice_matches_accepted_agreement', passed: true, status: 200 },
        { check: 'customer_invoice_pdf_verified', passed: true, status: 200 },
        { check: 'provider_invoice_pdf_verified', passed: true, status: 200 },
        { check: 'admin_invoice_pdf_verified', passed: true, status: 200 },
        { check: 'authorized_invoice_pdfs_match', passed: true },
        { check: 'outsider_invoice_hidden', passed: true, status: 404 },
        { check: 'anonymous_invoice_denied', passed: true, status: 401 },
        { check: 'customer_audit_denied', passed: true, status: 403 },
        { check: 'provider_audit_denied', passed: true, status: 403 },
        { check: 'anonymous_audit_denied', passed: true, status: 401 },
      ],
    });
    const invalidDenials = await runBookingInvoiceSmoke(invoiceCheck, async (input, init) => {
      const pathname = new URL(String(input)).pathname;
      const authorization = new Headers(init?.headers).get('Authorization');
      if (pathname.endsWith('/download') && authorization === 'Bearer ' + other.accessToken) {
        return new Response('Proxy route not found', {
          status: 404, headers: { 'Cache-Control': 'private, no-store' },
        });
      }
      if (pathname.endsWith('/invoice-audit') && authorization === 'Bearer ' + renter.accessToken) {
        return Response.json({ statusCode: 403, code: 'ROLE_FORBIDDEN' }, {
          status: 403, headers: { 'Cache-Control': 'private, max-age=60' },
        });
      }
      if (pathname.endsWith('/download') && authorization === null) {
        return Response.json({ statusCode: 401, code: 'SESSION_PROXY' }, {
          status: 401, headers: { 'Cache-Control': 'private, no-store' },
        });
      }
      return fetch(input, init);
    });
    assert.equal(invalidDenials.passed, false);
    assert.deepEqual(invalidDenials.checks.filter(check => !check.passed).map(check => check.check), [
      'outsider_invoice_hidden', 'anonymous_invoice_denied', 'provider_audit_denied',
    ]);

    const wrongBookingReport = await runBookingInvoiceSmoke({ ...invoiceCheck, bookingId: randomUUID() });
    assert.equal(wrongBookingReport.passed, false);
    assert.deepEqual(wrongBookingReport.checks.filter(check => !check.passed).map(check => check.check),
      ['invoice_matches_accepted_agreement']);

    const savedAgreement = await deps.db.bookingAgreement.findUniqueOrThrow({ where: { id: agreement.data.id } });
    try {
      const altered = JSON.stringify({ ...JSON.parse(savedAgreement.artifact), terms: 'Different terms' });
      await deps.db.bookingAgreement.update({ where: { id: savedAgreement.id }, data: {
        artifact: altered, digest: createHash('sha256').update(altered).digest('hex'),
      } });
      const wrongAgreement = (await call(invoiceAuditPath, undefined, admin)).data;
      assert.equal(wrongAgreement.checks.acceptedAgreement, true);
      assert.equal(wrongAgreement.checks.agreementIntegrity, false);
      assert.equal(wrongAgreement.passed, false);
    } finally {
      await deps.db.bookingAgreement.update({ where: { id: savedAgreement.id }, data: {
        artifact: savedAgreement.artifact, digest: savedAgreement.digest,
      } });
    }
    try {
      await deps.db.bookingDocument.update({ where: { id: rendered.id }, data: { snapshot: {
        ...invoice.snapshot, depositMinor: invoice.snapshot.depositMinor + 1,
      } } });
      const wrongAmount = (await call(invoiceAuditPath, undefined, admin)).data;
      assert.equal(wrongAmount.checks.invoiceMatchesAgreement, false);
      assert.equal(wrongAmount.checks.pdfIntegrity, 'mismatch');
      assert.equal(wrongAmount.passed, false);
      const { issuer: _, ...missingIssuer } = invoice.snapshot;
      await deps.db.bookingDocument.update({ where: { id: rendered.id }, data: { snapshot: missingIssuer } });
      const incompleteIssuer = (await call(invoiceAuditPath, undefined, admin)).data;
      assert.equal(incompleteIssuer.checks.invoiceMatchesAgreement, true);
      assert.equal(incompleteIssuer.checks.issuerRecorded, false);
      assert.equal(incompleteIssuer.passed, false);
      await deps.db.bookingDocument.update({ where: { id: rendered.id }, data: { sourceId: randomUUID() } });
      const wrongSource = (await call(invoiceAuditPath, undefined, admin)).data;
      assert.equal(wrongSource.agreementId, null);
      assert.equal(wrongSource.checks.acceptedAgreement, false);
      assert.equal(wrongSource.passed, false);
    } finally {
      await deps.db.bookingDocument.update({ where: { id: rendered.id }, data: {
        snapshot: invoice.snapshot, sourceId: rendered.sourceId,
      } });
    }

    const pdfKey = documentKey(rendered.id, rendered.renderId);
    const modified = Buffer.from(pdfBytes);
    modified[modified.length - 1] = modified[modified.length - 1]! ^ 1;
    try {
      for (const damaged of [modified, pdfBytes.subarray(0, -1)]) {
        await store.put(pdfKey, damaged, 'application/pdf');
        const rejected = await downloadInvoice(winnerCustomer);
        assert.equal(rejected.status, 503);
        assert.equal(rejected.headers.get('Cache-Control'), 'private, no-store');
        assert.equal((await rejected.json()).code, 'DOCUMENT_INTEGRITY_MISMATCH');
        const damagedAudit = (await call(invoiceAuditPath, undefined, admin)).data;
        assert.equal(damagedAudit.passed, false);
        assert.equal(damagedAudit.checks.pdfIntegrity, 'mismatch');
      }
      assert.equal((await downloadInvoice(unrelatedCustomer)).status, 404);
      await store.remove(pdfKey);
      const missing = await downloadInvoice(winnerCustomer);
      assert.equal(missing.status, 503);
      assert.equal((await missing.json()).code, 'DOCUMENT_STORAGE_UNAVAILABLE');
      assert.equal((await call(invoiceAuditPath, undefined, admin)).data.checks.pdfIntegrity, 'unavailable');
    } finally {
      await store.put(pdfKey, pdfBytes, 'application/pdf');
    }
    const restored = await downloadInvoice(winnerCustomer);
    assert.equal(restored.status, 200);
    const expectedDigest = createHash('sha256').update(pdfBytes).digest('base64');
    assert.equal(restored.headers.get('Content-Digest'), 'sha-256=:' + expectedDigest + ':');
    assert.deepEqual(Buffer.from(await restored.arrayBuffer()), pdfBytes);

    await deps.db.bookingDocument.update({
      where: { id: rendered.id }, data: { pdfSha256: null, pdfByteLength: null, pdfSnapshotSha256: null },
    });
    try {
      const legacy = await downloadInvoice(winnerCustomer);
      assert.equal(legacy.status, 200);
      assert.equal(legacy.headers.get('Content-Digest'), null);
      assert.deepEqual(Buffer.from(await legacy.arrayBuffer()), pdfBytes);
      const legacyReport = await runBookingInvoiceSmoke(invoiceCheck);
      assert.equal(legacyReport.passed, false);
      assert.deepEqual(legacyReport.checks.filter(check => !check.passed).map(check => check.check), [
        'invoice_matches_accepted_agreement', 'customer_invoice_pdf_verified', 'provider_invoice_pdf_verified',
        'admin_invoice_pdf_verified', 'authorized_invoice_pdfs_match',
      ]);
      const legacyAudit = (await call(invoiceAuditPath, undefined, admin)).data;
      assert.equal(legacyAudit.passed, false);
      assert.equal(legacyAudit.checks.pdfIntegrity, 'legacy_unverified');
    } finally {
      await deps.db.bookingDocument.update({
        where: { id: rendered.id }, data: {
          pdfSha256: rendered.pdfSha256, pdfByteLength: rendered.pdfByteLength, pdfSnapshotSha256: rendered.pdfSnapshotSha256,
        },
      });
    }

    const adminUser = await deps.db.authUser.findUniqueOrThrow({ where: { id: admin.user.id } });
    await deps.db.authUser.update({ where: { id: admin.user.id }, data: { emailVerifiedAt: null } });
    try {
      for (const endpoint of [documentsPath, documentPath, invoiceAuditPath]) {
        const result = await call(endpoint, undefined, admin);
        assert.equal(result.status, 403);
        assert.equal(result.data.code, 'EMAIL_VERIFICATION_REQUIRED');
      }
      const deniedPdf = await downloadInvoice(admin);
      assert.equal(deniedPdf.status, 403);
      assert.equal((await deniedPdf.json()).code, 'EMAIL_VERIFICATION_REQUIRED');
      const retry = await call(documentPath + '/render-retry', {}, admin);
      assert.equal(retry.status, 403);
      assert.equal(retry.data.code, 'EMAIL_VERIFICATION_REQUIRED');
      assert.deepEqual((await call(documentPath, undefined, winnerCustomer)).data.snapshot, invoice.snapshot);
      assert.equal((await call(documentPath, undefined, renter)).data.id, invoice.id);
    } finally {
      await deps.db.authUser.update({ where: { id: admin.user.id }, data: { emailVerifiedAt: adminUser.emailVerifiedAt } });
    }

    assert.equal((await call('bookings/' + winner.id, undefined, renter)).data.state, 'agreed');
    const ordersPath = 'bookings/' + winner.id + '/payment-orders';
    const advanceOrders = await Promise.all([
      call(ordersPath, { purpose: 'advance' }, winnerCustomer),
      call(ordersPath, { purpose: 'advance' }, winnerCustomer),
    ]);
    assert.deepEqual(advanceOrders.map(result => result.status), [200, 200]);
    const advanceOrder = advanceOrders[0]!.data;
    assert.equal(advanceOrder.id, advanceOrders[1]!.data.id);
    assert.equal(advanceOrder.amountMinor, 175000);
    assert.equal(advanceOrder.status, 'open');
    const paidHistory = await call(customerHistory, undefined, winnerCustomer);
    assert.deepEqual(paidHistory.data.items.find((entry: { bookingId: string }) => entry.bookingId === winner.id).orders, [advanceOrder]);
    const olderHistory = await call(customerHistory + '?cursor=' + winner.id, undefined, winnerCustomer);
    assert.equal(olderHistory.status, 200);
    assert.equal(olderHistory.data.items.some((entry: { bookingId: string }) => entry.bookingId === winner.id), false);
    assert.equal((await call(ordersPath, { purpose: 'balance' }, winnerCustomer)).status, 409);
    assert.equal((await call(ordersPath, { purpose: 'deposit' }, winnerCustomer)).status, 409);
    assert.equal((await call(ordersPath, { purpose: 'advance', amountMinor: 1 }, winnerCustomer)).status, 400);
    assert.equal((await call('payment-orders/' + advanceOrder.id, undefined, other)).status, 404);
    assert.equal((await call('payment-orders/' + advanceOrder.id, undefined, renter)).status, 200);
    const checkoutPath = 'payment-orders/' + advanceOrder.id + '/sessions';
    const billing = { firstName: 'Test', lastName: 'Customer', phone: '0771234567', address: 'Main Street', city: 'Colombo', country: 'Sri Lanka' };
    assert.equal((await call(checkoutPath, billing, other)).data.code, 'ROLE_FORBIDDEN');
    assert.equal((await call(checkoutPath, billing, unrelatedCustomer)).status, 404);
    const checkout = await call(checkoutPath, billing, winnerCustomer);
    assert.equal(checkout.status, 200);
    assert.equal(checkout.data.action, 'https://sandbox.payhere.lk/pay/checkout');
    assert.equal(checkout.data.fields.amount, '1750.00');
    assert.equal((await call(checkoutPath, billing, winnerCustomer)).data.fields.order_id, checkout.data.fields.order_id);
    const md5 = (value: string) => createHash('md5').update(value).digest('hex').toUpperCase();
    const form = {
      merchant_id: merchantId, order_id: checkout.data.fields.order_id, payment_id: 'fixture-payment',
      payhere_amount: '1750.00', payhere_currency: 'LKR', status_code: '-1',
    };
    async function notify(fields: Record<string, string>, signature?: string) {
      const hash = signature ?? md5(fields.merchant_id! + fields.order_id! + fields.payhere_amount! +
        fields.payhere_currency! + fields.status_code! + md5(merchantSecret));
      return fetch(base + '/api/v1/payments/webhooks/payhere', {
        method: 'POST', body: new URLSearchParams({ ...fields, md5sig: hash }),
      });
    }
    assert.equal((await notify(form, '0'.repeat(32))).status, 401);
    assert.equal((await notify({ ...form, payhere_amount: '1.00' })).status, 409);
    assert.equal((await notify(form)).status, 200);
    assert.equal((await notify(form)).status, 200);
    assert.equal(await deps.db.payHereEvent.count({ where: { attemptId: form.order_id } }), 1);
    assert.equal((await call('payment-orders/' + advanceOrder.id, undefined, winnerCustomer)).data.status, 'cancelled');
    assert.equal((await call(checkoutPath, billing, winnerCustomer)).status, 409);
    assert.equal((await call(checkoutPath + '/stripe', {}, winnerCustomer)).data.code, 'CHECKOUT_GATEWAY_SELECTED');
    const stripeOrder = await deps.db.paymentOrder.create({
      data: { bookingId: winner.id, purpose: 'deposit', amountMinor: 100000, status: 'pending' },
    });
    const stripeAttempt = await deps.db.stripeAttempt.create({
      data: {
        orderId: stripeOrder.id, createdAt: new Date(), expiresAt: new Date(Math.floor(Date.now() / 1000 + 2100) * 1000),
        returnUrl: 'https://stage.test/', sessionId: 'cs_test_' + randomUUID().replaceAll('-', ''),
      },
    });
    assert.equal((await call('payment-orders/' + stripeOrder.id + '/sessions', billing, winnerCustomer)).data.code, 'CHECKOUT_GATEWAY_SELECTED');
    const seconds = Math.floor(Date.now() / 1000);
    const stripeEvent = {
      id: 'evt_' + randomUUID().replaceAll('-', ''), object: 'event', livemode: false, created: seconds,
      type: 'checkout.session.expired', data: { object: {
        id: stripeAttempt.sessionId, object: 'checkout.session', livemode: false, mode: 'payment',
        client_reference_id: stripeAttempt.id, amount_total: stripeOrder.amountMinor, currency: 'lkr',
        expires_at: stripeAttempt.expiresAt.getTime() / 1000, status: 'expired', payment_status: 'unpaid', url: null,
      } },
    };
    async function stripeNotify(value: unknown, tamper = false) {
      const raw = JSON.stringify(value, null, 2);
      const digest = createHmac('sha256', stripeSigningSecret).update(seconds + '.' + raw).digest('hex');
      return fetch(base + '/api/v1/payments/webhooks/stripe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${seconds},v1=${digest}` },
        body: tamper ? raw + ' ' : raw,
      });
    }
    assert.equal((await stripeNotify(stripeEvent, true)).status, 401);
    const wrongTotal = { ...stripeEvent, data: { object: { ...stripeEvent.data.object, amount_total: 1 } } };
    assert.equal((await stripeNotify(wrongTotal)).status, 409);
    assert.equal((await stripeNotify(stripeEvent)).status, 200);
    assert.equal((await stripeNotify(stripeEvent)).status, 200);
    assert.equal(await deps.db.stripeEvent.count({ where: { attemptId: stripeAttempt.id } }), 1);
    assert.equal((await deps.db.paymentOrder.findUniqueOrThrow({ where: { id: stripeOrder.id } })).status, 'cancelled');
    const inspectionPath = 'bookings/' + winner.id + '/inspections';
    const manifest = { accessories: ['Power cable'] };
    assert.equal((await call(inspectionPath, manifest, renter)).status, 409);
    const inspectionNow = (await databaseNow(deps.db)).getTime();
    await deps.db.paymentOrder.update({ where: { id: advanceOrder.id }, data: { status: 'paid' } });
    await deps.db.booking.update({
      where: { id: winner.id },
      data: { startsAt: new Date(inspectionNow + 60_000), endsAt: new Date(inspectionNow + 180_000) },
    });
    const premature = await serverClock(120_000, () => call(inspectionPath, manifest, renter));
    assert.equal(premature.data.code, 'INSPECTION_NOT_ELIGIBLE');
    await deps.db.booking.update({
      where: { id: winner.id }, data: {
        startsAt: new Date(inspectionNow - 60_000), endsAt: new Date(inspectionNow + 180_000),
        holdExpiresAt: new Date(inspectionNow - 60_000),
      },
    });
    assert.equal((await call(inspectionPath, manifest, winnerCustomer)).status, 403);
    const inspection = await serverClock(fastClock, () => call(inspectionPath, manifest, renter));
    assert.equal(inspection.status, 200);
    assert.equal(inspection.data.stage, 'dispatch_draft');
    assert.equal(inspection.data.units.length, 2);
    assert.equal((await call(inspectionPath, manifest, renter)).data.id, inspection.data.id);
    assert.equal((await call(inspectionPath, undefined, other)).status, 404);
    assert.equal((await call(unitPath, { revision: 6, status: 'maintenance', reason: 'Manual update' }, renter, 'PATCH')).data.code, 'INVENTORY_INSPECTION_ACTIVE');
    const incomplete = { units: [], accessories: [false], photoIds: [], notes: 'Awaiting evidence.' };
    const inspect = 'inspections/' + inspection.data.id;
    assert.equal((await serverClock(fastClock, () => call(inspect + '/abandon', { revision: 1 }, renter))).status, 409,
      'An active dispatch manifest cannot be abandoned before the booking ends');
    assert.equal((await call(inspect + '/submit', { revision: 1, confirmed: true, evidence: incomplete }, renter)).data.code, 'INSPECTION_EVIDENCE_INVALID');
    const draft = await call(inspect + '/draft', { revision: 1, evidence: incomplete }, renter, 'PUT');
    assert.equal(draft.data.revision, 2);
    assert.equal((await call(inspectionPath, undefined, winnerCustomer)).data.inspection.draft, null);
    const damageInput = { bookingId: winner.id, amountMinor: 0, reason: 'The equipment return needs a deposit decision.' };
    assert.equal((await call('damage-claims', damageInput, renter)).data.code, 'DEPOSIT_NOT_ELIGIBLE');
    const evidenceAsset = await deps.db.asset.create({
      data: {
        ownerId: renter.user.id, purpose: 'inspection', status: 'ready', filename: 'fixture.webp',
        mime: 'image/webp', bytes: 32, sha256: '0'.repeat(64), expiresAt: new Date(inspectionNow + 3600_000),
        variants: { display: { mime: 'image/webp', bytes: 32 } },
      },
    });
    const condition = {
      units: inspection.data.units.map(({ id }: { id: string }) => ({ unitId: id, condition: 'good', notes: '' })),
      accessories: [true], photoIds: [evidenceAsset.id], notes: 'All equipment was returned.',
    };
    const submitted = await call(inspect + '/submit', { revision: 2, confirmed: true, evidence: condition }, renter);
    assert.equal(submitted.status, 200);
    const handover = await call(inspect + '/acknowledge', { revision: submitted.data.revision, confirmed: true }, winnerCustomer);
    assert.equal(handover.data.stage, 'out');
    const nextMinute = Math.floor(inspectionNow / 60_000) * 60_000 + 120_000;
    const overlapsDispatch = {
      ...bookingFields, startsAt: new Date(nextMinute).toISOString(),
      endsAt: new Date(nextMinute + 86_400_000).toISOString(),
    };
    const afterDispatch = {
      ...bookingFields, startsAt: overlapsDispatch.endsAt,
      endsAt: new Date(nextMinute + 2 * 86_400_000).toISOString(),
    };
    assert.deepEqual((await equipmentAvailability(1, base, overlapsDispatch)).data, soldOut);
    assert.deepEqual((await equipmentAvailability(1, base, afterDispatch)).data, {
      available: false, stock: { totalUnits: 0, reservedUnits: 0, availableUnits: 0 },
    }, 'An outstanding handover cannot be promised for a later window');

    assert.equal((await call(units, { listingId: id, serial: 'SN-03' }, renter)).status, 200);
    assert.deepEqual((await equipmentAvailability(1, base, overlapsDispatch)).data, soldOut,
      'A spare serial cannot override the published stock limit');
    const publishedStock = { listingId_version: { listingId: id, version: 3 } };
    await deps.db.rentalListingVersion.update({ where: publishedStock, data: { stockQuantity: 3 } });
    try {
      assert.deepEqual((await equipmentAvailability(1, base, overlapsDispatch)).data, {
        available: true, stock: { totalUnits: 3, reservedUnits: 2, availableUnits: 1 },
      });
      const spare = await call('bookings', { ...overlapsDispatch, requestKey: randomUUID() }, secondCustomer);
      assert.equal(spare.status, 200);
      assert.equal((await call('bookings', { ...overlapsDispatch, requestKey: randomUUID() }, customer)).data.code,
        'RESERVATION_UNAVAILABLE');
      assert.equal((await call('bookings/' + spare.data.id + '/cancellations', {
        reason: 'Release the spare equipment test booking.',
      }, secondCustomer)).status, 200);
    } finally {
      await deps.db.rentalListingVersion.update({ where: publishedStock, data: { stockQuantity: 2 } });
    }
    const returning = await call(inspect + '/return', { revision: handover.data.revision }, renter);
    const returned = await call(inspect + '/submit', { revision: returning.data.revision, confirmed: true, evidence: condition }, renter);
    const cleared = await call(inspect + '/acknowledge', { revision: returned.data.revision, confirmed: true }, winnerCustomer);
    assert.equal(cleared.data.stage, 'cleared');
    assert.deepEqual((await equipmentAvailability(1, base, afterDispatch)).data, {
      available: true, stock: { totalUnits: 2, reservedUnits: 0, availableUnits: 2 },
    });
    assert.equal((await call(inspect + '/comparison', undefined, winnerCustomer)).data.units.length, 2);
    assert.equal((await call('damage-claims', { ...damageInput, amountMinor: 100 }, renter)).data.code, 'DEDUCTION_NOT_ELIGIBLE');
    const damage = await call('damage-claims', damageInput, renter);
    assert.equal(damage.data.status, 'awaiting_customer');
    const claimEvidence = 'admin/damage-claims/' + damage.data.id + '/evidence';
    const photoAccess = 'assets/' + evidenceAsset.id + '/access';
    assert.equal((await call(claimEvidence, undefined, admin)).status, 404);
    assert.equal((await call(photoAccess, { variant: 'display' }, admin)).status, 404);
    const responsePath = 'damage-claims/' + damage.data.id + '/respond';
    assert.equal((await call(responsePath, { response: 'accepted' }, other)).status, 404);
    assert.equal((await call(responsePath, { response: 'accepted' }, winnerCustomer)).data.status, 'awaiting_admin');
    assert.equal((await call(claimEvidence, undefined, other)).status, 403);
    const proof = await call(claimEvidence, undefined, admin);
    assert.equal(proof.status, 200);
    assert.equal(proof.data.claimId, damage.data.id);
    assert.equal(proof.data.reportRevision, returned.data.revision);
    assert.deepEqual(proof.data.units.map((unit: { serial: string }) => unit.serial).sort(), [...inspection.data.units.map((unit: { serial: string }) => unit.serial)].sort());
    assert.deepEqual(proof.data.accessories, [{ name: 'Power cable', present: true }]);
    assert.deepEqual(proof.data.photoIds, [evidenceAsset.id]);
    const evidenceCapability = await call(photoAccess, { variant: 'display' }, admin);
    assert.equal(evidenceCapability.status, 200);
    const resolved = await call('admin/damage-claims/' + damage.data.id + '/resolve', {
      approveDeduction: false, reason: 'The agreement has no collected deposit.',
    }, admin);
    assert.equal(resolved.data.status, 'resolved_zero_deposit');
    assert.equal(resolved.data.refundMinor, 0);
    assert.equal((await call(claimEvidence, undefined, admin)).status, 404);
    assert.equal((await call(photoAccess, { variant: 'display' }, admin)).status, 404);
    assert.equal((await fetch(base + evidenceCapability.data.url)).status, 401);
    assert.equal((await call(photoAccess, { variant: 'display' }, winnerCustomer)).status, 200);
    assert.equal((await deps.db.damageClaim.findUniqueOrThrow({ where: { id: damage.data.id } })).reservationId, null);
    const chat = 'conversations/' + winner.id;
    assert.equal((await call(chat + '/messages', undefined, other)).status, 404);
    const message = { requestKey: randomUUID(), body: 'Please confirm the pickup time.' };
    const sent = await call(chat + '/messages', message, winnerCustomer);
    assert.equal(sent.status, 200);
    assert.equal((await call(chat + '/messages', message, winnerCustomer)).data.id, sent.data.id);
    assert.equal((await call(chat + '/messages', { ...message, body: 'Different message' }, winnerCustomer)).status, 409);
    const response = await call(chat + '/messages', { requestKey: randomUUID(), body: 'Pickup is confirmed.' }, renter);
    assert.equal(response.status, 200);
    const resumed = await call(chat + '/messages?after=' + sent.data.id, undefined, winnerCustomer);
    assert.deepEqual(resumed.data.items.map((item: { id: string }) => item.id), [response.data.id]);
    assert.equal((await call(chat + '/read', { throughId: response.data.id }, winnerCustomer, 'PUT')).status, 200);
    const older = await call(chat + '/read', { throughId: sent.data.id }, winnerCustomer, 'PUT');
    assert.equal(older.data.throughId, response.data.id);
    const chatHistory = await call(chat + '/messages', undefined, renter);
    assert.ok(chatHistory.data.receipts.some((receipt: { readerId: string; throughId: string }) =>
      receipt.readerId === winnerCustomer.user.id && receipt.throughId === response.data.id));
    const photo = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#123456' } }).png().toBuffer();
    const upload = await call('assets/uploads', {
      purpose: 'chat', filename: 'pickup.png', mime: 'image/png', bytes: photo.length,
      sha256: createHash('sha256').update(photo).digest('hex'),
    }, winnerCustomer);
    assert.equal(upload.status, 200);
    const attachmentId = upload.data.id as string;
    attachmentAssets.push(attachmentId);
    const assetPath = 'assets/' + attachmentId;
    const attachPhoto = { requestKey: randomUUID(), body: '', attachmentIds: [attachmentId] };
    assert.equal((await call(chat + '/messages', attachPhoto, winnerCustomer)).status, 404);
    assert.equal((await call(chat + '/messages', { ...attachPhoto, attachmentIds: [] }, winnerCustomer)).status, 400);
    const uploaded = await fetch(base + '/api/v1/' + assetPath + '/content', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream', Origin: config.WEB_ORIGIN,
        Authorization: 'Bearer ' + winnerCustomer.accessToken, 'X-CSRF-Token': winnerCustomer.csrfToken,
      },
      body: new Uint8Array(photo),
    });
    assert.equal(uploaded.status, 200);
    assert.equal((await call(assetPath + '/finalize', {}, winnerCustomer)).status, 200);
    assert.equal(await processMediaBatch(deps, store), true);
    assert.equal((await call(assetPath + '/access', { variant: 'display' }, renter)).status, 404);
    assert.equal((await call(chat + '/messages', attachPhoto, renter)).status, 404);
    const attachedPhoto = await call(chat + '/messages', attachPhoto, winnerCustomer);
    assert.equal(attachedPhoto.status, 200);
    assert.deepEqual(attachedPhoto.data.attachments, [
      { id: attachmentId, filename: 'pickup.png', mime: 'image/png', bytes: photo.length },
    ]);
    assert.equal((await call(chat + '/messages', attachPhoto, winnerCustomer)).data.id, attachedPhoto.data.id);
    assert.equal((await call(chat + '/messages', { ...attachPhoto, body: 'Changed', attachmentIds: [] }, winnerCustomer)).status, 409);
    const withPhoto = await call(chat + '/messages?after=' + response.data.id, undefined, renter);
    assert.deepEqual(withPhoto.data.items, [attachedPhoto.data]);
    assert.equal((await call(assetPath + '/access', { variant: 'display' }, other)).status, 404);
    assert.equal((await call(assetPath + '/access', { variant: 'display' }, admin)).status, 404);
    const capability = await call(assetPath + '/access', { variant: 'display' }, renter);
    assert.equal(capability.status, 200);
    const preview = await fetch(base + capability.data.url);
    assert.equal(preview.status, 200);
    assert.equal(preview.headers.get('Content-Type'), 'image/webp');
    assert.equal((await sharp(Buffer.from(await preview.arrayBuffer())).metadata()).width, 32);
    assert.equal((await call(assetPath + '/remove', {}, winnerCustomer)).status, 409);
    const versions = await call(quotations, undefined, renter);
    assert.deepEqual(versions.data.items.map((item: { status: string }) => item.status), ['accepted', 'declined', 'superseded']);
    await deps.db.booking.update({
      where: { id: winner.id },
      data: {
        startsAt: new Date(winner.startsAt), endsAt: new Date(winner.endsAt),
        holdExpiresAt: new Date(Date.now() - 1000),
      },
    });
    assert.deepEqual((await call(availabilityPath)).data, { available: false });
    const rejected = await call('bookings/' + booked.data.id + '/provider-decisions', { revision: renewed.data.revision, decision: 'rejected' }, renter);
    assert.equal(rejected.status, 200);
    assert.equal(rejected.data.state, 'rejected');
    const staleBundle = await call('me/rentals', bundle, renter);
    assert.equal(staleBundle.status, 200);
    assert.equal((await publicItem()).dailyRateMinor, edit.dailyRateMinor);
    assert.equal((await call(path + '/status', { revision: 4, action: 'pause' }, renter)).status, 200);
    assert.equal(await publicItem(), undefined);
    assert.equal((await call(publicGallery)).status, 404);
    const remaining = await call('rentals');
    assert.ok(!remaining.data.items.some((item: { id: string }) => item.id === bundleDraft.data.id));
    const owned = await call('me/rentals', undefined, renter);
    assert.equal(owned.data.find((item: { id: string }) => item.id === bundleDraft.data.id).status, 'paused');
    assert.equal((await call(`me/rentals/${staleBundle.data.id}/status`, { revision: 1, action: 'publish' }, renter)).status, 409);
    assert.equal((await call(path + '/status', { revision: 5, action: 'archive' }, renter)).status, 200);
    const savedAfterArchive = (await call('me/saved-items', undefined, other)).data.items[0];
    assert.equal((await call(messages, undefined, customer)).data.items.length, 2);
    assert.equal(savedAfterArchive.available, false);
    assert.equal(savedAfterArchive.title, null);
    assert.equal((await call(savedPath, {}, other, 'DELETE')).status, 200);
    assert.equal((await call(savedPath, {}, other, 'DELETE')).status, 200);
    assert.deepEqual((await call('me/saved-items', undefined, other)).data.items, []);
    assert.equal(await deps.db.rentalListingVersion.count({ where: { listingId: id } }), 2);
  } finally {
    try {
      await deps.db.publicAnnouncement.deleteMany({ where: { id: { in: announcements } } });
      const owned = { ownerId: { in: ids } };
      await deps.db.rentalListing.updateMany({ where: owned, data: { status: 'archived', publishedVersion: null } });
      const inspections = { booking: { providerId: { in: ids } } };
      await deps.db.damageClaim.deleteMany({ where: { booking: { providerId: { in: ids } } } });
      await deps.db.equipmentInspectionPhoto.deleteMany({ where: { report: { inspection: inspections } } });
      await deps.db.equipmentInspectionReport.deleteMany({ where: { inspection: inspections } });
      await deps.db.equipmentInspectionUnit.deleteMany({ where: { inspection: inspections } });
      await deps.db.equipmentInspection.deleteMany({ where: inspections });
      await deps.db.inventoryMovement.deleteMany({ where: { unit: owned } });
      await deps.db.inventoryUnit.deleteMany({ where: owned });
      await deps.db.rentalListingVersion.deleteMany({ where: { listing: owned } });
      await deps.db.rentalListing.deleteMany({ where: owned });
      await deps.db.profileAudit.deleteMany({ where: { targetUserId: { in: ids } } });
      await deps.db.portfolioItem.deleteMany({ where: owned });
      await deps.db.bookingMessageRead.deleteMany({ where: { booking: { customerId: { in: ids } } } });
      await deps.db.bookingMessage.deleteMany({ where: { booking: { customerId: { in: ids } } } });
      for (const assetId of attachmentAssets) {
        await store.remove(originalKey(assetId));
        await store.remove(derivativeKey(assetId, 'display'));
      }
      await deps.db.verificationDocument.deleteMany({ where: { case: { providerId: { in: ids } } } });
      await deps.db.verificationCase.deleteMany({ where: { providerId: { in: ids } } });
      await deps.db.asset.deleteMany({ where: owned });
      const orderFixtures = { booking: { customerId: { in: ids } } };
      await deps.db.stripeEvent.deleteMany({ where: { attempt: { order: orderFixtures } } });
      await deps.db.stripeAttempt.deleteMany({ where: { order: orderFixtures } });
      await deps.db.payHereEvent.deleteMany({ where: { attempt: { order: orderFixtures } } });
      await deps.db.payHereAttempt.deleteMany({ where: { order: orderFixtures } });
      await deps.db.paymentOrder.deleteMany({ where: { booking: { customerId: { in: ids } } } });
      for (const key of renderedDocuments) await store.remove(key);
      await deps.db.bookingDocument.deleteMany({ where: orderFixtures });
      await deps.db.bookingAgreement.deleteMany({ where: { booking: { customerId: { in: ids } } } });
      await deps.db.bookingQuotation.deleteMany({ where: { booking: { customerId: { in: ids } } } });
      const bookings = await deps.db.booking.findMany({ where: { customerId: { in: ids } }, select: { id: true } });
      if (bookings.length) {
        await deps.db.outboxEvent.deleteMany({
          where: { topic: NOTIFICATION_TOPIC, OR: bookings.map(({ id }) => ({ payload: { path: ['sourceId'], equals: id } })) },
        });
      }
      await deps.db.booking.deleteMany({ where: { customerId: { in: ids } } });
      await deps.db.inquiry.deleteMany({ where: { customerId: { in: ids } } });
      await deps.db.authUser.deleteMany({ where: { id: { in: ids } } });
      let cursor = '0';
      do {
        const [next, keys] = await deps.redis.scan(cursor, 'MATCH', config.AUTH_RATE_PREFIX + ':*', 'COUNT', 100);
        cursor = next;
        if (keys.length) await deps.redis.del(...keys);
      } while (cursor !== '0');
    } finally {
      store.close();
      await app.close();
    }
  }
});
