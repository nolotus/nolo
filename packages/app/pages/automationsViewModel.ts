import { describeAutomationTrigger } from "ai-web/agent/agentDisplayUtils";

export const AUTOMATION_FILTER_TABS = [
  "all",
  "active",
  "scheduled",
  "email",
  "paused",
  "failed",
] as const;

export type AutomationFilterTab = (typeof AUTOMATION_FILTER_TABS)[number];

export type AutomationTriggerSummary =
  | {
      type: "cron";
      expression: string;
      timezone?: string;
      nextWakeAt?: number;
    }
  | {
      type: "once";
      runAt: number | string;
      timezone?: string;
    }
  | {
      type: "email";
      acceptAll?: boolean;
      fromContains?: string;
      subjectContains?: string;
      fromContainsAny?: string[];
      subjectContainsAny?: string[];
    };

export type AutomationExecutionTargetSummary =
  | { kind: "server" }
  | { kind: "machine"; machineId: string }
  | { kind: "local" };

export interface AutomationRunErrorSummary {
  code?: string;
  message?: string;
}

export interface GlobalAutomationItem {
  automationId: string;
  name?: string;
  agentKey?: string;
  executorMode?: "specified_agent" | "default_nolo" | string;
  fallbackToDefault?: boolean;
  instruction?: string;
  requiredToolNames?: string[];
  trigger?: AutomationTriggerSummary;
  timezone?: string;
  executionTarget?: AutomationExecutionTargetSummary;
  enabled?: boolean;
  status?: "active" | "paused" | "cancelled" | "completed" | string;
  createdAt?: number | string;
  updatedAt?: number | string;
  revision?: string;
  runStatus?: "idle" | "running" | "done" | "failed" | string;
  runCount?: number;
  lastRunDialogKey?: string;
  lastRunAt?: number | string;
  lastRunError?: AutomationRunErrorSummary | string;
  lastRunThreadId?: string;
  nextRunAt?: number | string;
  sessionMode?: "reuse_thread" | "headless" | "per_run_dialog";
  boundDialogKey?: string;
  boundDialogUrl?: string;
  lastRunSummary?: string;
  lastRunOutputAt?: number;
  agentUrl?: string;
  lastRunDialogUrl?: string;
}

export interface GlobalAutomationRunItem {
  dialogId: string;
  runId?: string;
  status?: string;
  createdAt?: number | string;
  updatedAt?: number | string;
  startedAt?: number | string;
  finishedAt?: number | string;
  executorAgentKey?: string;
  usedDefaultNolo?: boolean;
  error?: AutomationRunErrorSummary | string;
  dialogPageUrl?: string;
}

export function toEpochMs(value: number | string | undefined | null): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber) && asNumber > 0) return asNumber;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

export function extractAutomationErrorText(
  error: AutomationRunErrorSummary | string | undefined | null,
): string | undefined {
  if (typeof error === "string") {
    const trimmed = error.trim();
    return trimmed || undefined;
  }
  if (error && typeof error === "object" && typeof error.message === "string") {
    const trimmed = error.message.trim();
    return trimmed || undefined;
  }
  return undefined;
}

export function isAutomationFailed(item: GlobalAutomationItem): boolean {
  return item.runStatus === "failed" || Boolean(extractAutomationErrorText(item.lastRunError));
}

export function isAutomationActive(item: GlobalAutomationItem): boolean {
  return item.status === "active";
}

export function isAutomationScheduled(item: GlobalAutomationItem): boolean {
  return item.trigger?.type === "cron" || item.trigger?.type === "once";
}

export function isAutomationEmail(item: GlobalAutomationItem): boolean {
  return item.trigger?.type === "email";
}

export function isAutomationPaused(item: GlobalAutomationItem): boolean {
  return item.status === "paused";
}

export function isAutomationInactiveHistory(item: GlobalAutomationItem): boolean {
  return (
    !isAutomationFailed(item) &&
    (item.status === "paused" || item.status === "completed" || item.status === "cancelled")
  );
}

export function resolveNextWakeAt(item: GlobalAutomationItem): number | undefined {
  const explicit = toEpochMs(item.nextRunAt);
  if (explicit !== undefined) return explicit;
  if (item.status && item.status !== "active") return undefined;
  if (item.trigger?.type === "cron") {
    return toEpochMs(item.trigger.nextWakeAt);
  }
  if (item.trigger?.type === "once") {
    return toEpochMs(item.trigger.runAt);
  }
  return undefined;
}

export function resolveAutomationFilter(search: string | undefined | null): AutomationFilterTab {
  if (!search) return "all";
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const raw = params.get("filter");
  if (raw && (AUTOMATION_FILTER_TABS as readonly string[]).includes(raw)) {
    return raw as AutomationFilterTab;
  }
  return "all";
}

export function automationFilterPath(filter: AutomationFilterTab): string {
  return filter === "all" ? "/automations" : `/automations?filter=${filter}`;
}

