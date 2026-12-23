export type PublishStage =
  | 'preflight'
  | 'browser'
  | 'import'
  | 'new-story'
  | 'open-draft'
  | 'import-settle'
  | 'set-title'
  | 'set-cover'
  | 'reformat'
  | 'publish-dialog'
  | 'schedule-dialog'
  | 'verify-published'
  | 'verify-scheduled'
  | 'done';

export type PublishErrorOptions = {
  code: string;
  /** undefined = decided by the stage; false = the same input will fail again. */
  retryable?: boolean;
  exitCode?: number;
  issues?: string[];
};

export class PublishError extends Error {
  readonly code: string;
  readonly retryable?: boolean;
  readonly exitCode: number;
  readonly issues?: string[];
  constructor(message: string, options: PublishErrorOptions) {
    super(message);
    this.name = 'PublishError';
    this.code = options.code;
    this.retryable = options.retryable;
    this.exitCode = options.exitCode ?? 1;
    this.issues = options.issues;
  }
}

/** Stages before the final click: safe to repeat on the same draft. */
const RETRY_STAGES = new Set<PublishStage>([
  'browser',
  'import',
  'new-story',
  'open-draft',
  'import-settle',
  'set-title',
  'set-cover',
  'reformat',
  'publish-dialog',
  'schedule-dialog',
]);

const NON_RETRYABLE = /signed out|not logged in|sign-in|No saved session|Cloudflare|Executable doesn't exist/i;

function exitCodeOf(err: unknown): number | undefined {
  return (err as { exitCode?: number } | null)?.exitCode;
}

function messageOf(err: unknown): string {
  return String((err as Error | null)?.message ?? err);
}

/**
 * Whether repeating is safe. After the final Publish/Schedule click nothing is
 * ever retried: the action may already have happened.
 */
export function isRetryable(err: unknown, stage: PublishStage): boolean {
  if (stage === 'preflight') return err instanceof PublishError && err.retryable === true;
  if (!RETRY_STAGES.has(stage)) return false;
  if (err instanceof PublishError && err.retryable !== undefined) return err.retryable;
  if (exitCodeOf(err) === 3) return false;
  return !NON_RETRYABLE.test(messageOf(err));
}

/** Same failure modulo numbers -> deterministic, stop instead of looping. */
export function errorSignature(err: unknown): string {
  return messageOf(err).replace(/\d+/g, '#');
}

export function errorCode(err: unknown, stage: PublishStage): string {
  if (err instanceof PublishError) return err.code;
  if (exitCodeOf(err) === 3) return 'session';
  if (exitCodeOf(err) === 4) return 'timeout';
  return `${stage.replace(/-/g, '_')}_failed`;
}
