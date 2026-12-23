---
name: publish-medium
description: >-
  Publish or cross-post to Medium via the medium-publisher CLI (Playwright).
  Use when the user asks to publish on Medium, cross-post from dev.to/TabNews,
  import a story URL, or run medium-publisher login/session-check/import/publish.
disable-model-invocation: true
---

# Publish to Medium

Uses **`@paladini/medium-publisher`** from the **publish-agents** repo — **not** harness-score or other product repos.

## ⚠️ Wrong directory = `Missing script: "medium"`

`npm run medium` only works inside **publish-agents**:

```powershell
cd D:\code\publish-agents
npm run medium -- login
```

From **any** directory (Windows):

```powershell
D:\code\publish-agents\scripts\medium.ps1 login
```

Or after `npm link` in `packages/medium-publisher`:

```powershell
medium-publisher login
```

Set `PUBLISH_AGENTS_ROOT=D:\code\publish-agents` if the repo lives elsewhere.

## Prerequisites

- Node.js 20+
- Repo at `D:\code\publish-agents` (or `PUBLISH_AGENTS_ROOT`)
- Built once: `npm install && npm run build`
- One-time login: see commands above

## Login (reuse your Chrome/Edge session)

Default config uses **`system-profile`** — your real Chrome Default profile.

**If already logged into Medium in Chrome:**

1. Close **all** Chrome windows.
2. `medium-publisher login` → press Enter when `/me/stories` loads.

**If Chrome must stay open:**

```powershell
medium-publisher browser-start
medium-publisher login --browser cdp
```

**Isolated Playwright Chromium (no profile):**

```powershell
medium-publisher login --browser bundled
```

Config: `%APPDATA%\medium-publisher\config.json` — copy from `packages/medium-publisher/config.example.json`.

## Workflow (cross-post — preferred)

1. Confirm the source URL is **public**.
2. `medium-publisher session-check`
3. DEV.to article → use the skill **publish-devto-to-medium** (draft, publish or schedule in one call):

```bash
medium-publisher publish-devto --url "https://dev.to/..." --json                  # draft
medium-publisher publish-devto --url "https://dev.to/..." --publish --json        # only when asked
medium-publisher publish-devto --url "https://dev.to/..." --schedule-at 2027-01-15T18:00 --timezone America/Sao_Paulo --json
```

4. Any other public page → `medium-publisher import --url "https://..." --json`, then **review-medium-import**.
5. To see what is live or scheduled: `medium-publisher list-stories --status scheduled --json`
6. Record returned `medium_url` in the announcement markdown frontmatter (`medium_url:`).

## Workflow (local Markdown)

Same engine, for when no public URL exists (no canonical link):

```bash
npm run medium -- publish --title "..." --body-file ./post.md --cover ./cover.png --json
npm run medium -- publish --title "..." --body-file ./post.md --publish --json
```

## Cover image (proven technique, Dec 2026)

Medium's importer often leaves the cover as an empty broken figure (`figure.graf--figure` with `data-external-src`, no real `src`), and it fills title, cover and body asynchronously. `publish-devto` / `medium_publish_from_devto` uploads the original cover and sets its alt text. The steps below document how, for maintenance and manual repairs:

1. **Pick the original asset.** Use `cover_image` (fallback `social_image`). When the URL is `https://media2.dev.to/dynamic/image/...https%3A%2F%2F...`, URL-decode the embedded original URL: DEV.to's proxy returns WebP/AVIF to browsers, which Medium's image uploader rejects. Accept only PNG, JPEG or GIF (check magic bytes), max 25 MB, 45 s download timeout.
2. **Upload through Medium's native image menu.** Wait for the imported draft to settle (title, body and `Saved` stable). Click the empty paragraph between title and the first figure/body block with a real mouse click, open the inline `+` menu (`button[data-action="inline-menu"]` or `[data-testid="editorAddButton"]`), then trigger `button[data-action="inline-menu-image"]` with `el.click()` (Playwright treats that menu as hidden). Catch the `filechooser` and pass `{ name: "cover-<id>.<ext>", mimeType, buffer }`. Synthetic image paste does **not** attach a persisted `data-image-id`.
3. **Confirm upload and autosave.** Wait until the hero is really loaded (`img.graf-image` with non-`data:` `src`, `naturalWidth > 0`, figure height > 0) and has a `data-image-id`. Confirm Medium's own `Saving` → `Saved` cycle after the upload with about 1.2 s of quiet (20 s timeout); if `Saved` is not confirmed, let verification after reload decide.
4. **Remove the broken importer placeholder.** A `figure.graf--figure` with no image, or with empty/`data:` `src`, is not a cover. Click it, press Backspace, wait for a 2xx `/deltas` started after the deletion (or `Saved`), and verify the figure count dropped. Repeat at most 4 passes.
5. **Set ALT to the article title.** Click the hero figure → `button[data-action="alt"]` → fill `.js-textAreaEditor` (focus, select all, insert text, dispatch `input`) → click `button[data-action="overlay-submit"]`. Wait until the image `alt` matches and autosave confirms.
6. **Reload and verify.** The same `data-image-id` and ALT must still be present after reload. On a resumed draft, if a valid hero already exists, never upload a second cover: wait up to 12 s for its bitmap to load (`naturalWidth > 0`), reuse it, remove stray broken placeholders and fill missing ALT.
7. **Fail soft.** If download or upload still fails after 2 attempts, record `cover image was not uploaded (<reason>); continuing without cover`, keep the rest of the flow going and report the warning. Do not create a second draft or hard-block publication because of the cover.

## When session fails (exit 3)

Tell the user to run **interactive login** — do not store passwords in repo files:

```bash
npm run medium -- login
```

## Style / content

For tone and structure, consult **mcp-me** (`ask_about_me`) before writing. After DEV.to import, run **review-medium-import** or use **publish-devto-to-medium** for the full pipeline. See [docs/devto-to-medium.md](../docs/devto-to-medium.md).

## Do not

- Commit `storageState.json` or `.env` with credentials
- Gate CI on Medium publish (flaky browser)
- Use Playwright when TabNews API CLI exists (future `tabnews-publisher`)
- Blindly retry `import` when a draft already exists (it creates a duplicate; reuse the draft URL with `extract` / `fix-draft` / `open-draft`)
- Use synthetic image paste for the cover (no persisted `data-image-id`)

## Troubleshooting

See [TROUBLESHOOTING.md](./TROUBLESHOOTING.md).
