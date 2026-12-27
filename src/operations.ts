/**
 * Every operation of the App Store Connect API: finding, describing and checking them.
 * operations.json is generated from Apple's specification by `npm run generate`.
 */

import { readFileSync } from 'node:fs';

export interface Operation {
  method: string;
  path: string;
  summary: string;
  notes?: string;
  deprecated?: boolean;
  accept?: string;
  /** Query parameters and the values they take. */
  params?: Record<string, string>;
  required?: string[];
  /** Resource types that also have a fields[type] parameter. */
  otherFields?: string[];
  paged?: boolean;
  /** The request body as a TypeScript type. */
  body?: string;
  attributes?: string;
}

let loaded: Operation[] | undefined;
/** Read on first use, so sessions that never touch the API tools do not pay for it. */
const operations = (): Operation[] =>
  (loaded ??= JSON.parse(readFileSync(new URL('../operations.json', import.meta.url), 'utf8')).operations as Operation[]);

export const title = (op: Operation) => `${op.method} ${op.path}`;
const summaryLine = (op: Operation) => `${title(op)} - ${op.summary}.${op.notes ? ` ${op.notes}` : ''}`;

export function describe(op: Operation): string {
  const lines = [summaryLine(op)];
  const params = Object.entries(op.params ?? {}).map(([name, values]) => `  ${name}${op.required?.includes(name) ? ' (required)' : ''}: ${values}`);
  if (op.otherFields) params.push(`  fields[type] also for: ${op.otherFields.join(', ')}`);
  if (op.paged) params.push('  cursor: nextCursor from the previous page');
  if (params.length) lines.push('query:', ...params);
  if (op.body) lines.push(`body: ${op.body}`);
  return lines.join('\n');
}

// --- Matching a request to its operation ---

const IS_ID = /^\{\w+\}$/;

/** Finds the operation for a path with real IDs, such as /v1/apps/123/builds, or for its template. */
export function findOperation(method: string, path: string): Operation | undefined {
  const segments = path.split('/');
  // The URL parser resolves dot segments, even encoded ones, so they would address something else.
  if (segments.some((s) => /^(\.|%2e){1,2}$/i.test(s))) return undefined;
  return operations().find((op) => {
    if (op.method !== method) return false;
    const template = op.path.split('/');
    return template.length === segments.length && template.every((t, i) => (IS_ID.test(t) ? segments[i] !== '' : t === segments[i]));
  });
}

/**
 * Rejects unknown and missing parameters. Apple ignores some misspelled ones, which would return
 * the wrong records. Apple checks the values itself and explains what is wrong with them.
 */
export function checkQuery(op: Operation, query: Record<string, unknown>): void {
  for (const name of op.required ?? []) {
    if (query[name] === undefined) throw new Error(`Missing query parameter: ${name}\n\n${describe(op)}`);
  }
  for (const name of Object.keys(query)) {
    const known = name in (op.params ?? {}) || (name === 'cursor' && op.paged) || op.otherFields?.some((type) => name === `fields[${type}]`);
    if (!known) throw new Error(`Unknown query parameter: ${name}\n\n${describe(op)}`);
  }
}

// --- Search (BM25) ---

// Verbs, as the summaries word them. "set" and "add" would otherwise find leaderboard sets and the like.
const VERBS: Record<string, string> = {
  add: 'create add', attach: 'create add', new: 'create', register: 'create', invite: 'create invitation', start: 'create', request: 'create request', generate: 'create',
  upload: 'create reserve upload', submit: 'create submission', respond: 'create response', reply: 'response', send: 'create', notify: 'create notification', nominate: 'create nomination',
  promote: 'create promoted', enable: 'create', publish: 'create release', ship: 'create release', release: 'release create',
  edit: 'update', change: 'update', modify: 'update', set: 'update set create', rename: 'update', pause: 'update', resume: 'update', expire: 'update expired',
  disable: 'update', reorder: 'replace', order: 'replace', translate: 'create localization',
  remove: 'delete remove', revoke: 'delete', clear: 'clear', show: 'list get', read: 'get', fetch: 'get', find: 'list', download: 'list get', see: 'list get', view: 'list get',
};

