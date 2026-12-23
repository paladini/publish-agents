import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mediumImageMime, originalImageUrl } from '../src/lib/medium/cover-image.js';
import { saveDraft } from '../src/lib/medium/draft-store.js';
import type { EditorStats } from '../src/lib/medium/editor-session.js';
import { prepareContent } from '../src/lib/medium/markdown.js';
import { publishMarkdown } from '../src/lib/medium/new-story.js';
import { compactReport, exitCodeFor, runPipeline, type StorySource } from '../src/lib/medium/pipeline.js';
import { chooseTopic } from '../src/lib/medium/publish-dialog.js';
import { publishFromDevto } from '../src/lib/medium/publish-from-devto.js';
import { checkContent } from '../src/lib/medium/reformat.js';
import { publicStoryUrl, sameUrl } from '../src/lib/medium/verify.js';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'medium-publisher-test-'));
  vi.stubEnv('MEDIUM_PUBLISHER_HOME', home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fs.rmSync(home, { recursive: true, force: true });
});

const source: StorySource = {
  key: 'https://dev.to/a/b',
  title: 'Hello World',
  markdown: '## One\n\nSome text with a [link](https://example.com).\n\n```js\nconst a = 1;\n```\n',
  description: 'A description',
  tags: ['javascript'],
  importUrl: 'https://dev.to/a/b',
  canonicalUrl: 'https://dev.to/a/b',
};
const load = async () => source;

describe('publicStoryUrl', () => {
  it('accepts profile, publication and subdomain stories', () => {
    for (const url of [
      'https://medium.com/@someone/a-story-2efc18f88bcf',
      'https://medium.com/some-publication/a-story-2efc18f88bcf',
      'https://someone.medium.com/a-story-2efc18f88bcf',
    ]) {
      expect(publicStoryUrl(`${url}?source=x#y`)).toBe(url);
    }
  });

  it('rejects editor, submission and foreign URLs', () => {
    for (const url of [
      'https://medium.com/p/2efc18f88bcf/edit',
      'https://medium.com/p/2efc18f88bcf/submission?redirectUrl=x',
      'https://medium.com/me/stories',
      'https://notmedium.com/@a/b-2efc18f88bcf',
      'not a url',
    ]) {
      expect(publicStoryUrl(url)).toBe('');
    }
  });

  it('compares canonical links ignoring slash, query and www', () => {
    expect(sameUrl('https://www.dev.to/a/b/?x=1', 'https://dev.to/a/b')).toBe(true);
    expect(sameUrl('https://dev.to/a/b', 'https://dev.to/a/c')).toBe(false);
  });
});

describe('chooseTopic', () => {
  it('prefers the exact topic over a longer one', () => {
    expect(chooseTopic(['Docker Compose (1.2K)', 'Docker (20K)'], 'docker')).toBe(1);
  });
  it('refuses unrelated suggestions', () => {
    expect(chooseTopic(['Cooking (9K)'], 'docker')).toBe(-1);
  });
});

describe('cover helpers', () => {
  it('extracts the original asset from the DEV.to proxy', () => {
    expect(
      originalImageUrl('https://media2.dev.to/dynamic/image/width=1000/https%3A%2F%2Fdev-to-uploads.s3.amazonaws.com%2Fa.png'),
    ).toBe('https://dev-to-uploads.s3.amazonaws.com/a.png');
  });
  it('detects formats by signature and rejects WebP', () => {
    expect(mediumImageMime(Buffer.from('89504e470d0a1a0a00000000', 'hex'))).toBe('image/png');
    expect(mediumImageMime(Buffer.from('RIFF0000WEBP'))).toBe('');
  });
});

describe('checkContent', () => {
  const { expected } = prepareContent(source.title, source.markdown);
  const saved = {
    title: 'Hello World',
    headingTexts: ['One'],
    codeTexts: ['const a = 1;'],
    words: expected.words,
    listCount: 0,
    linkCount: 1,
    imageCount: 0,
  } as unknown as EditorStats;

  it('accepts a faithful draft', () => {
    expect(checkContent(saved, expected, source.title).issues).toEqual([]);
  });
  it('flags truncated text, changed code and a missing cover', () => {
    expect(checkContent({ ...saved, words: 1 }, expected, source.title).issues.join()).toMatch(/words/);
    expect(checkContent({ ...saved, codeTexts: ['const a = 2;'] }, expected, source.title).issues.join()).toMatch(/code block 1/);
    expect(checkContent(saved, expected, source.title, { ok: true, image_id: 'x', alt: 'y' }).issues.join()).toMatch(/cover/);
  });
});

