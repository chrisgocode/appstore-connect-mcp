/** Tools that reach every operation in Apple's API. */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { AppleClient } from '../client.js';
import { checkQuery, describe, findOperation, searchText, unknownOperation, type Operation } from '../operations.js';
import { boolean, string, type Args, type Tool } from '../tool.js';

const MAX_PAGES = 20;
const path = string('Path with real IDs, e.g. /v1/apps/123/builds');
const query = {
  type: 'object',
  description: "Query parameters named as in Apple's documentation, e.g. {\"filter[app]\": \"123\", \"include\": [\"build\"], \"limit\": 50}",
};

export const apiTools: Tool[] = [
  {
    name: 'search_api',
    description:
      "Search all 1,300+ operations of Apple's App Store Connect API by keyword: subscriptions, prices, offers, screenshots, app events, Game Center, " +
      'Xcode Cloud, certificates, profiles, devices, users, analytics and more. Returns paths, and the parameters of the best matches. Then call read_api or write_api.',
    properties: { query: string('What to do, e.g. "list subscription prices"'), method: string('Only this kind', ['GET', 'POST', 'PATCH', 'DELETE']) },
    required: ['query'],
    effect: 'read',
    offline: true,
    run: async (_, args) => searchText(args.query, args.method),
  },
  {
    name: 'describe_api',
    description: 'Get the query parameters and body type of App Store Connect API operations.',
    properties: { operations: { type: 'array', items: { type: 'string' }, description: 'e.g. ["GET /v1/builds", "POST /v1/betaGroups"]' } },
    required: ['operations'],
    effect: 'read',
    offline: true,
    run: async (_, args) =>
      [args.operations].flat().map((name: string) => {
        const [method, target = ''] = name.trim().split(/\s+/);
        const op = findOperation(method.toUpperCase(), target);
        return op ? describe(op) : unknownOperation(method.toUpperCase(), target).message;
      }).join('\n\n'),
  },
  {
    name: 'read_api',
    description:
      'GET any App Store Connect API path. Request only what you need with fields[type] and limit. ' +
      'Pass nextCursor from a result as cursor for the next page. If you do not know the path, use search_api.',
    properties: { path, query, allPages: boolean(`Fetch and combine up to ${MAX_PAGES} pages`) },
    required: ['path'],
    effect: 'read',
    run: (client, args) => (args.allPages ? readAllPages(client, args) : callApi(client, 'GET', args)),
  },
  {
    name: 'write_api',
    description:
      'Create, change or delete anything through the App Store Connect API. This acts on the live account, so only make changes the user asked for. ' +
      'Get the body type from search_api or describe_api first.',
    properties: {
      method: string(undefined, ['POST', 'PATCH', 'DELETE']),
      path,
      body: { type: 'object', description: 'Request body, e.g. {"data": {"type": "betaGroups", ...}}' },
    },
    required: ['method', 'path'],
    effect: 'destructive',
    run: (client, args) => {
      if (args.method === 'GET') throw new Error('Use read_api for GET');
      return callApi(client, args.method, args);
    },
  },
  {
    name: 'upload_asset',
    description:
      'Send a local file to Apple after creating a resource that returned uploadOperations (screenshots, previews, images, review attachments, builds). ' +
      'Returns fileName, fileSize and the MD5 for sourceFileChecksum. Omit uploadOperations to get only those values, which creating the resource needs first.',
    properties: {
      filePath: string('Absolute path of the file on this machine'),
      uploadOperations: { type: 'array', items: { type: 'object' }, description: 'attributes.uploadOperations from the create response, unchanged' },
    },
    required: ['filePath'],
    effect: 'write',
    run: async (_, args) => JSON.stringify(await uploadAsset(args)),
  },
];

