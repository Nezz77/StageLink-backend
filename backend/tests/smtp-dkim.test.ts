import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { test } from 'node:test';
import nodemailer from 'nodemailer';
import { maxCampaignEmailBytes, verifyCampaignDkim } from '../scripts/campaign-dkim.js';
import { runCommunicationsSmoke } from '../scripts/communications-smoke.js';
import { createMailer } from '../shared/auth-mail.js';
import { readConfig } from '../shared/config.js';
import { promotionalUnsubscribeHeaders } from '../shared/promotional-unsubscribe.js';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privateKey = Buffer.from(keys.privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64');
const sender = 'promo@StageLink.example';
const recipient = 'member@example.test';
const env = {
  AUTH_JWT_SECRET: '01'.repeat(32), AUTH_MAIL_KEY: '02'.repeat(32), PAYOUT_DATA_KEY: '03'.repeat(32),
  DATABASE_URL: 'postgresql://user:password@localhost/test', REDIS_URL: 'redis://localhost:6379',
  SMTP_FROM: sender, PROMOTIONAL_UNSUBSCRIBE_ORIGIN: 'https://api.stagelink.example',
};

test('SMTP signing is optional and rejects partial, malformed or unsuitable settings without printing keys', () => {
  const selector = 'email.2026';
  assert.equal(createMailer(readConfig({ ...env, SMTP_DKIM_SELECTOR: '', SMTP_DKIM_PRIVATE_KEY_BASE64: '' })).dkim, false);
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const invalidPem = Buffer.from('not a private key').toString('base64');
  for (const settings of [
    { SMTP_DKIM_SELECTOR: selector },
    { SMTP_DKIM_PRIVATE_KEY_BASE64: privateKey },
    { SMTP_DKIM_SELECTOR: 'x; b=hidden', SMTP_DKIM_PRIVATE_KEY_BASE64: privateKey },
    { SMTP_DKIM_SELECTOR: selector, SMTP_DKIM_PRIVATE_KEY_BASE64: invalidPem },
    { SMTP_DKIM_SELECTOR: selector, SMTP_DKIM_PRIVATE_KEY_BASE64: Buffer.from(ec).toString('base64') },
  ]) {
    assert.throws(() => readConfig({ ...env, ...settings }), /^Error: Invalid configuration: SMTP_DKIM_(SELECTOR|PRIVATE_KEY_BASE64)$/);
  }
});

test('the configured mailer signs both one-click unsubscribe headers and detects tampering', async () => {
  const config = readConfig({ ...env, SMTP_DKIM_SELECTOR: 'email.2026', SMTP_DKIM_PRIVATE_KEY_BASE64: privateKey });
  const smtp = createMailer(config);
  assert.ok(smtp.options.dkim);
  const stream = nodemailer.createTransport({ streamTransport: true, buffer: true, dkim: smtp.options.dkim });
  const result = await stream.sendMail({
    from: config.SMTP_FROM, to: recipient, subject: 'StageLink fixture',
    messageId: '<campaign-fixture@stagelink.example>',
    text: 'A synthetic campaign email.',
    headers: promotionalUnsubscribeHeaders(config, {
      userId: '539a85c7-012b-4567-8241-123456789abc', email: recipient, consentRevision: 1,
    }),
  });
  assert.ok(Buffer.isBuffer(result.message));
  const raw = result.message.toString('latin1');
  const [block, body] = raw.split('\r\n\r\n', 2);
  assert.ok(block && body);
  const headers = block.replace(/\r\n(?=[ \t])/g, '').split('\r\n');
  const signature = headers.find(line => line.startsWith('DKIM-Signature:'));
  assert.ok(signature);
  const tags = Object.fromEntries(signature.slice('DKIM-Signature:'.length).trim().split(/;\s*/).map(tag => {
    const equals = tag.indexOf('=');
    return [tag.slice(0, equals), tag.slice(equals + 1)];
  }));
  assert.equal(tags.d, 'stagelink.example');
  assert.equal(tags.s, 'email.2026');
  assert.equal(tags.a, 'rsa-sha256');
  assert.equal(tags.c, 'relaxed/relaxed');
  assert.equal(tags.bh, createHash('sha256').update(body, 'latin1').digest('base64'));
  assert.ok(tags.h && tags.b);
  const fields = tags.h.split(':');
  for (const name of ['from', 'to', 'message-id', 'list-unsubscribe', 'list-unsubscribe-post']) assert.ok(fields.includes(name));

  const signatureBytes = Buffer.from(tags.b, 'base64');
  const verifyHeaders = (tampered?: string) => {
    const signed = fields.map(name => {
      const line = headers.findLast(header => header.toLowerCase().startsWith(name + ':'));
      assert.ok(line);
      const value = name === tampered ? 'changed after signing' : line.slice(name.length + 1).trim().replace(/[ \t]+/g, ' ');
      return name + ':' + value;
    });
    const unsignedSignature = signature.slice('DKIM-Signature:'.length).replace(/\bb=[^;]+$/, 'b=').trim().replace(/[ \t]+/g, ' ');
    return verify('RSA-SHA256', Buffer.from([...signed, 'dkim-signature:' + unsignedSignature].join('\r\n'), 'latin1'),
      keys.publicKey, signatureBytes);
  };
  assert.equal(verifyHeaders(), true);
  assert.equal(verifyHeaders('list-unsubscribe'), false);
  assert.equal(verifyHeaders('list-unsubscribe-post'), false);

  const identity = { domain: 'stagelink.example', selector: 'email.2026', recipient };
  const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const verifiedId = '<campaign-fixture@stagelink.example>';
  assert.equal(verifyCampaignDkim(result.message, publicKeyPem, identity), verifiedId);
  assert.equal(verifyCampaignDkim(Buffer.from(raw.replace(/\r\n/g, '\n'), 'latin1'), publicKeyPem, identity), verifiedId);
  for (const altered of [
    raw.replace('A synthetic campaign email.', 'A different campaign email.'),
    raw.replace('campaign-fixture@', 'different-campaign@'),
    raw.replace('To: member@example.test', 'To: different@example.test'),
    raw.replace('List-Unsubscribe=One-Click', 'List-Unsubscribe=Other'),
    raw.replace(/(List-Unsubscribe:(?:\r\n)?[ \t]*<https:\/\/)/i, '$1elsewhere.'),
    raw.replace('q=dns/txt;', 'q=dns/txt; l=0;'),
    'Message-ID: <different@example.test>\r\n' + raw,
    'Authentication-Results: inbox.example.test; dkim=pass\r\n' +
      raw.replace(/^DKIM-Signature:.*(?:\r\n[ \t].*)*\r\n/, ''),
  ]) {
    assert.ok(altered !== raw, 'The fixture must contain the field under test');
    assert.equal(verifyCampaignDkim(Buffer.from(altered, 'latin1'), publicKeyPem, identity), null);
  }
  assert.equal(verifyCampaignDkim(result.message, generateKeyPairSync('rsa', { modulusLength: 2048 })
    .publicKey.export({ type: 'spki', format: 'pem' }).toString(), identity), null);
  assert.equal(verifyCampaignDkim(result.message, publicKeyPem, { ...identity, selector: 'another' }), null);
  assert.equal(verifyCampaignDkim(Buffer.alloc(maxCampaignEmailBytes + 1), publicKeyPem, identity), null);

  const report = await runCommunicationsSmoke({
    origin: 'https://api.example.test', webOrigin: 'https://web.example.test',
    session: { accessToken: 'synthetic.fixture.signature', csrfToken: 'a'.repeat(43) },
    emailReceipts: {
      reminderId: '539a85c7-012b-4567-8241-123456789abc', campaignId: '549a85c7-012b-4567-8241-123456789abc',
      recipientId: '559a85c7-012b-4567-8241-123456789abc',
      reminderMessageId: '<reminder-fixture@stagelink.example>', campaignMessageId: '<different@stagelink.example>',
    },
    campaignSignature: { ...identity, publicKeyPem, message: result.message },
  }, async () => assert.fail('No network requests for a mismatched signed Message-ID'));
  assert.equal(report.passed, false);
  assert.deepEqual(report.checks, [{ check: 'email_campaign_signature_matches_message_id', passed: false }]);
});
