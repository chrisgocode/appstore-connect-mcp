import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { runTool, toDefinition } from '../dist/tool.js';
import { apiTools } from '../dist/tools/api.js';
import { appTools } from '../dist/tools/apps.js';
import { purchaseTools } from '../dist/tools/purchases.js';
import { testflightTools } from '../dist/tools/testflight.js';
import { versionTools } from '../dist/tools/versions.js';
import { fakeApple, json } from './helpers.mjs';

const tools = [...appTools, ...versionTools, ...testflightTools, ...purchaseTools, ...apiTools];
const run = (client, name, args = {}) => runTool(tools.find((tool) => tool.name === name), () => client, args);

test('definitions are valid and stay small', () => {
  assert.equal(new Set(tools.map((tool) => tool.name)).size, tools.length);
  for (const tool of tools) {
    assert.match(`mcp__appstore-connect__${tool.name}`, /^[\w-]{1,64}$/);
    for (const name of tool.required ?? []) assert.ok(name in tool.properties, `${tool.name}: ${name}`);
  }
  // Clients that load every definition up front pay for this in every session.
  assert.ok(JSON.stringify(tools.map(toDefinition)).length < 25_000);
});

test('read-only tools send only GET', async (t) => {
  const single = { type: 'x', id: '1', attributes: {}, relationships: { app: { data: { id: '1' } } } };
  const { client, calls } = fakeApple(t, (url) => json({ data: /\/(apps|appStoreVersions|inAppPurchases)\/\w+$/.test(url.pathname) ? single : [] }));
  const args = { appId: '1', versionId: '1', iapId: '1' };
  for (const tool of [...appTools, ...versionTools, ...testflightTools, ...purchaseTools].filter((x) => x.effect === 'read' && x.name !== 'get_sales_data')) {
    await runTool(tool, () => client, Object.fromEntries(Object.entries(args).filter(([name]) => name in (tool.properties ?? {}))));
  }
  assert.ok(calls.length > 10);
  assert.ok(calls.every((call) => call.method === 'GET'));
});

test('missing and unknown arguments never reach Apple', async (t) => {
  const { client, calls } = fakeApple(t);
  await assert.rejects(run(client, 'get_builds'), /Missing argument: appId/);
  await assert.rejects(run(client, 'get_builds', { appId: '' }), /Missing argument: appId/);
  await assert.rejects(run(client, 'get_builds', { appId: '1', app: '1' }), /Unknown argument: app\. Expected: appId/);
  assert.equal(calls.length, 0);
});

const version = (id, platform, versionString, appStoreState, createdDate) => ({ type: 'appStoreVersions', id, attributes: { platform, versionString, appStoreState, createdDate } });

test('apps show the newest version per platform, and the live one while a newer one is in progress', async (t) => {
  const app = (id, versions) => ({
    type: 'apps', id, attributes: { name: `App ${id}`, bundleId: `com.example.${id}`, sku: `sku-${id}`, primaryLocale: 'en-US' },
    relationships: { appStoreVersions: { data: versions.map((v) => ({ type: 'appStoreVersions', id: v })) } },
  });
  const { client } = fakeApple(t, () => json({
    data: [app('1', ['a', 'b', 'c', 'd']), app('2', ['e', 'f']), app('3', [])],
    included: [
      version('a', 'IOS', '1.0', 'READY_FOR_SALE', '2026-01-01T00:00:00-08:00'), version('b', 'IOS', '1.2', 'IN_REVIEW', '2026-03-01T00:00:00-08:00'),
      version('c', 'IOS', '1.1', 'READY_FOR_SALE', '2026-02-01T00:00:00-08:00'), version('d', 'MAC_OS', '1.0', 'PREPARE_FOR_SUBMISSION', '2026-01-01T00:00:00-08:00'),
      version('e', 'IOS', '2.1', 'READY_FOR_SALE', '2026-02-01T00:00:00-08:00'), version('f', 'IOS', '2.0', 'READY_FOR_SALE', '2026-01-01T00:00:00-08:00'),
    ],
  }));
  const text = await run(client, 'list_apps');
  assert.match(text, /App 1 \(com\.example\.1\)\n  App ID: 1\n  SKU: sku-1\n/);
  assert.deepEqual(text.match(/Versions: .*/g), ['Versions: IOS 1.2 IN_REVIEW, IOS 1.1 READY_FOR_SALE, MAC_OS 1.0 PREPARE_FOR_SUBMISSION', 'Versions: IOS 2.1 READY_FOR_SALE', 'Versions: none']);
});

