// 明细导出 CSV 纯函数（无 DOM、无副作用，可单测）。
// 列结构对齐 UsageRecord 表格；费用输出原始数值（不带单位，便于继续计算）。

import type { TokenRecord } from "./types";

export interface UsageCsvOptions {
  /** IANA 时区：与明细表格显示一致（默认用户在哪个时区看就是哪个时区） */
  timeZone?: string;
}

const FORMULA_PREFIX_RE = /^(?:[=+\-@\t\r]|[\s\u00A0]+[=+\-@])/;
const MAX_VALID_DATE_MS = 8.64e15;

const csvCell = (value: unknown): string => {
  if (value === null || value === undefined) return "";
  let s: string;
  if (typeof value === "number") {
    s = Number.isFinite(value) ? String(value) : "0";
  } else {
    s = String(value);
    if (FORMULA_PREFIX_RE.test(s)) {
      s = `'${s}`;
    }
  }
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const finiteOrZero = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

const tsOf = (r: TokenRecord): number => {
  const raw: unknown = r.createdAt ?? (r as any).timestamp;
  if (
    typeof raw === "number" &&
    Number.isFinite(raw) &&
    Math.abs(raw) <= MAX_VALID_DATE_MS
  ) {
    return raw;
  }
  const parsed = typeof raw === "string" ? Date.parse(raw) : NaN;
  return Number.isFinite(parsed) && Math.abs(parsed) <= MAX_VALID_DATE_MS
    ? parsed
    : 0;
};

const formatDateTimeParts = (
  ts: number,
  fmt: Intl.DateTimeFormat
): [string, string] => {
  if (!ts || !Number.isFinite(ts) || Math.abs(ts) > MAX_VALID_DATE_MS) {
    return ["", ""];
  }
  const parts = fmt.formatToParts(ts);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return [
    `${get("year")}-${get("month")}-${get("day")}`,
    `${get("hour")}:${get("minute")}:${get("second")}`,
  ];
};

const HEADERS = [
  "日期",
  "时间(本地)",
  "Robot ID",
  "模型",
  "供应商",
  "Input Tokens",
  "Cache Read",
  "Cache Creation",
  "Output Tokens",
  "费用",
];

/** 明细 → CSV 文本（含 UTF-8 BOM，Excel 打开中文不乱码）。 */
export function buildUsageCsv(
  records: TokenRecord[],
  options: UsageCsvOptions = {}
): string {
  const makeFormatter = (tz: string) =>
    new Intl.DateTimeFormat("zh-CN", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = makeFormatter(options.timeZone ?? "UTC");
  } catch {
    fmt = makeFormatter("UTC");
  }
  const rows = records.map((r) => {
    const [date, time] = formatDateTimeParts(tsOf(r), fmt);
    const served =
      r.billing_provider || r.provider || "";
    return [
      csvCell(date),
      csvCell(time),
      csvCell(r.agentId ?? ""),
      csvCell(r.model ?? ""),
      csvCell(served),
      csvCell(finiteOrZero(r.input_tokens)),
      csvCell(finiteOrZero(r.cache_read_input_tokens)),
      csvCell(finiteOrZero(r.cache_creation_input_tokens)),
      csvCell(finiteOrZero(r.output_tokens)),
      csvCell(finiteOrZero(r.cost)),
    ].join(",");
  });

  return "\uFEFF" + [HEADERS.join(","), ...rows].join("\n") + "\n";
}
