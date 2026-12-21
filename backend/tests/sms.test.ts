import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../shared/config.js';
import { sriLankaMobile, checkedSmsReceipt, smsDigest, TextLk } from '../shared/sms.js';
const base = { AUTH_JWT_SECRET: '01'.repeat(32), AUTH_MAIL_KEY: '02'.repeat(32), PAYOUT_DATA_KEY: '03'.repeat(32), DATABASE_URL: 'postgresql://unused:unused@localhost/test', REDIS_URL: 'redis://localhost:6379' };
const config = readConfig({ ...base, SMS_VERIFICATION_ENABLED: 'true', TEXTLK_TOKEN: 'fixture-token', TEXTLK_SENDER: 'StageLink' });
test('SMS contacts accept only one normalized Sri Lankan mobile and require explicit provider configuration', () => {
    for (const input of ['077 123 4567', '+94 77 123 4567', '94771234567'])
        assert.equal(sriLankaMobile.parse(input), '94771234567');
    for (const input of ['94771234567,94771234568', '+12025550123', '0112345678', '94771234567\nmessage', 'https://example.test'])
        assert.ok(!sriLankaMobile.safeParse(input).success);
    assert.throws(() => readConfig({ ...base, SMS_VERIFICATION_ENABLED: 'true' }));
    assert.throws(() => readConfig({ ...base, SMS_HOURLY_LIMIT: '0' }));
    assert.equal(readConfig(base).SMS_VERIFICATION_ENABLED, 'false');
});
test('SMS receipts bind sender, recipient and provider ID and distinguish accepted from delivered', () => {
    const raw = { status: 'success', data: { uid: 'fixture-1', to: '94771234567', from: 'StageLink', status: 'Queued' } }, target = smsDigest(config, raw.data.to);
    assert.equal(checkedSmsReceipt(raw, config, target).status, 'accepted');
    assert.equal(checkedSmsReceipt({ ...raw, data: { ...raw.data, status: 'Delivered' } }, config, target).status, 'delivered');
    for (const data of [{ ...raw.data, to: '94771234568' }, { ...raw.data, from: 'Other' }, { ...raw.data, uid: 'different' }])
        assert.equal(checkedSmsReceipt({ ...raw, data }, config, target, 'fixture-1').status, 'unknown');
    assert.equal(checkedSmsReceipt({ ...raw, data: { ...raw.data, status: 'unrecognized' } }, config, target).status, 'unknown');
});
test('text.lk uses a fixed HTTPS endpoint and never retries an uncertain send', async (t) => {
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => { calls++; assert.equal(String(input), 'https://app.text.lk/api/v3/sms/send'); assert.equal(init?.method, 'POST'); assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture-token'); assert.equal(init?.redirect, 'error'); throw Error('timeout after possible acceptance'); });
    const result = await new TextLk(config).send({ number: '94771234567', message: 'Synthetic fixture' }, smsDigest(config, '94771234567'));
    assert.equal(result.status, 'unknown');
    assert.equal(calls, 1);
    assert.equal((await new TextLk({ ...config, SMS_VERIFICATION_ENABLED: 'false' }).send({ number: '94771234567', message: 'Synthetic fixture' }, 'unused')).code, 'SMS_DISABLED');
    assert.equal(calls, 1);
});

test('Text.lk queued submissions retain the message ID until a bound receipt confirms delivery', async (t) => {
    const number = '94771234567';
    const providerId = 'queued-fixture';
    const target = smsDigest(config, number);
    const queued = { status: true, data: { sms_id: providerId, recipient: number } };
    const delivered = { status: true, data: { uid: providerId, to: number, from: 'StageLink', status: 'Delivered' } };
    const transport = new TextLk(config);
    const calls: Array<[string, string]> = [];
    let response = Response.json(queued);
    t.mock.method(globalThis, 'fetch', async (input: unknown, init?: RequestInit) => {
        calls.push([String(input), init?.method ?? 'GET']);
        return response;
    });

    assert.deepEqual(await transport.send({ number, message: 'Synthetic fixture' }, target),
        { status: 'accepted', providerId, code: null });
    response = Response.json(queued);
    assert.equal((await transport.read(providerId, target)).status, 'unknown');
    response = Response.json({ ...delivered, data: { ...delivered.data, from: 'Other' } });
    assert.equal((await transport.read(providerId, target)).code, 'PROVIDER_EVIDENCE_MISMATCH');
    response = Response.json(delivered);
    assert.deepEqual(await transport.read(providerId, target), { status: 'delivered', providerId, code: null });
    assert.deepEqual(calls, [
        ['https://app.text.lk/api/v3/sms/send', 'POST'],
        ...Array.from({ length: 3 }, () => ['https://app.text.lk/api/v3/sms/queued-fixture', 'GET']),
    ]);
});

test('Text.lk queued responses must match the submitted recipient and contain a valid lookup ID', async (t) => {
    const number = '94771234567';
    const target = smsDigest(config, number);
    const transport = new TextLk(config);
    const send = () => transport.send({ number, message: 'Synthetic fixture' }, target);
    let response = Response.json({ status: true, data: { sms_id: 'queued-fixture', recipient: '94771234568' } });
    t.mock.method(globalThis, 'fetch', async () => response);

    assert.deepEqual(await send(), { status: 'unknown', providerId: null, code: 'PROVIDER_EVIDENCE_MISMATCH' });
    response = Response.json({ status: true, data: { sms_id: 'invalid/fixture', recipient: number } });
    assert.deepEqual(await send(), { status: 'unknown', providerId: null, code: 'INVALID_PROVIDER_RESPONSE' });
    response = Response.json({ status: false }, { status: 422 });
    assert.deepEqual(await send(), { status: 'failed', providerId: null, code: 'PROVIDER_REJECTED' });
    for (const status of [false, 'error']) {
        response = Response.json({ status, message: 'Rejected' });
        assert.deepEqual(await send(), { status: 'failed', providerId: null, code: 'PROVIDER_REJECTED' });
    }
    const conflicting = { status: false, data: { sms_id: 'conflicting-reference', recipient: number } };
    for (const status of [200, 422]) {
        response = Response.json(conflicting, { status });
        assert.equal((await send()).status, 'unknown');
    }
    response = Response.json({ status: false }, { status: 503 });
    assert.deepEqual(await send(), { status: 'unknown', providerId: null, code: 'PROVIDER_OUTCOME_UNKNOWN' });
});
