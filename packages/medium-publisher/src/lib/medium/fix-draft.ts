import type { Locator, Page } from 'patchright';
import { loadConfig } from '../config.js';
import { assertLoggedIn, withBrowser } from '../browser.js';
import { extractStoryFromPage, type StoryExtract } from './extract-story.js';
import {
  blurEditor,
  deleteBlock,
  openDraft,
  replaceBlockText,
  selectBlock,
  storyBlockLocators,
  mediumHeadingShortcut,
  waitForDraftSaved,
  waitForStoryEditor,
} from './editor-utils.js';

export type FixAction =
  | { type: 'removeEmptyBlocks' }
  | { type: 'removeEmptyCodeBlocks' }
  | { type: 'mergeAdjacentCodeBlocks' }
  | { type: 'promoteDemoteHeading'; blockIndex: number; level: 2 | 3 | 'paragraph' }
  | { type: 'replaceBlockText'; blockIndex: number; text: string };

export type FixDraftOptions = {
  url: string;
  actions: FixAction[];
};

export type FixDraftResult = {
  ok: boolean;
  medium_url?: string;
  extract?: StoryExtract;
  applied: string[];
  error?: string;
};

async function blockTypeAt(page: Page, index: number): Promise<string> {
  const blocks = await storyBlockLocators(page);
  if (index < 0 || index >= blocks.length) return 'missing';
  const block = blocks[index]!;
  return block.evaluate((el) => {
    const cls = (el.className ?? '').toLowerCase();
    if (cls.includes('graf--pre') || el.tagName === 'PRE') return 'code';
    if (cls.includes('graf--h2') || cls.includes('graf--h3') || el.tagName === 'H2') {
      return 'heading2';
    }
    if (
      cls.includes('graf--h4') ||
      el.tagName === 'H4' ||
      (el.tagName === 'H3' && !cls.includes('graf--h3'))
    ) {
      return 'heading3';
    }
    if (cls.includes('graf--blockquote') || el.tagName === 'BLOCKQUOTE') return 'quote';
    if (cls.includes('graf--p') || el.tagName === 'P') return 'paragraph';
    return 'other';
  });
}

async function codeBlockText(block: Locator): Promise<string> {
  return ((await block.locator('.pre--content').first().textContent().catch(() => '')) ?? '').replace(
    /\u00a0/g,
    ' ',
  );
}

async function removeEmptyBlocks(
  page: Page,
  allowedTypes = new Set(['code', 'heading2', 'heading3', 'paragraph', 'quote']),
): Promise<number> {
  let removed = 0;
  for (let pass = 0; pass < 20; pass++) {
    const blocks = await storyBlockLocators(page);
    const beforeCount = blocks.length;
    let found = false;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const block = blocks[i]!;
      const kind = await blockTypeAt(page, i);
      if (!allowedTypes.has(kind)) continue;
      const text = kind === 'code'
        ? (await codeBlockText(block)).trim()
        : (await block.textContent().catch(() => '') ?? '').trim();
      if (!text) {
        await deleteBlock(page, block);
        removed++;
        found = true;
        const afterCount = (await storyBlockLocators(page)).length;
        if (beforeCount - afterCount > 1) return removed;
        break;
      }
    }
    if (!found) break;
    const afterCount = (await storyBlockLocators(page)).length;
    if (afterCount >= beforeCount) break;
  }
  return removed;
}

async function removeEmptyCodeBlocks(page: Page): Promise<number> {
  return removeEmptyBlocks(page, new Set(['code']));
}

async function mergeAdjacentCodeBlocks(page: Page): Promise<number> {
  let merged = 0;
  for (let pass = 0; pass < 20; pass++) {
    const blocks = await storyBlockLocators(page);
    let found = false;
    for (let i = 0; i < blocks.length - 1; i++) {
      const a = blocks[i]!;
      const b = blocks[i + 1]!;
      const typeA = await blockTypeAt(page, i);
      const typeB = await blockTypeAt(page, i + 1);
      if (typeA !== 'code' || typeB !== 'code') continue;
      const textA = (await codeBlockText(a)).trimEnd();
      const textB = (await codeBlockText(b)).trim();
      const beforeCount = blocks.length;
      await replaceBlockText(page, a, `${textA}\n${textB}`);
      await deleteBlock(page, b);
      const afterCount = (await storyBlockLocators(page)).length;
      if (afterCount >= beforeCount) return merged;
      merged++;
      found = true;
      break;
    }
    if (!found) break;
  }
  return merged;
}

