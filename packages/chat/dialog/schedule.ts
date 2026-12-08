import { Cron } from "croner";
import { asTrimmedString } from "core/trimmedString";

export function computeNextScheduledAt(
  schedule: string | null | undefined,
  now = Date.now(),
  timezone?: string,
): number | null {
  const normalizedSchedule = asTrimmedString(schedule);
  if (!normalizedSchedule) return null;

  try {
    const cron = new Cron(normalizedSchedule, { paused: true, timezone });
    return cron.nextRun(new Date(now))?.getTime() ?? null;
  } catch {
    return null;
  }
}

export function computeUpcomingScheduledAt(
  schedule: string | null | undefined,
  count: number,
  now = Date.now(),
  timezone?: string,
): number[] {
  const normalizedSchedule = asTrimmedString(schedule);
  if (!normalizedSchedule || !Number.isInteger(count) || count <= 0) return [];

  try {
    const cron = new Cron(normalizedSchedule, { paused: true, timezone });
    return cron.nextRuns(count, new Date(now)).map((d) => d.getTime());
  } catch {
    return [];
  }
}

export function matchesCronSchedule(
  schedule: string | null | undefined,
  date: Date | number,
  timezone?: string,
): boolean {
  const normalizedSchedule = asTrimmedString(schedule);
  if (!normalizedSchedule) return false;

  const targetMs = date instanceof Date ? date.getTime() : date;
  if (!Number.isFinite(targetMs)) return false;

  try {
    const cron = new Cron(normalizedSchedule, { paused: true, timezone });
    // croner v8 evaluates at 1-second resolution and nextRun(t) is strictly > t;
    // checking nextRun(secMs - 1) === secMs determines exact match at that second.
    const secMs = Math.floor(targetMs / 1000) * 1000;
    return cron.nextRun(new Date(secMs - 1))?.getTime() === secMs;
  } catch {
    return false;
  }
}