/** Resolves the arguments to an operation and an endpoint, and rejects what Apple would misread. */
function prepare(method: string, args: Args): { op: Operation; endpoint: string } {
  // Models often write the query into the path, or pass Apple's full link.
  const url = String(args.path).replace(/^https:\/\/api\.appstoreconnect\.apple\.com/, '');
  const [target, inline = ''] = url.split('?', 2);
  if (target.includes('{')) throw new Error(`Replace the placeholder in ${target} with a real ID`);
  const op = findOperation(method, target);
  if (!op) throw unknownOperation(method, target);

  const query: Args = Object.fromEntries(new URLSearchParams(inline));
  for (const [name, value] of Object.entries(args.query ?? {})) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, item] of Object.entries(value)) query[`${name}[${key}]`] = item; // {filter: {app: 1}} is filter[app]=1
    } else {
      query[name] = value;
    }
  }
  checkQuery(op, query);
  // Arrays become comma-separated, as Apple expects.
  const search = new URLSearchParams(Object.entries(query).map(([name, value]) => [name, String(value)])).toString();
  return { op, endpoint: target.split('/').map((part) => encodeURIComponent(safeDecode(part))).join('/') + (search && `?${search}`) };
}

function safeDecode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

async function callApi(client: AppleClient, method: string, args: Args): Promise<string> {
  const { op, endpoint } = prepare(method, args);
  const body = typeof args.body === 'string' ? JSON.parse(args.body) : args.body;
  if (op.body && !body) throw new Error(`Missing body\n\n${describe(op)}`);

  const response = await client.send(method, endpoint, { body, accept: op.accept });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) return `Done (${response.status}).`;
  // Sales and finance reports are gzip files, which fetch does not unpack.
  const text = (bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes).toString('utf8');
  if (!response.headers.get('content-type')?.includes('json')) return text;
  return JSON.stringify(compact(JSON.parse(text)));
}

async function readAllPages(client: AppleClient, args: Args): Promise<string> {
  const { op } = prepare('GET', args);
  if (!op.paged) return callApi(client, 'GET', args);
  const query = { ...args.query };
  if (!String(args.path).includes('limit=')) query.limit ??= op.params?.limit?.match(/max (\d+)/)?.[1];

  const data: any[] = [];
  const included = new Map<string, any>();
  let page: any;
  for (let n = 0; n < MAX_PAGES && (n === 0 || page.nextCursor); n++) {
    const { endpoint } = prepare('GET', { path: args.path, query: { ...query, ...(page && { cursor: page.nextCursor }) } });
    page = compact(await client.get(endpoint));
    data.push(...page.data);
    for (const item of page.included ?? []) included.set(`${item.type}/${item.id}`, item);
  }
  return JSON.stringify({ data, ...(included.size && { included: [...included.values()] }), count: data.length, ...(page.nextCursor && { nextCursor: page.nextCursor }) });
}

/** Drops the link boilerplate Apple repeats on every resource, and lifts out the paging cursor. */
function compact(document: any): any {
  const { links, ...rest } = document;
  for (const resource of [rest.data, rest.included].flat()) {
    if (!resource || typeof resource !== 'object') continue;
    delete resource.links;
    if (!resource.relationships) continue;
    for (const [name, relationship] of Object.entries<any>(resource.relationships)) {
      delete relationship.links;
      if (Object.keys(relationship).length === 0) delete resource.relationships[name];
    }
    if (Object.keys(resource.relationships).length === 0) delete resource.relationships;
  }
  const nextCursor = links?.next && new URL(links.next).searchParams.get('cursor');
  return nextCursor ? { ...rest, nextCursor } : rest;
}

export async function uploadAsset({ filePath, uploadOperations = [] }: Args) {
  const bytes = readFileSync(filePath);
  for (const op of uploadOperations) {
    const url = new URL(op.url);
    // The URL comes from the caller, so never send a local file anywhere but Apple.
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.apple.com')) throw new Error(`Not an Apple upload URL: ${url.origin}`);
    if (op.offset + op.length > bytes.length) throw new Error('The file is smaller than the size given when the upload was reserved');
  }
  for (const [index, op] of uploadOperations.entries()) {
    const response = await fetch(op.url, {
      method: op.method,
      headers: Object.fromEntries((op.requestHeaders ?? []).map((h: Args) => [h.name, h.value])),
      body: bytes.subarray(op.offset, op.offset + op.length),
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`Part ${index + 1} of ${uploadOperations.length} failed: ${response.status} ${await response.text()}`);
  }
  return {
    fileName: basename(filePath),
    fileSize: bytes.length,
    sourceFileChecksum: createHash('md5').update(bytes).digest('hex'),
    uploadedParts: uploadOperations.length,
  };
}
