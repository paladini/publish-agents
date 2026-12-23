# Medium publisher — troubleshooting

## Session expired (exit 3)

```bash
medium-publisher login
```

Prefer `--browser system-profile` (default) if Medium works in your normal Chrome.

## Chrome says profile in use

Close **every** Chrome window (check system tray), then retry.

Or use CDP mode:

```powershell
medium-publisher browser-start
medium-publisher login --browser cdp
```

## browser-start / CDP connect failed

- Close normal Chrome first, then `medium-publisher browser-start`.
- Default CDP URL: `http://127.0.0.1:9222` (override with `--cdp-url` or `MEDIUM_CDP_URL`).
- Then: `medium-publisher login --browser cdp`.

## Import fails / timeout (exit 4)

- Confirm URL loads in a private browser tab (no paywall).
- dev.to posts must be **published**, not draft.
- Increase timeout in config: `importTimeoutMs: 180000`.
- Check screenshot in `artifacts/` folder under app data dir.

## Import button not found

Medium changed UI. Update selectors in:

`packages/medium-publisher/src/lib/medium/selectors.ts`

Run dry-run with `headless: false` in config to watch the browser.

## Publish page stays blank

Medium's `/submission` page sometimes fails to load its scripts. The tool reloads it up to twice. If it still fails, call it again: it resumes the same draft.

## "Already scheduled" / "Already published"

The local registry (`drafts.json` in the app data folder) says this article is done. If you deleted the story on Medium and want it again, use `--force-new`.

## "Another medium-publisher run is still in progress"

Wait for it. The lock is released automatically, even if the process died.

## 2FA / captcha during login

Use interactive `login` (headful browser). Complete verification manually, then press Enter.

## Cloudflare "Just a moment…" or signed-out session

Wait for the challenge; if it does not pass after one reload, stop and renew the saved session with `medium-publisher login` (do not ask for the password in chat). A real "Sign in with Google / Sign in with email" page also means the saved session expired.

## "You've edited this story elsewhere"

The same story is open in another browser/tab (for example the OpenBot browser). Navigate that tab to `https://medium.com/me/stories` and retry against the **same** draft URL; do not import a new draft.

## Chromium not installed

```bash
npx playwright install chromium
```

## Permission errors on clipboard paste

Run with `headless: false`. Windows may need browser focused during paste step.

## Cover missing or broken placeholder after import

Symptom: the draft has no visible cover, or has a blank `figure.graf--figure` with `data-external-src`; title/cover/body may still be hydrating.

- `publish-devto` / `medium_publish_from_devto` uploads the original image and sets alt text; the reason for a failure is in `warnings`. Call it again to retry on the same draft.
- To repair it by hand, follow **Cover image** in `SKILL.md`: original PNG/JPEG/GIF → native inline menu image upload → `data-image-id` → remove broken placeholder → ALT = article title → verify after reload.
- WebP/AVIF from DEV.to's `media2.dev.to/dynamic/image` proxy is rejected by Medium's uploader. Decode the original `https://...` URL embedded after `https%3A%2F%2F` in `cover_image` / `social_image`.
- On a resumed draft, wait for an existing hero to finish loading (`naturalWidth > 0`, figure height > 0) and reuse it; never insert a second cover.
- If download/upload fails after 2 attempts, record the warning and continue without cover. Do not create another draft.

## Draft title empty or importer still hydrating

The newly imported draft can open without a title, with a broken cover and a partial body while Medium imports. Wait for a stable `Saved` state before editing. If the title is still empty, type/paste it and confirm persistence: a `Saving` → `Saved` cycle started after the edit, or a 2xx `POST /p/<id>/deltas` started after it. A residual `Saved` label from the importer does not prove the new title was saved. Reload the same draft and restore the title there if needed; never import a second draft.

## Content truncated after reload / stale `Saved`

Medium can keep showing `Saved` from the previous edit while the newest blocks have not reached the server. Confirm each pasted chunk by its own `Saving` → `Saved` transition after the paste (or a 2xx `/deltas` started after it), wait for a short quiet period before reloading, then compare the reloaded editor with the source (headings, code count and text, lists, links, images, word count). On mismatch, rewrite the body once in the same draft; if the identical failure repeats, stop and keep the draft URL for resume.

If `navigator.clipboard.write` + `Ctrl+V` inserts nothing, dispatch a synthetic `ClipboardEvent('paste')` with `DataTransfer` (`text/html` + `text/plain`) on the focused editor element. A final single-paragraph chunk may fill the trailing paragraph without increasing block count: treat it as inserted when blocks **or** visible characters grow. A trailing `graf--p graf--trailing` showing only `Tell your story…` is the editor's empty cursor paragraph, not leftover imported content.

## Publish or schedule verification failed

If a publish/schedule action reports a verification error, do **not** republish or create another draft. Run `medium-publisher list-stories` / `medium_list_stories` or re-extract the draft first. If the story is already live or scheduled, reconcile local records with its real Medium URL. Scheduled lists may show the shorter preview title instead of the full article title; match by Medium ID as well. Treat `Saved` as proof only after a `Saving` → `Saved` transition (or `/deltas` 2xx) started after the latest edit.
