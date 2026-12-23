/**
 * Local memory of which Medium draft belongs to which source article, so a
 * retry resumes the same draft and a published article is never published twice.
 */
import fs from 'node:fs';
import path from 'node:path';
import { appDir } from '../paths.js';
import { PublishError } from './errors.js';

export type DraftRecord = {
  draft_url: string;
  title: string;
  /** submitting = the final click happened but was not verified yet. */
  status: 'draft' | 'submitting' | 'published' | 'scheduled';
  medium_url?: string;
  scheduled_for?: string;
  updated_at: string;
};

function storePath(): string {
  return path.join(appDir(), 'drafts.json');
}

function readStore(): Record<string, DraftRecord> {
  const file = storePath();
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, DraftRecord>;
  } catch {
    // Treating a damaged file as empty would allow a duplicate publication.
    throw new PublishError(`Draft registry is not valid JSON: ${file}. Fix or remove it and retry.`, {
      code: 'draft_registry_corrupt',
      retryable: false,
    });
  }
}

export function getDraft(key: string): DraftRecord | undefined {
  return readStore()[key];
}

export function saveDraft(key: string, record: Omit<DraftRecord, 'updated_at'>): void {
  const store = readStore();
  store[key] = { ...record, updated_at: new Date().toISOString() };
  writeJsonAtomic(storePath(), store);
}

export function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export type ResumeRequest = { draftUrl?: string; forceNew?: boolean };

/** Decide which draft to use, refusing anything that could duplicate a story. */
export function resolveDraft(record: DraftRecord | undefined, request: ResumeRequest): string | undefined {
  if (request.forceNew) return request.draftUrl;
  if (record?.status === 'published' || record?.status === 'scheduled') {
    const where = record.medium_url ?? record.draft_url;
    throw new PublishError(
      `Already ${record.status} on Medium (${where}${record.scheduled_for ? `, for ${record.scheduled_for}` : ''}). ` +
        'Nothing was changed. Use force_new / --force-new only if you really want a second story.',
      { code: `already_${record.status}`, retryable: false },
    );
  }
  if (record?.status === 'submitting' && !request.draftUrl) {
    throw new PublishError(
      `A previous run clicked Publish/Schedule on ${record.draft_url} but could not verify the result. ` +
        'Check it with list-stories / medium_list_stories. If it is neither live nor scheduled, retry passing that draft URL explicitly.',
      { code: 'needs_reconciliation', retryable: false },
    );
  }
  return request.draftUrl ?? record?.draft_url;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * One publisher at a time per machine. An MCP client that times out and calls
 * again would otherwise edit the same draft from two browsers.
 */
export function acquireLock(): () => void {
  const file = path.join(appDir(), 'publish.lock');
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      return () => fs.rmSync(file, { force: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const owner = Number(fs.readFileSync(file, 'utf8'));
      if (owner && processAlive(owner)) break;
      fs.rmSync(file, { force: true });
    }
  }
  throw new PublishError(
    'Another medium-publisher run is still in progress on this machine. Wait for it to finish, then call again: it resumes the same draft.',
    { code: 'busy', retryable: true },
  );
}
