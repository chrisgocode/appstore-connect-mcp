/** One-time in-app purchases. Subscriptions are reached through search_api. */

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { BASE_URL, type AppleClient } from '../client.js';
import { appId, boolean, lines, listOr, string, type Args, type Tool } from '../tool.js';
import { uploadAsset } from './api.js';

const target = {
  iapId: string('In-app purchase ID. Or pass appId and productId.'),
  appId: string('App ID, used with productId'),
  productId: string('Product ID, used with appId'),
};
const baseTerritory = string('Territory code, default USA');

export const purchaseTools: Tool[] = [
  {
    name: 'get_in_app_purchases',
    description: 'List the in-app purchases of an app with product ID, type, state and review note',
    properties: { appId },
    required: ['appId'],
    effect: 'read',
    run: async (client, args) => {
      const { data } = await client.get(`/v1/apps/${args.appId}/inAppPurchasesV2?limit=200`);
      return listOr(data.map(({ id, attributes: p }: any) => lines(
        `${p.name} (${p.productId}) ${p.inAppPurchaseType} ${p.state}, family sharing: ${p.familySharable ? 'yes' : 'no'}, ID: ${id}`,
        p.reviewNote && `  Review note: ${p.reviewNote}`,
      )), 'No in-app purchases.');
    },
  },
  {
    name: 'get_in_app_purchase_details',
    description: 'Read one in-app purchase: price schedule (base territory and manual prices), territory availability, App Review screenshot and localizations.',
    properties: target,
    effect: 'read',
    run: async (client, args) => describePurchase(client, await resolveId(client, args)),
  },
  {
    name: 'create_in_app_purchase',
    description: 'Create a one-time in-app purchase (consumable, non-consumable, or non-renewing subscription) with localization, optional price, and availability. Does NOT upload the review screenshot (required before submission) and does NOT create auto-renewable subscriptions.',
    properties: {
      appId,
      name: string('Internal reference name, not shown to users'),
      productId: string('e.g. com.you.app.coins100. Cannot be changed or reused.'),
      inAppPurchaseType: string(undefined, ['CONSUMABLE', 'NON_CONSUMABLE', 'NON_RENEWING_SUBSCRIPTION']),
      locale: string('Language of the display name, e.g. en-US'),
      displayName: string('Shown to users'),
      description: string('Shown to users'),
      priceUsd: string('Price in the base territory, e.g. "0.99". Must match an Apple price point. Omit to skip pricing.'),
      baseTerritory,
      reviewNote: string('Note for App Review'),
      familySharable: boolean('Default false. Cannot be turned off once enabled.'),
      allTerritories: boolean('Make available in all territories. Default true.'),
    },
    required: ['appId', 'name', 'productId', 'inAppPurchaseType', 'locale', 'displayName', 'description'],
    effect: 'write',
    run: createPurchase,
  },
  {
    name: 'set_in_app_purchase_price',
    description: "Set an in-app purchase's price in its base territory (Apple derives the other territories). Replaces the current price schedule.",
    properties: { ...target, price: string('Customer price, e.g. "1.99". Must match an Apple price point.'), baseTerritory },
    required: ['price'],
    effect: 'destructive',
    run: async (client, args) => {
      const iapId = await resolveId(client, args);
      const { territory, point } = await setPrice(client, iapId, args.price, args.baseTerritory);
      return `Price of ${iapId} set to ${point.customerPrice} in ${territory} (proceeds ${point.proceeds})`;
    },
  },
  {
    name: 'set_in_app_purchase_availability',
    description: 'Make an in-app purchase available in all territories (default) or a given list, and in future territories. Replaces the current availability.',
    properties: { ...target, territories: { type: 'array', items: { type: 'string' }, description: 'e.g. ["USA","GBR"]. Omit for all.' } },
    effect: 'destructive',
    run: async (client, args) => {
      const iapId = await resolveId(client, args);
      return `${iapId} is available in ${await setAvailability(client, iapId, args.territories)} territories and future ones`;
    },
  },
  {
    name: 'upload_in_app_purchase_review_screenshot',
    description: 'Upload the App Review screenshot of an in-app purchase from a local PNG or JPEG, replacing any existing one.',
    properties: { ...target, filePath: string('Absolute path of the image on this machine') },
    required: ['filePath'],
    effect: 'destructive',
    run: async (client, args) => uploadScreenshot(client, await resolveId(client, args), args.filePath),
  },
  {
    name: 'set_in_app_purchase_review_note',
    description: 'Set the App Review note of an in-app purchase.',
    properties: { ...target, reviewNote: string() },
    required: ['reviewNote'],
    effect: 'destructive',
    run: async (client, args) => {
      const id = await resolveId(client, args);
      await client.json('PATCH', `/v2/inAppPurchases/${id}`, { data: { type: 'inAppPurchases', id, attributes: { reviewNote: args.reviewNote } } });
      return `Review note set for ${id}`;
    },
  },
];

