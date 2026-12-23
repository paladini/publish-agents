---
name: publish-devto-to-medium
description: >-
  Cross-post a DEV.to article to Medium: draft, publish now or schedule, with
  cover, clean formatting, SEO metadata and verification, through the
  medium_publish_from_devto MCP tool. Use when the user wants a DEV.to article
  on Medium.
disable-model-invocation: true
---

# DEV.to → Medium

One tool does the whole job: import, title, original cover + alt text, body rebuilt from the
source Markdown, SEO metadata, topics, publish or schedule, and verification.

## 1. Choose the mode

| The user said | Mode |
|---|---|
| "put it on Medium", "prepare", nothing explicit | `draft` (default) |
| "publish it", "go live" | `publish` |
| a date or time | `schedule_at` + `timezone` |

Never publish or schedule without an explicit request. The DEV.to article must already be public.

## 2. Write the metadata

Read the article first, then:

- `previewTitle`: up to 100 characters, usually the title.
- `subtitle`: up to 140 characters; specific and faithful, no clickbait. If the DEV.to description ends in `...`, write one from the introduction.
- `topics`: 4–5 specific Medium topics.

## 3. Call the tool

```json
{
  "devto_url": "https://dev.to/author/slug",
  "mode": "schedule",
  "schedule_at": "2027-01-15T18:00",
  "timezone": "America/Sao_Paulo",
  "metadata": { "subtitle": "…", "topics": ["Docker", "Self Hosted", "Privacy", "Open Source"] }
}
```

CLI equivalent, with the metadata in a JSON file:

```bash
medium-publisher publish-devto --url "<url>" --schedule-at 2027-01-15T18:00 --timezone America/Sao_Paulo --metadata meta.json --json
```

It takes 1–5 minutes and opens a browser window. Tell the user not to use that window.

## 4. Read the result

`ok: true` was already checked on Medium; no manual review is needed. Report `warnings` (missing
cover, skipped topic).

| `error.code` | Do |
|---|---|
| `already_published`, `already_scheduled` | Report the existing story. Use `force_new` only if the user asks for a second one |
| `unverified`, `needs_reconciliation` | **Never publish again.** Call `medium_list_stories`. If it is live or scheduled, report that. If not, retry with its `draft_url` |
| `schedule_mismatch` | It is scheduled for another time: tell the user to fix it on Medium |
| session error (exit code 3) | Ask the user to run `medium-publisher login`. Never ask for a password |
| others with `retryable: true`, or a client timeout | Call once more with the same arguments; it resumes the same draft |
| the same error twice | Stop. Report `error.message`, `draft_url` and `report_path` |

## 5. Report

Status, Medium URL, local date and timezone if scheduled, topics applied, and warnings. If the
source file has frontmatter, add `medium_url`.

## Do not

- Import again or use `force_new` to escape a failure: that creates duplicates.
- Commit `storageState.json` or credentials.
- Gate CI on Medium browser automation.

## Reference

- [medium-publisher reference](../../docs/medium-publisher.md)
- [Troubleshooting](../publish-medium/TROUBLESHOOTING.md)
- Repairing an existing draft by hand: **review-medium-import**
