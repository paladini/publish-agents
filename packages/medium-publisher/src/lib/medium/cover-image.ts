/** Cover image: fetch the original asset and upload it through Medium's own image menu. */
import fs from 'node:fs';
import path from 'node:path';
import type { EditorSession } from './editor-session.js';
import { EDITOR } from './selectors.js';
import { cleanOneLine } from './text.js';

const MAX_BYTES = 25 * 1024 * 1024;

export type CoverResult = {
  /** true only when the draft has a loaded cover. */
  ok: boolean;
  status: 'uploaded' | 'already-present' | 'none' | 'failed';
  reason?: string;
  source_url?: string;
  bytes?: number;
  mime?: string;
  image_id?: string;
  width?: number;
  height?: number;
  alt?: string;
  placeholders_removed?: number;
};

export type CoverFile = { buffer: Buffer; mime: string; fileName: string };

/**
 * DEV.to's media proxy answers browsers with WebP/AVIF, which Medium's upload
 * rejects. The original asset URL is embedded in the proxy URL: use that.
 */
export function originalImageUrl(url: string): string {
  const marker = url.search(/https?%3A%2F%2F/i);
  if (!/^https?:\/\/media\d*\.dev\.to\/dynamic\/image\//i.test(url) || marker < 0) return url;
  try {
    return decodeURIComponent(url.slice(marker));
  } catch {
    return url;
  }
}

/** Detect by signature: extensions and Content-Type are not reliable here. */
export function mediumImageMime(buffer: Buffer): string {
  if (buffer.length < 12) return '';
  if (buffer.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
  return '';
}

export async function loadCover(source: string): Promise<CoverFile> {
  let buffer: Buffer;
  if (/^https?:\/\//i.test(source)) {
    const res = await fetch(originalImageUrl(source), {
      signal: AbortSignal.timeout(45_000),
      headers: { Accept: 'image/png,image/jpeg,image/gif;q=0.9', 'User-Agent': 'medium-publisher/1.0' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} downloading the cover image`);
    if (Number(res.headers.get('content-length')) > MAX_BYTES) throw new Error('cover image exceeds 25 MB');
    buffer = Buffer.from(await res.arrayBuffer());
  } else {
    buffer = fs.readFileSync(path.resolve(source));
  }
  if (buffer.length > MAX_BYTES) throw new Error('cover image exceeds 25 MB');
  const mime = mediumImageMime(buffer);
  if (!mime) throw new Error('cover image is not PNG, JPEG or GIF');
  return { buffer, mime, fileName: `cover.${mime === 'image/jpeg' ? 'jpg' : mime.slice(6)}` };
}

/** Delete empty figures left by the importer when it could not fetch an image. */
async function removeBrokenFigures(session: EditorSession): Promise<number> {
  const { page } = session;
  let removed = 0;
  for (let pass = 0; pass < 4; pass++) {
    const before = await page.evaluate((root) => {
      const figures = [...document.querySelectorAll<HTMLElement>(`${root} figure.graf--figure`)];
      const broken = figures.find((figure) => {
        const src = figure.querySelector('img')?.getAttribute('src')?.trim() ?? '';
        return !src || src.startsWith('data:');
      });
      broken?.click();
      return broken ? figures.length : 0;
    }, EDITOR.root);
    if (!before) break;
    await page.waitForTimeout(600);
    const mark = await session.mark();
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(700);
    if ((await page.locator(`${EDITOR.root} figure.graf--figure`).count()) >= before) break;
    removed++;
    await session.waitSaved(mark);
  }
  return removed;
}

async function setAlt(session: EditorSession, alt: string): Promise<void> {
  const { page } = session;
  const click = (selector: string) =>
    page.evaluate((sel) => {
      const element = document.querySelector<HTMLElement>(sel);
      element?.click();
      return Boolean(element);
    }, selector);

  await page.keyboard.press('Escape');
  if (!(await click(`${EDITOR.root} figure.graf--figure`))) throw new Error('cover figure not found');
  await page.waitForTimeout(700);
  if (!(await click(EDITOR.altButton))) throw new Error('alt text button not found');
  await page.waitForTimeout(700);
  const filled = await page.evaluate(
    ({ selector, text }) => {
      const element = document.querySelector<HTMLElement>(selector);
      if (!element) return false;
      element.focus();
      element.click();
      document.execCommand('selectAll');
      document.execCommand('insertText', false, text);
      element.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    },
    { selector: EDITOR.altField, text: alt },
  );
  if (!filled) throw new Error('alt text field not found');
  await page.waitForTimeout(300);
  const mark = await session.mark();
  if (!(await click(EDITOR.overlaySave))) throw new Error('alt text save button not found');
  await session.waitSaved(mark, 12_000);
  const current = (await session.stats()).cover?.alt ?? '';
  if (current !== alt) throw new Error(`alt text did not stick (got "${current.slice(0, 80)}")`);
}

async function upload(session: EditorSession, file: CoverFile): Promise<void> {
  const { page } = session;
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.scrollTo(0, 0));
  // Medium only offers the "+" menu on an empty paragraph: use the one between
  // the title and the first block.
  const box = await page.evaluate(
    ({ root, placeholder }) => {
      const container = document.querySelector(root);
      const grafs = [...(container?.querySelectorAll<HTMLElement>('.graf') ?? [])];
      const first = grafs.find((g) => !g.classList.contains('graf--title'));
      const text = (first?.innerText ?? '').replace(/[\u200b\u00a0]/g, ' ').trim();
      if (!first?.classList.contains('graf--p') || (text && !new RegExp(placeholder, 'i').test(text))) return null;
      const { x, y, width, height } = first.getBoundingClientRect();
      return { x, y, width, height };
    },
    { root: EDITOR.root, placeholder: EDITOR.placeholderText },
  );
  if (!box) throw new Error('no empty paragraph after the title to place the cover');
  await page.mouse.click(box.x + Math.min(80, Math.max(24, box.width / 2)), box.y + Math.max(8, box.height / 2));
  await page.waitForTimeout(700);

  const plus = await page.locator(EDITOR.inlineMenu).first().boundingBox({ timeout: 5_000 }).catch(() => null);
  if (plus && plus.width > 0) await page.mouse.click(plus.x + plus.width / 2, plus.y + plus.height / 2);
  else await page.locator(EDITOR.inlineMenu).first().evaluate((el) => (el as HTMLElement).click(), undefined, { timeout: 5_000 });
  await page.waitForTimeout(800);

  const mark = await session.mark();
  // The chooser gives Medium the real bytes, so it stores the image on its CDN
  // with a persistent data-image-id. A synthetic image paste does not.
  const chooser = page.waitForEvent('filechooser', { timeout: 12_000 });
  chooser.catch(() => undefined);
  const clicked = await page.evaluate((selector) => {
    const button = document.querySelector<HTMLElement>(selector);
    button?.click();
    return Boolean(button);
  }, EDITOR.inlineMenuImage);
  if (!clicked) throw new Error('image action not found in the inline menu');
  await (await chooser).setFiles({ name: file.fileName, mimeType: file.mime, buffer: file.buffer });

  const start = Date.now();
  for (;;) {
    const cover = (await session.stats()).cover;
    if (cover?.loaded && cover.imageId) break;
    if (Date.now() - start > 60_000) throw new Error('uploaded cover did not appear in the editor');
    await page.waitForTimeout(700);
  }
  await session.waitSaved(mark, 20_000);
}

/**
 * Never throws: a missing cover must not block the draft. Reuses a cover that
 * is already there, so resuming a draft does not add a second one.
 */
export async function ensureCover(
  session: EditorSession,
  source: string | null | undefined,
  title: string,
  warnings: string[],
): Promise<CoverResult> {
  if (!source) return { ok: false, status: 'none', reason: 'the source has no cover image' };
  const { page, log } = session;
  const alt = cleanOneLine(title, 200);
  const result: CoverResult = { ok: false, status: 'failed', source_url: originalImageUrl(source) };

  try {
    let cover = (await session.stats()).cover;
    for (let i = 0; cover?.hasImage && !cover.loaded && i < 24; i++) {
      await page.waitForTimeout(500);
      cover = (await session.stats()).cover;
    }
    if (cover?.hasImage) {
      result.status = 'already-present';
    } else {
      const file = await loadCover(source);
      Object.assign(result, { bytes: file.buffer.length, mime: file.mime });
      for (let attempt = 1; attempt <= 2; attempt++) {
        // A slow first upload may have landed after its timeout.
        if (attempt > 1 && (await session.stats()).cover?.loaded) break;
        try {
          await upload(session, file);
          break;
        } catch (err) {
          log(`cover upload attempt ${attempt} failed: ${String(err).slice(0, 300)}`);
          if (attempt === 2) throw err;
          await page.keyboard.press('Escape');
          await page.waitForTimeout(1500);
        }
      }
      result.status = 'uploaded';
    }
    result.placeholders_removed = await removeBrokenFigures(session);
    cover = (await session.stats()).cover;
    if (!cover?.hasImage) throw new Error('cover image disappeared after cleanup');
    Object.assign(result, { ok: true, image_id: cover.imageId, width: cover.width, height: cover.height, alt: cover.alt });
  } catch (err) {
    result.status = 'failed';
    result.reason = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    warnings.push(`cover image was not uploaded (${result.reason}); continuing without it`);
    await page.keyboard.press('Escape');
    return result;
  }

  if (!result.alt?.trim()) {
    try {
      await setAlt(session, alt);
      result.alt = alt;
    } catch (err) {
      warnings.push(`cover alt text was not set (${(err instanceof Error ? err.message : String(err)).slice(0, 200)})`);
      await page.keyboard.press('Escape');
    }
  }
  return result;
}
