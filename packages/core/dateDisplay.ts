const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * Lightweight local-time display formatter replacing `date-fns/format` for UI surfaces.
 * Supports `yyyy`, `MM`, `dd`, `HH`, `mm`, `ss` tokens in a single pass.
 */
export function formatLocalDate(
  input: Date | number | string,
  pattern: string = "yyyy-MM-dd HH:mm:ss",
): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return "";
  const tokens: Record<string, string> = {
    yyyy: String(date.getFullYear()),
    MM: pad2(date.getMonth() + 1),
    dd: pad2(date.getDate()),
    HH: pad2(date.getHours()),
    mm: pad2(date.getMinutes()),
    ss: pad2(date.getSeconds()),
  };
  return pattern.replace(/yyyy|MM|dd|HH|mm|ss/g, (t) => tokens[t] ?? t);
}

const RELATIVE_UNITS: ReadonlyArray<
  readonly [Intl.RelativeTimeFormatUnit, number]
> = [
  ["year", 365 * 24 * 60 * 60],
  ["month", 30 * 24 * 60 * 60],
  ["day", 24 * 60 * 60],
  ["hour", 60 * 60],
  ["minute", 60],
  ["second", 1],
];

const MAX_FORMATTER_CACHE = 16;
const rtfCache = new Map<string, Intl.RelativeTimeFormat>();
const dtfCache = new Map<string, Intl.DateTimeFormat>();

function getRelativeFormatter(locale: string): Intl.RelativeTimeFormat | null {
  if (typeof Intl === "undefined" || typeof Intl.RelativeTimeFormat !== "function") {
    return null;
  }
  let fmt = rtfCache.get(locale);
  if (!fmt) {
    try {
      fmt = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    } catch {
      return null;
    }
    if (rtfCache.size >= MAX_FORMATTER_CACHE) {
      const oldest = rtfCache.keys().next().value;
      if (oldest !== undefined) rtfCache.delete(oldest);
    }
    rtfCache.set(locale, fmt);
  }
  return fmt;
}

function getZonedFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = dtfCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    if (dtfCache.size >= MAX_FORMATTER_CACHE) {
      const oldest = dtfCache.keys().next().value;
      if (oldest !== undefined) dtfCache.delete(oldest);
    }
    dtfCache.set(timeZone, fmt);
  }
  return fmt;
}

export interface ZonedDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/**
 * Extract calendar & wall-clock components of an instant in an IANA `timeZone`.
 */
export function getZonedDateParts(
  input: Date | number | string,
  timeZone: string,
): ZonedDateParts {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError("Invalid time value");
  }
  const parts = getZonedFormatter(timeZone).formatToParts(date);
  let year = 0;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    switch (part.type) {
      case "year":
        year = Number(part.value);
        break;
      case "month":
        month = Number(part.value);
        break;
      case "day":
        day = Number(part.value);
        break;
      case "hour":
        hour = Number(part.value) % 24;
        break;
      case "minute":
        minute = Number(part.value);
        break;
      case "second":
        second = Number(part.value);
        break;
    }
  }
  return { year, month, day, hour, minute, second };
}

/**
 * Format an instant in a target IANA `timeZone` using `yyyy`, `MM`, `dd`, `HH`, `H`, `mm`, `ss` tokens.
 * Zero-dependency replacement for `date-fns-tz`'s `formatInTimeZone`.
 */
export function formatInTimeZone(
  input: Date | number | string,
  timeZone: string,
  pattern: string = "yyyy-MM-dd",
): string {
  const date =
    typeof input === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input)
      ? new Date(`${input}T00:00:00`)
      : input instanceof Date
        ? input
        : new Date(input);
  if (Number.isNaN(date.getTime())) return "";
  const p = getZonedDateParts(date, timeZone);
  const tokens: Record<string, string> = {
    yyyy: String(p.year).padStart(4, "0"),
    MM: pad2(p.month),
    dd: pad2(p.day),
    HH: pad2(p.hour),
    H: String(p.hour),
    mm: pad2(p.minute),
    ss: pad2(p.second),
  };
  return pattern.replace(/yyyy|MM|dd|HH|H|mm|ss/g, (t) => tokens[t] ?? t);
}

