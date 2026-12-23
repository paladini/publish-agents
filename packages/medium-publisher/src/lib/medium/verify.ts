/** Evidence that a story is really live or scheduled. These functions never click anything. */
import type { Page } from 'patchright';
import { draftIdFromUrl, editUrlFor, gotoMedium, waitPastChallenge } from './editor-session.js';
import { MEDIUM_URLS } from './selectors.js';
import { normTitle } from './text.js';

/**
 * Canonical form of a public story URL, or '' for anything else (editor,
 * /submission/, other sites). Accepts any author, publication or subdomain.
 */
export function publicStoryUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }
  if (url.protocol !== 'https:' || !/(^|\.)medium\.com$/i.test(url.hostname)) return '';
  const path = url.pathname.replace(/\/+$/, '');
  return /^\/(?:[^/]+\/)?[^/]*-[a-f0-9]{8,16}$/i.test(path) || /^\/p\/[a-f0-9]{8,16}$/i.test(path)
    ? `${url.origin}${path}`
    : '';
}

export function sameUrl(a: string, b: string): boolean {
  const norm = (value: string) => value.replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/^https?:\/\/(www\.)?/i, '').toLowerCase();
  return norm(a) === norm(b);
}

export type PublishedEvidence = { ok: boolean; url: string; h1: string; canonical: string; reason?: string };

