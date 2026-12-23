/**
 * Low-level control of one Medium editor tab: Cloudflare/sign-in detection,
 * reading the editor DOM, and proving that an edit really reached the server.
 *
 * Medium's "Saved" label is not proof by itself: it lingers from the previous
 * edit. An edit counts as saved only after its own Saving -> Saved cycle, or a
 * 2xx autosave request (POST /p/<id>/deltas) that started after the edit.
 */
import type { Page, Request } from 'patchright';
import { SessionError } from '../output.js';
import { PublishError } from './errors.js';
import { EDITOR } from './selectors.js';

export type Log = (message: string) => void;

export type EditorStats = {
  missingRoot: boolean;
  title: string;
  status: string | null;
  grafCount: number;
  headingTexts: string[];
  codeTexts: string[];
  listCount: number;
  quoteCount: number;
  linkCount: number;
  /** Loaded images, cover included. */
  imageCount: number;
  words: number;
  chars: number;
  /** The first figure, only when nothing but the title precedes it. */
  cover: CoverState | null;
};

export type CoverState = {
  imageId: string;
  src: string;
  alt: string;
  width: number;
  height: number;
  /** false for the empty figure the importer leaves when it cannot fetch the cover. */
  hasImage: boolean;
  loaded: boolean;
};

export type EditMark = { seq: number; status: string; at: number; grafs: number; chars: number };

type TrackerWindow = Window & {
  __mediumStatus?: {
    seq: number;
    last: string;
    lastAt: number;
    events: { seq: number; status: string }[];
    stop: () => void;
  };
};

const DELTAS = /\/p\/[a-f0-9]{8,16}\/deltas(?:\?|$)/i;

export async function waitPastChallenge(page: Page, timeoutMs = 100_000): Promise<void> {
  const start = Date.now();
  let reloaded = false;
  for (;;) {
    const title = await page.title().catch(() => '');
    if (!/just a moment|attention required/i.test(title) && !/__cf_chl_/.test(page.url())) return;
    if (Date.now() - start > timeoutMs) {
      throw new SessionError(
        'Cloudflare blocked Medium. Open Medium in the browser, pass the check, then run: medium-publisher login',
      );
    }
    if (!reloaded && Date.now() - start > 45_000) {
      reloaded = true;
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
    }
    await page.waitForTimeout(1500);
  }
}

export async function gotoMedium(page: Page, url: string): Promise<void> {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await waitPastChallenge(page);
  const text = (await page.locator('body').innerText().catch(() => '')).slice(0, 1500);
  if (/\/m\/signin/i.test(page.url()) || /Sign in with Google|Sign in with email|Welcome back\./.test(text)) {
    throw new SessionError('Medium session signed out. Run: medium-publisher login');
  }
}

