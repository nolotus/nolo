import { describeAutomationTrigger } from "ai-web/agent/agentDisplayUtils";

export const AUTOMATION_FILTER_TABS = [
  "all",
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

export function isAutomationScheduled(item: GlobalAutomationItem): boolean {
  return item.trigger?.type === "cron" || item.trigger?.type === "once";
}

export function isAutomationEmail(item: GlobalAutomationItem): boolean {
  return item.trigger?.type === "email";
}

export function isAutomationPaused(item: GlobalAutomationItem): boolean {
  return item.status === "paused";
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

export function countAutomationsByFilter(
  items: readonly GlobalAutomationItem[],
): Record<AutomationFilterTab, number> {
  const counts: Record<AutomationFilterTab, number> = {
    all: items.length,
    scheduled: 0,
    email: 0,
    paused: 0,
    failed: 0,
  };
  for (const item of items) {
    if (isAutomationScheduled(item)) counts.scheduled += 1;
    if (isAutomationEmail(item)) counts.email += 1;
    if (isAutomationPaused(item)) counts.paused += 1;
    if (isAutomationFailed(item)) counts.failed += 1;
  }
  return counts;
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

export function describeGlobalAutomationTrigger(
  trigger?: AutomationTriggerSummary,
): string {
  return describeAutomationTrigger(trigger);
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

export function resolveAppRelativePath(
  urlOrPath: string | undefined | null,
  fallbackPath?: string,
): string | undefined {
  if (urlOrPath && urlOrPath.trim()) {
    const trimmed = urlOrPath.trim();
    if (trimmed.startsWith("/")) return trimmed;
    try {
      const parsed = new URL(trimmed);
      return `${parsed.pathname}${parsed.search}${parsed.hash}` || "/";
    } catch {
      // fall through to fallback
    }
  }
  return fallbackPath;
}
