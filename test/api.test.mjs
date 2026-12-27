import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { describe, findOperation, search, title } from '../dist/operations.js';
import { runTool } from '../dist/tool.js';
import { apiTools } from '../dist/tools/api.js';
import { fakeApple, json } from './helpers.mjs';
import cases from './search-cases.mjs';

const { operations } = JSON.parse(readFileSync(new URL('../operations.json', import.meta.url), 'utf8'));
const run = (client, name, args) => runTool(apiTools.find((tool) => tool.name === name), () => client, args);

test('every operation is found by its own path and can be described', () => {
  assert.ok(operations.length > 1300);
  for (const op of operations) {
    assert.equal(title(findOperation(op.method, op.path.replace('{id}', 'abc123'))), title(op));
    assert.ok(describe(op).startsWith(title(op)));
  }
});

test('search finds what people ask for', () => {
  const known = new Set(operations.map(title));
  let top3 = 0;
  const missed = [];
  for (const [query, ...wanted] of cases) {
    for (const op of wanted) assert.ok(known.has(op), `${op} is not in the API`);
    const rank = search(query, { limit: 12 }).findIndex((op) => wanted.includes(title(op)));
    if (rank >= 0 && rank < 3) top3++;
    if (rank < 0) missed.push(query);
  }
  assert.ok(top3 / cases.length >= 0.9, `only ${top3} of ${cases.length} in the top 3`);
  assert.ok(missed.length <= 2, `not found: ${missed.join('; ')}`);
});

