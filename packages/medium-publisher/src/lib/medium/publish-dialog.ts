/** The Publish dialog: search metadata, topics, date picker and the final click. */
import type { Page } from 'patchright';
import { waitPastChallenge, type Log } from './editor-session.js';
import { PublishError } from './errors.js';
import { pickerShows, type ScheduleTarget } from './schedule.js';
import { DIALOG } from './selectors.js';
import type { StoryMetadata } from './story-metadata.js';

export type AppliedMetadata = { preview_title: string; subtitle: string; topics: string[] };

export async function openPublishDialog(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Publish', exact: true }).first().click();
  // Publish navigates to /p/<id>/submission. That page sometimes stays blank
  // because Medium's CDN serves cached scripts without CORS headers; a reload
  // fixes it and is safe, since nothing has been submitted yet.
  const title = page.locator(DIALOG.previewTitle).first();
  for (let reloads = 0; ; reloads++) {
    try {
      await title.waitFor({ state: 'visible', timeout: 15_000 });
      break;
    } catch (err) {
      if (reloads >= 2 || !/\/submission\b/.test(page.url())) throw err;
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
      await waitPastChallenge(page);
    }
  }
  await page.waitForTimeout(800);
}

/** Pick the suggestion closest to the requested topic; -1 if none is about it. Pure. */
export function chooseTopic(labels: string[], topic: string): number {
  const key = (text: string) =>
    text.replace(/\s*\((new|[\d.,KkMm]+)\)\s*$/i, '').toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, '');
  const want = key(topic);
  const keys = labels.map(key);
  const exact = keys.indexOf(want);
  if (exact >= 0) return exact;
  const prefix = keys.findIndex((k) => k && (k.startsWith(want) || want.startsWith(k)));
  return prefix >= 0 ? prefix : labels.findIndex((label) => /\(new\)/i.test(label));
}

async function addTopic(page: Page, topic: string): Promise<string> {
  const input = page.locator(`${DIALOG.topicInput}:visible`).first();
  if (!(await input.count())) throw new Error('topic field is not available (limit reached?)');
  await input.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  // The combobox opens on key events, not on a programmatic fill.
  await page.keyboard.type(topic, { delay: 22 });

  const options = page.locator(DIALOG.topicOption);
  let labels: string[] = [];
  let previous = '';
  const start = Date.now();
  while (Date.now() - start < 5_000) {
    await page.waitForTimeout(250);
    labels = (await options.allInnerTexts().catch(() => [])).map((text) => text.replace(/\s+/g, ' ').trim());
    // Suggestions refresh while typing: act only on a list that stopped changing.
    const current = labels.join('|');
    if (current && current === previous && chooseTopic(labels, topic) >= 0) break;
    previous = current;
  }
  const index = chooseTopic(labels, topic);
  if (index < 0) throw new Error(labels.length ? 'no matching suggestion' : 'no suggestions');
  await options.nth(index).click({ force: true });

  // Accepted when the field is cleared, or removed after the 5th topic.
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(150);
    if (!(await input.count())) return labels[index]!;
    if ((await input.inputValue({ timeout: 1_000 }).catch(() => '')) === '') return labels[index]!;
  }
  throw new Error('Medium did not accept the topic');
}

export async function fillMetadata(page: Page, metadata: StoryMetadata, warnings: string[]): Promise<AppliedMetadata> {
  const title = page.locator(DIALOG.previewTitle).first();
  const subtitle = page.locator(DIALOG.subtitle).first();
  for (const [field, value] of [[title, metadata.previewTitle], [subtitle, metadata.subtitle]] as const) {
    if (!value) continue;
    await field.click();
    await field.fill(value);
  }
  await page.waitForTimeout(300);

  const topics: string[] = [];
  for (const topic of metadata.topics) {
    try {
      topics.push((await addTopic(page, topic)).replace(/\s*\([^)]*\)\s*$/, ''));
    } catch (err) {
      warnings.push(`topic skipped: ${topic} (${(err instanceof Error ? err.message : String(err)).slice(0, 120)})`);
      await page.locator(DIALOG.topicInput).first().fill('', { timeout: 1_000 }).catch(() => undefined);
    }
  }
  const applied = { preview_title: await title.inputValue(), subtitle: await subtitle.inputValue(), topics };
  if (metadata.previewTitle && applied.preview_title !== metadata.previewTitle) {
    throw new PublishError('Medium did not keep the preview title', { code: 'metadata_not_applied' });
  }
  if (metadata.subtitle && applied.subtitle !== metadata.subtitle) {
    throw new PublishError('Medium did not keep the preview subtitle', { code: 'metadata_not_applied' });
  }
  return applied;
}

/** Text of the visible date button, e.g. "24/12/2026 18:00"; optionally click it. */
function dateButton(page: Page, click: boolean): Promise<string> {
  return page.evaluate((shouldClick) => {
    const button = [...document.querySelectorAll('button')].find(
      (b) => b.getBoundingClientRect().width > 0 && /\d{1,2}\/\d{1,2}\/\d{4}/.test(b.innerText),
    );
    if (shouldClick) button?.click();
    return (button?.innerText ?? '').replace(/\s+/g, ' ').trim();
  }, click);
}

