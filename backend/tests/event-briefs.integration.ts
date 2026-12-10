import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../api/src/app.js';
import { hashPassword } from '../api/src/auth/security.js';
import { readConfig } from '../shared/config.js';
import { resources } from '../shared/resources.js';

const config = readConfig({ ...process.env, AUTH_RATE_PREFIX: 'briefs-test-' + randomUUID() });
if (config.NODE_ENV !== 'test' || !new URL(config.DATABASE_URL).pathname.endsWith('_test')) {
  throw new Error('Event brief integration requires an isolated *_test database.');
}

test('event briefs persist, remain private, and reject stale changes', async () => {
  const deps = resources(config);
  const { app } = await createApp(config, deps);
  const ids: string[] = [];
  const password = 'A private event fixture password 12!';
  type Session = { accessToken: string; csrfToken: string };
  try {
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl();

    async function call(path: string, method: string, session?: Session, body?: unknown) {
      const response = await fetch(base + '/api/v1/' + path, {
        method,
        headers: {
          'Content-Type': 'application/json', Origin: config.WEB_ORIGIN,
          ...(session ? { Authorization: 'Bearer ' + session.accessToken, 'X-CSRF-Token': session.csrfToken } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, data: await response.json() };
    }

    async function login(role: 'customer' | 'admin'): Promise<Session> {
      const user = await deps.db.authUser.create({ data: {
        email: randomUUID() + '@stagelink.test', displayName: 'Event fixture', roles: [role],
        passwordHash: await hashPassword(password), emailVerifiedAt: new Date(),
      } });
      ids.push(user.id);
      const session = await call('auth/login', 'POST', undefined, { email: user.email, password });
      assert.equal(session.status, 200);
      return session.data;
    }

    const owner = await login('customer');
    const other = await login('customer');
    const admin = await login('admin');
    const brief = {
      title: 'School concert', description: 'Outdoor sound and live music', eventDate: '2028-02-29',
      city: 'Colombo', budgetMinor: 15000000, currency: 'LKR',
      requirements: [{ category: 'equipment', description: 'Powered speaker', quantity: 4 }],
    };
    assert.equal((await call('event-posts', 'POST', admin, brief)).status, 403);
    assert.equal((await call('event-posts', 'POST', owner, { ...brief, eventDate: '2027-02-29' })).status, 400);
    assert.equal((await call('event-posts', 'POST', owner, { ...brief, currency: 'USD' })).status, 400);
    const draftPath = 'me/drafts/concert';
    const draftPayload = { kind: 'event_brief', fields: { title: brief.title } };
    assert.equal((await call(draftPath, 'PUT', owner, { expected: null, payload: { ...draftPayload, bankAccount: '123' } })).status, 400);
    const saved = await call(draftPath, 'PUT', owner, { expected: null, payload: draftPayload });
    assert.equal(saved.status, 200);
    assert.deepEqual((await call('me/drafts', 'GET', other)).data.items, []);
    assert.equal((await call(draftPath, 'PUT', owner, { expected: null, payload: draftPayload })).status, 409);
    const reference = { id: saved.data.id, key: saved.data.key, revision: saved.data.revision };
    assert.equal((await call('event-posts', 'POST', other, { ...brief, draft: reference })).status, 409);
    const created = await call('event-posts', 'POST', owner, { ...brief, draft: reference });
    assert.equal(created.status, 200);
    assert.deepEqual((await call('me/drafts', 'GET', owner)).data.items, []);
    assert.equal((await call('event-posts', 'POST', owner, { ...brief, draft: reference })).status, 409);
    const path = 'event-posts/' + created.data.id;
    assert.equal(created.data.eventDate, brief.eventDate);
    assert.equal(created.data.eventType, null);
    assert.equal(created.data.eventTime, null);
    assert.deepEqual(created.data.requirements, brief.requirements);
    assert.equal((await call(path, 'GET', other)).status, 404);
    assert.deepEqual((await call('me/event-posts', 'GET', other)).data.items, []);
    assert.equal((await call('me/event-posts', 'GET', owner)).data.items[0].id, created.data.id);
    const update = { revision: 1, budgetMinor: 17500000 };
    const edits = await Promise.all([call(path, 'PATCH', owner, update), call(path, 'PATCH', owner, update)]);
    assert.deepEqual(edits.map(result => result.status).sort(), [200, 409]);
    const reloaded = await call(path, 'GET', owner);
    assert.equal(reloaded.data.budgetMinor, update.budgetMinor);
    assert.equal(reloaded.data.eventDate, brief.eventDate);
    assert.equal((await call(path, 'DELETE', owner, { revision: 1 })).status, 409);
    assert.equal((await call(path, 'DELETE', owner, { revision: 2 })).status, 200);
    assert.equal((await call(path, 'GET', owner)).status, 404);

    for (const eventTime of ['7:30', '24:00', '18:60', '18:30:00', '18:30Z', '18:30\n']) {
      assert.equal((await call('event-posts', 'POST', owner, { ...brief, eventTime })).status, 400);
    }
    for (const eventType of ['   ', 'x'.repeat(81)]) {
      assert.equal((await call('event-posts', 'POST', owner, { ...brief, eventType })).status, 400);
    }

    const details = { eventType: 'School concert', eventTime: '00:00' };
    const scheduleDraft = { kind: 'event_brief', fields: { title: brief.title, ...details } };
    assert.equal((await call(draftPath, 'PUT', owner, {
      expected: null, payload: { ...scheduleDraft, fields: { ...scheduleDraft.fields, eventTime: '24:00' } },
    })).status, 400);
    const savedSchedule = await call(draftPath, 'PUT', owner, { expected: null, payload: scheduleDraft });
    assert.equal(savedSchedule.status, 200);
    const scheduleToken = { id: savedSchedule.data.id, key: savedSchedule.data.key, revision: savedSchedule.data.revision };
    assert.deepEqual((await call('me/drafts', 'GET', owner)).data.items[0].payload, scheduleDraft);
    assert.deepEqual((await call('me/drafts', 'GET', other)).data.items, []);
    const finalDetails = { ...details, eventTime: '23:59' };
    const updatedDraft = await call(draftPath, 'PUT', owner, { expected: { id: scheduleToken.id, revision: scheduleToken.revision },
      payload: { ...scheduleDraft, fields: { title: brief.title, ...finalDetails } } });
    assert.equal(updatedDraft.status, 200);
    const submission = { ...brief, eventType: '  School concert  ', eventTime: finalDetails.eventTime };
    assert.equal((await call('event-posts', 'POST', owner, { ...submission, draft: scheduleToken })).status, 409);
    const currentDraft = { ...scheduleToken, revision: updatedDraft.data.revision };
    const scheduled = await call('event-posts', 'POST', owner, { ...submission, draft: currentDraft });
    assert.equal(scheduled.status, 200);
    assert.equal(scheduled.data.eventType, finalDetails.eventType);
    assert.equal(scheduled.data.eventTime, finalDetails.eventTime);
    assert.deepEqual((await call('me/drafts', 'GET', owner)).data.items, []);
    const scheduledPath = 'event-posts/' + scheduled.data.id;
    assert.deepEqual((await call(scheduledPath, 'GET', owner)).data, scheduled.data);
    assert.deepEqual((await call('me/event-posts', 'GET', owner)).data.items, [scheduled.data]);
    const legacyEdit = await call(scheduledPath, 'PATCH', owner, { revision: 1, title: 'Updated concert' });
    assert.equal(legacyEdit.status, 200);
    assert.equal(legacyEdit.data.eventType, finalDetails.eventType);
    assert.equal(legacyEdit.data.eventTime, finalDetails.eventTime);
    assert.equal((await call(scheduledPath, 'PATCH', owner, { revision: 1, eventTime: null })).status, 409);
    const revisedTime = '08:05';
    const rescheduled = await call(scheduledPath, 'PATCH', owner, { revision: 2, eventTime: revisedTime });
    assert.equal(rescheduled.status, 200);
    assert.equal(rescheduled.data.eventType, finalDetails.eventType);
    assert.equal(rescheduled.data.eventTime, revisedTime);
    const withoutType = await call(scheduledPath, 'PATCH', owner, { revision: 3, eventType: null });
    assert.equal(withoutType.status, 200);
    assert.equal(withoutType.data.eventType, null);
    assert.equal(withoutType.data.eventTime, revisedTime);
    const withoutTime = await call(scheduledPath, 'PATCH', owner, { revision: 4, eventTime: null });
    assert.equal(withoutTime.status, 200);
    assert.equal(withoutTime.data.eventType, null);
    assert.equal(withoutTime.data.eventTime, null);
    assert.deepEqual((await call(scheduledPath, 'GET', owner)).data, withoutTime.data);
  } finally {
    try {
      await deps.db.authUser.deleteMany({ where: { id: { in: ids } } });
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