export function draftIdFromUrl(url: string): string {
  return url.match(/^https:\/\/(?:[a-z0-9-]+\.)?medium\.com\/p\/([a-f0-9]{8,16})(?:[/?#]|$)/i)?.[1] ?? '';
}

export function editUrlFor(draftId: string): string {
  return `https://medium.com/p/${draftId}/edit`;
}

export class EditorSession {
  private readonly saves: { at: number; ok: boolean | null }[] = [];

  constructor(
    readonly page: Page,
    readonly log: Log = () => undefined,
  ) {
    const pending = new Map<Request, { at: number; ok: boolean | null }>();
    page.on('request', (req) => {
      if (req.method() !== 'POST' || !DELTAS.test(req.url())) return;
      const entry = { at: Date.now(), ok: null };
      pending.set(req, entry);
      this.saves.push(entry);
    });
    page.on('response', (res) => {
      const entry = pending.get(res.request());
      if (entry) entry.ok = res.ok();
    });
    page.on('requestfailed', (req) => {
      const entry = pending.get(req);
      if (entry) entry.ok = false;
    });
  }

  async open(url: string): Promise<void> {
    await gotoMedium(this.page, url);
    await this.waitForGrafs();
    await this.page.waitForTimeout(900);
  }

  async reload(): Promise<void> {
    await this.page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
    await waitPastChallenge(this.page);
    await this.waitForGrafs();
    await this.page.waitForTimeout(1500);
  }

  private async waitForGrafs(): Promise<void> {
    try {
      await this.page.waitForSelector(EDITOR.graf, { timeout: 45_000 });
    } catch {
      const title = await this.page.title().catch(() => '');
      throw new PublishError(`Medium editor did not load (url: ${this.page.url()}, title: ${title}). If this draft was deleted, use force_new.`, {
        code: 'editor_not_loaded',
      });
    }
  }

  async stats(): Promise<EditorStats> {
    return this.page.evaluate((sel) => {
      const norm = (s: string | null | undefined) =>
        String(s ?? '').replace(/\u200b/g, '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
      const empty: EditorStats = {
        missingRoot: true, title: '', status: null, grafCount: 0, headingTexts: [], codeTexts: [], listCount: 0,
        quoteCount: 0, linkCount: 0, imageCount: 0, words: 0, chars: 0, cover: null,
      };
      const root = document.querySelector<HTMLElement>(sel.root);
      if (!root) return empty;
      const grafs = [...root.querySelectorAll<HTMLElement>('.graf')];
      const title = root.querySelector<HTMLElement>(sel.title);
      const status = [...document.querySelectorAll('span')].find(
        (e) => e.children.length === 0 && /^(Saving|Saved|Unsaved|Save failed)/i.test((e.textContent ?? '').trim()),
      );
      const body = grafs.filter((g) => g !== title && !g.classList.contains('graf--title'));
      const has = (g: Element, ...names: string[]) => names.some((n) => g.classList.contains(`graf--${n}`));
      const isPlaceholder = (g: HTMLElement) => new RegExp(sel.placeholder, 'i').test(norm(g.innerText));

      let cover: CoverState | null = null;
      const lead = body.find((g) => g.tagName === 'FIGURE' || !(has(g, 'p') && (!norm(g.innerText) || isPlaceholder(g))));
      if (lead?.tagName === 'FIGURE') {
        const img = lead.querySelector<HTMLImageElement>('img.graf-image') ?? lead.querySelector('img');
        const src = img?.getAttribute('src') ?? '';
        const hasImage = Boolean(src) && !src.startsWith('data:');
        cover = {
          imageId: img?.getAttribute('data-image-id') ?? '',
          src,
          alt: img?.getAttribute('alt') ?? '',
          width: img?.naturalWidth || Number(img?.getAttribute('data-width')) || 0,
          height: img?.naturalHeight || Number(img?.getAttribute('data-height')) || 0,
          hasImage,
          loaded: hasImage && (img?.naturalWidth ?? 0) > 0 && lead.getBoundingClientRect().height > 0,
        };
      }
      const text = norm(root.innerText);
      return {
        missingRoot: false,
        title: norm(title?.innerText),
        status: status ? norm(status.textContent) : null,
        grafCount: grafs.length,
        headingTexts: body.filter((g) => has(g, 'h2', 'h3', 'h4')).map((g) => norm(g.innerText)),
        codeTexts: body
          .filter((g) => g.tagName === 'PRE')
          .map((g) => norm((g.querySelector<HTMLElement>('.pre--content') ?? g).innerText)),
        listCount: body.filter((g) => g.tagName === 'LI' || has(g, 'li')).length,
        quoteCount: body.filter((g) => has(g, 'blockquote', 'pullquote') && norm(g.innerText)).length,
        linkCount: root.querySelectorAll('a[href]').length,
        imageCount: [...root.querySelectorAll('figure img')].filter((i) => {
          const src = i.getAttribute('src') ?? '';
          return src && !src.startsWith('data:');
        }).length,
        words: text.split(' ').filter(Boolean).length,
        chars: text.length,
        cover,
      };
    }, { root: EDITOR.root, title: EDITOR.title, placeholder: EDITOR.placeholderText });
  }

  /** Record every Saving/Saved transition in-page, so fast autosaves are not missed between polls. */
  private async trackStatus(): Promise<void> {
    await this.page.evaluate(() => {
      const w = window as TrackerWindow;
      if (w.__mediumStatus) return;
      const read = () =>
        [...document.querySelectorAll('span')]
          .find((e) => e.children.length === 0 && /^(Saving|Saved|Unsaved|Save failed)/i.test((e.textContent ?? '').trim()))
          ?.textContent?.trim() ?? '';
      const state: NonNullable<TrackerWindow['__mediumStatus']> = {
        seq: 0, last: read(), lastAt: 0, events: [], stop: () => undefined,
      };
      const push = () => {
        const status = read();
        if (!status || status === state.last) return;
        state.last = status;
        state.lastAt = Date.now();
        state.events.push({ seq: ++state.seq, status });
        if (state.events.length > 120) state.events.shift();
      };
      new MutationObserver(push).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
      setInterval(push, 150);
      w.__mediumStatus = state;
    });
  }

  /** Call right before an edit; pass the result to savedSince / waitSaved. */
  async mark(): Promise<EditMark> {
    await this.trackStatus();
    const state = await this.page.evaluate((root) => {
      const tracker = (window as TrackerWindow).__mediumStatus!;
      const el = document.querySelector<HTMLElement>(root);
      return {
        seq: tracker.seq,
        status: tracker.last,
        grafs: el?.querySelectorAll('.graf').length ?? 0,
        chars: (el?.innerText ?? '').replace(/\s+/g, ' ').trim().length,
      };
    }, EDITOR.root);
    return { ...state, at: Date.now() };
  }

  async savedSince(mark: EditMark): Promise<'save-cycle' | 'network' | null> {
    if (this.saves.some((save) => save.at >= mark.at && save.ok)) return 'network';
    const { last, events } = await this.page.evaluate((seq) => {
      const tracker = (window as TrackerWindow).__mediumStatus;
      return { last: tracker?.last ?? '', events: tracker?.events.filter((e) => e.seq > seq).map((e) => e.status) ?? [] };
    }, mark.seq);
    const savingAt = /saving/i.test(mark.status) ? 0 : events.findIndex((s) => /saving/i.test(s));
    const cycled = savingAt >= 0 && events.slice(savingAt).some((s) => /^Saved$/i.test(s));
    return cycled && /^Saved$/i.test(last) ? 'save-cycle' : null;
  }

  async waitSaved(mark: EditMark, timeoutMs = 15_000): Promise<boolean> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await this.savedSince(mark)) return true;
      await this.page.waitForTimeout(250);
    }
    return false;
  }

  /** Wait until no autosave is in flight and the document stopped changing. */
  async waitQuiet(timeoutMs = 18_000): Promise<EditorStats> {
    await this.trackStatus();
    const start = Date.now();
    let signature = '';
    let stable = 0;
    let stats = await this.stats();
    while (Date.now() - start < timeoutMs) {
      await this.page.waitForTimeout(350);
      stats = await this.stats();
      const quietMs = await this.page.evaluate(() => Date.now() - ((window as TrackerWindow).__mediumStatus?.lastAt ?? 0));
      const next = `${stats.grafCount}|${stats.chars}|${stats.status}`;
      stable = next === signature ? stable + 1 : 0;
      signature = next;
      const inFlight = this.saves.some((save) => save.ok === null && Date.now() - save.at < 15_000);
      if (stable >= 3 && !inFlight && quietMs >= 1200 && /^Saved$/i.test(stats.status ?? '')) break;
    }
    return stats;
  }

  /** Medium renders sections lazily: scroll through the story, then wait for a stable outline. */
  async settledStats(isComplete: (stats: EditorStats) => boolean = () => true, timeoutMs = 45_000): Promise<EditorStats> {
    await this.page.evaluate(async () => {
      const step = Math.max(500, Math.floor(window.innerHeight * 0.8));
      for (let y = 0; y <= document.documentElement.scrollHeight + step; y += step) {
        window.scrollTo(0, y);
        await new Promise((resolve) => setTimeout(resolve, 120));
      }
    });
    const start = Date.now();
    let signature = '';
    let stable = 0;
    let stats = await this.stats();
    while (Date.now() - start < timeoutMs) {
      await this.page.waitForTimeout(500);
      stats = await this.stats();
      const next = `${stats.grafCount}|${stats.chars}|${stats.linkCount}|${stats.imageCount}`;
      stable = next === signature ? stable + 1 : 0;
      signature = next;
      // Incomplete content gets extra time to hydrate, but is not waited on forever.
      if (stable >= (isComplete(stats) ? 2 : 16)) break;
    }
    return stats;
  }
}
