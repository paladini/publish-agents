import type { Locator, Page } from 'patchright';
import { firstVisible } from '../browser.js';
import { TimeoutError } from '../output.js';
import { isStoryEditorUrl, waitForStoryEditor } from './editor-utils.js';
import { MEDIUM_URLS, SELECTORS } from './selectors.js';

async function waitForImportPage(page: Page): Promise<void> {
  await page.goto(MEDIUM_URLS.import, { waitUntil: 'domcontentloaded', timeout: 60_000 });

  const onImportPage = await page
    .getByRole('heading', { name: /see your story on medium/i })
    .waitFor({ timeout: 60_000 })
    .then(() => true)
    .catch(() => false);

  if (!onImportPage) {
    throw new Error(`Expected Medium import page but got: ${page.url()}`);
  }

  await page.locator('[contenteditable="true"]').first().waitFor({ timeout: 30_000 });
}

async function findImportUrlField(page: Page): Promise<Locator> {
  const byInstruction = page
    .getByText(/enter a link to your blog post/i)
    .locator('xpath=following::*[@contenteditable="true"][1]');
  if ((await byInstruction.count()) > 0) return byInstruction.first();

  return page.locator('[contenteditable="true"]').first();
}

export async function fillImportUrl(page: Page, url: string): Promise<void> {
  await waitForImportPage(page);

  const field = await findImportUrlField(page);
  if ((await field.count()) === 0) {
    throw new Error(`Could not find import URL field on Medium import page (url: ${page.url()})`);
  }

  await field.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type(url);

  const importBtn =
    (await firstVisible(page, SELECTORS.importButton)) ??
    page.getByRole('button', { name: /^import$/i }).first();
  await importBtn.click();
}

export async function waitForImportPreview(page: Page, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isStoryEditorUrl(page.url())) return;

    const seeStory = page.getByRole('link', { name: /see your story/i });
    const editor = await firstVisible(page, SELECTORS.editor);
    if ((await seeStory.count()) > 0 || editor) return;
    if (await page.getByText(/unable to import|could not import|error/i).count()) {
      throw new Error('Medium reported import failure — check URL is public');
    }
    await page.waitForTimeout(1000);
  }
  throw new TimeoutError(`Import preview did not load within ${timeoutMs}ms`);
}

export async function openImportedDraft(page: Page): Promise<void> {
  const editUrl = isStoryEditorUrl(page.url()) ? page.url() : undefined;

  // Medium changes the URL to /p/<id>/edit before this modal is dismissed.
  // The editor is not interactive until the user clicks "See your story".
  const seeStory = await firstVisible(page, SELECTORS.seeYourStory);
  if (seeStory) {
    await seeStory.click();
    await page.waitForLoadState('domcontentloaded').catch(() => undefined);

    // The click may route through /p/import-story. Return to the stable draft URL
    // captured before the click so callers can save and report the real draft.
    if (editUrl && !isStoryEditorUrl(page.url())) {
      await page.goto(editUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    }
  }

  await waitForStoryEditor(page);
}

export async function runImportOnPage(
  page: Page,
  url: string,
  importTimeoutMs: number,
): Promise<void> {
  await fillImportUrl(page, url);
  await waitForImportPreview(page, importTimeoutMs);
  await openImportedDraft(page);
}
