#!/usr/bin/env node
import fs from 'node:fs';
import { checkSession, interactiveLogin, parseLoginCliArgs, startDebugBrowser } from './lib/medium/session.js';
import { importStory } from './lib/medium/import-story.js';
import { publishMarkdown } from './lib/medium/new-story.js';
import { extractStory } from './lib/medium/extract-story.js';
import { fixDraft, type FixAction } from './lib/medium/fix-draft.js';
import { openDraftStory } from './lib/medium/open-draft.js';
import { publishFromDevto } from './lib/medium/publish-from-devto.js';
import { listStories } from './lib/medium/list-stories.js';
import { compactReport, exitCodeFor, type PipelineOptions, type PublishReport } from './lib/medium/pipeline.js';
import type { StoryMetadata } from './lib/medium/story-metadata.js';
import { STORY_KINDS, type StoryKind } from './lib/medium/verify.js';
import { printResult, printJsonExit, SessionError } from './lib/output.js';

function usage(): never {
  console.log(`medium-publisher — publish to Medium through a real browser

Usage:
  medium-publisher login [options]
  medium-publisher browser-start [--channel chrome|msedge] [--cdp-url URL]
  medium-publisher session-check [--json]
  medium-publisher import --url URL [--canonical URL] [--publish] [--dry-run] [--json]
  medium-publisher extract --url URL [--json]
  medium-publisher open-draft --url URL [--json]
  medium-publisher fix-draft --url URL --actions-file PATH [--json]

  medium-publisher publish-devto --url DEVTO_URL [mode] [options]
  medium-publisher publish --title T --body-file PATH [--tags a,b] [--subtitle S] [--cover URL|PATH] [mode] [options]
  medium-publisher list-stories [--status drafts|scheduled|published|unlisted] [--limit N] [--json]

Mode (one of; default --draft):
  --draft                     save and verify a draft
  --publish                   publish now and verify the public page
  --schedule-at YYYY-MM-DDTHH:mm  [--timezone America/Sao_Paulo]

Options for publish-devto and publish:
  --metadata PATH     JSON { "previewTitle", "subtitle", "topics": [] }
  --draft-url URL     resume this Medium draft (known drafts are resumed automatically)
  --force-new         ignore the local registry and start a new story
  --report PATH       where to write the full JSON report
  --dry-run           validate offline and exit with code 5
  --json / --verbose  compact result / full report on stdout

Login options (reuse your logged-in browser):
  --browser bundled|chrome|edge|system-profile|cdp
  --channel chrome|msedge
  --user-data-dir PATH
  --cdp-url URL
  --email / --password

Exit codes: 0 ok · 1 failure · 2 usage · 3 session · 4 timeout · 5 dry-run ok
`);
  process.exit(2);
}

function flag(args: string[], name: string): boolean {
  return args.includes(name);
}

