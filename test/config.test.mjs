import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadCredentials } from '../dist/config.js';

const home = (t, ...keys) => {
  const dir = mkdtempSync(join(tmpdir(), 'asc-home-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const folder = join(dir, '.appstoreconnect/private_keys');
  mkdirSync(folder, { recursive: true });
  for (const key of keys) writeFileSync(join(folder, `AuthKey_${key}.p8`), `key ${key}`);
  return dir;
};
const APPLE_ISSUER_ID = 'I';

test('the issuer ID is enough when the key is in the standard folder', (t) => {
  assert.deepEqual(loadCredentials({ APPLE_ISSUER_ID }, home(t, 'ABC123')), { issuerId: 'I', keyId: 'ABC123', privateKey: 'key ABC123' });
});

test('the key ID chooses between several keys', (t) => {
  const dir = home(t, 'ONE', 'TWO');
  assert.throws(() => loadCredentials({ APPLE_ISSUER_ID }, dir), /several keys. Set APPLE_KEY_ID to one of: ONE, TWO/);
  assert.equal(loadCredentials({ APPLE_ISSUER_ID, APPLE_KEY_ID: 'TWO' }, dir).privateKey, 'key TWO');
});

test('the key can be elsewhere, or passed as text', (t) => {
  const dir = home(t);
  writeFileSync(join(dir, 'AuthKey_XYZ.p8'), 'key XYZ');
  writeFileSync(join(dir, 'renamed.p8'), 'key');
  assert.deepEqual(loadCredentials({ APPLE_ISSUER_ID, APPLE_PRIVATE_KEY_PATH: '~/AuthKey_XYZ.p8' }, dir), { issuerId: 'I', keyId: 'XYZ', privateKey: 'key XYZ' });
  assert.throws(() => loadCredentials({ APPLE_ISSUER_ID, APPLE_PRIVATE_KEY_PATH: join(dir, 'renamed.p8') }, dir), /Set APPLE_KEY_ID, or give/);
  assert.deepEqual(loadCredentials({ APPLE_ISSUER_ID, APPLE_KEY_ID: 'K', APPLE_PRIVATE_KEY: 'text' }, dir), { issuerId: 'I', keyId: 'K', privateKey: 'text' });
});

test('every missing piece says how to get it', (t) => {
  const dir = home(t);
  assert.throws(() => loadCredentials({}, dir), /Set APPLE_ISSUER_ID.*Integrations/);
  assert.throws(() => loadCredentials({ APPLE_ISSUER_ID: ' ' }, dir), /Set APPLE_ISSUER_ID/);
  assert.throws(() => loadCredentials({ APPLE_ISSUER_ID }, dir), /No API key found. Move the AuthKey_/);
  assert.throws(() => loadCredentials({ APPLE_ISSUER_ID, APPLE_PRIVATE_KEY_PATH: '/nope.p8' }, dir), /no key file at \/nope.p8/);
  assert.throws(() => loadCredentials({ APPLE_ISSUER_ID, APPLE_PRIVATE_KEY: 'text' }, dir), /Set APPLE_KEY_ID/);
});
