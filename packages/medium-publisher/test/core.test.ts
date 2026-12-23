import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorCode, errorSignature, isRetryable, PublishError } from '../src/lib/medium/errors.js';
import { resolveDraft, type DraftRecord } from '../src/lib/medium/draft-store.js';
import { prepareContent, preprocessMarkdown, tableToBullets } from '../src/lib/medium/markdown.js';
import { parseSchedule, pickerShows } from '../src/lib/medium/schedule.js';
import { resolveMetadata } from '../src/lib/medium/story-metadata.js';
import { SessionError } from '../src/lib/output.js';

const fence = '```';

describe('markdown preparation', () => {
  it('drops front matter and a repeated title, and demotes other H1s', () => {
    const md = preprocessMarkdown('---\ntitle: X\n---\n\n# My Post!\n\nBody\n\n# Section', 'My post');
    expect(md).toBe('Body\n\n## Section\n');
  });

  it('keeps blank lines and # comments inside code', () => {
    const { expected } = prepareContent('T', `${fence}sh\n# comment\n\n\nrun\n${fence}\n\n## Real`);
    expect(expected.codeTexts).toEqual(['# comment\n\n\nrun']);
    expect(expected.headingTexts).toEqual(['real']);
  });

  it('handles a longer fence that contains a shorter one', () => {
    const { expected } = prepareContent('T', `${fence}\`md\n${fence}js\nx\n${fence}\n${fence}\`\n\nEnd`);
    expect(expected.codeCount).toBe(1);
    expect(expected.codeTexts[0]).toBe(`${fence}js\nx\n${fence}`);
  });

  it('turns <pre><code> and indented code into fences', () => {
    const html = prepareContent('T', '<pre><code class="language-sh">a &lt; b\n\n# c</code></pre>');
    expect(html.expected.codeTexts).toEqual(['a < b\n\n# c']);
    expect(prepareContent('T', 'Text\n\n    one\n\n    two\n\nEnd').expected.codeTexts).toEqual(['one\n\ntwo']);
  });

  it('does not mistake list continuations for indented code', () => {
    expect(prepareContent('T', '- item\n\n    more\n\nEnd').expected.codeCount).toBe(0);
  });

  it('turns tables into bullets', () => {
    expect(tableToBullets(['| Tool | Use |', '|---|---|', '| `a|b` | x |', '| c | |'])).toEqual([
      '- **`a|b`** — **Use:** x',
      '- c',
    ]);
  });

  it('counts rendered headings, links and images, ignoring code', () => {
    const { expected } = prepareContent(
      'T',
      `## What did *not* [change](https://x.y)\n\n![alt](https://i.mg/a.png)\n\n[a](https://a.b)\n\n${fence}\n[no](https://no.no)\n- no\n${fence}`,
    );
    expect(expected.headingTexts).toEqual(['what did not change']);
    expect(expected).toMatchObject({ links: 2, images: 1, listItems: 0 });
  });

  it('never ends a chunk on a code block and never loses a block', () => {
    const md = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} ${'x'.repeat(200)}\n\n${fence}\ncode ${i}\n${fence}`).join('\n\n');
    const { blocks, chunks } = prepareContent('T', md);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flat()).toEqual(blocks);
    for (const chunk of chunks.slice(0, -1)) expect(chunk.at(-1)!.isCode).toBe(false);
  });

  it('converts embeds to links and rejects liquid tags it cannot convert', () => {
    expect(prepareContent('T', '{% embed https://a.b/c %}').issues).toEqual([]);
    expect(prepareContent('T', '{% raw %}Hi{% endraw %}').md).toBe('Hi\n');
    expect(prepareContent('T', '{% youtube abc %}').issues[0]).toContain('liquid');
    expect(prepareContent('T', 'Use `{% if %}` here').issues).toEqual([]);
    expect(prepareContent('', '').issues).toHaveLength(2);
  });
});

describe('metadata', () => {
  const article = { title: 'Title', description: 'Description', tags: ['webdev', 'ai', 'docker'] };

  it('falls back to the article', () => {
    expect(resolveMetadata({}, article)).toEqual({
      previewTitle: 'Title',
      subtitle: 'Description',
      topics: ['Web Development', 'AI', 'Docker'],
    });
  });

  it('enforces the Medium limits and warns about shortened input', () => {
    const warnings: string[] = [];
    const meta = resolveMetadata(
      { previewTitle: 'word '.repeat(40), subtitle: 'word '.repeat(60), topics: ['a', 'A', 'b', 'c', 'd', 'e', 'f'] },
      article,
      warnings,
    );
    expect(meta.previewTitle.length).toBeLessThanOrEqual(100);
    expect(meta.subtitle.length).toBeLessThanOrEqual(140);
    expect(meta.topics).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(warnings).toHaveLength(3);
  });
});

describe('schedule', () => {
  const now = new Date('2026-01-01T00:00:00Z');

  it('converts local time to UTC with the right offset', () => {
    expect(parseSchedule('2026-12-24T18:00', 'America/Sao_Paulo', now).utc).toBe('2026-12-24T21:00:00.000Z');
    expect(parseSchedule('2026-07-01T09:30', 'America/New_York', now).utc).toBe('2026-07-01T13:30:00.000Z');
    expect(parseSchedule('2026-12-01T09:30', 'America/New_York', now).utc).toBe('2026-12-01T14:30:00.000Z');
    expect(parseSchedule('2026-12-31T00:00', 'Asia/Tokyo', now).utc).toBe('2026-12-30T15:00:00.000Z');
  });

  it.each([
    ['2026-02-30T10:00', 'UTC'],
    ['2026-03-08T02:30', 'America/New_York'],
    ['2026-12-24 18:00', 'UTC'],
    ['2026-12-24T18:00', 'Mars/Base'],
    ['2025-12-24T18:00', 'UTC'],
    ['2026-01-01T00:05', 'UTC'],
  ])('rejects %s in %s', (local, timezone) => {
    expect(() => parseSchedule(local, timezone, now)).toThrow(PublishError);
  });

  it('recognizes the picker value in both locales', () => {
    const target = parseSchedule('2026-12-24T18:05', 'UTC', now);
    expect(pickerShows('24/12/2026 18:05', target, true)).toBe(true);
    expect(pickerShows('12/24/2026 6:05 PM', target, true)).toBe(true);
    expect(pickerShows('12/24/2026 6:05 AM', target, true)).toBe(false);
    expect(pickerShows('25/12/2026 18:05', target, false)).toBe(false);
  });
});

describe('retry policy', () => {
  it('never retries after the final click', () => {
    expect(isRetryable(new Error('anything'), 'verify-published')).toBe(false);
    expect(isRetryable(new Error('anything'), 'verify-scheduled')).toBe(false);
    expect(isRetryable(new Error('flaky'), 'reformat')).toBe(true);
  });

  it('stops on session, Cloudflare and deterministic errors', () => {
    expect(isRetryable(new SessionError('expired'), 'import')).toBe(false);
    expect(isRetryable(new Error('Cloudflare blocked Medium'), 'import')).toBe(false);
    expect(isRetryable(new PublishError('x', { code: 'x', retryable: false }), 'reformat')).toBe(false);
    expect(errorCode(new SessionError('expired'), 'import')).toBe('session');
    expect(errorSignature(new Error('got 3 of 5'))).toBe(errorSignature(new Error('got 4 of 5')));
  });
});

describe('draft registry', () => {
  const record = (status: DraftRecord['status']): DraftRecord => ({
    status,
    title: 'T',
    draft_url: 'https://medium.com/p/abc/edit',
    updated_at: '',
  });

  it('resumes a draft and refuses to publish the same article twice', () => {
    expect(resolveDraft(undefined, {})).toBeUndefined();
    expect(resolveDraft(record('draft'), {})).toBe('https://medium.com/p/abc/edit');
    expect(() => resolveDraft(record('published'), {})).toThrow(/Already published/);
    expect(() => resolveDraft(record('scheduled'), { draftUrl: 'x' })).toThrow(/Already scheduled/);
    expect(resolveDraft(record('published'), { forceNew: true })).toBeUndefined();
  });

  it('requires reconciliation after an unverified submit', () => {
    expect(() => resolveDraft(record('submitting'), {})).toThrow(/list-stories/);
    expect(resolveDraft(record('submitting'), { draftUrl: 'x' })).toBe('x');
  });
});

describe('machine lock', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('allows one run at a time and recovers from a dead owner', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'medium-lock-'));
    vi.stubEnv('MEDIUM_PUBLISHER_HOME', home);
    vi.resetModules();
    const { acquireLock } = await import('../src/lib/medium/draft-store.js');
    const release = acquireLock();
    expect(() => acquireLock()).toThrow(/still in progress/);
    release();
    fs.writeFileSync(path.join(home, 'publish.lock'), '999999999');
    acquireLock()();
    fs.rmSync(home, { recursive: true, force: true });
  });
});
