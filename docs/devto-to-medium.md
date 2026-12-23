# DEV.to → Medium cross-posting guide

This document captures the **important implementation details** for cross-posting from DEV.to to Medium using `publish-agents`. Read this before changing the import flow or debugging broken drafts.

## Why browser automation?

Medium has **no stable public write API**. The supported path is:

1. Publish on DEV.to (REST API via `user-devto` MCP).
2. Import the public DEV.to URL into Medium’s official **Import story** tool.
3. Rebuild the body from the source Markdown, because the import is lossy.

**`publish-devto` / `medium_publish_from_devto` does all of this**, including publishing and scheduling. The step-by-step commands below are for repairs and for pages that are not on DEV.to.

Authentication uses **saved browser cookies** (`storageState.json`), not API keys.

## Architecture

```
DEV.to (API)          Medium (browser)
     │                       │
     │  public URL           │  Patchright + cookies
     └──────────► import ───►│  editor + autosave
                               │
                    extract / fix-draft / publish
```

| Layer | Location |
|---|---|
| CLI + MCP | `packages/medium-publisher` |
| Skills | `skills/publish-devto-to-medium`, `review-medium-import`, `publish-medium` |
| Session file | `%LOCALAPPDATA%\medium-publisher\storageState.json` (Windows) |

## Correct import URL

The import page is:

**`https://medium.com/p/import`**

Do **not** use `/me/stories/import` as the primary entry. The page title is *Import your story*; heading: **See your story on Medium**.

### Critical DOM detail

The import URL field is **not** an `<input>`. It is a **`contenteditable` div** with placeholder text `http://www.yoursite.org/your-post`.

The only visible `<input>` on that page is the header **Search Medium** field (`type="search"`). Code that does `page.locator('input').first()` will fill search instead of the import field — a common bug we fixed.

**Correct fill sequence:**

1. Wait for heading `See your story on Medium`.
2. Target `[contenteditable="true"]` (first block in import section, or following “Enter a link to your blog post”).
3. Click → Ctrl+A → Backspace → type URL.
4. Click **Import** button.

## End-to-end workflow

### 1. One-time login

```powershell
cd publish-agents
medium-publisher login
```

Cookies persist for months unless you log out of Medium in the browser.

### 2. Publish on DEV.to first

Medium import needs a **public** URL. DEV.to first also sets canonical attribution correctly.

### 3. Import as draft

```bash
npm run medium -- import --url "https://dev.to/author/slug" --json
```

Response includes:

- `medium_url` — draft editor URL
- `extract` — structured outline + formatting flags
- `screenshot` — artifact under `%LOCALAPPDATA%\medium-publisher\artifacts\`

### 4. Review formatting (required for technical posts)

Import often causes:

| Problem | Extract flag |
|---|---|
| Empty code block | `empty_code_block` |
| One fence split into two blocks | `adjacent_code_blocks` |
| Raw markdown in body | `raw_markdown_heading`, `raw_markdown_fence` |
| Extra blank paragraphs | `empty_paragraph` |

Compare against DEV.to `body_markdown` (ground truth).

The one-shot `publish-devto` / `medium_publish_from_devto` flow does not depend on this review: it replaces the imported body with blocks generated from `body_markdown`, reloads the draft and compares title, headings, code, lists, links, images and word count. A draft that differs is never published.

### 5. Apply fixes

```bash
npm run medium -- fix-draft --url "<medium_url>" --actions-file fixes.json --json
```

Actions:

| Action | Purpose |
|---|---|
| `removeEmptyCodeBlocks` | Delete empty `pre` blocks |
| `mergeAdjacentCodeBlocks` | Join consecutive code blocks |
| `replaceBlockText` | Replace block text (headings, cleanup) |
| `promoteDemoteHeading` | Set H2 / H3 / paragraph |

Re-run extract until flags are acceptable:

```bash
npm run medium -- extract --url "<medium_url>" --json
```

### 6. Security checks

Before publish:

- No secrets in Medium that weren’t in source markdown
- Links point to expected domains
- Code blocks not truncated or injected

### 7. Publish (opt-in)

Default: **stop at draft**. Publish or schedule only when explicitly requested:

```bash
medium-publisher publish-devto --url "https://dev.to/..." --publish
medium-publisher publish-devto --url "https://dev.to/..." --schedule-at 2027-01-15T18:00 --timezone America/Sao_Paulo
```

Success means the public page (or the Scheduled tab) was checked. If verification fails, **do not run it again**: use `list-stories` first.

## Draft save behavior

After import, the tool:

1. Opens the story editor (via “See your story” or direct editor URL).
2. Waits for Medium **Saved** indicator (or reload fallback, ~30s timeout).
3. Extracts content **before** closing the browser.

## Metadata from DEV.to

During `publish-devto` / `medium_publish_from_devto`, the pipeline reads extra fields from the DEV.to API and applies them on Medium:

| DEV.to field | Medium destination |
|---|---|
| `title` | Story title (editor) + publish preview title (≤100 chars) |
| `description` | SEO subtitle (~140 chars) in the publish dialog; if truncated with `...`, rewrite from the introduction |
| `tag_list` | Up to 5 topics in the publish dialog |
| `cover_image` / `social_image` | Cover, uploaded from the original asset, with the title as alt text |

The JSON result includes `details.subtitle`, `details.tags`, `details.title_set`, and `details.hero_image` when useful for verification.

“Saved as draft” is returned only after autosave is confirmed — not immediately after clicking Import.

### Cover image

The importer often leaves the cover as an empty broken figure (`figure.graf--figure` with `data-external-src`, empty or `data:` `src`), and it fills title/cover/body asynchronously. The package (`cover-image.ts`) therefore does this:

1. Use the original DEV.to asset (`cover_image`, fallback `social_image`). For `https://media2.dev.to/dynamic/image/...https%3A%2F%2F...`, URL-decode the embedded original URL: the proxy returns WebP/AVIF to browsers, which Medium's uploader rejects. Accept only PNG/JPEG/GIF (magic bytes), max 25 MB.
2. After the draft settles, click the empty paragraph between title and first figure/body block, open the inline `+` menu (`button[data-action="inline-menu"]` / `[data-testid="editorAddButton"]`), then trigger `button[data-action="inline-menu-image"]` with `el.click()` and catch the `filechooser`. Pass `{ name, mimeType, buffer }` to upload through Medium's CDN. Synthetic image paste does not attach a persisted `data-image-id`.
3. Wait for a loaded hero (`naturalWidth > 0`, figure height > 0) and `data-image-id`; confirm Medium's own `Saving` → `Saved` cycle after the upload (short quiet period). Remove broken placeholder figures (click + Backspace, wait for 2xx `/deltas` or `Saved`).
4. Set ALT to the article title: hero figure → `button[data-action="alt"]` → `.js-textAreaEditor` → `button[data-action="overlay-submit"]`; wait for `alt` and autosave confirmation.
5. Reload and require the same `data-image-id` and ALT. On resume with a valid hero, wait for its bitmap to load and reuse it without uploading a second cover. If download/upload fails after 2 attempts, record `cover image was not uploaded (...); continuing without cover` and continue without cover; never create a second draft.