test('sales data uses the vendor number and totals the report', async (t) => {
  const report = [
    'Provider\tProduct Type Identifier\tUnits\tDeveloper Proceeds\tBegin Date\tCurrency of Proceeds',
    'APPLE\t1F\t10\t0\t12/24/2026\tUSD', 'APPLE\tIA1\t3\t0.70\t12/24/2026\tUSD', 'APPLE\tIA1\t-1\t0.70\t12/24/2026\tUSD',
    'APPLE\tIA1\t2\t0.60\t12/24/2026\tEUR', 'APPLE\t3F\t4\t0\t12/24/2026\tUSD', 'APPLE\t7F\t50\t0\t12/24/2026\tUSD', '',
  ].join('\n');
  const { client, calls } = fakeApple(t, () => new Response(gzipSync(report)));
  const text = await run(client, 'get_sales_data', { vendorNumber: '123', date: '2026-12-24' });
  assert.equal(text, 'Sales for 2026-12-24\nProceeds: USD 1.40, EUR 1.20\nUnits (new downloads and purchases): 14\nRedownloads: 4\nUpdates: 50');
  const query = calls[0].url.searchParams;
  assert.deepEqual([query.get('filter[vendorNumber]'), query.get('filter[reportSubType]'), query.get('filter[reportDate]')], ['123', 'SUMMARY', '2026-12-24']);
});

/** A version with a build and one localization, and the given open submissions. */
function review(t, { whatsNew = 'New', build = true, submissions = [], items = [] } = {}) {
  return fakeApple(t, ({ pathname }, { method }) => {
    if (method !== 'GET') return json({ data: { id: 'NEW', attributes: { state: 'WAITING_FOR_REVIEW' } } });
    if (pathname === '/v1/appStoreVersions/V') {
      return json({ data: { id: 'V', attributes: { versionString: '1.0', platform: 'IOS' }, relationships: { app: { data: { id: 'A' } }, ...(build && { build: { data: { id: 'B' } } }) } } });
    }
    if (pathname === '/v1/builds/B') return json({ data: { attributes: { version: '7' } }, included: [{ type: 'preReleaseVersions', attributes: { version: '1.0' } }] });
    if (pathname.endsWith('/appStoreVersionLocalizations')) return json({ data: [{ id: 'L', attributes: { locale: 'en-US', whatsNew } }] });
    if (pathname === '/v1/reviewSubmissions') return json({ data: submissions });
    return json({ data: items });
  });
}
const writes = (calls) => calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.url.pathname}`);

test('submitting for review creates a submission, reuses a draft, and never submits twice', async (t) => {
  let apple = review(t);
  assert.match(await run(apple.client, 'submit_app_store_version_for_review', { versionId: 'V' }), /^Submitted version 1\.0 with build 1\.0 \(7\)/);
  assert.deepEqual(writes(apple.calls), ['POST /v1/reviewSubmissions', 'POST /v1/reviewSubmissionItems', 'PATCH /v1/reviewSubmissions/NEW']);

  apple = review(t, { submissions: [{ id: 'D', attributes: { state: 'READY_FOR_REVIEW' } }] });
  await run(apple.client, 'submit_app_store_version_for_review', { versionId: 'V' });
  assert.deepEqual(writes(apple.calls), ['POST /v1/reviewSubmissionItems', 'PATCH /v1/reviewSubmissions/D']);

  const items = [{ relationships: { appStoreVersion: { data: { id: 'V' } } } }];
  apple = review(t, { submissions: [{ id: 'W', attributes: { state: 'WAITING_FOR_REVIEW' } }], items });
  assert.match(await run(apple.client, 'submit_app_store_version_for_review', { versionId: 'V' }), /^Already submitted/);
  assert.deepEqual(writes(apple.calls), []);
});

test('a version without a build or release notes is not submitted', async (t) => {
  for (const [state, message] of [[{ build: false }, /no build attached/], [{ whatsNew: null }, /What's New is empty for: en-US/]]) {
    const { client, calls } = review(t, state);
    await assert.rejects(run(client, 'submit_app_store_version_for_review', { versionId: 'V' }), message);
    assert.deepEqual(writes(calls), []);
  }
});

test('an in-app purchase that fails halfway reports its ID and what was done', async (t) => {
  const { client } = fakeApple(t, ({ pathname }) => (pathname === '/v2/inAppPurchases' ? json({ data: { id: 'IAP' } }) : json({ errors: [{ code: 'X', detail: 'bad locale' }] }, 409)));
  const args = { appId: '1', name: 'n', productId: 'p', inAppPurchaseType: 'CONSUMABLE', locale: 'xx', displayName: 'd', description: 'e' };
  await assert.rejects(run(client, 'create_in_app_purchase', args), /exists \(ID: IAP\) but is incomplete\. Done: created\.[^]*bad locale/);
});