export function matchesAutomationFilter(
  item: GlobalAutomationItem,
  filter: AutomationFilterTab,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "active":
      return isAutomationActive(item);
    case "scheduled":
      return isAutomationScheduled(item);
    case "email":
      return isAutomationEmail(item);
    case "paused":
      return isAutomationPaused(item);
    case "failed":
      return isAutomationFailed(item);
  }
}

export function matchesAutomationSearch(
  item: GlobalAutomationItem,
  query: string,
  agentLabel?: string,
): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  const haystacks = [item.name, item.instruction, agentLabel, item.agentKey];
  return haystacks.some(
    (value) => typeof value === "string" && value.toLowerCase().includes(normalized),
  );
}

export function countAutomationsByFilter(
  items: readonly GlobalAutomationItem[],
): Record<AutomationFilterTab, number> {
  const counts: Record<AutomationFilterTab, number> = {
    all: items.length,
    active: 0,
    scheduled: 0,
    email: 0,
    paused: 0,
    failed: 0,
  };
  for (const item of items) {
    if (isAutomationActive(item)) counts.active += 1;
    if (isAutomationScheduled(item)) counts.scheduled += 1;
    if (isAutomationEmail(item)) counts.email += 1;
    if (isAutomationPaused(item)) counts.paused += 1;
    if (isAutomationFailed(item)) counts.failed += 1;
  }
  return counts;
}

/**
 * Partition sorted automations for the default "all" overview into three clear
 * user-facing tiers:
 * - attention: failed automations that need user action
 * - running: active healthy automations currently working for the user
 * - inactive: paused/completed/cancelled history collapsed out of the way
 */
export function partitionAutomationsForOverview(items: readonly GlobalAutomationItem[]): {
  attention: GlobalAutomationItem[];
  running: GlobalAutomationItem[];
  inactive: GlobalAutomationItem[];
} {
  const attention: GlobalAutomationItem[] = [];
  const running: GlobalAutomationItem[] = [];
  const inactive: GlobalAutomationItem[] = [];
  for (const item of items) {
    if (isAutomationFailed(item)) {
      attention.push(item);
    } else if (isAutomationInactiveHistory(item)) {
      inactive.push(item);
    } else {
      running.push(item);
    }
  }
  return { attention, running, inactive };
}

/**
 * Sort automations for the global Automations view:
 * 1. Failed automations pinned to the top.
 * 2. Upcoming nextWakeAt ascending (scheduled active items with wake times first).
 * 3. Fallback to updatedAt / createdAt descending.
 * 4. Deterministic automationId tie-breaker.
 */
export function sortAutomations(
  items: readonly GlobalAutomationItem[],
): GlobalAutomationItem[] {
  return [...items].sort((a, b) => {
    const aFailed = isAutomationFailed(a) ? 0 : 1;
    const bFailed = isAutomationFailed(b) ? 0 : 1;
    if (aFailed !== bFailed) return aFailed - bFailed;

    const aNext = resolveNextWakeAt(a);
    const bNext = resolveNextWakeAt(b);
    if (aNext !== undefined && bNext !== undefined && aNext !== bNext) {
      return aNext - bNext;
    }
    if (aNext !== undefined && bNext === undefined) return -1;
    if (aNext === undefined && bNext !== undefined) return 1;

    const aUpdated = toEpochMs(a.updatedAt) ?? toEpochMs(a.createdAt) ?? 0;
    const bUpdated = toEpochMs(b.updatedAt) ?? toEpochMs(b.createdAt) ?? 0;
    if (aUpdated !== bUpdated) return bUpdated - aUpdated;

    return a.automationId.localeCompare(b.automationId);
  });
}

export function formatExecutionTarget(
  target?: AutomationExecutionTargetSummary,
): { kind: "server" | "machine" | "local"; label: string } {
  if (target?.kind === "machine" && target.machineId?.trim()) {
    return { kind: "machine", label: `machine:${target.machineId.trim()}` };
  }
  if (target?.kind === "local") {
    return { kind: "local", label: "local" };
  }
  return { kind: "server", label: "server" };
}

export function formatTriggerKind(
  trigger?: AutomationTriggerSummary,
): "cron" | "once" | "email" | "unknown" {
  if (trigger?.type === "cron" || trigger?.type === "once" || trigger?.type === "email") {
    return trigger.type;
  }
  return "unknown";
}

