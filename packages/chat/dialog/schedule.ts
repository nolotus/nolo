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

  try {
    const cron = new Cron(normalizedSchedule, { paused: true, timezone });
    return cron.match(date instanceof Date ? date : new Date(date));
  } catch {
    return false;
  }
}
