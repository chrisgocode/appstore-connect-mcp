#!/usr/bin/env node
/**
 * Generates operations.json, a compact index of every operation in Apple's OpenAPI specification.
 *
 *   npm run generate                      # download the current specification (needs `unzip`)
 *   npm run generate -- path/to/spec.json # use a local copy
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SPEC_URL = 'https://developer.apple.com/sample-code/app-store-connect/app-store-connect-openapi-specification.zip';
const METHODS = ['get', 'post', 'patch', 'delete', 'put'];

async function loadSpec() {
  if (process.argv[2]) return JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const res = await fetch(SPEC_URL);
  if (!res.ok) throw new Error(`Specification download failed: ${res.status}`);
  const dir = mkdtempSync(join(tmpdir(), 'asc-spec-'));
  try {
    const zip = join(dir, 'spec.zip');
    writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
    return JSON.parse(execFileSync('unzip', ['-p', zip, 'openapi.oas.json'], { maxBuffer: 1 << 28 }).toString());
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const spec = await loadSpec();
const schemaOf = (ref) => spec.components.schemas[ref?.split('/').pop()];

/** Writes a schema as a TypeScript type, which takes far fewer tokens than JSON Schema. */
function toType(schema) {
  if (schema.$ref) return toType(schemaOf(schema.$ref));
  const nullable = schema.nullable ? ' | null' : '';
  if (schema.oneOf || schema.anyOf) return [...new Set((schema.oneOf ?? schema.anyOf).map(toType))].join(' | ') + nullable;
  if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(' | ') + nullable;
  if (schema.type === 'array') {
    const item = toType(schema.items);
    const { oneOf, anyOf, enum: values } = schema.items.$ref ? schemaOf(schema.items.$ref) : schema.items;
    return ((oneOf ?? anyOf ?? values ?? []).length > 1 ? `(${item})[]` : `${item}[]`) + nullable;
  }
  if (schema.properties) {
    const required = new Set(schema.required);
    return `{ ${Object.entries(schema.properties).map(([k, v]) => `${/^\w+$/.test(k) ? k : JSON.stringify(k)}${required.has(k) ? '' : '?'}: ${toType(v)}`).join('; ')} }${nullable}`;
  }
  if (schema.type === 'object') return (schema.additionalProperties?.type ? `Record<string, ${toType(schema.additionalProperties)}>` : 'object') + nullable;
  const base = schema.type === 'integer' && schema.maximum ? `integer (max ${schema.maximum})` : schema.format ? `${schema.type} (${schema.format})` : schema.type;
  return base + nullable;
}

/** Every query parameter takes one value or a list, so only the possible values are worth stating. */
function paramValues(schema) {
  const item = schema.items ?? schema;
  return item.enum ? item.enum.join('|') : toType(item);
}

const words = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase();
// The path already carries the version, so v2 and v3 are left out of the prose.
const plural = (s) => words(s).replace(/ v\d+$/, '');
function singular(s) {
  return plural(s).replace(/ies$/, 'y').replace(/(ss|ch|x)es$/, '$1').replace(/criteria$/, 'criterion').replace(/([^s])s$/, '$1');
}
const a = (s) => `${/^(?!user)[aeiou]/.test(s) ? 'an' : 'a'} ${s}`;

// operationId suffix -> summary from resource and relationship
const SUMMARIES = {
  getCollection: (r) => `List ${plural(r)}`,
  getInstance: (r) => `Get ${a(singular(r))} by ID`,
  createInstance: (r) => `Create ${a(singular(r))}`,
  updateInstance: (r) => `Update ${a(singular(r))}`,
  deleteInstance: (r) => `Delete ${a(singular(r))}`,
  getToManyRelated: (r, rel) => `List the ${plural(rel)} of ${a(singular(r))}`,
  getToOneRelated: (r, rel) => `Get the ${plural(rel)} of ${a(singular(r))}`,
  getToManyRelationship: (r, rel) => `List only the IDs of the ${plural(rel)} of ${a(singular(r))}`,
  getToOneRelationship: (r, rel) => `Get only the ID of the ${plural(rel)} of ${a(singular(r))}`,
  createToManyRelationship: (r, rel) => `Add ${plural(rel)} to ${a(singular(r))}`,
  deleteToManyRelationship: (r, rel) => `Remove ${plural(rel)} from ${a(singular(r))}`,
  replaceToManyRelationship: (r, rel) => `Replace all ${plural(rel)} of ${a(singular(r))}`,
  updateToOneRelationship: (r, rel) => `Set the ${plural(rel)} of ${a(singular(r))}`,
  getMetrics: (r, rel) => `Get ${plural(rel)} metrics for ${a(singular(r))}`,
};

const operations = [];
for (const [path, item] of Object.entries(spec.paths)) {
  for (const method of METHODS) {
    const operation = item[method];
    if (!operation) continue;
    const parts = operation.operationId.split('_');
    const summarize = SUMMARIES[parts.pop()];
    if (!summarize) throw new Error(`Unknown kind of operation: ${operation.operationId}`);

    const success = Object.entries(operation.responses).filter(([status]) => status.startsWith('2'));
    const content = Object.assign({}, ...success.map(([, r]) => r.content));
    const response = schemaOf(content['application/json']?.schema.$ref)?.properties;
    const data = response?.data;
    const resource = schemaOf(data?.$ref ?? data?.items?.$ref)?.properties;
    const type = resource?.type?.enum?.[0];

    const params = {};
    const required = [];
    const otherFields = [];
    for (const p of operation.parameters ?? []) {
      if (p.in !== 'query') continue;
      const field = p.name.match(/^fields\[(\w+)\]$/)?.[1];
      // Listing every field of every related type would dwarf the rest.
      if (field && field !== type) otherFields.push(field);
      else params[p.name] = paramValues(p.schema);
      if (p.required) required.push(p.name);
    }
    const body = operation.requestBody?.content['application/json'].schema;
    const attributes = body ? schemaOf(body.$ref)?.properties?.data?.properties?.attributes : resource?.attributes;
    const accept = Object.keys(content).join(', ');
    const notes = [
      operation.deprecated && 'Deprecated by Apple.',
      method === 'post' && resource?.attributes?.properties?.uploadOperations &&
        'Reserves an upload: send the file with upload_asset, then PATCH the new resource with uploaded: true.',
      content['application/a-gzip'] && 'Returns the report as tab-separated text.',
    ].filter(Boolean).join(' ');

    operations.push({
      method: method.toUpperCase(),
      path,
      summary: summarize(...parts),
      ...(notes && { notes }),
      ...(operation.deprecated && { deprecated: true }),
      ...(accept !== 'application/json' && accept && { accept }),
      ...(Object.keys(params).length && { params }),
      ...(required.length && { required }),
      ...(otherFields.length && { otherFields }),
      ...(response?.links?.$ref?.endsWith('/PagedDocumentLinks') && { paged: true }),
      ...(body && { body: toType(body) }),
      // Only searched, never shown: a request for "release notes" has to find whatsNew.
      ...(attributes?.properties && { attributes: Object.keys(attributes.properties).join(' ') }),
    });
  }
}

const out = new URL('../operations.json', import.meta.url);
// One operation per line keeps diffs between Apple's releases readable.
writeFileSync(out, `{"specVersion":${JSON.stringify(spec.info.version)},"operations":[\n${operations.map((o) => JSON.stringify(o)).join(',\n')}\n]}\n`);
console.log(`Wrote ${operations.length} operations from App Store Connect API ${spec.info.version}`);