const WEEKDAY_LABELS: Record<number, string> = {
  0: "日",
  1: "一",
  2: "二",
  3: "三",
  4: "四",
  5: "五",
  6: "六",
  7: "日",
};

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function parseIntInRange(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function parseClockTimes(minuteField: string, hourField: string): string | null {
  const minute = parseIntInRange(minuteField, 0, 59);
  if (minute === null) return null;
  const hourParts = hourField.split(",");
  const hours: number[] = [];
  for (const part of hourParts) {
    const h = parseIntInRange(part.trim(), 0, 23);
    if (h === null) return null;
    hours.push(h);
  }
  if (hours.length === 0) return null;
  return hours.map((h) => `${pad2(h)}:${pad2(minute)}`).join("、");
}

/**
 * Format common 5-field cron expressions into concise Chinese natural language,
 * falling back to `定时 <expression>` for uncommon schedules.
 */
export function formatHumanCron(expression: string): string {
  const trimmed = expression.trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) return `定时 ${trimmed}`;
  const [minF, hourF, domF, monF, dowF] = fields;

  if (monF === "*") {
    // */N * * * * -> 每 N 分钟
    if (domF === "*" && dowF === "*" && hourF === "*" && minF.startsWith("*/")) {
      const step = parseIntInRange(minF.slice(2), 1, 59);
      if (step !== null) return step === 1 ? "每分钟" : `每 ${step} 分钟`;
    }
    // 0 */N * * * -> 每 N 小时
    if (domF === "*" && dowF === "*" && minF === "0" && hourF.startsWith("*/")) {
      const step = parseIntInRange(hourF.slice(2), 1, 23);
      if (step !== null) return step === 1 ? "每小时" : `每 ${step} 小时`;
    }
    const clockTimes = parseClockTimes(minF, hourF);
    if (clockTimes) {
      // M H * * * -> 每天 HH:MM
      if (domF === "*" && dowF === "*") {
        return `每天 ${clockTimes}`;
      }
      // M H * * 1-5 -> 工作日 HH:MM
      if (domF === "*" && dowF === "1-5") {
        return `工作日 ${clockTimes}`;
      }
      // M H * * 1,3,5 -> 每周一、三、五 HH:MM
      if (domF === "*" && dowF !== "*") {
        const dowParts = dowF.split(",");
        const labels: string[] = [];
        let ok = true;
        for (const p of dowParts) {
          const d = parseIntInRange(p.trim(), 0, 7);
          if (d === null || !WEEKDAY_LABELS[d]) {
            ok = false;
            break;
          }
          const lbl = WEEKDAY_LABELS[d];
          if (!labels.includes(lbl)) labels.push(lbl);
        }
        if (ok && labels.length > 0) {
          return `每周${labels.join("、")} ${clockTimes}`;
        }
      }
      // M H D * * -> 每月 D 日 HH:MM
      if (dowF === "*" && domF !== "*") {
        const day = parseIntInRange(domF, 1, 31);
        if (day !== null) {
          return `每月 ${day} 日 ${clockTimes}`;
        }
      }
    }
  }
  return `定时 ${trimmed}`;
}

export function describeGlobalAutomationTrigger(
  trigger?: AutomationTriggerSummary,
): string {
  if (trigger?.type === "cron" && typeof trigger.expression === "string" && trigger.expression.trim()) {
    return formatHumanCron(trigger.expression);
  }
  return describeAutomationTrigger(trigger);
}

export function formatTriggerTechnicalTitle(
  trigger?: AutomationTriggerSummary,
): string | undefined {
  if (trigger?.type === "cron" && typeof trigger.expression === "string" && trigger.expression.trim()) {
    const tz = typeof trigger.timezone === "string" && trigger.timezone.trim()
      ? ` (${trigger.timezone.trim()})`
      : "";
    return `cron ${trigger.expression.trim()}${tz}`;
  }
  return undefined;
}

export function buildAutomationAdjustChatPath(
  item: Pick<GlobalAutomationItem, "name" | "trigger">,
  agentLabel: string,
): string {
  const name = item.name?.trim() || "未命名自动化";
  const triggerText = describeGlobalAutomationTrigger(item.trigger);
  const prompt = `请帮我调整自动化「${name}」（当前执行者：${agentLabel}，触发：${triggerText}）：`;
  return `/chat?prompt=${encodeURIComponent(prompt)}`;
}

export function canToggleAutomationStatus(item: GlobalAutomationItem): boolean {
  return item.status === "active" || item.status === "paused";
}

export function canRunAutomationNow(item: GlobalAutomationItem): boolean {
  return (
    item.runStatus !== "running" &&
    item.status !== "cancelled" &&
    item.status !== "completed"
  );
}

function isSafeRelativeAppPath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\");
}

export function resolveAppRelativePath(
  urlOrPath: string | undefined | null,
  fallbackPath?: string,
): string | undefined {
  if (urlOrPath && urlOrPath.trim()) {
    const trimmed = urlOrPath.trim();
    if (isSafeRelativeAppPath(trimmed)) return trimmed;
    if (!trimmed.startsWith("/")) {
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          const relative = `${parsed.pathname}${parsed.search}${parsed.hash}` || "/";
          if (isSafeRelativeAppPath(relative)) return relative;
        }
      } catch {
        // fall through to fallback
      }
    }
  }
  return fallbackPath;
}