describe('pipeline preflight', () => {
  it('dry-run validates, writes a report and exits with 5', async () => {
    const report = await runPipeline(load, { dryRun: true });
    expect(report).toMatchObject({ ok: true, status: 'dry-run', mode: 'draft' });
    expect(exitCodeFor(report)).toBe(5);
    expect(JSON.parse(fs.readFileSync(report.report_path!, 'utf8'))).toMatchObject({ schema_version: 1, ok: true });
  });

  it('refuses a story that was already scheduled', async () => {
    saveDraft(source.key, { status: 'scheduled', title: source.title, draft_url: 'https://medium.com/p/2efc18f88bcf/edit' });
    const report = await runPipeline(load, { mode: 'publish' });
    expect(report.error).toMatchObject({ code: 'already_scheduled', retryable: false });
    expect(fs.existsSync(path.join(home, 'publish.lock'))).toBe(false);
  });

  it('refuses to click again after an unverified submission', async () => {
    saveDraft(source.key, { status: 'submitting', title: source.title, draft_url: 'https://medium.com/p/2efc18f88bcf/edit' });
    expect((await runPipeline(load, { mode: 'publish' })).error?.code).toBe('needs_reconciliation');
  });

  it('rejects a past or missing schedule and a conflicting mode', async () => {
    for (const options of [
      { scheduleAt: '2020-01-01T10:00', timezone: 'UTC' },
      { mode: 'schedule' as const },
      { mode: 'publish' as const, scheduleAt: '2999-01-01T10:00' },
    ]) {
      const report = await runPipeline(load, { ...options, dryRun: true });
      expect(report).toMatchObject({ ok: false, error: { code: 'invalid_schedule', retryable: false } });
    }
  });

  it('reports a DEV.to failure instead of throwing', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    const report = await publishFromDevto({ devtoUrl: 'https://dev.to/a/b', publish: true });
    expect(report).toMatchObject({ ok: false, mode: 'publish', error: { code: 'devto_fetch_failed', retryable: false } });
  });

  it('warns that a canonical link cannot be applied to a Markdown story', async () => {
    const report = await publishMarkdown({ title: 'T', body: 'Some body text.', canonical: 'https://example.com/a', dryRun: true });
    expect(report.warnings.join()).toMatch(/canonical_url was not applied/);
  });

  it('keeps the 0.x result fields in the compact report', async () => {
    const compact = compactReport(await runPipeline(load, { dryRun: true }));
    expect(compact).toHaveProperty('medium_url');
    expect(compact.details).toMatchObject({ title_set: false, hero_image: false });
  });
});

describe('MCP contract', () => {
  it('lists the tools, defaults to draft and answers bad arguments with an error', async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/mcp-server.ts'], {
      env: { ...process.env, MEDIUM_PUBLISHER_HOME: home },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const call = async (id: number, method: string, params = {}) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return JSON.parse((await lines.next()).value as string);
    };
    try {
      await call(1, 'initialize');
      const { tools } = (await call(2, 'tools/list')).result;
      expect(tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
        'medium_extract', 'medium_fix_draft', 'medium_import', 'medium_list_stories', 'medium_open_draft',
        'medium_publish', 'medium_publish_from_devto', 'medium_session_check',
      ]);
      const main = tools.find((tool: { name: string }) => tool.name === 'medium_publish_from_devto');
      expect(main.inputSchema.required).toEqual(['devto_url']);
      expect(main.inputSchema.properties).toHaveProperty('schedule_at');

      const dry = await call(3, 'tools/call', { name: 'medium_publish', arguments: { title: 'T', body: 'Body text.', dry_run: true } });
      expect(JSON.parse(dry.result.content[0].text)).toMatchObject({ ok: true, mode: 'draft', status: 'dry-run' });

      const bad = await call(4, 'tools/call', { name: 'medium_publish', arguments: { title: 'T', body: 'B', mode: 'now' } });
      expect(JSON.stringify(bad)).toMatch(/Invalid mode/);
    } finally {
      child.kill();
    }
  }, 30_000);
});