function opt(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function parseActionsFile(path: string): FixAction[] {
  const raw = JSON.parse(fs.readFileSync(path, 'utf8')) as unknown;
  if (!Array.isArray(raw)) throw new Error('--actions-file must contain a JSON array');
  return raw as FixAction[];
}

function pipelineOptions(args: string[]): PipelineOptions {
  const scheduleAt = opt(args, '--schedule-at');
  const chosen = [flag(args, '--draft'), flag(args, '--publish'), flag(args, '--schedule-at')].filter(Boolean).length;
  if (chosen > 1) throw new UsageError('Use only one of --draft, --publish and --schedule-at');
  if (flag(args, '--schedule-at') && !scheduleAt) throw new UsageError('--schedule-at needs YYYY-MM-DDTHH:mm');
  const metadataFile = opt(args, '--metadata');
  let metadata: Partial<StoryMetadata> | undefined;
  if (metadataFile) {
    try {
      metadata = JSON.parse(fs.readFileSync(metadataFile, 'utf8').replace(/^\uFEFF/, '')) as Partial<StoryMetadata>;
    } catch (err) {
      throw new UsageError(`Could not read --metadata: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (metadata.topics !== undefined && !Array.isArray(metadata.topics)) throw new UsageError('metadata.topics must be an array');
  }
  return {
    mode: scheduleAt ? 'schedule' : flag(args, '--publish') ? 'publish' : 'draft',
    scheduleAt,
    timezone: opt(args, '--timezone'),
    metadata,
    draftUrl: opt(args, '--draft-url'),
    forceNew: flag(args, '--force-new'),
    dryRun: flag(args, '--dry-run'),
    reportPath: opt(args, '--report'),
    onProgress: (stage, message) => console.error(message === stage ? `[${stage}]` : `  ${message}`),
  };
}

function finishReport(report: PublishReport, args: string[]): void {
  if (flag(args, '--json') || flag(args, '--verbose') || process.env.MEDIUM_PUBLISHER_VERBOSE === '1') {
    const verbose = flag(args, '--verbose') || process.env.MEDIUM_PUBLISHER_VERBOSE === '1';
    console.log(JSON.stringify(verbose ? report : compactReport(report), null, 2));
  } else if (report.ok) {
    console.log(`${report.status}${report.scheduled_for ? ` for ${report.scheduled_for} (${report.timezone})` : ''}: ${report.medium_url ?? report.title}`);
    for (const warning of report.warnings) console.error(`warning: ${warning}`);
  } else {
    console.error(`Failed at ${report.stage} [${report.error?.code}]: ${report.error?.message}`);
    if (report.draft_url) console.error(`Draft: ${report.draft_url}`);
  }
  // Exiting right after a fetch can crash Node on Windows and lose the exit code:
  // let it finish on its own, with a deadline in case something stays open.
  process.exitCode = exitCodeFor(report);
  setTimeout(() => process.exit(), 2_000).unref();
}

class UsageError extends Error {}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];
  if (!cmd) usage();

  try {
    if (cmd === 'login') {
      await interactiveLogin(parseLoginCliArgs(args));
      process.exit(0);
    }

    if (cmd === 'browser-start') {
      startDebugBrowser({
        channel: parseLoginCliArgs(args).channel,
        userDataDir: opt(args, '--user-data-dir'),
        cdpUrl: opt(args, '--cdp-url') ?? process.env.MEDIUM_CDP_URL,
      });
      process.exit(0);
    }

    if (cmd === 'session-check') {
      const result = await checkSession();
      if (flag(args, '--json')) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(result.ok ? 'OK' : 'FAIL', result.message);
        console.log(`State: ${result.path}`);
      }
      process.exit(result.ok ? 0 : 3);
    }

    if (cmd === 'import') {
      const url = opt(args, '--url');
      if (!url) usage();
      const result = await importStory({
        url,
        canonical: opt(args, '--canonical'),
        publish: flag(args, '--publish'),
        dryRun: flag(args, '--dry-run'),
      });
      process.exit(printResult(result, flag(args, '--json')));
    }

    if (cmd === 'publish') {
      const title = opt(args, '--title');
      const bodyFile = opt(args, '--body-file');
      if (!title || !bodyFile) usage();
      const body = fs.readFileSync(bodyFile, 'utf8');
      const report = await publishMarkdown({
        ...pipelineOptions(args),
        title,
        body,
        tags: opt(args, '--tags')?.split(',').map((t) => t.trim()).filter(Boolean),
        subtitle: opt(args, '--subtitle'),
        cover: opt(args, '--cover'),
        canonical: opt(args, '--canonical'),
      });
      finishReport(report, args);
      return;
    }

    if (cmd === 'extract') {
      const url = opt(args, '--url');
      if (!url) usage();
      const result = await extractStory({ url });
      process.exit(printJsonExit(result, flag(args, '--json')));
    }

    if (cmd === 'open-draft') {
      const url = opt(args, '--url');
      if (!url) usage();
      const result = await openDraftStory({ url });
      process.exit(printJsonExit(result, flag(args, '--json')));
    }

    if (cmd === 'fix-draft') {
      const url = opt(args, '--url');
      const actionsFile = opt(args, '--actions-file');
      if (!url || !actionsFile) usage();
      const result = await fixDraft({ url, actions: parseActionsFile(actionsFile) });
      process.exit(printJsonExit(result, flag(args, '--json')));
    }

    if (cmd === 'publish-devto') {
      const url = opt(args, '--url');
      if (!url) usage();
      finishReport(await publishFromDevto({ ...pipelineOptions(args), devtoUrl: url, canonicalUrl: opt(args, '--canonical') }), args);
      return;
    }

    if (cmd === 'list-stories') {
      const status = opt(args, '--status');
      if (status && !STORY_KINDS.includes(status as StoryKind)) {
        throw new UsageError(`--status must be one of: ${STORY_KINDS.join(', ')}`);
      }
      const limit = Number(opt(args, '--limit') ?? 25);
      if (!Number.isInteger(limit) || limit < 1) throw new UsageError('--limit must be a positive integer');
      const result = await listStories({ status: status as StoryKind | undefined, limit });
      if (flag(args, '--json')) console.log(JSON.stringify(result, null, 2));
      else if (result.ok) {
        for (const s of result.stories) console.log([s.kind, s.publish_at ?? s.date_text ?? '', s.title, s.url].join(' | '));
      } else console.error(result.error);
      process.exit(result.ok ? 0 : 1);
    }

    usage();
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(err.message);
      process.exit(2);
    }
    if (err instanceof SessionError) {
      console.error(err.message);
      process.exit(err.exitCode);
    }
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

main();
