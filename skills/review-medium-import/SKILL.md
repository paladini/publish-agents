---
name: review-medium-import
description: >-
  Review and fix Medium drafts after DEV.to import. Compare source markdown with
  extracted Medium editor outline, fix formatting (code blocks, headings), confirm
  autosave. Use after medium_import or when import formatting looks broken.
disable-model-invocation: true
---

# Review Medium import formatting

> DEV.to articles do not need this: `medium_publish_from_devto` rebuilds and verifies the body itself. Use this skill for other sources, or to repair an existing draft.

Run **after** `medium_import` (draft) when cross-posting from DEV.to or other markdown sources. DEV.to → Medium import often breaks code fences, splits blocks, or leaves raw markdown.

## Prerequisites

- `publish-agents` built (`npm install && npm run build`)
- Valid Medium session (`medium-publisher session-check`)
- Source markdown (DEV.to body or local `.md` file)
- `medium_url` from import result (draft editor URL)

## Pipeline

### 1. Import draft (if not done)

```bash
cd D:\code\publish-agents
npm run medium -- import --url "<public dev.to URL>" --json
```

Result includes `medium_url`, `extract` (blocks + `flags`), and screenshot path.

### 2. Load source markdown

- From DEV.to MCP / API: `body_markdown` of the published article
- Or local file used to publish DEV.to

Keep this as the **ground truth** for structure and code fences.

### 3. Compare source vs extract

Inspect `extract.blocks` and `extract.flags`:

| Check | Source (markdown) | Medium extract issue |
|---|---|---|
| Headings | `#` / `##` / `###` hierarchy | `raw_markdown_heading`, wrong `heading2`/`heading3`/`paragraph` |
| Code fences | ` ```lang ` blocks | `empty_code_block`, `adjacent_code_blocks`, `raw_markdown_fence` |
| Paragraphs | blank lines between sections | `empty_paragraph` (a trailing `graf--p graf--trailing` with only `Tell your story…` is the editor's empty cursor paragraph, not content) |
| Bold/links | `**`, `[text](url)` | literal `**` or broken links in block text |
| Lists | `-` / `1.` | merged into paragraphs |
| Tables | readable list | Medium has no table block; tables become bullet lists |
| Cover | loaded hero (`naturalWidth > 0`) with `data-image-id` and ALT = title | missing hero, blank `figure.graf--figure` with `data-external-src` / empty or `data:` `src`, or duplicate cover |
| Autosave | saved after the latest edit | stale `Saved` left from before the last paste/title edit |

Build a fix plan: list issues → intended fix action per issue.

**Cover and hydration checks:**

- The importer fills title, cover and body asynchronously. Wait for a stable `Saved` state before editing; a fresh draft can briefly have an empty title and broken cover.
- A figure is a valid cover only when its image has a non-`data:` `src`, `naturalWidth > 0`, figure height > 0 and a persisted `data-image-id`. Synthetic image paste does not attach `data-image-id`.
- To fix a missing cover, follow **Cover image** in [`../publish-medium/SKILL.md`](../publish-medium/SKILL.md) or run `publish-devto` on the same article: original DEV.to PNG/JPEG/GIF → native inline menu upload → verify `data-image-id` → remove the broken placeholder figure → ALT = article title → verify again after reload. DEV.to's `media2` proxy returns WebP/AVIF, which Medium's uploader rejects; use the original asset embedded in the URL.
- On a resumed draft with a valid hero, reuse it and wait for the bitmap to finish loading; never upload a second cover. If upload fails, warn and continue without cover rather than creating another draft.

### 4. Apply fixes in editor

Use MCP `medium_fix_draft` or CLI:

```bash
npm run medium -- fix-draft --url "<medium_url>" --actions-file ./fixes.json --json
```

`fixes.json` example:

```json
[
  { "type": "removeEmptyCodeBlocks" },
  { "type": "mergeAdjacentCodeBlocks" },
  { "type": "replaceBlockText", "blockIndex": 4, "text": "Section title" },
  { "type": "promoteDemoteHeading", "blockIndex": 4, "level": 2 }
]
```

Action reference:

- `removeEmptyCodeBlocks` — delete empty `pre` blocks
- `mergeAdjacentCodeBlocks` — join consecutive code blocks (split import artifact)
- `replaceBlockText` — replace block text (headings, cleanup raw markdown)
- `promoteDemoteHeading` — set block to H2/H3/paragraph via format menu

Re-run `medium_extract` (or read `extract` from fix result) until flags are acceptable or only minor issues remain.

### 5. Manual fallback

If automation cannot fix a block (complex tables, embeds, images):

1. `medium_open_draft` or `open-draft --url` (headed browser)
2. Edit manually in Medium editor
3. Re-run `extract` to verify

### 6. Confirm save — do not publish

- Fix commands wait for Medium **Saved**, but `Saved` can be stale from a previous edit. Trust it only after a `Saving` → `Saved` transition (or a 2xx `/deltas`) started **after** the latest paste/title edit, then wait a short quiet period before reloading.
- If `navigator.clipboard.write` + `Ctrl+V` inserts nothing, use a synthetic `ClipboardEvent('paste')` with `DataTransfer` (`text/html` + `text/plain`); a final single-paragraph chunk may increase visible characters without increasing block count.
- Reload the same draft and re-check: title, cover `data-image-id` + ALT, headings, code block count/text (blank lines and `#` comments preserved), lists, links, images and word count.
- On mismatch, rewrite the body once in the same draft; if the identical failure repeats, stop and keep the draft URL for resume. Never import a second draft.
- Verify draft appears under `medium.com/me/stories`
- **Do not** call `--publish` unless user explicitly asks

### 7. Report to user

```markdown
## Medium import review

- **Draft URL:** …
- **Issues found:** …
- **Fixed:** …
- **Remaining (manual):** …
- **Extract flags:** …
- **Cover image:** OK (loaded + ALT) / warning: <reason>
```

## MCP tools

| Tool | Purpose |
|---|---|
| `medium_import` | Import URL → draft + extract |
| `medium_extract` | Re-read editor outline |
| `medium_fix_draft` | Apply fix actions + autosave |
| `medium_open_draft` | Headed inspection |

## Security checks

Before considering the draft ready:

- No accidental paste of API keys, tokens, or `.env` values (compare suspicious blocks to source)
- No `eval(` / inline secrets in code blocks that weren't in source
- Links point to expected domains (no injected redirect URLs)
- Canonical/source attribution matches DEV.to URL if cross-posting

## Related skills

- **publish-devto-to-medium** — full end-to-end pipeline (import + review + publish)
- **publish-medium** — login, import CLI
- **publish-crosspost** — DEV.to → Medium pipeline
- **user-devto** — fetch source markdown

Full reference: [docs/devto-to-medium.md](../../docs/devto-to-medium.md)

## Do not

- Publish automatically after review
- Skip comparison with source markdown
- Ignore `adjacent_code_blocks` on technical posts (common import bug)
- Edit while the importer is still hydrating (empty title, broken cover, partial body)
- Create a second draft after a save/reformat failure; reuse the same draft URL
- Trust a stale `Saved` label or synthetic image paste (no persisted `data-image-id`)
