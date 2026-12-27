/** Finds the App Store Connect API key, asking for as few settings as possible. */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Credentials } from './client.js';

/** Where Apple's own command-line tools look for keys, under the home directory. */
const KEY_FOLDER = '.appstoreconnect/private_keys';
const KEY_FILE = /^AuthKey_(\w+)\.p8$/;

export function loadCredentials(env: NodeJS.ProcessEnv = process.env, home = homedir()): Credentials {
  const setting = (name: string) => env[name]?.trim() || undefined;
  const issuerId = setting('APPLE_ISSUER_ID');
  if (!issuerId) throw new Error('Set APPLE_ISSUER_ID. It is shown above the list of keys in App Store Connect, under Users and Access > Integrations.');

  const contents = setting('APPLE_PRIVATE_KEY');
  let keyId = setting('APPLE_KEY_ID');
  if (contents) {
    if (!keyId) throw new Error('Set APPLE_KEY_ID to the ID of the key in APPLE_PRIVATE_KEY.');
    return { issuerId, keyId, privateKey: contents };
  }

  const path = setting('APPLE_PRIVATE_KEY_PATH')?.replace(/^~(?=[/\\])/, home) ?? findKey(join(home, KEY_FOLDER), keyId);
  if (!existsSync(path)) throw new Error(`There is no key file at ${path}.`);
  keyId ??= basename(path).match(KEY_FILE)?.[1]; // Apple names the file after the key
  if (!keyId) throw new Error(`Set APPLE_KEY_ID, or give ${path} its original name, AuthKey_<key ID>.p8.`);
  return { issuerId, keyId, privateKey: readFileSync(path, 'utf8') };
}

function findKey(folder: string, keyId?: string): string {
  if (keyId) return join(folder, `AuthKey_${keyId}.p8`);
  const files = existsSync(folder) ? readdirSync(folder).filter((name) => KEY_FILE.test(name)) : [];
  if (files.length === 1) return join(folder, files[0]);
  throw new Error(
    files.length
      ? `${folder} has several keys. Set APPLE_KEY_ID to one of: ${files.map((name) => name.match(KEY_FILE)![1]).join(', ')}.`
      : `No API key found. Move the AuthKey_<key ID>.p8 file you downloaded from App Store Connect to ${folder}, or set APPLE_PRIVATE_KEY_PATH.`,
  );
}
