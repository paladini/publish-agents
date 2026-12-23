# Changelog

## 1.0.0-beta.1

New publishing engine, ported from a pipeline proven in daily use.

### Added

- Scheduling: `--schedule-at` / `--timezone`, `mode: "schedule"` / `schedule_at` in MCP.
- Original cover upload with alt text.
- Body rebuilt from the source Markdown and compared with it after a reload.
- `list-stories` and `medium_list_stories`.
- One draft per article (`drafts.json`), resumed automatically; a published or scheduled article is refused without `--force-new`.
- Bounded retries, a 14-minute limit, one run at a time, structured errors and a JSON report for every run.
- `--metadata`, `--draft-url`, `--report`, `--verbose`, `--dry-run`; MCP progress notifications.

### Changed (breaking)

- `publish-devto` and `medium_publish_from_devto` save a **draft** by default. Use `--publish` or `mode: "publish"`.
- Failures return a structured `error` object instead of a string.
- `publish --dry-run` validates without opening a browser and exits with code 5.
- `import --publish` succeeds only after the public page is verified.
- `session-check` opens a visible browser, because Medium blocks headless ones.

### Removed

- The heuristic security check. It compared the imported draft with the source; the body now comes from the source itself.

### Rollback

`npm install -g @paladini/medium-publisher-mcp@0.2.3`. Sessions are compatible.