async function promoteDemoteHeading(
  page: Page,
  blockIndex: number,
  level: 2 | 3 | 'paragraph',
): Promise<void> {
  let current = await blockTypeAt(page, blockIndex);
  const target = level === 2 ? 'heading2' : level === 3 ? 'heading3' : 'paragraph';
  if (current === target) return;

  const applyShortcut = async (headingLevel: 2 | 3): Promise<void> => {
    const blocks = await storyBlockLocators(page);
    const block = blocks[blockIndex];
    if (!block) throw new Error(`Block index ${blockIndex} not found`);
    await selectBlock(page, block);
    await page.keyboard.press(mediumHeadingShortcut(headingLevel));
    await page.waitForTimeout(400);
  };

  if (current === 'heading2' || current === 'heading3') {
    await applyShortcut(current === 'heading2' ? 2 : 3);
    current = await blockTypeAt(page, blockIndex);
  }

  if (level !== 'paragraph') {
    await applyShortcut(level);
    current = await blockTypeAt(page, blockIndex);
  }

  const matches = level === 'paragraph'
    ? current === 'paragraph' || current === 'other'
    : current === target;
  if (!matches) {
    throw new Error(
      `Could not format block ${blockIndex} as ${target}; Medium reports ${current}`,
    );
  }
}

async function applyFixAction(page: Page, action: FixAction): Promise<string> {
  switch (action.type) {
    case 'removeEmptyBlocks': {
      const n = await removeEmptyBlocks(page);
      return `removeEmptyBlocks (${n} removed)`;
    }
    case 'removeEmptyCodeBlocks': {
      const n = await removeEmptyCodeBlocks(page);
      return `removeEmptyCodeBlocks (${n} removed)`;
    }
    case 'mergeAdjacentCodeBlocks': {
      const n = await mergeAdjacentCodeBlocks(page);
      return `mergeAdjacentCodeBlocks (${n} merged)`;
    }
    case 'promoteDemoteHeading': {
      await promoteDemoteHeading(page, action.blockIndex, action.level);
      return `promoteDemoteHeading block ${action.blockIndex} -> ${action.level}`;
    }
    case 'replaceBlockText': {
      const blocks = await storyBlockLocators(page);
      const block = blocks[action.blockIndex];
      if (!block) throw new Error(`Block index ${action.blockIndex} not found`);
      await replaceBlockText(page, block, action.text);
      return `replaceBlockText block ${action.blockIndex}`;
    }
    default:
      throw new Error(`Unknown fix action: ${(action as FixAction).type}`);
  }
}

export async function applyFixesOnPage(page: Page, actions: FixAction[]): Promise<string[]> {
  await waitForStoryEditor(page);
  const applied: string[] = [];
  for (const action of actions) {
    applied.push(await applyFixAction(page, action));
    await blurEditor(page);
  }
  await waitForDraftSaved(page);
  return applied;
}

export async function fixDraft(options: FixDraftOptions): Promise<FixDraftResult> {
  const config = loadConfig();
  try {
    return await withBrowser(
      async ({ page }) => {
        await assertLoggedIn(page, config.username || undefined);
        await openDraft(page, options.url);
        const applied = await applyFixesOnPage(page, options.actions);
        const extract = await extractStoryFromPage(page);
        return { ok: true, medium_url: page.url(), extract, applied };
      },
      { requireSession: true },
    );
  } catch (err) {
    return {
      ok: false,
      applied: [],
      error: err instanceof Error ? err.message : String(err),
      medium_url: options.url,
    };
  }
}