async function selectDate(page: Page, target: ScheduleTarget): Promise<void> {
  const wanted = target.year * 12 + target.month - 1;
  let header = '';
  for (let step = 0; step < 36; step++) {
    const nav = await page.evaluate((monthIndex) => {
      const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
      const parse = (text: string) => {
        const [name, year] = text.trim().toLowerCase().split(/\s+/);
        const month = months.indexOf(name ?? '');
        return month >= 0 && /^\d{4}$/.test(year ?? '') ? Number(year) * 12 + month : null;
      };
      const heading = [...document.querySelectorAll('h2')].find((h) => parse(h.textContent ?? '') !== null);
      if (!heading) return { header: '', done: false };
      const current = parse(heading.textContent!)!;
      if (current !== monthIndex) {
        const buttons = heading.parentElement!.querySelectorAll('button');
        (current > monthIndex ? buttons[0] : buttons[buttons.length - 1])?.click();
      }
      return { header: heading.textContent!.trim(), done: current === monthIndex };
    }, wanted);
    header = nav.header;
    if (nav.done || !nav.header) break;
    await page.waitForTimeout(250);
  }

  // Days of the neighbouring months can repeat the number: confirm by the resulting date.
  for (let candidate = 0; candidate < 4; candidate++) {
    await page.evaluate(
      ({ day, index }) => {
        const scope = document.querySelector('[role="dialog"]') ?? document;
        const inTimeColumn = (button: Element) => {
          for (let p = button.parentElement; p && p !== scope; p = p.parentElement) {
            if (p.scrollHeight > p.clientHeight + 50 && p.clientHeight > 100 && p.clientHeight < 600 && p.querySelectorAll('button').length >= 20) return true;
          }
          return false;
        };
        const days = [...scope.querySelectorAll('button')].filter(
          (b) => b.innerText.trim() === String(day) && b.getBoundingClientRect().width > 0 && !inTimeColumn(b),
        );
        days[index]?.click();
      },
      { day: target.day, index: candidate },
    );
    await page.waitForTimeout(600);
    if (pickerShows(await dateButton(page, false), target, false)) return;
  }
  throw new PublishError(`Could not select ${target.local} in the date picker (month shown: ${header || 'none'})`, {
    code: 'schedule_picker_failed',
  });
}

async function selectTime(page: Page, target: ScheduleTarget): Promise<void> {
  for (const [count, value] of [[24, target.hour], [60, target.minute]] as const) {
    const ok = await page.evaluate(
      ({ size, text }) => {
        const scope = document.querySelector('[role="dialog"]') ?? document;
        const column = [...scope.querySelectorAll('div')].find(
          (el) => el.scrollHeight > el.clientHeight + 50 && el.clientHeight > 100 && el.clientHeight < 600 && el.querySelectorAll('button').length === size,
        );
        const button = [...(column?.querySelectorAll('button') ?? [])].find((b) => b.innerText.trim() === text);
        button?.scrollIntoView({ block: 'center' });
        button?.click();
        return Boolean(button);
      },
      { size: count, text: String(value).padStart(2, '0') },
    );
    if (!ok) {
      throw new PublishError(`Could not find ${count === 24 ? 'hour' : 'minute'} ${value} in the time picker`, {
        code: 'schedule_picker_failed',
      });
    }
    await page.waitForTimeout(400);
  }
}

/** Fill the picker. The browser context runs in target.timezone, so Medium shows that wall time. */
export async function pickSchedule(page: Page, target: ScheduleTarget, log: Log): Promise<string> {
  let opened = '';
  for (let attempt = 0; attempt < 4 && !opened; attempt++) {
    await page.getByRole('button', { name: /^schedule for later$/i }).first().click({ timeout: 5_000 }).catch(() => undefined);
    await page.waitForTimeout(1500);
    opened = await dateButton(page, true);
  }
  if (!opened) throw new PublishError('Medium did not show the schedule date field', { code: 'schedule_picker_failed' });
  await page.waitForTimeout(900);
  await selectDate(page, target);
  await selectTime(page, target);
  const shown = await dateButton(page, false);
  log(`date picker shows ${shown}`);
  if (!pickerShows(shown, target, true)) {
    throw new PublishError(`Date picker shows "${shown}" instead of ${target.local}`, { code: 'schedule_picker_failed' });
  }
  return shown;
}

/** Locate the final button first, so a missing one is still a safe, retryable failure. */
export async function finalButton(page: Page, action: 'publish' | 'schedule') {
  const name = action === 'schedule' ? 'Schedule to publish' : 'Publish';
  const inDialog = page.locator('[role="dialog"]').getByRole('button', { name, exact: true });
  const button = (await inDialog.count()) ? inDialog.last() : page.getByRole('button', { name, exact: true }).last();
  await button.waitFor({ state: 'visible', timeout: 15_000 });
  if (!(await button.isEnabled())) {
    throw new PublishError(`Medium keeps the "${name}" button disabled`, { code: 'submit_disabled' });
  }
  return button;
}

/** Some accounts get a second confirmation after Publish. */
export async function confirmSecondary(page: Page): Promise<void> {
  await page.waitForTimeout(2000);
  const button = page.getByRole('button', { name: /^(publish now|publish and send)$/i }).first();
  if (await button.isVisible().catch(() => false)) await button.click();
}
