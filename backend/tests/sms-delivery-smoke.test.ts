import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { runSmsDeliverySmoke } from '../scripts/sms-delivery-smoke.js';

const config = {
  origin: 'https://staging.example.test', verificationId: randomUUID(), reminderId: randomUUID(), campaignId: randomUUID(),
  expectedRecipients: 2, sessions: { member: 'fixture.member.signature', admin: 'fixture.admin.signature' },
};
const stamp = '2026-11-21T08:00:00.000Z';
const deliveredReminder = { id: config.reminderId, bookingId: randomUUID(), offsetHours: 24, status: 'delivered', checkedAt: stamp };
const adminReminderPath = '/api/v1/admin/sms-reminders/' + config.reminderId;
const campaignPath = '/api/v1/admin/sms-campaigns/' + config.campaignId;
const memberCampaignPath = '/api/v1/me/sms-campaign-deliveries/' + config.campaignId;
const campaignDeliveries = { queued: 0, sending: 0, accepted: 0, delivered: 2, failed: 0, unknown: 0, skipped: 0 };
const scheduledFor = '2026-11-21T07:55:00.000Z';
const memberDelivery = { campaignId: config.campaignId, scheduledFor, status: 'delivered', checkedAt: stamp };

test('SMS smoke rejects a delivered campaign when the controlled member was not in its audience', async () => {
  const report = await runSmsDeliverySmoke(config, async input => {
    const path = new URL(String(input)).pathname;
    if (path === memberCampaignPath) return new Response(null, { status: 404 });
    if (path === campaignPath) return Response.json({ id: config.campaignId, state: 'scheduled',
      scheduledFor, recipientCount: 2, deliveryCounts: campaignDeliveries });
    if (path === adminReminderPath) return Response.json(deliveredReminder);
    if (path === '/api/v1/me/booking-sms-reminders') return Response.json({ items: [deliveredReminder] });
    assert.equal(path, '/api/v1/me/sms-verifications');
    return Response.json({ items: [{ id: config.verificationId, status: 'delivered', confirmedAt: stamp }] });
  });
  assert.equal(report.passed, false);
  assert.deepEqual(report.checks.filter(check => !check.passed), [
    { check: 'campaign_member_delivery_matches', status: 404, passed: false },
  ]);
});

test('SMS smoke rejects accepted messages, other fixture IDs and an incompletely delivered campaign', async () => {
  const report = await runSmsDeliverySmoke(config, async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, config.origin);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    const auth = new Headers(init?.headers).get('Authorization');
    if (url.pathname.endsWith('/sms-verifications')) {
      assert.equal(auth, 'Bearer ' + config.sessions.member);
      return Response.json({ items: [{ id: config.verificationId, status: 'accepted', confirmedAt: stamp }] });
    }
    if (url.pathname.endsWith('/booking-sms-reminders')) {
      assert.equal(auth, 'Bearer ' + config.sessions.member);
      return Response.json({ items: [{ ...deliveredReminder, id: randomUUID() }] });
    }
    if (url.pathname === memberCampaignPath) {
      assert.equal(auth, 'Bearer ' + config.sessions.member);
      return Response.json({ ...memberDelivery, status: 'accepted' });
    }
    assert.equal(auth, 'Bearer ' + config.sessions.admin);
    if (url.pathname === adminReminderPath) return Response.json(deliveredReminder);
    assert.equal(url.pathname, campaignPath);
    return Response.json({
      id: config.campaignId, state: 'scheduled', scheduledFor, recipientCount: 2, message: 'Private campaign text',
      deliveryCounts: { ...campaignDeliveries, accepted: 1, delivered: 1 },
    });
  });
  assert.equal(report.passed, false);
  assert.deepEqual(report.checks.map(item => item.passed), [false, false, false, false, false]);
  assert.doesNotMatch(JSON.stringify(report), /signature|Private campaign text|staging.example.test/);
  assert.ok(!JSON.stringify(report).includes(config.verificationId));
});

test('SMS smoke requires the administrator and member to report the same delivered reminder', async () => {
  const cases = [
    { response: Response.json({ ...deliveredReminder, recipientId: 'private-recipient' }), passed: true },
    { response: Response.json({ ...deliveredReminder, offsetHours: 2 }), passed: false },
    { response: Response.json({ ...deliveredReminder, checkedAt: '2026-11-21T08:10:00.000Z' }), passed: false },
    { response: Response.json({ ...deliveredReminder, status: 'accepted' }), passed: false },
    { response: new Response(null, { status: 403 }), passed: false },
  ];
  for (const { response, passed } of cases) {
    const calls: string[] = [];
    const report = await runSmsDeliverySmoke(config, async (input, init) => {
      const path = new URL(String(input)).pathname;
      const actor = new Headers(init?.headers).get('Authorization');
      calls.push(path);
      if (path === adminReminderPath || path === campaignPath) {
        assert.equal(actor, 'Bearer ' + config.sessions.admin);
        if (path === adminReminderPath) return response;
        return Response.json({ id: config.campaignId, state: 'scheduled', scheduledFor, recipientCount: 2, deliveryCounts: campaignDeliveries });
      }
      assert.equal(actor, 'Bearer ' + config.sessions.member);
      if (path === memberCampaignPath) return Response.json(memberDelivery);
      if (path === '/api/v1/me/booking-sms-reminders') return Response.json({ items: [deliveredReminder] });
      assert.equal(path, '/api/v1/me/sms-verifications');
      return Response.json({ items: [{ id: config.verificationId, status: 'delivered', confirmedAt: stamp }] });
    });
    assert.equal(calls.filter(path => path === adminReminderPath).length, 1);
    assert.deepEqual(report.checks.map(item => item.passed), [true, true, true, passed, true]);
    assert.equal(report.passed, passed);
    assert.doesNotMatch(JSON.stringify(report), /private-recipient|signature/);
    assert.ok(!JSON.stringify(report).includes(config.reminderId));
  }
});
