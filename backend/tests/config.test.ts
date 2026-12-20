import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { createApp } from '../api/src/app.js';
import { isWebOrigin, readConfig } from '../shared/config.js';
import { MediaStore } from '../shared/media-store.js';
const valid = { AUTH_JWT_SECRET: '01'.repeat(32), AUTH_MAIL_KEY: '02'.repeat(32), PAYOUT_DATA_KEY: '03'.repeat(32), DATABASE_URL: 'postgresql://user:secret@localhost/db', REDIS_URL: 'redis://localhost:6379' };
test('configuration rejects missing, malformed and unsafe settings without leaking secrets', () => {
  assert.throws(() => readConfig({}), /DATABASE_URL, REDIS_URL/);
  for (const extra of [{ PORT: '0' }, { PORT: 'invalid' }, { DATABASE_URL: 'https://user:secret@example.com' }, { WEB_ORIGIN: '*' }, { WEB_ORIGIN: 'http://localhost:3000/path' }]) {
    assert.throws(() => readConfig({ ...valid, ...extra }), error =>
      error instanceof Error && error.message.startsWith('Invalid configuration:') && !error.message.includes('secret'));
  }
  assert.equal(readConfig(valid).PORT, 4000);
  assert.throws(()=>readConfig({...valid,PAYOUT_DATA_KEY:valid.AUTH_MAIL_KEY}));
  assert.throws(()=>readConfig({...valid,PAYOUT_DATA_KEY:valid.AUTH_JWT_SECRET}));
});

test('PayHere sandbox requires all three settings and an HTTPS webhook path', () => {
  const sandbox = {
    PAYHERE_SANDBOX_MERCHANT_ID: '1210000',
    PAYHERE_SANDBOX_MERCHANT_SECRET: 'test-only',
    PAYHERE_SANDBOX_NOTIFY_URL: 'https://stage.test/api/v1/payments/webhooks/payhere',
  };
  assert.equal(readConfig({ ...valid, ...sandbox }).PAYHERE_SANDBOX_MERCHANT_ID, '1210000');
  assert.throws(() => readConfig({ ...valid, ...sandbox, PAYHERE_SANDBOX_MERCHANT_SECRET: '' }));
  assert.throws(() => readConfig({ ...valid, ...sandbox, PAYHERE_SANDBOX_NOTIFY_URL: 'http://localhost:4000/api/v1/payments/webhooks/payhere' }));
  assert.equal(readConfig({ ...valid, PAYHERE_SANDBOX_MERCHANT_ID: '' }).PAYHERE_SANDBOX_MERCHANT_ID, undefined);
});

test('a second web origin requires an exact HTTPS origin', () => {
  const config = readConfig({ ...valid, WEB_ADDITIONAL_ORIGIN: 'https://preview.stagelink.test' });
  assert.ok(isWebOrigin(config, 'http://localhost:3000'));
  assert.ok(isWebOrigin(config, 'https://preview.stagelink.test'));
  assert.equal(isWebOrigin(config, 'https://other.stagelink.test'), false);
  assert.equal(isWebOrigin(config, undefined), false);
  for (const origin of ['*', 'https://*.stagelink.test', 'http://preview.stagelink.test', 'https://preview.stagelink.test/path']) {
    assert.throws(() => readConfig({ ...valid, WEB_ADDITIONAL_ORIGIN: origin }), /WEB_ADDITIONAL_ORIGIN/);
  }
});

test('Stripe requires paired test-mode configuration', () => {
  const stripe = { STRIPE_TEST_SECRET_KEY: 'sk_test_fixture', STRIPE_TEST_WEBHOOK_SECRET: 'whsec_fixture' };
  assert.equal(readConfig({ ...valid, ...stripe }).STRIPE_TEST_SECRET_KEY, stripe.STRIPE_TEST_SECRET_KEY);
  assert.throws(() => readConfig({ ...valid, ...stripe, STRIPE_TEST_SECRET_KEY: 'sk_live_fixture' }));
  assert.throws(() => readConfig({ ...valid, STRIPE_TEST_SECRET_KEY: 'sk_test_fixture' }));
});

test('the Text.lk demo sender is blocked for verification and production SMS', () => {
  const production = { ...valid, NODE_ENV: 'production', MEDIA_DRIVER: 'aws', WEB_ORIGIN: 'https://stage.example' };
  const demo = { TEXTLK_TOKEN: 'fixture-token', TEXTLK_SENDER: 'TextLKDemo' };
  assert.equal(readConfig({ ...production, ...demo }).TEXTLK_SENDER, 'TextLKDemo');

  for (const flag of ['SMS_VERIFICATION_ENABLED', 'BOOKING_SMS_REMINDERS', 'PROMOTIONAL_SMS_DELIVERY'] as const) {
    const enabled = { ...demo, [flag]: 'true' };
    assert.throws(() => readConfig({ ...production, ...enabled }), /^Error: Invalid configuration: TEXTLK_SENDER$/);
    assert.throws(() => readConfig({ ...production, ...enabled, TEXTLK_SENDER: 'textlkdemo ' }), /TEXTLK_SENDER/);
    assert.throws(() => readConfig({ ...production, ...enabled, TEXTLK_TOKEN: '' }), new RegExp(flag));
    assert.equal(readConfig({ ...production, ...enabled, TEXTLK_SENDER: 'StageLink' })[flag], 'true');
    if (flag === 'SMS_VERIFICATION_ENABLED') {
      assert.throws(() => readConfig({ ...valid, ...enabled }), /TEXTLK_SENDER/);
      assert.throws(() => readConfig({ ...valid, ...enabled, NODE_ENV: 'test' }), /TEXTLK_SENDER/);
      assert.equal(readConfig({ ...valid, ...enabled, TEXTLK_SENDER: 'StageLink' })[flag], 'true');
    } else {
      assert.equal(readConfig({ ...valid, ...enabled })[flag], 'true');
    }
  }
});