export async function verifyPublished(page: Page, title: string, draftId: string): Promise<PublishedEvidence> {
  const evidence: PublishedEvidence = { ok: false, url: '', h1: '', canonical: '', reason: 'no public story URL' };
  const start = Date.now();
  while (Date.now() - start < 12_000 && !publicStoryUrl(page.url())) await page.waitForTimeout(400);

  for (let attempt = 0; attempt < 6; attempt++) {
    // /p/<id> redirects to the public story once it is live.
    if (attempt > 0 || !publicStoryUrl(page.url())) {
      await page.waitForTimeout(attempt * 1500);
      await page.goto(`https://medium.com/p/${draftId}`, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
      await waitPastChallenge(page);
    }
    for (let i = 0; i < 12; i++) {
      const url = publicStoryUrl(page.url());
      const info = await page
        .evaluate(() => ({
          h1: document.querySelector('h1')?.innerText ?? '',
          canonical: document.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href ?? '',
          publishedAt: document.querySelector('meta[property="article:published_time"]')?.getAttribute('content') ?? '',
        }))
        .catch(() => ({ h1: '', canonical: '', publishedAt: '' }));
      // An owner may open an unpublished /p/<id>: only a real story URL or a
      // publication date counts as live.
      const live = url.endsWith(draftId) && (!/\/p\/[^/]+$/.test(url) || Boolean(info.publishedAt));
      if (live) {
        Object.assign(evidence, { url, h1: info.h1, canonical: info.canonical, reason: 'story title does not match' });
        if (normTitle(info.h1) === normTitle(title)) return { ...evidence, ok: true, reason: undefined };
      }
      await page.waitForTimeout(400);
    }
  }
  return evidence;
}

type ApolloPost = { id: string; title: string; publishAt: number | null; url: string };

/** Posts in Medium's client cache. Lives in the page's own JS world, hence `false`. */
async function apolloPosts(page: Page): Promise<ApolloPost[]> {
  return page
    .evaluate(
      () => {
        const state = (window as unknown as { __APOLLO_STATE__?: Record<string, any> }).__APOLLO_STATE__ ?? {};
        return Object.values(state)
          .filter((value) => value?.__typename === 'Post' && value.id)
          .map((post) => ({
            id: String(post.id),
            title: String(post.title ?? ''),
            publishAt: post.isPublished ? null : (post.publishSchedule?.publishAt ?? null),
            url: String(post.mediumUrl ?? ''),
          }));
      },
      undefined,
      false,
    )
    .catch(() => []);
}

export type ScheduledEvidence = { ok: boolean; publishAt: string | null; reason?: string };

/** Confirm in the editor, then read the exact time from the Scheduled tab. */
export async function verifyScheduled(page: Page, draftId: string): Promise<ScheduledEvidence> {
  const start = Date.now();
  let review = false;
  let reopened = false;
  while (!review && Date.now() - start < 30_000) {
    review = /Review scheduled story/i.test((await page.locator('body').innerText().catch(() => '')).slice(0, 1500));
    if (!review && !reopened && Date.now() - start > 5_000) {
      reopened = true;
      await gotoMedium(page, editUrlFor(draftId));
    }
    await page.waitForTimeout(400);
  }
  const listed = (await listScheduled(page).catch(() => [])).find((story) => story.id === draftId);
  if (listed?.publish_at) return { ok: true, publishAt: listed.publish_at };
  return review
    ? { ok: true, publishAt: null }
    : { ok: false, publishAt: null, reason: 'the editor does not show "Review scheduled story" and the story is not in the Scheduled tab' };
}

export type StoryKind = 'drafts' | 'scheduled' | 'published' | 'unlisted';
export const STORY_KINDS: StoryKind[] = ['drafts', 'scheduled', 'published', 'unlisted'];

export type ListedStory = { id: string; title: string; url: string; kind: StoryKind; publish_at?: string; date_text?: string };

async function openTab(page: Page, kind: StoryKind): Promise<void> {
  await gotoMedium(page, kind === 'drafts' ? MEDIUM_URLS.stories : `${MEDIUM_URLS.stories}?tab=posts-${kind}`);
}

async function listScheduled(page: Page): Promise<ListedStory[]> {
  await openTab(page, 'scheduled');
  let found: ListedStory[] = [];
  for (let i = 0; i < 12; i++) {
    found = (await apolloPosts(page))
      .filter((post) => post.publishAt)
      .map((post) => ({
        id: post.id,
        title: post.title,
        url: editUrlFor(post.id),
        kind: 'scheduled' as const,
        publish_at: new Date(post.publishAt!).toISOString(),
      }));
    if (found.length) break;
    await page.waitForTimeout(800);
  }
  return found;
}

async function listRows(page: Page, kind: StoryKind, limit: number): Promise<ListedStory[]> {
  await openTab(page, kind);
  const start = Date.now();
  while (Date.now() - start < 8_000) {
    if ((await page.locator('tr').count()) > 0 || (await page.getByText(/no stories/i).count()) > 0) break;
    await page.waitForTimeout(250);
  }
  const stories = new Map<string, ListedStory>();
  for (let idle = 0; idle < 5 && stories.size < limit; ) {
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll('tr')].map((row) => ({
        hrefs: [...row.querySelectorAll('a')].map((a) => a.href),
        lines: row.innerText.split('\n').map((line) => line.trim()).filter(Boolean),
      })),
    );
    const before = stories.size;
    for (const { hrefs, lines } of rows) {
      const href = hrefs.find((h) => (kind === 'drafts' ? draftIdFromUrl(h) : publicStoryUrl(h)));
      if (!href) continue;
      const id = draftIdFromUrl(href) || (publicStoryUrl(href).match(/-([a-f0-9]{8,16})$/i)?.[1] ?? '');
      stories.set(id, {
        id,
        title: lines[0] ?? '',
        url: kind === 'drafts' ? editUrlFor(id) : publicStoryUrl(href),
        kind,
        date_text: lines.join(' ').match(/(?:Published|Updated|Last edited)\s+[^·]{3,30}/i)?.[0]?.trim(),
      });
    }
    idle = stories.size === before ? idle + 1 : 0;
    await page.evaluate(() => window.scrollBy(0, 1300));
    await page.waitForTimeout(600);
  }
  return [...stories.values()].slice(0, limit);
}

export async function listStoriesOnPage(page: Page, kinds: StoryKind[], limit: number): Promise<ListedStory[]> {
  const all: ListedStory[] = [];
  for (const kind of kinds) {
    all.push(...(kind === 'scheduled' ? (await listScheduled(page)).slice(0, limit) : await listRows(page, kind, limit)));
  }
  return all;
}
