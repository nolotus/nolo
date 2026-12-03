import {
  formatLocalDate,
  getZonedDateParts,
  zonedDateTimeToUtc,
} from "core/dateDisplay";

export type TimeRange = "7days" | "30days" | "90days";

const pad2 = (n: number) => String(n).padStart(2, "0");

export const processDateRange = (timeRange: TimeRange, userTimeZone: string) => {
  const now = new Date();
  const endParts = getZonedDateParts(now, userTimeZone);
  const millisecond = now.getMilliseconds();
  const days = timeRange === "7days" ? 7 : timeRange === "30days" ? 30 : 90;

  const dateArray: Array<{ utc: string; full: string; short: string }> = [];
  for (let i = 0; i < days; i++) {
    const ref = new Date(
      Date.UTC(endParts.year, endParts.month - 1, endParts.day - (days - 1 - i)),
    );
    const year = ref.getUTCFullYear();
    const month = ref.getUTCMonth() + 1;
    const day = ref.getUTCDate();
    dateArray.push({
      // UTC格式用于API查询
      utc: formatLocalDate(
        zonedDateTimeToUtc({ year, month, day }, userTimeZone),
        "yyyy-MM-dd",
      ),
      // 本地格式用于显示
      full: `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`,
      short: `${pad2(month)}-${pad2(day)}`,
    });
  }

  const startRef = new Date(
    Date.UTC(endParts.year, endParts.month - 1, endParts.day - (days - 1)),
  );
  const startUTC = zonedDateTimeToUtc(
    {
      year: startRef.getUTCFullYear(),
      month: startRef.getUTCMonth() + 1,
      day: startRef.getUTCDate(),
      hour: endParts.hour,
      minute: endParts.minute,
      second: endParts.second,
      millisecond,
    },
    userTimeZone,
  );
  const endUTC = zonedDateTimeToUtc({ ...endParts, millisecond }, userTimeZone);

  return {
    startUTC,
    endUTC,
    dateArray,
  };
};
