/** Local date/time + explicit IANA timezone -> validated instant. Pure and DST-aware. */
import { PublishError } from './errors.js';

export type ScheduleTarget = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  timezone: string;
  /** e.g. 2026-12-24T18:00 */
  local: string;
  /** The same instant in UTC, ISO-8601. */
  utc: string;
};

/** The pipeline itself takes minutes; anything closer is almost certainly a mistake. */
export const MIN_LEAD_MS = 15 * 60 * 1000;

function invalid(message: string): PublishError {
  return new PublishError(message, { code: 'invalid_schedule', retryable: false });
}

export function systemTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Render an instant as YYYY-MM-DDTHH:mm in a timezone. */
export function formatLocal(date: Date, timezone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function parseSchedule(local: string, timezone: string, now = new Date()): ScheduleTarget {
  const match = local.trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) throw invalid(`Schedule must be local time YYYY-MM-DDTHH:mm (got "${local}")`);
  const normalized = match[0];
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  if (new Date(wall).toISOString().slice(0, 16) !== normalized) {
    throw invalid(`Schedule date does not exist: ${normalized}`);
  }
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: timezone });
  } catch {
    throw invalid(`Unknown timezone "${timezone}". Use an IANA name such as America/Sao_Paulo`);
  }
  // Two passes converge on the right offset, including around DST changes.
  let instant = wall;
  for (let i = 0; i < 2; i++) {
    instant += wall - Date.parse(`${formatLocal(new Date(instant), timezone)}:00Z`);
  }
  if (formatLocal(new Date(instant), timezone) !== normalized) {
    throw invalid(`${normalized} does not exist in ${timezone} (daylight saving change)`);
  }
  if (instant - now.getTime() < MIN_LEAD_MS) {
    throw invalid(`Schedule must be at least 15 minutes in the future (${normalized} ${timezone})`);
  }
  return { year, month, day, hour, minute, timezone, local: normalized, utc: new Date(instant).toISOString() };
}

/** The picker shows DD/MM/YYYY or MM/DD/YYYY depending on the browser locale. */
export function pickerShows(text: string, target: ScheduleTarget, withTime: boolean): boolean {
  const pad = (n: number) => String(n).padStart(2, '0');
  const dates = [
    `${pad(target.day)}/${pad(target.month)}/${target.year}`,
    `${pad(target.month)}/${pad(target.day)}/${target.year}`,
  ];
  if (!dates.some((date) => text.includes(date))) return false;
  if (!withTime) return true;
  if (!/\d\s*[ap]m\b/i.test(text)) return text.includes(`${pad(target.hour)}:${pad(target.minute)}`);
  const suffix = target.hour < 12 ? 'am' : 'pm';
  return new RegExp(`\\b0?${target.hour % 12 || 12}:${pad(target.minute)}\\s*${suffix}\\b`, 'i').test(text);
}