test('booking document issuer requires an explicit registered name and address', () => {
  const issuer = { legalName: 'Example Stage Services', registeredAddress: 'Example Road, Colombo',
    registrationNumber: 'REG-FIXTURE', taxRegistration: 'TAX-FIXTURE' };
  const read = (value: string) => readConfig({ ...valid, BOOKING_DOCUMENT_ISSUER: value }).BOOKING_DOCUMENT_ISSUER;
  assert.equal(read(''), undefined);
  assert.deepEqual(read(JSON.stringify(issuer)), issuer);
  for (const invalid of ['{', 'null', JSON.stringify({ legalName: issuer.legalName }),
    JSON.stringify({ ...issuer, registeredAddress: ' ' }), JSON.stringify({ ...issuer, legalName: 'Line\nbreak' }),
    JSON.stringify({ ...issuer, unknown: 'Do not log this value' })]) {
    assert.throws(() => read(invalid), error => error instanceof Error && /BOOKING_DOCUMENT_ISSUER/.test(error.message) &&
      !error.message.includes('Do not log this value'));
  }
});

test('reverse proxy configuration accepts only exact IP addresses', () => {
  assert.deepEqual(readConfig(valid).TRUSTED_PROXY_IPS, []);
  assert.deepEqual(readConfig({ ...valid, TRUSTED_PROXY_IPS: ' 192.0.2.1, 2001:db8::1 ' }).TRUSTED_PROXY_IPS,
    ['192.0.2.1', '2001:db8::1']);
  for (const value of ['true', '1', 'loopback', 'localhost', '192.0.2.0/24', '127.0.0.1,']) {
    assert.throws(() => readConfig({ ...valid, TRUSTED_PROXY_IPS: value }), /TRUSTED_PROXY_IPS/);
  }
});

test('the API uses forwarded client addresses only along its configured proxy chain', async () => {
  const chain = '203.0.113.8, 192.0.2.7';
  for (const [setting, expected] of [
    ['', '127.0.0.1'],
    ['127.0.0.2', '127.0.0.1'],
    ['127.0.0.1', '192.0.2.7'],
    ['127.0.0.1,192.0.2.7', '203.0.113.8'],
  ]) {
    const config = readConfig({ ...valid, NODE_ENV: 'test', TRUSTED_PROXY_IPS: setting });
    const { app } = await createApp(config);
    try {
      app.getHttpAdapter().getInstance().get('/client-address-fixture', (req: Request, res: Response) =>
        res.json({ address: req.ip }));
      await app.listen(0, '127.0.0.1');
      const url = (await app.getUrl()) + '/client-address-fixture';
      const request = (headers?: HeadersInit) => fetch(url, { headers, signal: AbortSignal.timeout(3000) });
      const direct = await request();
      assert.equal(direct.status, 200);
      assert.deepEqual(await direct.json(), { address: '127.0.0.1' });
      const throughProxy = await request({ 'X-Forwarded-For': chain });
      assert.equal(throughProxy.status, 200);
      assert.deepEqual(await throughProxy.json(), { address: expected });
    } finally {
      await app.close();
    }
  }
});

test('production storage supports private R2 without changing the AWS encryption request', async () => {
  const env = { ...valid, NODE_ENV: 'production', WEB_ORIGIN: 'https://stage.example' };
  const endpoint = 'https://' + 'a'.repeat(32) + '.r2.cloudflarestorage.com';
  assert.throws(() => readConfig(env), /MEDIA_DRIVER/);
  for (const invalid of [undefined, endpoint.replace('https:', 'http:'), endpoint + '.example', endpoint + '/bucket', 'https://127.0.0.1']) {
    assert.throws(() => readConfig({ ...env, MEDIA_DRIVER: 'r2', S3_ENDPOINT: invalid }), /S3_ENDPOINT/);
  }
  const cloud = readConfig({ ...env, MEDIA_DRIVER: 'r2', S3_ENDPOINT: endpoint });
  for (const [config, expectedEncryption] of [[cloud, undefined], [readConfig({ ...env, MEDIA_DRIVER: 'aws' }), 'AES256']] as const) {
    const media = new MediaStore(config);
    try {
      media.client.middlewareStack.add(() => async args => {
        assert.deepEqual(args.input, {
          Bucket: config.S3_BUCKET, Body: Buffer.from('sample'), Key: 'fixture', ContentType: 'text/plain',
          CacheControl: 'private, no-store', ...(expectedEncryption ? { ServerSideEncryption: expectedEncryption } : {}),
        });
        return { response: {}, output: { $metadata: {} } };
      }, { step: 'initialize', name: 'captureFixtureWrite' });
      await media.put('fixture', Buffer.from('sample'), 'text/plain');
      if (config.MEDIA_DRIVER === 'r2') {
        assert.equal(await media.client.config.region(), 'auto');
        assert.equal(media.client.config.forcePathStyle, true);
      }
    } finally {
      media.close();
    }
  }
});
