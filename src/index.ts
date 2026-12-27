#!/usr/bin/env node
/** App Store Connect MCP server over stdio. */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import dotenv from 'dotenv';
import { AppleClient } from './client.js';
import { loadCredentials } from './config.js';
import { runTool, toDefinition } from './tool.js';
import { apiTools } from './tools/api.js';
import { appTools } from './tools/apps.js';
import { purchaseTools } from './tools/purchases.js';
import { testflightTools } from './tools/testflight.js';
import { versionTools } from './tools/versions.js';

// Clients load this at the start of every session, so it says when to use the server and little else.
const INSTRUCTIONS = `Manages iOS, macOS, tvOS and visionOS apps in App Store Connect: apps, App Store versions and metadata, App Review, TestFlight builds and testers, in-app purchases, customer reviews and sales.
Everything else in Apple's API (subscriptions, pricing, offers, screenshots, app events, Game Center, Xcode Cloud, certificates, profiles, devices, users, analytics, webhooks) works through search_api, then read_api or write_api.
Start with list_apps to get app IDs.`;

const tools = new Map([...appTools, ...versionTools, ...testflightTools, ...purchaseTools, ...apiTools].map((tool) => [tool.name, tool]));

async function main() {
  dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)) });
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  // Created on first use: a server that exits over a missing key only shows up as "failed to connect",
  // while a tool can say what to fix. Fixing the key file then needs no restart.
  let client: AppleClient | undefined;
  const connect = () => (client ??= new AppleClient(loadCredentials()));

  const server = new Server({ name: 'appstore-connect', version }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...tools.values()].map(toDefinition) }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: args = {} } }) => {
    try {
      const tool = tools.get(name);
      if (!tool) throw new Error(`Unknown tool: ${name}. Use search_api to find the operation for it.`);
      return { content: [{ type: 'text', text: await runTool(tool, connect, args) }] };
    } catch (error) {
      return { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true };
    }
  });
  await server.connect(new StdioServerTransport());
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error); // stdout belongs to the protocol
  process.exit(1);
});
