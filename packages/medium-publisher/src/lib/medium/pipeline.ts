/**
 * The publishing pipeline shared by every entry point (DEV.to and Markdown).
 *
 * Guarantees:
 *  - one draft per source, resumed after any failure;
 *  - bounded attempts and a hard timeout, never an endless repair loop;
 *  - success is reported only with evidence read back from Medium;
 *  - after the final Publish/Schedule click, nothing is ever clicked again.
 */
import path from 'node:path';
import type { Browser } from 'patchright';
import { withBrowser } from '../browser.js';
import { loadConfig } from '../config.js';
import { artifactsDir, timestampSlug } from '../paths.js';
import { ensureCover, type CoverResult } from './cover-image.js';
import { ensureTitle, importDraft, openNewStory, waitForDraftUrl, waitForImportSettled } from './draft-flow.js';
import { acquireLock, getDraft, resolveDraft, saveDraft, writeJsonAtomic, type DraftRecord } from './draft-store.js';
import { draftIdFromUrl, editUrlFor, EditorSession, type Log } from './editor-session.js';
import { errorCode, errorSignature, isRetryable, PublishError, type PublishStage } from './errors.js';
import { prepareContent, type PreparedContent } from './markdown.js';
import {
  confirmSecondary,
  fillMetadata,
  finalButton,
  openPublishDialog,
  pickSchedule,
  type AppliedMetadata,
} from './publish-dialog.js';
import { rewriteBody, verifyContent, type ContentCheck } from './reformat.js';
import { parseSchedule, systemTimezone, type ScheduleTarget } from './schedule.js';
import { resolveMetadata, type StoryMetadata } from './story-metadata.js';
import { sameUrl, verifyPublished, verifyScheduled } from './verify.js';

export type PublishMode = 'draft' | 'publish' | 'schedule';

export type StorySource = {
  /** Identity in the draft registry: the canonical URL, or a title key for local Markdown. */
  key: string;
  title: string;
  markdown: string;
  description?: string;
  tags?: string[];
  /** URL (or local path for Markdown stories) of the cover image. */
  cover?: string | null;
  /** Import this public URL (sets the canonical link); absent = start a blank story. */
  importUrl?: string;
  canonicalUrl?: string;
};

export type PipelineOptions = {
  mode?: PublishMode;
  /** YYYY-MM-DDTHH:mm in `timezone`. Implies mode "schedule". */
  scheduleAt?: string;
  timezone?: string;
  metadata?: Partial<StoryMetadata>;
  draftUrl?: string;
  /** Ignore the local registry and start a new draft. */
  forceNew?: boolean;
  /** Validate everything offline; never opens a browser. */
  dryRun?: boolean;
  reportPath?: string;
  onProgress?: (stage: PublishStage, message: string) => void;
};

export type PublishReport = {
  schema_version: 1;
  ok: boolean;
  status: 'draft_ready' | 'published' | 'scheduled' | 'dry-run' | 'failed';
  mode: PublishMode;
  stage: PublishStage;
  title: string;
  source_url: string | null;
  canonical_url: string | null;
  draft_id: string | null;
  draft_url: string | null;
  medium_url: string | null;
  scheduled_for: string | null;
  scheduled_at_utc: string | null;
  timezone: string | null;
  metadata: StoryMetadata | null;
  metadata_applied: AppliedMetadata | null;
  cover: CoverResult | null;
  verification: (ContentCheck & { published?: { h1: string; canonical: string } }) | null;
  warnings: string[];
  /** true when an automatic retry was needed. */
  recovered: boolean;
  attempts_log: { attempt: number; stage: PublishStage; error: string }[];
  timings_ms: Record<string, number>;
  started_at: string;
  finished_at: string | null;
  report_path: string | null;
  error: { code: string; message: string; retryable: boolean; exit_code: number; issues?: string[] } | null;
};

const MAX_ATTEMPTS = 3;
const MAX_REWRITES = 2;
export const DEFAULT_TIMEOUT_MS = 14 * 60 * 1000;

/** Never throws: every failure comes back as a report with `error` filled in. */
export async function runPipeline(
  loadSource: () => Promise<StorySource>,
  options: PipelineOptions = {},
): Promise<PublishReport> {
  return new PipelineRun(loadSource, options).run();
}