const purchase = (id: string) => ({ data: { type: 'inAppPurchases', id } });

async function resolveId(client: AppleClient, { iapId, appId, productId }: Args): Promise<string> {
  if (iapId) return iapId;
  if (!appId || !productId) throw new Error('Pass iapId, or appId and productId');
  const { data } = await client.get(`/v1/apps/${appId}/inAppPurchasesV2?limit=200&filter[productId]=${encodeURIComponent(productId)}`);
  const match = data.find((p: any) => p.attributes.productId === productId);
  if (!match) throw new Error(`No in-app purchase with product ID ${productId} in app ${appId}`);
  return match.id;
}

async function describePurchase(client: AppleClient, id: string): Promise<string> {
  const base = `/v2/inAppPurchases/${id}`;
  const [{ data: { attributes: p } }, prices, availability, screenshot, localizations] = await Promise.all([
    client.get(base),
    getPrices(client, id),
    getAvailability(client, id),
    client.find(`${base}/appStoreReviewScreenshot`),
    client.find(`${base}/inAppPurchaseLocalizations?limit=200`),
  ]);
  const shot = screenshot?.data?.attributes;
  const shotState = shot?.assetDeliveryState;
  return lines(
    `${p.name} (${p.productId})`,
    `ID: ${id}`,
    `State: ${p.state}`,
    `Base territory: ${prices.baseTerritory ?? 'not set'}`,
    `Prices: ${listOr(prices.manual, 'none', '; ')}`,
    `Availability: ${availability}`,
    `Review screenshot: ${shot ? `${shot.fileName} (${shotState?.state}${shotState?.errors?.length ? `, errors: ${JSON.stringify(shotState.errors)}` : ''})` : 'missing'}`,
    `Review note: ${p.reviewNote ?? 'none'}`,
    `Localizations: ${listOr((localizations?.data ?? []).map(({ attributes: l }: any) => `${l.locale} "${l.name}": ${l.description} (${l.state})`), 'none', '; ')}`,
  );
}

async function getPrices(client: AppleClient, id: string): Promise<{ baseTerritory?: string; manual: string[] }> {
  const schedule = await client.find(`/v2/inAppPurchases/${id}/iapPriceSchedule?include=baseTerritory`);
  if (!schedule?.data) return { manual: [] };
  const { data, included = [] } = await client.get(
    `/v1/inAppPurchasePriceSchedules/${schedule.data.id}/manualPrices?include=inAppPurchasePricePoint,territory&limit=200`);
  const points = new Map<string, any>(included.filter((i: any) => i.type === 'inAppPurchasePricePoints').map((i: any) => [i.id, i.attributes]));
  return {
    baseTerritory: schedule.data.relationships?.baseTerritory?.data?.id,
    manual: data.map((price: any) => {
      const point = points.get(price.relationships?.inAppPurchasePricePoint?.data?.id);
      const { startDate } = price.attributes ?? {};
      return `${price.relationships?.territory?.data?.id}: ${point?.customerPrice} (proceeds ${point?.proceeds})${startDate ? ` from ${startDate}` : ''}`;
    }),
  };
}

async function getAvailability(client: AppleClient, id: string): Promise<string> {
  const availability = await client.find(`/v2/inAppPurchases/${id}/inAppPurchaseAvailability`);
  if (!availability?.data) return 'not set';
  const territories = await client.get(`/v1/inAppPurchaseAvailabilities/${availability.data.id}/availableTerritories?limit=200`);
  return `${territories.meta?.paging?.total ?? territories.data.length} territories, new territories: ${availability.data.attributes?.availableInNewTerritories ? 'yes' : 'no'}`;
}