### Autosave and title persistence

- A residual `Saved` label from the importer is not proof that a new title or pasted block was saved. Confirm each edit by its own `Saving` → `Saved` cycle started after the edit, or a 2xx `/deltas` started after it, then wait for a quiet period before reloading.
- If `navigator.clipboard.write` + `Ctrl+V` inserts nothing, dispatch a synthetic `ClipboardEvent('paste')` with `DataTransfer` (`text/html` + `text/plain`). Confirm insertion when blocks **or** visible characters grow (a final single-paragraph chunk may fill the trailing paragraph without adding a block).
- A trailing `graf--p graf--trailing` containing only `Tell your story…` is the empty cursor paragraph, not leftover content.
- After reload, compare title, headings, code blocks (count and text), lists, links, images and word count. On mismatch, rewrite the body once in the same draft; if the identical failure repeats, stop and keep the draft URL for resume.

## CLI commands

| Command | Purpose |
|---|---|
| `session-check` | Verify cookies still valid |
| `import --url` | Import DEV.to URL → draft + extract |
| `extract --url` | Read editor outline from existing draft |
| `fix-draft --url --actions-file` | Apply formatting fixes |
| `publish-devto --url` | One-shot DEV.to → Medium: draft, publish or schedule |
| `list-stories` | Drafts, scheduled, published and unlisted stories |
| `open-draft --url` | Headed browser for manual inspection |

## MCP tools

| Tool | Purpose |
|---|---|
| **`medium_publish_from_devto`** | **DEV.to on Medium**: draft (default), publish or schedule |
| `medium_publish` | The same for local Markdown |
| `medium_list_stories` | Check what is live or scheduled |
| `medium_session_check` | Session validity |
| `medium_import` | Import URL (`status`: `draft` \| `published`) |
| `medium_extract` | Extract outline |
| `medium_fix_draft` | Apply fix actions array |
| `medium_open_draft` | Open draft headed |

### Simplest usage (MCP)

Ask your agent:

> Schedule https://dev.to/author/slug on Medium for January 15 at 18:00, São Paulo time.

```json
{ "devto_url": "https://dev.to/author/slug", "schedule_at": "2027-01-15T18:00", "timezone": "America/Sao_Paulo" }
```

Arguments, result and error codes: [medium-publisher reference](./medium-publisher.md#mcp-tools).

See [`mcp/medium/README.md`](../mcp/medium/README.md) for client setup.

## Cursor skills

| Skill | When to use |
|---|---|
| **`publish-devto-to-medium`** | Full pipeline: import → review → fix → security → publish |
| **`review-medium-import`** | Formatting review only (after import) |
| **`publish-medium`** | Medium login and CLI reference |
| **`publish-crosspost`** | Multi-channel announcements (DEV.to + Medium + TabNews) |

Install skills:

```powershell
.\scripts\install-skills.ps1
```

## Import vs paste

| Mode | Command | Use when |
|---|---|---|
| **Import URL** | `import --url` | Cross-post from DEV.to — **preferred** |
| **Local Markdown** | `publish --body-file` | No public URL; same engine, but no canonical link |

Always prefer import for DEV.to cross-posts.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| URL goes to search box | Wrong selector (`input` vs `contenteditable`) | Use current `import-story.ts` |
| Cloudflare “Just a moment…” | Headless bot check | Run headed once; ensure valid session |
| Draft not in `/me/stories` | Autosave not waited | Check `saveTimeoutMs` in config |
| Split code blocks | Medium import artifact | `mergeAdjacentCodeBlocks` |
| Session exit code 3 | Expired cookies | `medium-publisher login` |

More: [`skills/publish-medium/TROUBLESHOOTING.md`](../skills/publish-medium/TROUBLESHOOTING.md)

## Configuration

`%APPDATA%\medium-publisher\config.json`:

```json
{
  "publishByDefault": false,
  "headless": false,
  "importTimeoutMs": 120000,
  "saveTimeoutMs": 30000
}
```

## What we deliberately skip (for now)

- Automatic publish after review (user must opt in)
- CI E2E against live Medium
- Medium official API (unavailable)

## Related docs

- [Architecture](./architecture.md)
- [Setup guide](./setup-guide.md)
- [Medium package README](../packages/medium-publisher/README.md)