class PipelineRun {
  private readonly report: PublishReport;
  private readonly startedMs = Date.now();
  private readonly timeoutMs = Number(process.env.MEDIUM_HARD_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
  private readonly log: Log;
  private stageAt = Date.now();
  private browser: Browser | null = null;
  private timedOut = false;
  private source!: StorySource;
  private content!: PreparedContent;
  private metadata!: StoryMetadata;
  private schedule: ScheduleTarget | null = null;

  constructor(
    private readonly loadSource: () => Promise<StorySource>,
    private readonly options: PipelineOptions,
  ) {
    this.report = {
      schema_version: 1,
      ok: false,
      status: 'failed',
      mode: options.mode ?? (options.scheduleAt ? 'schedule' : 'draft'),
      stage: 'preflight',
      title: '',
      source_url: null,
      canonical_url: null,
      draft_id: null,
      draft_url: null,
      medium_url: null,
      scheduled_for: null,
      scheduled_at_utc: null,
      timezone: null,
      metadata: null,
      metadata_applied: null,
      cover: null,
      verification: null,
      warnings: [],
      recovered: false,
      attempts_log: [],
      timings_ms: {},
      started_at: new Date(this.startedMs).toISOString(),
      finished_at: null,
      report_path: null,
      error: null,
    };
    this.log = (message) => options.onProgress?.(this.report.stage, message);
  }

  async run(): Promise<PublishReport> {
    let release: (() => void) | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      if (!this.options.dryRun) release = acquireLock();
      await this.preflight();
      if (this.options.dryRun) {
        this.report.ok = true;
        this.report.status = 'dry-run';
        return this.report;
      }
      // Closing the browser makes every pending step fail, whatever it waits for.
      timer = setTimeout(() => {
        this.timedOut = true;
        void this.browser?.close().catch(() => undefined);
      }, this.timeoutMs);
      await this.attemptLoop();
      this.stage('done');
    } catch (err) {
      this.fail(err);
    } finally {
      clearTimeout(timer);
      release?.();
      this.finish();
    }
    return this.report;
  }

  private stage(next: PublishStage): void {
    const now = Date.now();
    const { timings_ms: timings, stage } = this.report;
    timings[stage] = (timings[stage] ?? 0) + now - this.stageAt;
    this.stageAt = now;
    this.report.stage = next;
    this.options.onProgress?.(next, next);
  }

  /** Everything that can fail deterministically fails here, before any draft exists. */
  private async preflight(): Promise<void> {
    const { options, report } = this;
    if (report.mode === 'schedule') {
      if (!options.scheduleAt) {
        throw new PublishError('Mode "schedule" needs a date/time (YYYY-MM-DDTHH:mm)', { code: 'invalid_schedule', retryable: false });
      }
      this.schedule = parseSchedule(options.scheduleAt, options.timezone || loadConfig().timezone || systemTimezone());
      report.scheduled_for = this.schedule.local;
      report.scheduled_at_utc = this.schedule.utc;
      report.timezone = this.schedule.timezone;
    } else if (options.scheduleAt) {
      throw new PublishError(`A schedule date conflicts with mode "${report.mode}"`, { code: 'invalid_schedule', retryable: false });
    }
    const source = (this.source = await this.loadSource());
    report.title = source.title;
    report.source_url = source.importUrl ?? null;
    report.canonical_url = source.canonicalUrl ?? null;
    this.content = prepareContent(source.title, source.markdown);
    if (this.content.issues.length) {
      throw new PublishError(`Article cannot be converted: ${this.content.issues.join('; ')}`, {
        code: 'invalid_content',
        retryable: false,
        issues: this.content.issues,
      });
    }
    this.metadata = resolveMetadata(options.metadata ?? {}, source, report.warnings);
    report.metadata = this.metadata;

    if (options.draftUrl && !draftIdFromUrl(options.draftUrl)) {
      throw new PublishError(`Not a Medium draft URL: ${options.draftUrl}`, { code: 'invalid_draft_url', retryable: false });
    }
    const resumed = resolveDraft(getDraft(source.key), options);
    if (resumed) this.setDraft(resumed);
  }

  private setDraft(url: string): void {
    this.report.draft_id = draftIdFromUrl(url);
    this.report.draft_url = editUrlFor(this.report.draft_id);
  }

  private remember(status: DraftRecord['status']): void {
    saveDraft(this.source.key, {
      status,
      title: this.source.title,
      draft_url: this.report.draft_url!,
      ...(this.report.medium_url ? { medium_url: this.report.medium_url } : {}),
      ...(this.schedule && status !== 'draft' ? { scheduled_for: `${this.schedule.local} ${this.schedule.timezone}` } : {}),
    });
  }

