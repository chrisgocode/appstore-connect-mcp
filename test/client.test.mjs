import assert from 'node:assert/strict';
import { verify } from 'node:crypto';
import { test } from 'node:test';
import { AppleClient } from '../dist/client.js';
import { fakeApple, json, keys, pem } from './helpers.mjs';

test('the token is valid ES256, and reused until shortly before it expires', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const { client, calls } = fakeApple(t);
  const token = () => calls.at(-1).headers.Authorization.replace('Bearer ', '');
  await client.get('/v1/apps');
  const first = token();
  const [header, payload, signature] = first.split('.');
  assert.ok(verify('sha256', Buffer.from(`${header}.${payload}`), { key: keys.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), { alg: 'ES256', kid: 'K', typ: 'JWT' });
  assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url')), { iss: 'ISSUER', iat: 1_800_000_000, exp: 1_800_001_200, aud: 'appstoreconnect-v1' });
  t.mock.timers.tick(17 * 60_000);
  await client.get('/v1/apps');
  assert.equal(token(), first);
  t.mock.timers.tick(2 * 60_000);
  await client.get('/v1/apps');
  assert.notEqual(token(), first);
});

test('the key may be raw, Base64-encoded or have escaped newlines', () => {
  for (const privateKey of [pem, Buffer.from(pem).toString('base64'), pem.replaceAll('\n', '\\n')]) new AppleClient({ keyId: 'K', issuerId: 'I', privateKey });
  assert.throws(() => new AppleClient({ keyId: 'K', issuerId: 'I', privateKey: 'nonsense' }), /private key is not valid/);
});

test('reads are retried after a server error, writes never', async (t) => {
  let failures = 1;
  const { client, calls } = fakeApple(t, () => (failures-- > 0 ? json({ errors: [] }, 503) : json({ data: 'ok' })));
  assert.deepEqual(await client.get('/v1/apps'), { data: 'ok' });
  assert.equal(calls.length, 2);
  failures = 1;
  await assert.rejects(client.json('POST', '/v1/apps', {}), /error 503/);
  assert.equal(calls.length, 3);
});

test('a spent hourly quota is not retried and is explained', async (t) => {
  const { client, calls } = fakeApple(t, () => json({ errors: [{ code: 'RATE_LIMIT_EXCEEDED', detail: 'x' }] }, 429, { 'x-rate-limit': 'user-hour-lim:3600;user-hour-rem:0;' }));
  await assert.rejects(client.get('/v1/apps'), /RATE_LIMIT_EXCEEDED[^]*rolling hour \(user-hour-lim:3600/);
  assert.equal(calls.length, 1);
});

test('a write without a response warns that it may have been applied', async (t) => {
  const { client } = fakeApple(t, () => { throw new TypeError('fetch failed'); });
  await assert.rejects(client.json('POST', '/v1/apps', {}), /may have been applied/);
});

test('errors name every field Apple complains about', async (t) => {
  const { client } = fakeApple(t, () => json({ errors: [{ code: 'A', detail: 'first', source: { pointer: '/data/x' } }, { code: 'B', title: 'second' }] }, 409));
  await assert.rejects(client.json('PATCH', '/v1/apps/1', {}), { status: 409, message: 'App Store API error 409\nA: first (/data/x)\nB: second' });
});