function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const truncatedSecMs = Math.floor(utcMs / 1000) * 1000;
  const p = getZonedDateParts(new Date(truncatedSecMs), timeZone);
  const wallAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wallAsUtcMs - truncatedSecMs;
}

/**
 * Convert a wall-clock date/time in `timeZone` (either an ISO-like local string
 * `"YYYY-MM-DD"` / `"YYYY-MM-DDTHH:mm:ss(.sss)"` or explicit parts) into the corresponding UTC `Date`.
 * Zero-dependency replacement for `date-fns-tz`'s `zonedTimeToUtc`.
 */
export function zonedDateTimeToUtc(
  localInput:
    | string
    | {
        year: number;
        month: number;
        day: number;
        hour?: number;
        minute?: number;
        second?: number;
        millisecond?: number;
      },
  timeZone: string,
): Date {
  let year: number;
  let month: number;
  let day: number;
  let hour = 0;
  let minute = 0;
  let second = 0;
  let millisecond = 0;

  if (typeof localInput === "string") {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/.exec(
      localInput.trim(),
    );
    if (!m) {
      throw new RangeError(`Invalid local date-time string: ${localInput}`);
    }
    year = Number(m[1]);
    month = Number(m[2]);
    day = Number(m[3]);
    hour = m[4] ? Number(m[4]) : 0;
    minute = m[5] ? Number(m[5]) : 0;
    second = m[6] ? Number(m[6]) : 0;
    millisecond = m[7] ? Number(m[7].padEnd(3, "0")) : 0;
  } else {
    year = localInput.year;
    month = localInput.month;
    day = localInput.day;
    hour = localInput.hour ?? 0;
    minute = localInput.minute ?? 0;
    second = localInput.second ?? 0;
    millisecond = localInput.millisecond ?? 0;
  }

  const targetWallUtcMs = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
  const firstGuess = targetWallUtcMs - getTimeZoneOffsetMs(targetWallUtcMs, timeZone);
  const secondGuess = targetWallUtcMs - getTimeZoneOffsetMs(firstGuess, timeZone);
  return new Date(secondGuess);
}

/**
 * Lightweight relative time formatter replacing `date-fns/formatDistanceToNow` + `date-fns/locale`.
 */
export function formatRelativeTime(
  input: Date | number | string,
  options?: { locale?: string; now?: number },
): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return "-";
  const now = options?.now ?? Date.now();
  const diffSec = Math.trunc((date.getTime() - now) / 1000);
  const absSec = Math.abs(diffSec);
  const locale = options?.locale ?? "zh-CN";

  const formatter = getRelativeFormatter(locale);
  for (const [unit, unitSec] of RELATIVE_UNITS) {
    if (absSec >= unitSec || unit === "second") {
      const value = Math.trunc(diffSec / unitSec);
      if (formatter) return formatter.format(value, unit);
      return `${Math.abs(value)} ${unit}${value <= 0 ? " ago" : ""}`;
    }
  }
  return "-";
}

/**
 * Local-timezone ISO-8601 timestamp matching `date-fns/formatISO(date)`
 * (e.g. `2026-11-25T07:03:13-08:00` or `2026-11-25T15:03:13Z` in UTC).
 */
export function formatLocalIso(input: Date | number | string = new Date()): string {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError("Invalid time value");
  }
  const base =
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
  const tzOffsetMin = -date.getTimezoneOffset();
  if (tzOffsetMin === 0) return `${base}Z`;
  const sign = tzOffsetMin >= 0 ? "+" : "-";
  const absMin = Math.abs(tzOffsetMin);
  return `${base}${sign}${pad2(Math.floor(absMin / 60))}:${pad2(absMin % 60)}`;
}
