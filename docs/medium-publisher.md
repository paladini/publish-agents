# medium-publisher reference (v1.0.0-beta.1)

Complete reference for `@paladini/medium-publisher-mcp` as implemented in this repository.

## Install from this repo

```powershell
git clone git@github.com:paladini/publish-agents.git
cd publish-agents
npm install
npm run build
cd packages/medium-publisher
npm link
patchright install chromium
medium-publisher login
```

Register MCP in your client (`medium-publisher-mcp`). See [mcp/medium/README.md](../mcp/medium/README.md).

## Binaries

| Binary | Entry |
|---|---|
| `medium-publisher` | CLI |
| `medium-publisher-mcp` | MCP stdio server |

Monorepo shortcut: `npm run medium -- <command>` from repo root.

## Authentication

- **No Medium API key.** One interactive login saves cookies to Playwright/Patchright `storageState`.
- **Windows path:** `%LOCALAPPDATA%\medium-publisher\storageState.json`
- **Override:** `MEDIUM_STATE_PATH`, `MEDIUM_PUBLISHER_HOME`
- **Expired session:** exit code `3` → run `medium-publisher login`

### Login browser modes

| Mode | Flag | Notes |
|---|---|---|
| `bundled` | `--browser bundled` | Default in code. Isolated Patchright Chromium |
| `system-profile` | `--browser system-profile` | Real Chrome/Edge profile; close browser first |
| `cdp` | `--browser cdp` | Attach after `browser-start` |
| `chrome` / `edge` | `--browser chrome` | Installed browser, isolated session |

Publish/import commands always use **bundled Chromium + storageState** (not system profile).

## CLI commands

| Command | Description |
|---|---|
| `login` | Interactive login, save session |
| `browser-start` | Chrome with remote debugging for CDP login |
| `session-check [--json]` | Verify session |
| `import --url URL [--publish] [--dry-run] [--json]` | Import public URL → draft + extract |
| `publish-devto --url URL [mode] [options]` | **DEV.to → Medium**: draft, publish or schedule |
| `publish --title T --body-file PATH [--cover URL\|PATH] [mode] [options]` | The same engine for local Markdown |
| `list-stories [--status S] [--limit N] [--json]` | Drafts, scheduled, published, unlisted |
| `extract --url URL [--json]` | Extract editor outline from draft |
| `fix-draft --url URL --actions-file PATH [--json]` | Apply fix actions in editor |
| `open-draft --url URL [--json]` | Open draft in headed browser |