/** The purchase exists after the first step, so later failures are reported with what was done. */
async function createPurchase(client: AppleClient, args: Args): Promise<string> {
  const { name, productId, inAppPurchaseType, reviewNote, familySharable = false } = args;
  const { data } = await client.json('POST', '/v2/inAppPurchases', {
    data: {
      type: 'inAppPurchases',
      attributes: { name, productId, inAppPurchaseType, reviewNote, familySharable },
      relationships: { app: { data: { type: 'apps', id: args.appId } } },
    },
  });
  const done = ['created'];
  try {
    await client.json('POST', '/v1/inAppPurchaseLocalizations', {
      data: {
        type: 'inAppPurchaseLocalizations',
        attributes: { name: args.displayName, locale: args.locale, description: args.description },
        relationships: { inAppPurchaseV2: purchase(data.id) },
      },
    });
    done.push(`localized in ${args.locale}`);
    if (args.priceUsd !== undefined) {
      const { territory } = await setPrice(client, data.id, args.priceUsd, args.baseTerritory);
      done.push(`priced at ${args.priceUsd} in ${territory}`);
    }
    if (args.allTerritories !== false) {
      await setAvailability(client, data.id);
      done.push('available in all territories');
    }
  } catch (error: any) {
    throw new Error(`In-app purchase ${productId} exists (ID: ${data.id}) but is incomplete. Done: ${done.join(', ')}. Then this failed: ${error.message}\nFinish the remaining steps with the other tools. Do not create it again.`);
  }
  return `In-app purchase ${productId}: ${done.join(', ')}. ID: ${data.id}, state: ${data.attributes?.state}\nStill needed: the review screenshot, then submit it with the next app version.`;
}

async function setPrice(client: AppleClient, id: string, price: string, territory = 'USA') {
  const points: any[] = [];
  let next: string | undefined = `/v2/inAppPurchases/${id}/pricePoints?filter[territory]=${territory}&limit=200`;
  while (next) {
    const page: any = await client.get(next);
    points.push(...page.data);
    next = page.links?.next?.replace(BASE_URL, '');
  }
  const point = points.find((p) => Number(p.attributes.customerPrice) === Number(price));
  if (!point) {
    const nearest = points.map((p) => p.attributes.customerPrice).sort((a, b) => Math.abs(a - Number(price)) - Math.abs(b - Number(price))).slice(0, 10);
    throw new Error(`Apple has no price point of ${price} in ${territory}. Nearest: ${nearest.join(', ')}`);
  }
  await client.json('POST', '/v1/inAppPurchasePriceSchedules', {
    data: {
      type: 'inAppPurchasePriceSchedules',
      relationships: {
        inAppPurchase: purchase(id),
        baseTerritory: { data: { type: 'territories', id: territory } },
        manualPrices: { data: [{ type: 'inAppPurchasePrices', id: '${price1}' }] },
      },
    },
    included: [{
      type: 'inAppPurchasePrices',
      id: '${price1}',
      attributes: { startDate: null },
      relationships: { inAppPurchasePricePoint: { data: { type: 'inAppPurchasePricePoints', id: point.id } } },
    }],
  });
  return { territory, point: point.attributes };
}

async function setAvailability(client: AppleClient, id: string, territories?: string[]): Promise<number> {
  const ids = territories?.length ? territories : (await client.get('/v1/territories?limit=200')).data.map((t: any) => t.id as string);
  await client.json('POST', '/v1/inAppPurchaseAvailabilities', {
    data: {
      type: 'inAppPurchaseAvailabilities',
      attributes: { availableInNewTerritories: true },
      relationships: { inAppPurchase: purchase(id), availableTerritories: { data: ids.map((id: string) => ({ type: 'territories', id })) } },
    },
  });
  return ids.length;
}

async function uploadScreenshot(client: AppleClient, id: string, filePath: string): Promise<string> {
  const type = 'inAppPurchaseAppStoreReviewScreenshots';
  const { length } = readFileSync(filePath); // before anything is deleted, so a wrong path changes nothing
  const existing = await client.find(`/v2/inAppPurchases/${id}/appStoreReviewScreenshot`);
  if (existing?.data) await client.json('DELETE', `/v1/${type}/${existing.data.id}`);
  const { data: reserved } = await client.json('POST', `/v1/${type}`, {
    data: { type, attributes: { fileName: basename(filePath), fileSize: length }, relationships: { inAppPurchaseV2: purchase(id) } },
  });
  const { sourceFileChecksum } = await uploadAsset({ filePath, uploadOperations: reserved.attributes.uploadOperations });
  const { data } = await client.json('PATCH', `/v1/${type}/${reserved.id}`, {
    data: { type, id: reserved.id, attributes: { uploaded: true, sourceFileChecksum } },
  });
  return `Review screenshot ${existing?.data ? 'replaced' : 'uploaded'} for ${id}. ID: ${reserved.id}, state: ${data?.attributes?.assetDeliveryState?.state ?? 'processing'}`;
}