  private async attemptLoop(): Promise<void> {
    let previous = '';
    for (let attempt = 1; ; attempt++) {
      try {
        await this.attempt();
        this.report.recovered ||= attempt > 1;
        return;
      } catch (err) {
        const { stage } = this.report;
        const message = err instanceof Error ? err.message : String(err);
        this.report.attempts_log.push({ attempt, stage, error: message.slice(0, 800) });
        const signature = `${stage}:${errorSignature(err)}`;
        const timeLeft = this.timeoutMs - (Date.now() - this.startedMs);
        const again =
          !this.timedOut && attempt < MAX_ATTEMPTS && timeLeft > 180_000 && signature !== previous && isRetryable(err, stage);
        if (!again) throw err;
        previous = signature;
        this.log(`attempt ${attempt} failed (${message.slice(0, 200)}); retrying${this.report.draft_url ? ' on the same draft' : ''}`);
        this.report.warnings.push(`attempt ${attempt} failed at ${stage}: ${message.slice(0, 160)}`);
        await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
      }
    }
  }

  private async attempt(): Promise<void> {
    this.stage('browser');
    await withBrowser(
      async ({ page, browser }) => {
        this.browser = browser;
        if (this.timedOut) throw new Error('timed out');
        page.setDefaultTimeout(45_000);
        const session = new EditorSession(page, this.log);
        const resumed = Boolean(this.report.draft_url);
        await this.openDraft(session);
        await this.prepareDraft(session, resumed);
        if (this.report.mode === 'draft') {
          this.report.ok = true;
          this.report.status = 'draft_ready';
          this.report.medium_url = this.report.draft_url;
          return;
        }
        await this.submit(session);
      },
      {
        requireSession: true,
        contextOptions: { viewport: null, ...(this.schedule ? { timezoneId: this.schedule.timezone } : {}) },
      },
    );
  }

  private async openDraft(session: EditorSession): Promise<void> {
    const { report, source } = this;
    if (report.draft_url) {
      this.stage('open-draft');
      await session.open(report.draft_url);
    } else if (source.importUrl) {
      this.stage('import');
      this.setDraft(await importDraft(session, source.importUrl, loadConfig().importTimeoutMs));
      // Before anything else can fail: a retry must find this draft.
      this.remember('draft');
      await session.open(report.draft_url!);
    } else {
      this.stage('new-story');
      await openNewStory(session);
      await ensureTitle(session, source.title, false);
      this.setDraft(await waitForDraftUrl(session));
      this.remember('draft');
    }
    this.log(`draft ${report.draft_url}`);
  }

  private async prepareDraft(session: EditorSession, resumed: boolean): Promise<void> {
    const { report, source, content } = this;
    if (source.importUrl) {
      this.stage('import-settle');
      const { timedOut } = await waitForImportSettled(session, 90_000);
      if (timedOut) report.warnings.push('the imported draft did not settle in time; continued anyway');
    }

    this.stage('set-title');
    await ensureTitle(session, source.title, true);

    this.stage('set-cover');
    const cover = await ensureCover(session, source.cover, source.title, report.warnings);
    report.cover = cover;

    this.stage('reformat');
    if (resumed) {
      // Keep a draft that is already right, including harmless manual edits.
      const existing = await verifyContent(session, content, source.title, cover);
      if (!existing.issues.length) {
        this.log('existing draft content already matches the source');
        report.verification = existing;
        report.warnings.push(...existing.warnings);
        return;
      }
    }
    for (let attempt = 1; ; attempt++) {
      try {
        const check = await rewriteBody(session, content, source.title, cover);
        report.verification = check;
        report.warnings.push(...check.warnings);
        report.recovered ||= attempt > 1;
        return;
      } catch (err) {
        if (attempt >= MAX_REWRITES || this.timedOut || !isRetryable(err, 'reformat')) throw err;
        this.log(`body rewrite failed, trying once more: ${String(err).slice(0, 300)}`);
        report.warnings.push(`body rewrite ${attempt} failed: ${String((err as Error).message).slice(0, 160)}`);
        await session.reload();
        await ensureTitle(session, source.title, true);
      }
    }
  }

