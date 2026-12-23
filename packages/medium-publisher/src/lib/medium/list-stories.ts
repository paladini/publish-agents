import { withBrowser } from '../browser.js';
import { listStoriesOnPage, STORY_KINDS, type ListedStory, type StoryKind } from './verify.js';

export type ListStoriesOptions = { status?: StoryKind | 'all'; limit?: number };

export type ListStoriesResult = { ok: boolean; stories: ListedStory[]; error?: string };

/** Read-only inventory, used to reconcile after an unverified publish or schedule. */
export async function listStories(options: ListStoriesOptions = {}): Promise<ListStoriesResult> {
  const status = options.status ?? 'all';
  try {
    return await withBrowser(
      async ({ page }) => ({
        ok: true,
        stories: await listStoriesOnPage(page, status === 'all' ? STORY_KINDS : [status], options.limit ?? 25),
      }),
      { requireSession: true },
    );
  } catch (err) {
    return { ok: false, stories: [], error: err instanceof Error ? err.message : String(err) };
  }
}
