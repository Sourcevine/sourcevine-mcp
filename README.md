# @sourcevine/mcp

An MCP server for the [Sourcevine](https://sourcevine.io/?utm_source=mcp&utm_medium=readme) public social data
APIs. Gives an assistant one tool per named API — TikTok, Instagram, YouTube,
X and Facebook stats, profiles, recent posts, comments and YouTube transcripts.

Read-only. Nothing here posts, follows, messages or changes anything on any
platform, and every tool is annotated `readOnlyHint` so a client can skip a
confirmation it would otherwise be right to show.

## Install

You need a key from [app.sourcevine.io/keys](https://app.sourcevine.io/keys?utm_source=mcp&utm_medium=readme).

Connect Claude Code to the hosted endpoint. No Node.js required.

```bash
claude mcp add -s user --transport http sourcevine https://mcp.sourcevine.io/mcp --header "Authorization: Bearer sv_live_..."
```

If you already installed Sourcevine locally with `-s user`, run
`claude mcp remove sourcevine -s user` before running the hosted command.

Or run the server locally (needs Node.js 20.10 or later):

```bash
claude mcp add -s user sourcevine --env SOURCEVINE_API_KEY=sv_live_... -- npx -y @sourcevine/mcp
```

`-s user` makes the tools available in every project. Without it, Claude Code
loads them only in the project where you ran the command. Start a new Claude Code
session to load them.

Anything that reads a JSON config:

```json
{
  "mcpServers": {
    "sourcevine": {
      "command": "npx",
      "args": ["-y", "@sourcevine/mcp"],
      "env": { "SOURCEVINE_API_KEY": "sv_live_..." }
    }
  }
}
```

This runs as a local process. Your key sits in your own environment and is
sent to `api.sourcevine.io` when a tool is called.

## Hosted endpoint

If you would rather not run anything, `https://mcp.sourcevine.io/mcp` speaks the
same protocol over Streamable HTTP:

```json
{
  "mcpServers": {
    "sourcevine": {
      "url": "https://mcp.sourcevine.io/mcp",
      "headers": { "Authorization": "Bearer sv_live_..." }
    }
  }
}
```

It is stateless and stores nothing: your key arrives on the request, is
forwarded to the API, and goes out of scope with the response.

Pick whichever suits you. The key is a Sourcevine key and reaches Sourcevine
either way — hosted just adds one hop through our own front door — so this is
a question of whether you want to run a process, not a security trade. Revoke
a key from the dashboard and both routes stop working immediately.

## Tools

| Tool | Credits |
|---|---|
| `tiktok_stats`, `tiktok_profile`, `tiktok_posts`, `tiktok_comments` | 1 |
| `youtube_stats`, `youtube_channel`, `youtube_videos`, `youtube_comments` | 1 |
| `youtube_transcript` | 2 |
| `x_stats`, `x_profile`, `x_posts`, `x_comments` | 1 |
| `instagram_stats`, `instagram_profile` | 2 |
| `instagram_posts` | 4 |
| `instagram_comments` | 8 |
| `facebook_profile`, `facebook_stats` | 1 |

A deleted, private or empty result is charged like any lookup. Retrieval
failures cost **0**, and every result reports what it actually cost as
`creditsCharged`.

The tool list is generated from the API catalog the backend exports, so a tool
cannot exist without a route behind it.

## Things worth knowing

**Unavailable is not an error.** A private or deleted resource comes back as a
normal result with `available: false`, so an agent does not sit in a retry loop
on a post that no longer exists. It is charged like any lookup; a retrieval
failure is not.

**Use a separate key.** Give the server its own key on its own project. Then
you can see what the assistant spent and revoke it without touching anything
else. An assistant deciding to check two hundred profiles is a normal thing for
an assistant to do.

**No contact data.** No bios, emails, phone numbers, postal addresses or
private-account data or restricted content — enforced server-side by an allowlist,
not by this package. A platform sign-in prompt alone does not make public content private.

## Agent skills

The [free Sourcevine agent skills](https://sourcevine.io/skills/?utm_source=mcp&utm_medium=readme) provide three
focused workflows: Campaign Report, Competitor Content Brief, and Audience
Questions & Objections. Each sets a scope and credit budget and keeps source
evidence in reusable files. Install the skills in a client that supports local
skills after connecting MCP. Skill installation is free; Sourcevine API usage
consumes credits. [Setup guide](https://sourcevine.io/docs/skills/?utm_source=mcp&utm_medium=readme).

## Development

```bash
npm install
npm run build
npm test
```

`src/catalog.json` is generated. Regenerate it from the backend rather than
editing it:

```bash
cd ../sourcevine-backend
manage.py export_catalog --out ../sourcevine-mcp/src/catalog.json
```

## Links

- [Documentation](https://sourcevine.io/docs/mcp/?utm_source=mcp&utm_medium=readme)
- [API reference](https://sourcevine.io/apis/?utm_source=mcp&utm_medium=readme)
- [Issues](https://github.com/Sourcevine/sourcevine-mcp/issues)

## What is in here

`src/index.ts` is the local stdio server this package installs.
`src/http.ts` and `src/serve.ts` are the hosted endpoint at
`mcp.sourcevine.io`. Both share the tool definitions in `src/server.ts` and the
API client in `src/client.ts`, which is why they live together.

How the hosted endpoint is deployed is not in this repo.
