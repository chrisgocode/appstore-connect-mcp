import type { Tool as Definition } from '@modelcontextprotocol/sdk/types.js';
import type { AppleClient } from './client.js';

export type Args = Record<string, any>;

export interface Tool {
  name: string;
  description: string;
  /** JSON Schema properties. */
  properties?: Record<string, object>;
  required?: string[];
  /** Read-only tools may run in parallel; clients ask before running destructive ones. */
  effect: 'read' | 'write' | 'destructive';
  /** Works without an API key. */
  offline?: boolean;
  run(client: AppleClient, args: Args): Promise<string>;
}

export function toDefinition({ name, description, properties = {}, required, effect }: Tool): Definition {
  return {
    name,
    description,
    inputSchema: { type: 'object', properties, ...(required && { required }) },
    annotations: { readOnlyHint: effect === 'read', destructiveHint: effect === 'destructive' },
  };
}

export async function runTool(tool: Tool, connect: () => AppleClient, args: Args): Promise<string> {
  const known = Object.keys(tool.properties ?? {});
  for (const name of tool.required ?? []) {
    // An empty ID would address a different endpoint.
    if (args[name] === undefined || (args[name] === '' && name.endsWith('Id'))) throw new Error(`Missing argument: ${name}`);
  }
  for (const name of Object.keys(args)) {
    if (!known.includes(name)) throw new Error(`Unknown argument: ${name}. Expected: ${known.join(', ') || 'none'}`);
  }
  return tool.run(tool.offline ? undefined! : connect(), args);
}

export const string = (description?: string, values?: string[]) => ({ type: 'string', ...(description && { description }), ...(values && { enum: values }) });
export const boolean = (description?: string) => ({ type: 'boolean', ...(description && { description }) });
export const appId = string('App ID, from list_apps');
export const platform = string(undefined, ['IOS', 'MAC_OS', 'TV_OS', 'VISION_OS']);

/** Joins lines, leaving out the ones that do not apply. */
export const lines = (...items: (string | false | null | undefined)[]) => items.filter((item) => item).join('\n');
export const listOr = (items: string[], none: string, separator = '\n') => (items.length ? items.join(separator) : none);
