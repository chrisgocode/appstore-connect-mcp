# Apple App Store Connect MCP Server

Manage your iOS, macOS, tvOS and visionOS apps in App Store Connect from Claude, Codex, Cursor, Gemini CLI, VS Code and other AI assistants: versions, App Review, TestFlight, in-app purchases, reviews, sales and [everything else in Apple's API](#tools).

## Setup

You need [Node.js](https://nodejs.org) 20 or later.

> [!NOTE]
> The package is not on npm yet. Until it is, [run it from a checkout](#development).

### 1. Get an API key

1. In App Store Connect, open [Users and Access > Integrations](https://appstoreconnect.apple.com/access/integrations/api) and create a **Team Key**. The App Manager role covers everyday work; sales reports need Admin, Finance or Sales.
2. Copy the **Issuer ID** shown above the list of keys.
3. Download the key (Apple allows this once) and move it to the folder Apple's own tools use:

```bash
mkdir -p ~/.appstoreconnect/private_keys
mv ~/Downloads/AuthKey_*.p8 ~/.appstoreconnect/private_keys/
```

### 2. Add the server

Replace `YOUR_ISSUER_ID` with the ID you copied.

**Claude Code**

```bash
claude mcp add appstore-connect -s user -e APPLE_ISSUER_ID=YOUR_ISSUER_ID -- npx -y @chrisgocode/appstore-connect-mcp
```

**Codex**

```bash
codex mcp add appstore-connect --env APPLE_ISSUER_ID=YOUR_ISSUER_ID -- npx -y @chrisgocode/appstore-connect-mcp
```

**Gemini CLI**

```bash
gemini mcp add -s user -e APPLE_ISSUER_ID=YOUR_ISSUER_ID appstore-connect npx -- -y @chrisgocode/appstore-connect-mcp
```

**VS Code**

Run **MCP: Open User Configuration** from the Command Palette, or create `.vscode/mcp.json` in a project:

```json
{
  "servers": {
    "appstore-connect": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@chrisgocode/appstore-connect-mcp"],
      "env": { "APPLE_ISSUER_ID": "YOUR_ISSUER_ID" }
    }
  }
}
```

**Claude Desktop, Cursor, Windsurf** and most other clients take this in their MCP settings file:

```json
{
  "mcpServers": {
    "appstore-connect": {
      "command": "npx",
      "args": ["-y", "@chrisgocode/appstore-connect-mcp"],
      "env": { "APPLE_ISSUER_ID": "YOUR_ISSUER_ID" }
    }
  }
}
```

| Client | Settings file |
| :--- | :--- |
| Claude Desktop | Settings > Developer > Edit Config |
| Cursor | `~/.cursor/mcp.json` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |

### 3. Try it

Restart the client and ask: *"List my App Store Connect apps."* If a setting is missing or wrong, the answer says what to fix.

Then, for example:

- "Which TestFlight builds are still processing?"
- "Summarize this month's 1-star reviews."
- "Create version 1.3, attach the latest build and write the release notes."

## Settings

Only the issuer ID is always needed.

| Variable | When to set it |
| :--- | :--- |
| `APPLE_ISSUER_ID` | Always |
| `APPLE_KEY_ID` | The key folder holds several keys, or the key file was renamed |
| `APPLE_PRIVATE_KEY_PATH` | The key file is somewhere else |
| `APPLE_PRIVATE_KEY` | There is no key file, as in CI: the key's text or its Base64 encoding. Also set `APPLE_KEY_ID` |
| `APPLE_VENDOR_NUMBER` | To use `get_sales_data`. It is shown in App Store Connect under Payments and Financial Reports |

The key stays on your computer. It signs short-lived tokens, which are sent only to Apple.

## Tools

**29 tools for everyday work**, each doing a whole job in one call:

- **Apps:** apps, bundle IDs, customer reviews, sales, sandbox testers
- **App Store versions:** create, edit, attach a build, submit to App Review, cancel
- **TestFlight:** builds, groups, testers
- **In-app purchases:** create, price, availability, review screenshot and note

**5 tools for everything else.** Apple's API has 1,342 operations. Listing each as a tool costs more than 1 MB of definitions, so they are searched instead:

| Tool | Purpose |
| :--- | :--- |
| `search_api` | Find operations by keyword, with the parameters of the best matches |
| `describe_api` | Get the query parameters and body type of given operations |
| `read_api` | GET any path, one page or all of them |
| `write_api` | POST, PATCH or DELETE any path |
| `upload_asset` | Send a file after reserving an upload |

- Paths, query parameters and bodies are exactly those in [Apple's documentation](https://developer.apple.com/documentation/appstoreconnectapi).
- Unknown paths and parameters are rejected with the valid ones, before anything reaches Apple.
- Reads are retried after a server error. Writes never are, because they may already have been applied.
- To allow all reading without prompts but still approve every change, allow `read_api` and leave out `write_api`.

## Development

```bash
git clone https://github.com/chrisgocode/appstore-connect-mcp.git
cd appstore-connect-mcp
npm install   # also builds
npm test      # sends nothing to Apple
```

To run your checkout, use `node /path/to/appstore-connect-mcp/dist/index.js` in place of `npx -y @chrisgocode/appstore-connect-mcp`. It also reads settings from a `.env` file; see `.env.example`.

`npm run generate` updates `operations.json` to Apple's latest API. Do not edit that file by hand.

## License

[MIT](LICENSE). Based on earlier work by Joshua Riley and [Ryan Aker](https://github.com/ryaker/appstore-connect-mcp).
