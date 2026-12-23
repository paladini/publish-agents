/** Replace the lossy imported body with clean blocks and prove, after a reload, that they persisted. */
import type { CoverResult } from './cover-image.js';
import type { EditorSession, EditorStats } from './editor-session.js';
import { PublishError } from './errors.js';
import { renderHtml, type ExpectedContent, type PreparedContent } from './markdown.js';
import { EDITOR } from './selectors.js';
import { normTitle } from './text.js';

export type ContentCheck = {
  issues: string[];
  warnings: string[];
  expected: Record<string, number>;
  dom: Record<string, number>;
};

function comparable(text: string): string {
  return text
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Strict comparison of the saved editor DOM with the source article. Pure. */
export function checkContent(
  stats: EditorStats,
  expected: ExpectedContent,
  title: string,
  cover?: Pick<CoverResult, 'ok' | 'image_id' | 'alt'>,
): ContentCheck {
  const issues: string[] = [];
  const warnings: string[] = [];
  if (stats.missingRoot) issues.push('editor did not render');
  if (normTitle(stats.title) !== normTitle(title)) issues.push(`title mismatch: "${stats.title}"`);

  if (stats.codeTexts.length !== expected.codeCount) {
    issues.push(`code blocks: expected ${expected.codeCount}, found ${stats.codeTexts.length}`);
  } else {
    const squash = (text: string) => text.replace(/[\s\u200b]+/g, '');
    const bad = expected.codeTexts.findIndex((text, i) => squash(text) !== squash(stats.codeTexts[i]!));
    if (bad >= 0) issues.push(`code block ${bad + 1} text differs from the source`);
  }
  const headings = stats.headingTexts.map(comparable);
  const wanted = expected.headingTexts.map(comparable);
  if (headings.length !== wanted.length) issues.push(`headings: expected ${wanted.length}, found ${headings.length}`);
  else if (headings.join('\n') !== wanted.join('\n')) issues.push('heading text or order differs');

  if (stats.words < expected.words * 0.85) issues.push(`words: expected about ${expected.words}, found ${stats.words}`);
  if (stats.listCount < expected.listItems * 0.7) {
    issues.push(`list items: expected ${expected.listItems}, found ${stats.listCount}`);
  } else if (stats.listCount !== expected.listItems) {
    warnings.push(`list items: expected ${expected.listItems}, found ${stats.listCount}`);
  }
  if (expected.links > 0 && stats.linkCount === 0) issues.push('all links are missing');
  else if (stats.linkCount < expected.links) warnings.push(`links: expected ${expected.links}, found ${stats.linkCount}`);

  const bodyImages = stats.imageCount - (cover?.ok ? 1 : 0);
  if (bodyImages < expected.images) warnings.push(`body images: expected ${expected.images}, found ${Math.max(0, bodyImages)}`);
  if (cover?.ok) {
    if (!stats.cover?.hasImage) issues.push('cover image is missing');
    else if (cover.image_id && stats.cover.imageId !== cover.image_id) issues.push('cover image changed after reload');
    else if (cover.alt && stats.cover.alt !== cover.alt) warnings.push('cover alt text was not kept');
  }
  return {
    issues,
    warnings,
    expected: {
      headings: expected.headingCount, code_blocks: expected.codeCount, list_items: expected.listItems,
      links: expected.links, images: expected.images, words: expected.words,
    },
    dom: {
      headings: stats.headingTexts.length, code_blocks: stats.codeTexts.length, list_items: stats.listCount,
      links: stats.linkCount, images: Math.max(0, bodyImages), words: stats.words,
    },
  };
}

export async function verifyContent(
  session: EditorSession,
  content: PreparedContent,
  title: string,
  cover?: CoverResult,
): Promise<ContentCheck> {
  const stats = await session.settledStats((s) => checkContent(s, content.expected, title, cover).issues.length === 0);
  return checkContent(stats, content.expected, title, cover);
}

async function clearBody(session: EditorSession, keepCover: boolean): Promise<void> {
  const { page } = session;
  const selectBody = () =>
    page.evaluate(
      ({ root, keep, placeholder }) => {
        const container = document.querySelector(root)!;
        const grafs = [...container.querySelectorAll<HTMLElement>('.graf')];
        const cover = keep ? container.querySelector<HTMLElement>('figure.graf--figure') : null;
        const start = cover ?? grafs.find((g) => g.classList.contains('graf--title'));
        const body = grafs.slice(start ? grafs.indexOf(start) + 1 : 0);
        // The caret paragraph always stays; innerText may return its placeholder label.
        const leftovers = body.filter((g) => {
          if (!g.classList.contains('graf--p')) return true;
          const text = g.innerText.replace(/[\u200b\u00a0]/g, ' ').trim();
          return Boolean(text) && !new RegExp(placeholder, 'i').test(text);
        });
        if (leftovers.length || body.length > 1) {
          const range = document.createRange();
          range.setStartBefore(body[0]!);
          range.setEndAfter(body[body.length - 1]!);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
        return { selected: body.length, leftovers: leftovers.map((g) => `${g.tagName}: ${g.innerText.slice(0, 60)}`) };
      },
      { root: EDITOR.root, keep: keepCover, placeholder: EDITOR.placeholderText },
    );

  // Medium can leave the first/last block of a multi-block selection behind.
  for (let pass = 0; pass < 5; pass++) {
    const { selected, leftovers } = await selectBody();
    if (!leftovers.length && selected <= 1) return;
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(1100);
  }
  const { leftovers } = await selectBody();
  if (leftovers.length) {
    throw new PublishError(`Imported body was not fully cleared: ${leftovers.slice(0, 3).join(' | ')}`, {
      code: 'body_not_cleared',
    });
  }
}

async function caretToEnd(session: EditorSession): Promise<void> {
  await session.page.evaluate((root) => {
    const container = document.querySelector<HTMLElement>(root)!;
    const last = [...container.querySelectorAll('.graf')].at(-1);
    if (!last) return;
    container.focus();
    const range = document.createRange();
    range.selectNodeContents(last);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, EDITOR.root);
  await session.page.waitForTimeout(300);
}

/**
 * A synthetic paste event carries the HTML itself. The OS clipboard is not
 * used: its write can resolve while the clipboard stays empty.
 */
async function paste(session: EditorSession, html: string, text: string): Promise<boolean> {
  return session.page.evaluate(
    (data) => {
      const doc = new DOMParser().parseFromString(data.html, 'text/html');
      doc.querySelectorAll('script, style').forEach((element) => element.remove());
      doc.querySelectorAll('pre > code').forEach((code) => {
        // Medium splits a code block at an empty line: hold it with a zero-width space.
        const lines = (code.textContent ?? '').replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
        code.textContent = lines.map((line) => (line.trim() ? line : '\u200b')).join('\n');
      });
      const transfer = new DataTransfer();
      transfer.setData('text/html', doc.body.innerHTML);
      transfer.setData('text/plain', data.text);
      const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true });
      (document.activeElement ?? document.body).dispatchEvent(event);
      return event.defaultPrevented;
    },
    { html, text },
  );
}

/** Paste one chunk and wait until that very chunk is on the server. */
async function pasteChunk(session: EditorSession, md: string, label: string): Promise<void> {
  const { page } = session;
  const html = renderHtml(md);
  for (let attempt = 1; attempt <= 2; attempt++) {
    const mark = await session.mark();
    const handled = await paste(session, html, md);
    const start = Date.now();
    let inserted = false;
    let stable = 0;
    let lastSize = '';
    while (Date.now() - start < 30_000) {
      await page.waitForTimeout(150);
      const now = await page.evaluate((root) => {
        const el = document.querySelector<HTMLElement>(root);
        return {
          grafs: el?.querySelectorAll('.graf').length ?? 0,
          chars: (el?.innerText ?? '').replace(/\s+/g, ' ').trim().length,
        };
      }, EDITOR.root);
      // One paragraph can fill the caret block without adding a block.
      inserted = now.grafs > mark.grafs || now.chars > mark.chars + 5;
      if (!inserted && Date.now() - start > 2600) break;
      const size = `${now.grafs}|${now.chars}`;
      stable = size === lastSize ? stable + 1 : 0;
      lastSize = size;
      if (inserted && stable >= 3 && (await session.savedSince(mark))) {
        session.log(`${label} saved in ${Date.now() - start}ms`);
        return;
      }
    }
    if (inserted) {
      // Pasting again would duplicate the text.
      throw new PublishError(`${label} was inserted but Medium did not confirm the autosave`, { code: 'autosave_unconfirmed' });
    }
    session.log(`${label} was not inserted (handled=${handled}), attempt ${attempt}`);
    await caretToEnd(session);
  }
  throw new PublishError(`${label} was not accepted by the editor`, { code: 'paste_rejected' });
}

/** Rewrite the whole body, reload, and verify. Throws `content_mismatch` if anything differs. */
export async function rewriteBody(
  session: EditorSession,
  content: PreparedContent,
  title: string,
  cover: CoverResult,
): Promise<ContentCheck> {
  await clearBody(session, cover.ok);
  await caretToEnd(session);
  for (const [i, chunk] of content.chunks.entries()) {
    if (i > 0) {
      await session.page.keyboard.press('Enter');
      await session.page.waitForTimeout(600);
    }
    await pasteChunk(session, chunk.map((block) => block.text).join('\n\n'), `chunk ${i + 1}/${content.chunks.length}`);
  }
  await session.waitQuiet();
  await session.reload();
  const check = await verifyContent(session, content, title, cover);
  if (check.issues.length) {
    throw new PublishError(`Saved draft differs from the source: ${check.issues.join('; ')}`, {
      code: 'content_mismatch',
      issues: check.issues,
    });
  }
  return check;
}