// What people and the App Store Connect website say, and Apple's API words for it.
const SYNONYMS: Record<string, string> = {
  iap: 'in app purchase', testflight: 'beta', tester: 'beta tester', prerelease: 'pre release', changelog: 'whats new',
  rollout: 'phased release', staged: 'phased', gradual: 'phased', summary: 'summarization', crash: 'crash diagnostic', diagnostic: 'diagnostic signature',
  hang: 'perf power metric', performance: 'perf power metric', battery: 'perf power metric', memory: 'perf power metric', launch: 'perf power metric',
  revenue: 'sale finance', earning: 'finance', proceed: 'finance sale', downloads: 'sale', trial: 'introductory offer', promo: 'promotional offer', coupon: 'offer code', discount: 'offer',
  churn: 'win back retention', metadata: 'localization', translation: 'localization', language: 'localization', subtitle: 'app info localization', privacy: 'app info localization',
  country: 'territory availability', region: 'territory availability', sold: 'availability', eula: 'end user license agreement', pricing: 'price', cost: 'price',
  rating: 'rating review', provisioning: 'profile', signing: 'certificate profile', udid: 'device', pipeline: 'ci workflow', entitlement: 'bundle id capability',
  member: 'user', video: 'preview', trailer: 'preview', featuring: 'nomination', featured: 'nomination', export: 'encryption', compliance: 'encryption', demo: 'review detail', contact: 'review detail',
  leaderboard: 'game center leaderboard', achievement: 'game center achievement', marketplace: 'marketplace alternative distribution', sideload: 'alternative distribution',
};
const PHRASES: [RegExp, string][] = [
  [/release notes|what'?s new/g, 'whats new'],
  [/what to test/g, 'beta build localization'],
  [/xcode cloud/g, 'ci'],
  [/(a\/b|split) test(ing)?( (the|a|my))?( product page)?/g, 'app store version experiment'],
  [/win-?back/g, 'win back'],
  [/team members?/g, 'user'],
  [/pre-?orders?/g, 'pre order'],
  [/(?<!beta )license agreement/g, 'end user license agreement'],
];
const STOP_WORDS = new Set('a about an and are as at by do does for from how i in is it its me my of on or that the this to via want what which with connect api all'.split(' '));

/** Splits camelCase and drops the plural, so "appScreenshotSets" matches "screenshot set". */
function tokenize(text: string): string[] {
  return (text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((word) => !STOP_WORDS.has(word))
    .map((word) => word.replace(/ies$/, 'y').replace(/(ss|ch|x)es$/, '$1').replace(/([^s])s$/, '$1'));
}

interface Entry {
  op: Operation;
  counts: Map<string, number>;
  /** The resource and relationship named by the summary, without its verb. */
  subject: Set<string>;
  length: number;
}
let index: { entries: Entry[]; documents: Map<string, number>; average: number } | undefined;

function buildIndex() {
  const documents = new Map<string, number>();
  const entries = operations().map((op) => {
    const counts = new Map<string, number>();
    const add = (text: string | undefined, weight: number) => {
      for (const token of tokenize(text ?? '')) counts.set(token, (counts.get(token) ?? 0) + weight);
    };
    add(op.summary, 3);
    add(op.path, 2);
    add(op.notes, 1);
    add(op.attributes, 1);
    add(Object.keys(op.params ?? {}).filter((name) => name.startsWith('filter')).join(' '), 0.5);
    for (const token of counts.keys()) documents.set(token, (documents.get(token) ?? 0) + 1);
    return { op, counts, subject: new Set(tokenize(op.summary).slice(1)), length: [...counts.values()].reduce((sum, n) => sum + n, 0) };
  });
  return { entries, documents, average: entries.reduce((sum, e) => sum + e.length, 0) / entries.length };
}

export function search(query: string, { method, limit = 10 }: { method?: string; limit?: number } = {}): Operation[] {
  const { entries, documents, average } = (index ??= buildIndex());
  let text = query.toLowerCase();
  for (const [pattern, replacement] of PHRASES) text = text.replace(pattern, replacement);

  const terms = new Map<string, number>();
  const verbs = new Set<string>();
  const add = (token: string, weight: number) => terms.set(token, Math.max(weight, terms.get(token) ?? 0));
  for (const word of text.match(/[a-z0-9]+/g) ?? []) {
    const [stem] = tokenize(word);
    if (!stem) continue;
    if (word in VERBS || CANONICAL_VERBS.has(word)) {
      for (const verb of tokenize(VERBS[word] ?? word)) {
        verbs.add(verb);
        add(verb, 0.8);
      }
      continue;
    }
    add(stem, 1);
    for (const token of tokenize(SYNONYMS[stem] ?? SYNONYMS[word] ?? '')) add(token, 0.7); // less than the word itself
  }
  const wantsVerb = [...verbs].some((verb) => CANONICAL_VERBS.has(verb));
  const rarity = (token: string) => {
    const seen = documents.get(token) ?? 0;
    return Math.log(1 + (entries.length - seen + 0.5) / (seen + 0.5));
  };

  const score = ({ op, counts, subject, length }: Entry) => {
    let total = 0;
    for (const [token, weight] of terms) {
      const n = counts.get(token);
      if (n) total += (weight * rarity(token) * n * 2.2) / (n + 1.2 * (0.25 + (0.75 * length) / average));
    }
    // "Create a subscription" should find subscriptions before subscription submissions, so what the
    // summary names beyond the request counts against it.
    let named = 0;
    let asked = 0;
    for (const token of subject) {
      named += rarity(token);
      if (terms.has(token)) asked += rarity(token);
    }
    total *= 0.4 + (0.6 * asked) / (named || 1);
    if (!wantsVerb) {
      // Only a noun: the way in is what an app has, or a list, then creating one.
      if (op.method === 'GET') total *= op.path.startsWith('/v1/apps/{id}/') || op.summary.startsWith('List') ? 1.25 : 1.1;
      if (op.method === 'DELETE') total *= 0.7;
    }
    if (op.deprecated) total *= 0.5;
    if (op.method === 'GET' && op.path.includes('/relationships/')) total *= 0.4; // the related resource says more than its ID
    return total;
  };
  return entries
    .filter(({ op }) => !method || op.method === method)
    .map((entry) => ({ op: entry.op, score: score(entry) }))
    .filter((hit) => hit.score > 0)
    .sort((x, y) => y.score - x.score)
    .slice(0, limit)
    .map((hit) => hit.op);
}
const CANONICAL_VERBS = new Set(['list', 'get', 'create', 'update', 'delete', 'add', 'remove', 'replace', 'set']);

/** Search results: a line each, with the details of the best ones to save a describe_api call. */
export function searchText(query: string, method?: string): string {
  const [first, second, third, ...rest] = search(query, { method, limit: 12 });
  if (!first) return 'No matching operations. Use the words Apple uses, such as "beta group", "app store version" or "in app purchase".';
  const detailed = [first, second, third].filter(Boolean).map(describe).join('\n\n');
  return rest.length ? `${detailed}\n\nOther matches (use describe_api for their parameters):\n${rest.map(summaryLine).join('\n')}` : detailed;
}

export function unknownOperation(method: string, path: string): Error {
  const others = METHODS.filter((m) => m !== method && findOperation(m, path));
  if (others.length) return new Error(`${path} does not support ${method}. It supports ${others.join(', ')}.`);
  const near = search(path.replace(/\/\d\w*/g, ''), { method, limit: 5 });
  return new Error(`Apple's API has no ${method} ${path}.${near.length ? ` Closest matches:\n${near.map(summaryLine).join('\n')}` : ''}`);
}
const METHODS = ['GET', 'POST', 'PATCH', 'DELETE'];
