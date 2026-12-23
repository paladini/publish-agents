# @paladini/medium-publisher-mcp

[![npm version](https://img.shields.io/npm/v/@paladini/medium-publisher-mcp.svg)](https://www.npmjs.com/package/@paladini/medium-publisher-mcp)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)

**Publish to Medium from the terminal or from your AI agent.** Browser automation with a persistent session — no Medium API key required.

Save as draft, publish or **schedule** DEV.to articles and local Markdown on Medium, with the cover image, clean code blocks, SEO metadata and topics. Includes a [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for Claude Code, Codex, Cursor and other clients.

---

> **1.0 is in beta.** This page describes `1.0.0-beta.1`: install it with `@beta`. Without the tag you get 0.2.3, where `publish-devto` **publishes live by default**.

## Why this exists

Medium has no stable public write API for personal accounts. Importing a URL is easy; importing a **technical tutorial without corrupting code blocks, headings, and lists** is not.

This package:

- Fetches your DEV.to article via the **public REST API** (no DEV.to API key for cross-post)
- Imports through Medium's official **`medium.com/p/import`** flow, which sets the canonical link
- **Rebuilds the body from the source Markdown** and compares the saved draft with it after a reload
- Uploads the **original cover** and sets its alt text
- Fills the **SEO title, subtitle and up to 5 topics**
- Publishes or schedules, and reports success **only with evidence read back from Medium**
- Resumes the same draft after a failure and refuses to publish the same article twice

---

## Features

| Feature | Description |
|--------|-------------|
| **One-shot DEV.to → Medium** | `publish-devto` / `medium_publish_from_devto` |
| **Schedule** | Any date, time and IANA timezone |
| **Local Markdown** | `publish` / `medium_publish`, same engine |
| **Draft-first** | Nothing goes live unless you ask for it |
| **No duplicates** | One draft per article; no second click after an unverified submission |
| **Bounded** | At most 3 attempts and 14 minutes, then a structured error |
| **Inventory** | `list-stories` / `medium_list_stories` |
| **Persistent session** | Log in once |

---

## Quick start

```bash
npm install -g @paladini/medium-publisher-mcp@beta
medium-publisher login
medium-publisher publish-devto --url "https://dev.to/you/your-post"                      # draft
medium-publisher publish-devto --url "https://dev.to/you/your-post" --publish            # live now
medium-publisher publish-devto --url "https://dev.to/you/your-post" \
  --schedule-at 2027-01-15T18:00 --timezone America/Sao_Paulo                            # later
```

With `--json`:

```json
{
  "ok": true,
  "status": "scheduled",
  "mode": "schedule",
  "stage": "done",
  "title": "My post",
  "medium_url": "https://medium.com/p/<id>/edit",
  "draft_url": "https://medium.com/p/<id>/edit",
  "scheduled_for": "2027-01-15T18:00",
  "timezone": "America/Sao_Paulo",
  "scheduled_at_utc": "2027-01-15T21:00:00.000Z",
  "cover": { "ok": true, "status": "uploaded" },
  "details": { "subtitle": "…", "tags": ["Docker"], "title_set": true, "hero_image": true },
  "warnings": [],
  "recovered": false,
  "report_path": "…/artifacts/report-….json"
}
```

`status` is `draft_ready`, `published`, `scheduled`, `dry-run` or `failed`. A failure adds
`error: { code, message, retryable, exit_code }`. The full report is always saved to `report_path`.

---

## Installation

### npm (recommended)

```bash
npm install -g @paladini/medium-publisher-mcp@beta
```

Binaries: `medium-publisher` (CLI) · `medium-publisher-mcp` (MCP server)

Post-install downloads Patchright Chromium automatically.

### From source (monorepo)

```bash
git clone https://github.com/paladini/publish-agents.git
cd publish-agents
npm install && npm run build -w @paladini/medium-publisher-mcp
npm link -w @paladini/medium-publisher-mcp
medium-publisher login
```

### GitHub Packages

```bash
npm install -g @paladini/medium-publisher-mcp@beta --@paladini:registry=https://npm.pkg.github.com
```

Requires a GitHub PAT with `read:packages` in your `~/.npmrc`.

---

## Authentication

No Medium API key. One interactive login saves browser cookies to disk.

| Platform | Default session path |
|----------|---------------------|
| Windows | `%LOCALAPPDATA%\medium-publisher\storageState.json` |
| macOS / Linux | `~/.local/share/medium-publisher/storageState.json` |

**Environment overrides:** `MEDIUM_STATE_PATH` · `MEDIUM_PUBLISHER_HOME`

```bash
medium-publisher login
medium-publisher session-check --json
```

### Login browser modes

| Mode | Flag | Use when |
|------|------|----------|
| Bundled Chromium | `--browser bundled` | Default; isolated session |
| System Chrome/Edge profile | `--browser system-profile` | Reuse an existing logged-in profile |
| CDP attach | `--browser cdp` | After `medium-publisher browser-start` |

Publish commands always use **bundled Chromium + saved storageState** (not your daily browser profile).

---

## CLI reference

```bash
medium-publisher login [options]
medium-publisher browser-start [--channel chrome|msedge] [--cdp-url URL]
medium-publisher session-check [--json]
medium-publisher publish-devto --url DEVTO_URL [mode] [options]
medium-publisher import --url URL [--canonical URL] [--publish] [--dry-run] [--json]
medium-publisher publish --title T --body-file PATH [--tags a,b,c] [--subtitle TEXT] [--cover URL|PATH] [mode] [options]
medium-publisher list-stories [--status drafts|scheduled|published|unlisted] [--limit N] [--json]
medium-publisher extract --url MEDIUM_DRAFT_URL [--json]
medium-publisher fix-draft --url URL --actions-file fixes.json [--json]
medium-publisher open-draft --url URL [--json]
```

Mode: `--draft` (default), `--publish`, or `--schedule-at YYYY-MM-DDTHH:mm [--timezone IANA]`.

| Option | Purpose |
|--------|---------|
| `--metadata PATH` | JSON with `previewTitle`, `subtitle` and `topics` |
| `--draft-url URL` | Resume a specific draft |
| `--force-new` | Start a second story on purpose |
| `--report PATH` | Where to write the full JSON report |
| `--dry-run` | Validate without a browser (exit code 5) |
| `--json` / `--verbose` | Compact result / full report |

### Exit codes

| Code | Meaning |
|------|---------|
| `0` | Success |
| `1` | Failure |
| `2` | Usage error |
| `3` | Session missing or expired → run `login` |
| `4` | Timeout |
| `5` | Dry-run completed |

### Examples

**Cross-post DEV.to as draft (safe default):**

```bash
medium-publisher publish-devto \
  --url "https://dev.to/paladini/my-tutorial" \
  --draft --json
```

**Import a public URL without publishing:**

```bash
medium-publisher import \
  --url "https://dev.to/author/slug" \
  --json
```

**Review formatting after import:**

```bash
medium-publisher extract --url "https://medium.com/p/…/edit" --json
```

**Apply targeted fixes:**

```bash
medium-publisher fix-draft \
  --url "https://medium.com/p/…/edit" \
  --actions-file fixes.json --json
```

`fixes.json` example:

```json
[
  { "type": "removeEmptyCodeBlocks" },
  { "type": "mergeAdjacentCodeBlocks" },
  { "type": "promoteDemoteHeading", "blockIndex": 4, "level": 2 }
]
```

---

## MCP server

Transport: **stdio** (newline-delimited JSON-RPC).

### Client configuration

**Cursor** — Settings → MCP → Add Server:

```json
{
  "mcpServers": {
    "medium-publisher": {
      "command": "medium-publisher-mcp"
    }
  }
}
```

**Claude Code:**

```bash
claude mcp add medium-publisher -- medium-publisher-mcp
```

### Tools

| Tool | Description |
|---|---|
| **`medium_publish_from_devto`** | Draft, publish or schedule a DEV.to article |
| `medium_publish` | The same for local Markdown: `title`, `body`, `tags`, `subtitle`, `cover_image` plus `mode`, `schedule_at`… |
| `medium_list_stories` | Read-only list of drafts, scheduled, published and unlisted stories |
| `medium_session_check` | Verify the saved session |
| `medium_import` | Import any public URL without rebuilding its body |
| `medium_extract` | Outline and formatting flags of a draft |
| `medium_fix_draft` | Apply fix actions to a draft |
| `medium_open_draft` | Open a draft in a visible browser |

### `medium_publish_from_devto`

| Argument | Meaning |
|---|---|
| `devto_url` | Public DEV.to article (required) |
| `mode` | `draft` (default), `publish` or `schedule` |
| `schedule_at` | `YYYY-MM-DDTHH:mm`, at least 15 minutes ahead; implies `schedule` |
| `timezone` | IANA name, e.g. `America/Sao_Paulo`. Default: `timezone` in the config, then the system |
| `metadata` | `{ previewTitle, subtitle, topics }` (100 / 140 characters / 5 topics); omitted fields come from the article |
| `draft_url` | Resume a specific draft; known drafts are resumed automatically |
| `force_new` | Start a second story even if this one was already published or scheduled |
| `dry_run` | Validate without opening a browser |
| `canonical_url` | Expected canonical link, checked after publishing |
| `publish` | Deprecated alias for `mode: "publish"` |

### When it fails

| `error.code` | What to do |
|---|---|
| `already_published`, `already_scheduled` | Nothing: the story exists. `force_new` only if you want a second one |
| `unverified`, `needs_reconciliation` | **Do not publish again.** Run `list-stories` / `medium_list_stories` first. If the story is neither live nor scheduled, retry with its `draft_url` |
| `schedule_mismatch` | It is scheduled, but for another time: fix the time on Medium |
| `busy` | Another run is in progress: wait, then call again |
| `timeout` | Call again: it resumes the same draft |
| `content_mismatch` | The saved draft differs from the source: read `issues` and open the draft |
| `devto_fetch_failed`, `invalid_content`, `invalid_schedule` | Fix the input; no draft was created |
| anything else with `retryable: true` | Call again with the same arguments |

### Client timeouts

A run takes 1–5 minutes (hard limit: 14). The server sends MCP progress notifications, but some
clients still stop waiting early. In Codex, set `tool_timeout_sec = 900` for this server in
`~/.codex/config.toml`. If a client gives up, call the tool again with the same arguments: it
resumes the same draft and never publishes twice.

---

## `publish-devto` pipeline

Single browser session, end to end:

```
validate article, metadata and schedule (no browser yet)
    → import, or resume the known draft
    → title → original cover + alt text
    → rebuild the body from Markdown → reload → compare with the source
    → publish dialog: SEO title, subtitle, topics [publish / schedule]
    → final click, once
    → verify: public page, or the Scheduled tab
```

**Import DOM note:** the import URL field is a **contenteditable** div, not a search `<input>`. The package targets the correct element automatically.

---

## Configuration

File: `%APPDATA%\medium-publisher\config.json` (Windows) or `~/.config/medium-publisher/config.json`

| Key | Default | Purpose |
|-----|---------|---------|
| `publishByDefault` | `false` | `import` only: publish without `--publish` |
| `timezone` | `""` | Default timezone for `--schedule-at` (empty = system) |
| `headless` | `false` | Keep `false`: Medium's Cloudflare check blocks headless browsers |
| `slowMo` | `0` | Delay ms for debugging selectors |
| `username` | `""` | Soft session validation hint |
| `importTimeoutMs` | `120000` | Import preview timeout |
| `saveTimeoutMs` | `30000` | Autosave wait after edits |

---

## Programmatic API

```typescript
import { publishFromDevto } from '@paladini/medium-publisher-mcp';

const result = await publishFromDevto({
  devtoUrl: 'https://dev.to/user/slug',
  mode: 'schedule',
  scheduleAt: '2027-01-15T18:00',
  timezone: 'America/Sao_Paulo',
});
if (!result.ok) console.error(result.error);
```

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| Exit code `3` / session errors | `medium-publisher login` |
| Import hangs on preview | Article must be **public**; check `importTimeoutMs` |
| A topic is missing | See `warnings`: Medium had no matching topic |
| Code blocks split after import | Run `extract` → `fix-draft` or use `publish-devto`, which rebuilds the body |

Reports and screenshots: `%LOCALAPPDATA%\medium-publisher\artifacts\` (Windows).

More: [TROUBLESHOOTING.md](https://github.com/paladini/publish-agents/blob/master/skills/publish-medium/TROUBLESHOOTING.md)

---

## Limitations

- Requires Node.js **≥ 20**
- Medium UI changes can break selectors; report issues on GitHub
- Respect Medium's terms of service; do not spam publishes
- DEV.to article must be **published** (public API returns `body_markdown`)
- 2FA / bot challenges may require manual intervention in headed mode
- A browser window opens while it works
- Covers must be PNG, JPEG or GIF, up to 25 MB; if the upload fails, the draft continues without a cover and says so in `warnings`
- Markdown tables become bullet lists (Medium has no tables)
- `medium_publish` cannot set a canonical link; publish from DEV.to when you need one

---

## Related

| Resource | Link |
|----------|------|
| Monorepo | [paladini/publish-agents](https://github.com/paladini/publish-agents) |
| DEV.to → Medium guide | [docs/devto-to-medium.md](https://github.com/paladini/publish-agents/blob/master/docs/devto-to-medium.md) |
| Full reference | [docs/medium-publisher.md](https://github.com/paladini/publish-agents/blob/master/docs/medium-publisher.md) |
| LinkedIn cross-post | [@paladini/linkedin-publisher-mcp](https://www.npmjs.com/package/@paladini/linkedin-publisher-mcp) |
| MCP setup | [mcp/medium/README.md](https://github.com/paladini/publish-agents/blob/master/mcp/medium/README.md) |

---

## License

[MIT](https://opensource.org/licenses/MIT) · [Fernando Paladini](https://github.com/paladini)
