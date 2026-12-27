/** Apps, bundle IDs, customer reviews, sales and sandbox testers. */

import { gunzipSync } from 'node:zlib';
import type { AppleClient } from '../client.js';
import { appId, boolean, lines, listOr, string, type Tool } from '../tool.js';

export const appTools: Tool[] = [
  {
    name: 'list_apps',
    description: 'List all apps with their app ID, bundle ID, SKU, and the newest and live version per platform',
    effect: 'read',
    run: async (client) => {
      const { data, included } = await client.get(`/v1/apps?limit=200&${WITH_VERSIONS}`);
      return listOr(data.map((app: any) => describeApp(app, included)), 'There are no apps.');
    },
  },
  {
    name: 'get_app_info',
    description: 'Get the bundle ID, SKU, primary language, and the newest and live version per platform of one app',
    properties: { appId },
    required: ['appId'],
    effect: 'read',
    run: async (client, args) => {
      const { data, included } = await client.get(`/v1/apps/${args.appId}?${WITH_VERSIONS}`);
      return describeApp(data, included);
    },
  },
  {
    name: 'list_bundle_ids',
    description: 'List registered bundle IDs with their capabilities and whether each has an app record. App records can only be created on the App Store Connect website.',
    properties: { identifier: string('Optional exact bundle ID, e.g. com.example.app') },
    effect: 'read',
    run: async (client, { identifier }) => {
      const filter = identifier ? `&filter[identifier]=${encodeURIComponent(identifier)}` : '';
      const [bundleIds, apps] = await Promise.all([
        client.get(`/v1/bundleIds?limit=200&include=bundleIdCapabilities&limit[bundleIdCapabilities]=50${filter}`),
        client.get('/v1/apps?limit=200&fields[apps]=name,bundleId'),
      ]);
      const capabilities = new Map((bundleIds.included ?? []).map((c: any) => [c.id, c.attributes?.capabilityType]));
      return listOr(
        bundleIds.data.filter((b: any) => !identifier || b.attributes.identifier === identifier).map((b: any) => {
          const app = apps.data.find((x: any) => x.attributes.bundleId === b.attributes.identifier);
          const enabled = (b.relationships?.bundleIdCapabilities?.data ?? []).map((c: any) => capabilities.get(c.id));
          return lines(
            `${b.attributes.identifier} (${b.attributes.name}, ${b.attributes.platform})`,
            `  ID: ${b.id}`,
            `  App record: ${app ? `${app.attributes.name} (${app.id})` : 'none'}`,
            `  Capabilities: ${enabled.join(', ') || 'none'}`,
          );
        }),
        'No matching bundle IDs.',
      );
    },
  },
  {
    name: 'create_bundle_id',
    description: 'Register a new bundle ID, optionally with Sign in with Apple as a primary App ID. Creating an app record for it still needs the App Store Connect website.',
    properties: { identifier: string('e.g. com.example.app'), name: string('Letters, digits and spaces only'), signInWithApple: boolean() },
    required: ['identifier', 'name'],
    effect: 'write',
    run: async (client, { identifier, name, signInWithApple }) => {
      const { data } = await client.json('POST', '/v1/bundleIds', { data: { type: 'bundleIds', attributes: { identifier, name, platform: 'IOS' } } });
      if (signInWithApple) {
        await client.json('POST', '/v1/bundleIdCapabilities', {
          data: {
            type: 'bundleIdCapabilities',
            attributes: { capabilityType: 'APPLE_ID_AUTH', settings: [{ key: 'APPLE_ID_AUTH_APP_CONSENT', options: [{ key: 'PRIMARY_APP_CONSENT', enabled: true }] }] },
            relationships: { bundleId: { data: { type: 'bundleIds', id: data.id } } },
          },
        });
      }
      return `Registered ${identifier}. ID: ${data.id}`;
    },
  },
  {
    name: 'get_customer_reviews',
    description: 'Get the newest App Store reviews of an app, with rating, territory and full text',
    properties: { appId, limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Default 50' } },
    required: ['appId'],
    effect: 'read',
    run: async (client, args) => {
      const { data } = await client.get(`/v1/apps/${args.appId}/customerReviews?limit=${args.limit ?? 50}&sort=-createdDate`);
      return listOr(data.map(({ id, attributes: r }: any) => lines(
        `${r.rating}/5 ${r.title ?? 'Untitled'} (${r.reviewerNickname}, ${r.territory}, ${day(r.createdDate)})`,
        r.body && `  ${r.body}`,
        `  ID: ${id}`,
      )), 'No reviews.');
    },
  },
  {
    name: 'get_sales_data',
    description: 'Get proceeds, units, redownloads and updates for one day, across all apps',
    properties: {
      date: string('YYYY-MM-DD. Defaults to the latest report.'),
      vendorNumber: string('From Payments and Financial Reports. Optional if APPLE_VENDOR_NUMBER is set.'),
    },
    effect: 'read',
    run: async (client, { date, vendorNumber = process.env.APPLE_VENDOR_NUMBER?.trim() }) => {
      if (!vendorNumber) {
        throw new Error('A vendor number is required. Find it in App Store Connect under Payments and Financial Reports, then pass vendorNumber or set APPLE_VENDOR_NUMBER.');
      }
      const query = new URLSearchParams({
        'filter[frequency]': 'DAILY', 'filter[reportType]': 'SALES', 'filter[reportSubType]': 'SUMMARY', 'filter[vendorNumber]': vendorNumber,
        ...(date && { 'filter[reportDate]': date }),
      });
      const response = await client.send('GET', `/v1/salesReports?${query}`, { accept: 'application/a-gzip' });
      const sales = parseSalesReport(gunzipSync(Buffer.from(await response.arrayBuffer())).toString('utf8'));
      const proceeds = Object.entries(sales.proceeds).map(([currency, amount]) => `${currency} ${amount.toFixed(2)}`).join(', ');
      return lines(
        `Sales for ${sales.date}`,
        `Proceeds: ${proceeds || 'none'}`,
        `Units (new downloads and purchases): ${sales.units}`,
        `Redownloads: ${sales.redownloads}`,
        `Updates: ${sales.updates}`,
      );
    },
  },
  {
    name: 'list_sandbox_testers',
    description: 'List the Sandbox Apple Accounts used to test purchases. New ones can only be created on the App Store Connect website.',
    effect: 'read',
    run: async (client) => {
      const { data } = await client.get('/v2/sandboxTesters?limit=200');
      return listOr(data.map(({ id, attributes: t }: any) =>
        `${t.acAccountName} (${t.territory ?? 'no territory'}), interrupt purchases: ${t.interruptPurchases ?? false}, ID: ${id}`), 'There are no sandbox testers.');
    },
  },
];

export const day = (date: string | undefined) => date?.slice(0, 10) ?? 'unknown date';

// Apps carry no status themselves, so their versions are requested along with them.
const WITH_VERSIONS = 'include=appStoreVersions&limit[appStoreVersions]=50';

/** Shows, per platform, the newest version, and the live one if the newest is not live yet. */
export function describeApp(app: any, included: any[] = []): string {
  const ids = new Set((app.relationships?.appStoreVersions?.data ?? []).map((v: any) => v.id));
  const versions = included
    .filter((v) => v.type === 'appStoreVersions' && ids.has(v.id))
    .map((v) => v.attributes)
    .sort((a, b) => Date.parse(b.createdDate) - Date.parse(a.createdDate));
  const shown = [...new Set(versions.map((v) => v.platform))].flatMap((platform) => {
    const [newest, ...older] = versions.filter((v) => v.platform === platform);
    // Apple leaves replaced versions in READY_FOR_SALE, so only the newest of those is live.
    const live = newest.appStoreState === 'READY_FOR_SALE' ? undefined : older.find((v) => v.appStoreState === 'READY_FOR_SALE');
    return live ? [newest, live] : [newest];
  });
  return lines(
    `${app.attributes.name} (${app.attributes.bundleId})`,
    `  App ID: ${app.id}`,
    `  SKU: ${app.attributes.sku}`,
    `  Primary language: ${app.attributes.primaryLocale}`,
    `  Versions: ${shown.map((v) => `${v.platform} ${v.versionString} ${v.appStoreState}`).join(', ') || 'none'}`,
  );
}

/** Totals a tab-separated SALES / SUMMARY report. Proceeds are per currency, as Apple reports each sale in its own. */
export function parseSalesReport(report: string) {
  const [header, ...rows] = report.split(/\r?\n/).filter((line) => line.trim()).map((line) => line.split('\t'));
  const column = (name: string) => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`The sales report has no "${name}" column`);
    return index;
  };
  const [date, type, units, perUnit, currency] =
    ['Begin Date', 'Product Type Identifier', 'Units', 'Developer Proceeds', 'Currency of Proceeds'].map(column);

  const totals = { date: '', proceeds: {} as Record<string, number>, units: 0, redownloads: 0, updates: 0 };
  for (const row of rows) {
    const [month, dayOfMonth, year] = row[date].split('/');
    totals.date ||= `${year}-${month}-${dayOfMonth}`;
    const count = Number(row[units]);
    // Apple's product types: 3* are redownloads and 7* are updates, neither of which is a sale.
    if (row[type].startsWith('3')) totals.redownloads += count;
    else if (row[type].startsWith('7')) totals.updates += count;
    else totals.units += count;
    const amount = count * Number(row[perUnit]);
    if (amount) totals.proceeds[row[currency]] = (totals.proceeds[row[currency]] ?? 0) + amount;
  }
  return totals;
}