  private async submit(session: EditorSession): Promise<void> {
    const { page } = session;
    const { report, source, schedule } = this;
    this.stage('publish-dialog');
    await openPublishDialog(page);
    report.metadata_applied = await fillMetadata(page, this.metadata, report.warnings);
    if (schedule) {
      this.stage('schedule-dialog');
      await pickSchedule(page, schedule, this.log);
    }
    const button = await finalButton(page, schedule ? 'schedule' : 'publish');

    // Point of no return: from here on, only look, never click again.
    this.remember('submitting');
    this.stage(schedule ? 'verify-scheduled' : 'verify-published');
    await button.click();
    if (schedule) await this.confirmScheduled(session, schedule);
    else {
      await confirmSecondary(page);
      const live = await verifyPublished(page, source.title, report.draft_id!);
      if (!live.ok) throw this.unverified('publication', live.reason ?? 'unknown', live.url);
      report.medium_url = live.url;
      report.verification = { ...report.verification!, published: { h1: live.h1, canonical: live.canonical } };
      if (source.canonicalUrl && !sameUrl(live.canonical, source.canonicalUrl)) {
        report.warnings.push(`canonical link is ${live.canonical || 'missing'}, expected ${source.canonicalUrl}`);
      }
      this.remember('published');
      report.ok = true;
      report.status = 'published';
    }
  }

  private async confirmScheduled(session: EditorSession, schedule: ScheduleTarget): Promise<void> {
    const { report } = this;
    await session.page.waitForTimeout(1500);
    const result = await verifyScheduled(session.page, report.draft_id!);
    if (!result.ok) throw this.unverified('schedule', result.reason ?? 'unknown');
    report.medium_url = report.draft_url;
    this.remember('scheduled');
    if (!result.publishAt) {
      report.warnings.push('Medium confirmed the schedule, but its exact time could only be checked in the date picker');
    } else if (Math.abs(Date.parse(result.publishAt) - Date.parse(schedule.utc)) >= 60_000) {
      throw new PublishError(`Medium scheduled the story for ${result.publishAt}, not ${schedule.utc}. Fix the time on Medium.`, {
        code: 'schedule_mismatch',
        retryable: false,
      });
    } else {
      report.scheduled_at_utc = result.publishAt;
    }
    report.ok = true;
    report.status = 'scheduled';
  }

  private unverified(what: string, reason: string, url = ''): PublishError {
    return new PublishError(
      `Medium received the click but the ${what} could not be verified (${reason}${url ? `, ${url}` : ''}). ` +
        'Do not publish again: check with list-stories / medium_list_stories.',
      { code: 'unverified', retryable: false },
    );
  }

  private fail(error: unknown): void {
    const { report } = this;
    const err = this.timedOut
      ? new PublishError(`Stopped after ${Math.round(this.timeoutMs / 60_000)} minutes at stage ${report.stage}`, {
          code: 'timeout',
          exitCode: 4,
        })
      : error;
    report.ok = false;
    report.status = 'failed';
    report.error = {
      code: errorCode(err, report.stage),
      message: (err instanceof Error ? err.message : String(err)).slice(0, 1200),
      retryable: isRetryable(err, report.stage),
      exit_code: (err as { exitCode?: number } | null)?.exitCode ?? 1,
      ...(err instanceof PublishError && err.issues ? { issues: err.issues } : {}),
    };
  }

  private finish(): void {
    const { report } = this;
    report.warnings = [...new Set(report.warnings)];
    report.finished_at = new Date().toISOString();
    report.timings_ms[report.stage] = (report.timings_ms[report.stage] ?? 0) + Date.now() - this.stageAt;
    const file = this.options.reportPath ?? path.join(artifactsDir(), `report-${timestampSlug()}.json`);
    report.report_path = file;
    try {
      writeJsonAtomic(file, report);
    } catch (err) {
      report.report_path = null;
      report.warnings.push(`report could not be written: ${String(err).slice(0, 160)}`);
    }
  }
}

/** Short result for agents and routines; the full report stays in report_path. */
export function compactReport(report: PublishReport): Record<string, unknown> {
  const { ok, status, mode, stage, title, medium_url, draft_url, warnings, recovered, report_path, error, cover } = report;
  return {
    ok,
    status,
    mode,
    stage,
    title,
    medium_url,
    draft_url,
    ...(mode === 'schedule'
      ? { scheduled_for: report.scheduled_for, timezone: report.timezone, scheduled_at_utc: report.scheduled_at_utc }
      : {}),
    cover: cover && { ok: cover.ok, status: cover.status, ...(cover.reason ? { reason: cover.reason } : {}) },
    details: {
      source_url: report.source_url,
      canonical_url: report.canonical_url,
      title_set: ok && status !== 'dry-run',
      hero_image: cover?.ok ?? false,
      subtitle: report.metadata?.subtitle ?? null,
      tags: report.metadata_applied?.topics ?? report.metadata?.topics ?? [],
    },
    warnings,
    recovered,
    report_path,
    ...(error ? { error } : {}),
  };
}

export function exitCodeFor(report: PublishReport): number {
  if (report.ok) return report.status === 'dry-run' ? 5 : 0;
  return report.error?.exit_code ?? 1;
}
