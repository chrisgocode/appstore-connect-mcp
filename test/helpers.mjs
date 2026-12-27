import { generateKeyPairSync } from 'node:crypto';
import { AppleClient } from '../dist/client.js';

export const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
export const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
export const pem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });

/** A client whose requests go to respond(url, init) instead of Apple, and are recorded. */
export function fakeApple(t, respond = () => json({ data: [] })) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    calls.push({ url: new URL(url), ...init });
    return respond(new URL(url), init);
  });
  return { calls, client: new AppleClient({ keyId: 'K', issuerId: 'ISSUER', privateKey: pem }) };
}
