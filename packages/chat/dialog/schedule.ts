import { Cron } from "croner";
import { asTrimmedString } from "core/trimmedString";

export function computeNextScheduledAt(
  schedule: string | null | undefined,
  now = Date.now(),
  timezone?: string,
): number | null {
  const normalizedSchedule = asTrimmedString(schedule);
  if (!normalizedSchedule || !Number.isFinite(now)) return null;

  try {
    const cron = new Cron(normalizedSchedule, { paused: true, timezone });
    const nextMs = cron.nextRun(new Date(now))?.getTime();
    return nextMs !== undefined && Number.isFinite(nextMs) ? nextMs : null;
  } catch {
    return null;
  }
}
