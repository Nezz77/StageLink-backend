import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../api/src/app.js';
import { hashPassword } from '../api/src/auth/security.js';
import { runCommunicationsSmoke } from '../scripts/communications-smoke.js';
import { createMailer, smtpSecurity } from '../shared/auth-mail.js';
import { processBookingReminders } from '../shared/booking-reminders.js';
import { processPromotionalEmail } from '../shared/campaign-delivery.js';
import { readConfig } from '../shared/config.js';
import { databaseNow } from '../shared/database-clock.js';
import { resources } from '../shared/resources.js';

const signingKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const config = readConfig({
  ...process.env,
  AUTH_RATE_PREFIX: 'email-delivery-' + randomUUID(),
  BOOKING_EMAIL_REMINDERS: 'true',
  PROMOTIONAL_EMAIL_DELIVERY: 'true',
  PROMOTIONAL_UNSUBSCRIBE_ORIGIN: 'https://web.stagelink.test',
  WEB_ORIGIN: 'https://web.stagelink.test',
  SMTP_DKIM_SELECTOR: 'integration',
  SMTP_DKIM_PRIVATE_KEY_BASE64: Buffer.from(signingKeys.privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'),
});
const mailpit = new URL(process.env.MAILPIT_API_URL ?? 'http://invalid.test');
const testMailHosts = ['127.0.0.1', 'localhost', 'mailpit'];
if (config.NODE_ENV !== 'test' || !new URL(config.DATABASE_URL).pathname.endsWith('_test') ||
  !testMailHosts.includes(mailpit.hostname) || !testMailHosts.includes(config.SMTP_HOST)) {
  throw new Error('Email delivery integration requires an isolated *_test database and local Mailpit.');
}

type MailMessage = { ID: string; MessageID: string; Subject: string; To: { Address: string }[] };

async function mailRequest(path: string, options?: RequestInit) {
  const response = await fetch(new URL('/api/v1/' + path, mailpit), {
    ...options, redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  assert.ok(response.ok, 'The local Mailpit API responded with HTTP ' + response.status);
  return response;
}

async function mailbox(email: string) {
  const response = await mailRequest('search?' + new URLSearchParams({ query: 'to:' + email }));
  const { messages } = await response.json() as { messages: MailMessage[] };
  return messages.filter(row => row.To.some(recipient => recipient.Address === email));
}

test('booking reminders and campaigns reach the local inbox and agree with admin delivery records', async () => {
  const deps = resources(config);
  const { app } = await createApp(config, deps);
  const mailer = createMailer(config);
  const users: { id: string; email: string }[] = [];
  const bookingIds: string[] = [];
  const campaignId = randomUUID();
  const subject = 'StageLink integration campaign ' + campaignId;
  const campaignBody = 'Synthetic update for the isolated delivery test.';

  try {
    await app.listen(0, '127.0.0.1');
    const base = await app.getUrl() + '/api/v1/';
    const password = 'Temporary email delivery fixture 36!';
    const passwordHash = await hashPassword(password);
    async function actor(role: 'customer' | 'admin' | 'artist') {
      const user = await deps.db.authUser.create({ data: {
        email: randomUUID() + '@stagelink.test', roles: [role], passwordHash,
        displayName: 'Email delivery fixture', emailVerifiedAt: await databaseNow(deps.db),
      } });
      users.push(user);
      const signIn = await fetch(base + 'auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Origin: config.WEB_ORIGIN },
        body: JSON.stringify({ email: user.email, password }), signal: AbortSignal.timeout(5000),
      });
      assert.equal(signIn.status, 200);
      const { accessToken, csrfToken } = await signIn.json() as { accessToken: string; csrfToken: string };
      async function request(path: string, method = 'GET', body?: object, status = 200) {
        const response = await fetch(base + path, {
          method, headers: {
            Authorization: 'Bearer ' + accessToken, Origin: config.WEB_ORIGIN,
            'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken,
          }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000),
        });
        assert.equal(response.status, status, method + ' ' + path);
        return response.json();
      }
      return { id: user.id, email: user.email, request, session: { accessToken, csrfToken } };
    }

    const customer = await actor('customer');
    const artist = await actor('artist');
    const admin = await actor('admin');
    await deps.db.notificationPreference.create({ data: { userId: artist.id, bookingReminderEmail: false } });
    const now = await databaseNow(deps.db);
    for (const offset of [2, 24] as const) {
      const startsAt = new Date(now.getTime() + (offset - 1) * 3_600_000);
      const booking = await deps.db.booking.create({ data: {
        customerId: customer.id, providerId: artist.id, requestKey: randomUUID(), requestDigest: '0'.repeat(64),
        targetKind: 'gig', targetId: randomUUID(), targetVersion: 1, startsAt, agreedAt: now, holdExpiresAt: startsAt,
        endsAt: new Date(startsAt.getTime() + 3_600_000), snapshot: {},
      } });
      bookingIds.push(booking.id);
      await deps.db.paymentOrder.create({ data: { bookingId: booking.id, purpose: 'advance', amountMinor: 150_000, status: 'paid' } });
    }
    for (let scan = 0; scan < 3; scan++) await processBookingReminders(deps.db, config, mailer);

    const reminders = await deps.db.bookingReminder.findMany({
      where: { bookingId: { in: bookingIds }, recipientId: customer.id }, orderBy: { offsetHours: 'asc' },
    });
    const accepted = reminders.filter(row => row.status === 'accepted');
    assert.deepEqual(accepted.map(row => row.offsetHours), [2, 24]);
    const senderDomain = config.SMTP_FROM.split('@')[1];
    const reminderMessages = await mailbox(customer.email);
    assert.equal(reminderMessages.length, 2, 'Repeated scans deliver each due reminder exactly once');
    assert.equal((await mailbox(artist.email)).length, 0);
    for (const row of accepted) {
      const path = 'admin/reminders/' + row.id;
      const record = await admin.request(path);
      assert.equal(record.status, 'accepted');
      assert.equal(record.attempts, 1);
      assert.ok(record.acceptedAt);
      await customer.request(path, 'GET', undefined, 403);
      const message = reminderMessages.find(item => item.MessageID === 'booking-reminder-' + row.id + '@' + senderDomain);
      assert.ok(message, 'An accepted reminder is present in the recipient inbox');
      assert.equal(record.smtpMessageId, message.MessageID);
      assert.equal(message.Subject, 'Upcoming StageLink booking');
      const detail = await (await mailRequest('message/' + message.ID)).json() as { Text: string };
      assert.ok(detail.Text.includes(row.bookingId));
      assert.ok(detail.Text.includes(config.WEB_ORIGIN));
    }

    const future = reminders.find(row => row.status === 'queued');
    assert.ok(future);
    const cancelled = await admin.request('admin/reminders/' + future.id + '/cancel', 'POST', { reason: 'Cancel isolated future reminder.' });
    assert.equal(cancelled.status, 'cancelled');
    await customer.request('me/marketing-preferences', 'PUT', { revision: 0, emailOptIn: true });
    await admin.request('admin/campaigns', 'POST', { id: campaignId, subject, body: campaignBody, recipientLimit: 1 });
    const { audienceFingerprint, recipientCount } = await admin.request('admin/campaigns/' + campaignId + '/preview', 'POST', {});
    assert.equal(recipientCount, 1);
    const scheduledFor = new Date((await databaseNow(deps.db)).getTime() + 60_000);
    const scheduled = await admin.request('admin/campaigns/' + campaignId + '/schedule', 'POST', {
      scheduledFor: scheduledFor.toISOString(), audienceFingerprint,
    });
    assert.equal(scheduled.deliveryCounts.queued, 1);
    const target = await deps.db.promotionalCampaignRecipient.findFirstOrThrow({ where: { campaignId } });
    assert.equal(target.userId, customer.id);
    await processPromotionalEmail(deps.db, config, mailer);
    assert.equal((await mailbox(customer.email)).length, 2, 'Future campaigns are held until due');
    // Advance only this fixture's due time rather than waiting for the scheduled minute.
    await deps.db.promotionalCampaign.update({ where: { id: campaignId }, data: { scheduledFor: await databaseNow(deps.db) } });
    await processPromotionalEmail(deps.db, config, mailer);
    await processPromotionalEmail(deps.db, config, mailer);
    const campaign = await admin.request('admin/campaigns/' + campaignId);
    assert.deepEqual(campaign.deliveryCounts, { queued: 0, sending: 0, accepted: 1, failed: 0, unknown: 0, skipped: 0 });

    const messages = await mailbox(customer.email);
    const sent = messages.filter(message => message.Subject === subject);
    assert.equal(sent.length, 1, 'A scheduled campaign is delivered exactly once');
    const [message] = sent;
    assert.equal(message!.MessageID, 'campaign-' + campaignId + '-' + customer.id + '@' + senderDomain);
    const deliveryPath = 'admin/campaigns/' + campaignId + '/deliveries/';
    const delivery = await admin.request(deliveryPath + customer.id);
    assert.equal(delivery.smtpMessageId, message!.MessageID);
    assert.ok(delivery.resolvedAt);
    assert.deepEqual(Object.keys(delivery).sort(), ['campaignId', 'recipientId', 'resolvedAt', 'smtpMessageId', 'status']);
    await customer.request(deliveryPath + customer.id, 'GET', undefined, 403);
    await admin.request(deliveryPath + artist.id, 'GET', undefined, 404);
    const reminderId = accepted[0]!.id;
    const reminderMessage = reminderMessages.find(item => item.MessageID === 'booking-reminder-' + reminderId + '@' + senderDomain)!;
    const smoke = {
      origin: 'https://api.stagelink.test', webOrigin: config.WEB_ORIGIN, session: admin.session,
      emailReceipts: {
        reminderId, campaignId, recipientId: customer.id, senderDomain: senderDomain!,
        reminderMessageId: '<' + reminderMessage.MessageID + '>', campaignMessageId: message!.MessageID,
      },
    };
    const transport: typeof fetch = (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.origin, smoke.origin);
      return fetch(new URL(url.pathname + url.search, base), init);
    };
    const raw = Buffer.from(await (await mailRequest('message/' + message!.ID + '/raw')).arrayBuffer());
    const rawReminder = Buffer.from(await (await mailRequest('message/' + reminderMessage.ID + '/raw')).arrayBuffer());
    const identity = {
      recipient: customer.email, domain: senderDomain!, selector: 'integration',
      publicKeyPem: signingKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    };
    const releaseEvidence = {
      ...smoke,
      requireSignedEmailEvidence: true,
      reminderSignature: { ...identity, message: rawReminder },
      campaignSignature: { ...identity, message: raw },
    };
    const report = await runCommunicationsSmoke(releaseEvidence, transport);
    const secureSmtp = smtpSecurity(config) !== 'development';
    assert.equal(report.passed, secureSmtp);
    assert.equal(report.checks.find(check => check.check === 'email_reminder_signature_matches_message_id')?.passed, true);
    assert.equal(report.checks.find(check => check.check === 'email_campaign_signature_matches_message_id')?.passed, true);
    assert.equal(report.checks.find(check => check.check === 'smtp_transport_security')?.passed, secureSmtp);
    assert.deepEqual(report.checks.slice(-2), [
      { check: 'email_reminder_matches_inbox_message_id', passed: true, status: 200 },
      { check: 'email_campaign_matches_inbox_message_id', passed: true, status: 200 },
    ]);
    for (const value of [reminderMessage.MessageID, message!.MessageID, admin.session.accessToken, customer.id]) {
      assert.ok(!JSON.stringify(report).includes(value));
    }
    const noNetwork = async () => assert.fail('Invalid signed delivery evidence must not contact the API');
    await assert.rejects(runCommunicationsSmoke({ ...releaseEvidence, reminderSignature: undefined }, noNetwork),
      /requires both original signed messages/);
    await assert.rejects(runCommunicationsSmoke({
      ...releaseEvidence, reminderSignature: { ...releaseEvidence.reminderSignature, recipient: artist.email },
    }, noNetwork), /same sender domain and controlled recipient/);
    const alteredReminder = rawReminder.toString('latin1').replace('Your StageLink booking', 'Your modified booking');
    assert.notEqual(alteredReminder, rawReminder.toString('latin1'));
    for (const wrongMessage of [Buffer.from(alteredReminder, 'latin1'), raw]) {
      const invalid = await runCommunicationsSmoke({
        ...releaseEvidence, reminderSignature: { ...identity, message: wrongMessage },
      }, noNetwork);
      assert.deepEqual(invalid.checks, [{ check: 'email_reminder_signature_matches_message_id', passed: false }]);
    }
    const wrong = await runCommunicationsSmoke({
      ...smoke, emailReceipts: { ...smoke.emailReceipts, senderDomain: 'other.stagelink.test',
        reminderMessageId: reminderMessage.MessageID.replace(senderDomain!, 'other.stagelink.test'),
        campaignMessageId: message!.MessageID.replace(senderDomain!, 'other.stagelink.test') },
    }, transport);
    assert.ok(wrong.checks.slice(-2).every(check => !check.passed));
    const wrongRecipient = await runCommunicationsSmoke({
      ...smoke, emailReceipts: { ...smoke.emailReceipts, recipientId: artist.id,
        campaignMessageId: 'campaign-' + campaignId + '-' + artist.id + '@' + senderDomain },
    }, transport);
    assert.deepEqual(wrongRecipient.checks.at(-1), {
      check: 'email_campaign_matches_inbox_message_id', passed: false, status: 404,
    });
    await deps.db.bookingReminder.update({ where: { id: reminderId }, data: { smtpMessageId: null } });
    const legacy = await runCommunicationsSmoke(smoke, transport);
    assert.equal(legacy.checks.find(check => check.check === 'email_reminder_matches_inbox_message_id')?.passed, false);
    const detail = await (await mailRequest('message/' + message!.ID)).json() as { Text: string };
    assert.ok(detail.Text.includes(campaignBody));
    const headers = raw.toString('utf8').split(/\r?\n\r?\n/, 1)[0]!.replace(/\r?\n[ \t]+/g, ' ');
    assert.match(headers, /^List-Unsubscribe-Post: List-Unsubscribe=One-Click\r?$/im);
    const targetUrl = /^List-Unsubscribe: <([^>]+)>\r?$/im.exec(headers)?.[1];
    assert.ok(targetUrl, 'The delivered campaign contains a one-click unsubscribe URL');
    const unsubscribe = new URL(targetUrl);
    assert.equal(unsubscribe.origin, config.PROMOTIONAL_UNSUBSCRIBE_ORIGIN);
    assert.equal(unsubscribe.pathname, '/api/v1/marketing/unsubscribe');
    const response = await fetch(base + 'marketing/unsubscribe' + unsubscribe.search, {
      method: 'POST', body: new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }), signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 204);
    const preference = await customer.request('me/marketing-preferences');
    assert.deepEqual(preference, { revision: 2, emailOptIn: false });
  } finally {
    mailer.close();
    try {
      const ids = (await Promise.all(users.map(user => mailbox(user.email)))).flat().map(message => message.ID);
      if (ids.length) await mailRequest('messages', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ IDs: ids }),
      });
    } finally {
      try {
        await deps.db.promotionalCampaignRecipient.deleteMany({ where: { campaignId } });
        await deps.db.promotionalCampaign.deleteMany({ where: { id: campaignId } });
        await deps.db.reminderAdminAction.deleteMany({ where: { reminder: { bookingId: { in: bookingIds } } } });
        await deps.db.bookingReminder.deleteMany({ where: { bookingId: { in: bookingIds } } });
        await deps.db.paymentOrder.deleteMany({ where: { bookingId: { in: bookingIds } } });
        await deps.db.booking.deleteMany({ where: { id: { in: bookingIds } } });
        await deps.db.authUser.deleteMany({ where: { id: { in: users.map(user => user.id) } } });
      } finally { await app.close(); }
    }
  }
});