Modes and options: see the [package README](../packages/medium-publisher/README.md#cli-reference).

### Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Failure |
| 2 | Usage error |
| 3 | Session missing/expired |
| 4 | Timeout |
| 5 | Dry-run completed |

## MCP tools

Transport: newline-delimited JSON-RPC on stdio.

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

### Client timeouts

A run takes 1–5 minutes (hard limit: 14). The server sends MCP progress notifications, but some
clients still stop waiting early. In Codex, set `tool_timeout_sec = 900` for this server in
`~/.codex/config.toml`. If a client gives up, call the tool again with the same arguments: it
resumes the same draft and never publishes twice.

### `medium_publish_from_devto` arguments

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

### Result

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

### Failures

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

## Publishing pipeline

Shared by `publish-devto`, `publish` and their MCP tools (`pipeline.ts`).

| Stage | What happens | Proof required |
|---|---|---|
| `preflight` | Fetch the article; convert Markdown; check metadata, schedule and draft registry | — |
| `import` / `new-story` / `open-draft` | Create the draft once, or resume it. Its URL is stored immediately | Editor URL |
| `import-settle` | Wait until the importer stops changing the draft | Stable DOM |
| `set-title`, `set-cover` | Title; original image through Medium's own upload menu; alt text | Autosave, `data-image-id` |
| `reformat` | Clear the body, paste it from the source in chunks, reload | Title, headings, code, lists, links, words and cover match the source |
| `publish-dialog`, `schedule-dialog` | SEO fields, topics, date picker | Fields and picker show the requested values |
| `verify-published` | Open the public page | URL with the draft's ID, H1, canonical |
| `verify-scheduled` | Open the draft and the Scheduled tab | "Review scheduled story" and Medium's own `publishAt` |

Rules:

- A resumed draft that already matches the source is left untouched.
- Up to 3 attempts, 2 body rewrites and 2 cover uploads. The same error twice in a row stops the run.
- After the final Publish/Schedule click nothing is retried. The registry keeps `submitting` until the result is verified.
- The browser runs in the requested timezone, because Medium's date picker uses the browser's.
- Publish opens `/p/<id>/submission`. When that page stays blank (Medium's CDN sometimes serves its scripts without CORS headers), it is reloaded.

## Import flow (manual)

1. Goto `https://medium.com/p/import`
2. Wait for heading “See your story on Medium”
3. Type URL into first `[contenteditable="true"]` in import section
4. Click Import → “See your story” → editor
5. Wait for “Saved” (or reload fallback, `saveTimeoutMs`)
6. Optional: `extract`, `fix-draft`, publish

## Extract format

```json
{
  "title": "...",
  "blocks": [{ "index": 0, "type": "paragraph|heading2|code|...", "text": "..." }],
  "medium_url": "...",
  "wordCount": 1200,
  "codeBlockCount": 5,
  "flags": [{ "code": "adjacent_code_blocks", "blockIndex": 3, "message": "..." }]
}
```

Flag codes: `empty_code_block`, `adjacent_code_blocks`, `raw_markdown_heading`, `raw_markdown_fence`, `empty_paragraph`.

## Fix actions (`fix-draft`)

JSON array in `--actions-file`:

```json
[
  { "type": "removeEmptyCodeBlocks" },
  { "type": "mergeAdjacentCodeBlocks" },
  { "type": "replaceBlockText", "blockIndex": 4, "text": "Section title" },
  { "type": "promoteDemoteHeading", "blockIndex": 4, "level": 2 }
]
```

`level`: `2`, `3`, or `"paragraph"`.

## Configuration

File: `%APPDATA%\medium-publisher\config.json` (Windows) or `~/.config/medium-publisher/config.json`

| Key | Default | Purpose |
|---|---|---|
| `publishByDefault` | `false` | `import` without `--publish` |
| `timezone` | `""` | Default for `--schedule-at`; empty = system |
| `headless` | `false` | Keep `false`: Cloudflare blocks headless browsers |
| `slowMo` | `0` | Debug delay ms |
| `username` | `""` | Soft session validation hint |
| `importTimeoutMs` | `120000` | Import preview wait |
| `saveTimeoutMs` | `30000` | Autosave wait after import/edit |
| `browserMode` | `bundled` | Login browser mode |
| `browserChannel` | `chrome` | Chrome vs Edge for profile modes |
| `cdpUrl` | `http://127.0.0.1:9222` | CDP endpoint |

## Source layout

```
packages/medium-publisher/src/
├── cli.ts
├── mcp-server.ts
└── lib/medium/
    ├── pipeline.ts           # stages, retries, timeout, report
    ├── publish-from-devto.ts # source: DEV.to article
    ├── new-story.ts          # source: local Markdown
    ├── markdown.ts           # source → blocks, HTML, expected content
    ├── schedule.ts           # timezone and date rules
    ├── draft-store.ts        # draft registry and lock
    ├── errors.ts             # error codes and retry policy
    ├── editor-session.ts     # editor loading and autosave evidence
    ├── draft-flow.ts         # import, new story, title
    ├── cover-image.ts        # cover upload and alt text
    ├── reformat.ts           # body rewrite and comparison
    ├── publish-dialog.ts     # metadata, topics, date picker, final button
    ├── verify.ts             # published / scheduled evidence, story lists
    ├── list-stories.ts
    ├── import-story.ts, extract-story.ts, fix-draft.ts  # manual tools
    ├── session.ts
    └── selectors.ts
```

## Artifacts

Reports and screenshots: `%LOCALAPPDATA%\medium-publisher\artifacts\`. Draft registry: `%LOCALAPPDATA%\medium-publisher\drafts.json`

## Cursor skills

| Skill | Role |
|---|---|
| `publish-devto-to-medium` | Agent-orchestrated full pipeline |
| `review-medium-import` | Post-import review checklist |
| `publish-medium` | CLI login reference |
| `publish-crosspost` | Multi-channel workflow |

Install: `.\scripts\install-skills.ps1`

## Related

- [DEV.to → Medium guide](./devto-to-medium.md)
- [Architecture](./architecture.md)
- [Setup guide](./setup-guide.md)