test('search_api details the best matches and describe_api the rest', async () => {
  const found = await run(null, 'search_api', { query: 'create a beta group' });
  assert.match(found, /^POST \/v1\/betaGroups - Create a beta group\.\nbody: \{ data: \{ type: "betaGroups"/);
  assert.match(await run(null, 'describe_api', { operations: ['GET /v1/reviewSubmissions', 'GET /v1/nope'] }), /filter\[app\] \(required\)[^]*no GET \/v1\/nope/);
  assert.match(await run(null, 'search_api', { query: 'zzzz' }), /No matching/);
});

test('queries reach Apple the same way however they are written', async (t) => {
  const { client, calls } = fakeApple(t);
  for (const args of [
    { path: '/v1/builds', query: { 'filter[app]': ['1', '2'], 'exists[usesNonExemptEncryption]': false, limit: 5 } },
    { path: '/v1/builds', query: { filter: { app: ['1', '2'] }, exists: { usesNonExemptEncryption: false }, limit: 5 } },
    { path: '/v1/builds?filter[app]=1,2&exists[usesNonExemptEncryption]=false&limit=5' },
    { path: 'https://api.appstoreconnect.apple.com/v1/builds?filter%5Bapp%5D=1%2C2&exists%5BusesNonExemptEncryption%5D=false&limit=5' },
  ]) {
    await run(client, 'read_api', args);
    const { url } = calls.at(-1);
    assert.equal(url.pathname, '/v1/builds');
    assert.deepEqual(Object.fromEntries(url.searchParams), { 'filter[app]': '1,2', 'exists[usesNonExemptEncryption]': 'false', limit: '5' });
  }
});

test('requests Apple would misread are stopped, with what to do instead', async (t) => {
  const { client, calls } = fakeApple(t);
  const rejects = (name, args, message) => assert.rejects(run(client, name, args), message);
  await rejects('read_api', { path: '/v1/builds', query: { 'filter[application]': '1' } }, /Unknown query parameter: filter\[application\][^]*filter\[app\]/);
  await rejects('read_api', { path: '/v1/reviewSubmissions' }, /Missing query parameter: filter\[app\]/);
  await rejects('read_api', { path: '/v1/apps/{id}/builds' }, /real ID/);
  await rejects('read_api', { path: '/v1/app/1/builds' }, /no GET \/v1\/app\/1\/builds[^]*GET \/v1\/apps\/\{id\}\/builds/);
  await rejects('write_api', { method: 'DELETE', path: '/v1/apps/1' }, /does not support DELETE. It supports GET, PATCH/);
  await rejects('write_api', { method: 'GET', path: '/v1/apps' }, /read_api/);
  await rejects('write_api', { method: 'POST', path: '/v1/betaGroups' }, /Missing body[^]*isInternalGroup/);
  for (const id of ['', '.', '..', '%2e%2E']) await rejects('write_api', { method: 'DELETE', path: `/v1/betaGroups/${id}` }, /Apple's API has no/);
  await rejects('read_api', { path: '/v1/apps', querry: {} }, /Unknown argument: querry/);
  assert.equal(calls.length, 0);
});

test('write_api sends the body, also when it arrives as a JSON string', async (t) => {
  const { client, calls } = fakeApple(t, () => new Response(null, { status: 204 }));
  const body = { data: { type: 'betaGroups', id: '1', attributes: { name: 'x' } } };
  for (const sent of [body, JSON.stringify(body)]) {
    assert.equal(await run(client, 'write_api', { method: 'PATCH', path: '/v1/betaGroups/1', body: sent }), 'Done (204).');
    assert.equal(calls.at(-1).method, 'PATCH');
    assert.deepEqual(JSON.parse(calls.at(-1).body), body);
  }
});

const page = (id, next) => json({
  data: [{ type: 'builds', id, links: { self: 'x' }, relationships: { icons: { links: {} }, app: { data: { type: 'apps', id: '9' }, links: {} } } }],
  included: [{ type: 'apps', id: '9' }],
  links: { self: 'x', ...(next && { next: `https://api.appstoreconnect.apple.com/v1/builds?cursor=${next}` }) },
});

test('responses lose link boilerplate and expose the next cursor', async (t) => {
  const { client } = fakeApple(t, () => page('1', 'AA.BB'));
  assert.deepEqual(JSON.parse(await run(client, 'read_api', { path: '/v1/builds' })), {
    data: [{ type: 'builds', id: '1', relationships: { app: { data: { type: 'apps', id: '9' } } } }], included: [{ type: 'apps', id: '9' }], nextCursor: 'AA.BB',
  });
});

test('allPages follows the cursor and keeps the filters', async (t) => {
  const { client, calls } = fakeApple(t, (url) => (url.searchParams.get('cursor') ? page('2') : page('1', 'Z')));
  const result = JSON.parse(await run(client, 'read_api', { path: '/v1/builds', query: { 'filter[app]': '9' }, allPages: true }));
  assert.deepEqual(result.data.map((b) => b.id), ['1', '2']);
  assert.deepEqual([result.count, result.included.length, result.nextCursor], [2, 1, undefined]);
  assert.deepEqual(calls.map((c) => c.url.search), ['?filter%5Bapp%5D=9&limit=200', '?filter%5Bapp%5D=9&limit=200&cursor=Z']);
});

test('gzip reports are unpacked', async (t) => {
  const { client, calls } = fakeApple(t, () => new Response(gzipSync('a\tb'), { headers: { 'content-type': 'application/a-gzip' } }));
  const query = { 'filter[vendorNumber]': '1', 'filter[reportType]': 'SALES', 'filter[reportSubType]': 'SUMMARY', 'filter[frequency]': 'DAILY' };
  assert.equal(await run(client, 'read_api', { path: '/v1/salesReports', query }), 'a\tb');
  assert.equal(calls[0].headers.Accept, 'application/a-gzip');
});

test('upload_asset sends each part to Apple and nowhere else', async (t) => {
  const { client, calls } = fakeApple(t, () => new Response(''));
  const filePath = new URL('../package.json', import.meta.url).pathname;
  const size = readFileSync(filePath).length;
  const op = (url, offset, length) => ({ method: 'PUT', url, offset, length, requestHeaders: [{ name: 'X', value: 'y' }] });
  const apple = 'https://store-1.blobstore.apple.com/a';
  const result = JSON.parse(await run(client, 'upload_asset', { filePath, uploadOperations: [op(apple, 0, 10), op(apple, 10, size - 10)] }));
  assert.deepEqual(calls.map((c) => [c.url.href, c.headers, c.body.length]), [[apple, { X: 'y' }, 10], [apple, { X: 'y' }, size - 10]]);
  assert.equal(result.fileSize, size);
  for (const url of ['https://evil.com/a', 'https://evilapple.com/', 'http://a.apple.com/']) {
    await assert.rejects(run(client, 'upload_asset', { filePath, uploadOperations: [op(url, 0, 1)] }), /Not an Apple/);
  }
  assert.equal(calls.length, 2);
});
