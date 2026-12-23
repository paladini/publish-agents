/** Getting a draft into a known state: import or create it, let it settle, set the title. */
import { gotoMedium, draftIdFromUrl, editUrlFor, type EditorSession, type EditorStats } from './editor-session.js';
import { PublishError } from './errors.js';
import { EDITOR, MEDIUM_URLS } from './selectors.js';
import { normTitle } from './text.js';

/** Import a public URL. Returns the draft edit URL as soon as Medium creates it. */
export async function importDraft(session: EditorSession, url: string, timeoutMs: number): Promise<string> {
  const { page } = session;
  await gotoMedium(page, MEDIUM_URLS.import);
  await page.getByRole('heading', { name: /see your story on medium/i }).waitFor({ timeout: 45_000 });
  await page.waitForTimeout(800);
  // The import field is a contenteditable that only reacts to real key events.
  const field = page.locator('[contenteditable="true"]').first();
  await field.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type(url, { delay: 8 });
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: /^import$/i }).first().click();

  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const id = draftIdFromUrl(page.url());
    if (id) return editUrlFor(id);
    const href = await page
      .locator('a:has-text("See your story")')
      .first()
      .getAttribute('href', { timeout: 500 })
      .catch(() => null);
    const linked = href ? draftIdFromUrl(new URL(href, MEDIUM_URLS.home).href) : '';
    if (linked) return editUrlFor(linked);
    const text = await page.locator('body').innerText().catch(() => '');
    if (/unable to import|could not import|failed to import|invalid url/i.test(text)) {
      throw new PublishError(`Medium could not import ${url}. Check that the article is public.`, {
        code: 'import_rejected',
        retryable: false,
      });
    }
    await page.waitForTimeout(1000);
  }
  // Import was already submitted: trying again could create a second draft.
  throw new PublishError(
    `Medium did not return a draft within ${Math.round(timeoutMs / 1000)}s. It may still appear in your drafts: check list-stories before retrying.`,
    { code: 'import_timeout', retryable: false },
  );
}

/**
 * The importer keeps writing title, cover and body after /edit opens. Editing
 * during that window races it, and whatever we typed can be wiped.
 */
export async function waitForImportSettled(
  session: EditorSession,
  timeoutMs: number,
): Promise<{ stats: EditorStats; timedOut: boolean }> {
  const start = Date.now();
  let signature = '';
  let stable = 0;
  let stats = await session.stats();
  while (Date.now() - start < timeoutMs) {
    await session.page.waitForTimeout(800);
    stats = await session.stats();
    const next = `${stats.grafCount}|${stats.words}|${stats.status}|${stats.cover?.src}|${stats.title}`;
    stable = next === signature ? stable + 1 : 0;
    signature = next;
    // Without a title the importer may just be pausing: demand a longer calm.
    const needed = stats.title ? 5 : 20;
    if (/^Saved$/i.test(stats.status ?? '') && stats.grafCount >= 4 && stable >= needed) {
      return { stats, timedOut: false };
    }
  }
  return { stats, timedOut: true };
}

/** Open a blank story. Medium only assigns a draft URL after the first save (see ensureTitle). */
export async function openNewStory(session: EditorSession): Promise<void> {
  await session.open(MEDIUM_URLS.newStory);
}

export async function waitForDraftUrl(session: EditorSession, timeoutMs = 30_000): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const id = draftIdFromUrl(session.page.url());
    if (id) return editUrlFor(id);
    await session.page.waitForTimeout(300);
  }
  throw new PublishError('Medium did not assign a URL to the new draft. Check list-stories before retrying.', {
    code: 'draft_not_created',
    retryable: false,
  });
}

/** Make the title match and prove it was saved. Returns whether it had to be typed. */
export async function ensureTitle(session: EditorSession, title: string, canReload: boolean): Promise<boolean> {
  const { page } = session;
  const wanted = normTitle(title);
  const matches = async () => normTitle((await session.stats()).title) === wanted;
  if (await matches()) return false;

  const field = page.locator(EDITOR.title).first();
  let lastError = '';
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      if (canReload && (attempt === 1 ? !(await session.stats()).title : attempt === 4)) {
        // An empty title usually means a half-hydrated editor.
        await session.reload();
        if (await matches()) return attempt > 1;
      }
      await field.waitFor({ state: 'visible', timeout: 20_000 });
      await page.keyboard.press('Escape');
      await field.scrollIntoViewIfNeeded();
      await field.click({ force: true });
      await page.waitForTimeout(500 + attempt * 150);
      const mark = await session.mark();
      if ((await session.stats()).title) {
        await field.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        });
        await page.waitForTimeout(300);
      }
      await page.keyboard.type(title.replace(/\s+/g, ' ').trim(), { delay: 20 + attempt * 8 });
      const saved = await session.waitSaved(mark, 15_000);
      if (saved && (await matches())) {
        session.log(`title saved on attempt ${attempt}`);
        return true;
      }
      lastError = saved ? 'text was overwritten' : 'autosave was not confirmed';
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    session.log(`title attempt ${attempt} failed: ${lastError.slice(0, 200)}`);
    await page.waitForTimeout(700);
  }
  throw new PublishError(`Could not set the Medium title: ${lastError}`, { code: 'title_not_saved' });
}
