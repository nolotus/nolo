import type { AgentAutomationMisfirePolicy, AgentAutomationTrigger } from "app/types";
import { computeNextScheduledAt } from "chat/dialog/schedule";

export type LocalScheduleAdvance = { nextStatus: "active" | "completed"; nextWakeAt: number | null };

export function advanceLocalAutomationSchedule(
  trigger: AgentAutomationTrigger,
  nowMs: number,
  finishedAt: number,
): LocalScheduleAdvance {
  if (!Number.isFinite(nowMs) || !Number.isFinite(finishedAt)) {
    return { nextStatus: "completed", nextWakeAt: null };
  }
  const nextWakeAt = trigger.type === "cron"
    ? computeNextScheduledAt(trigger.expression, Math.max(nowMs, finishedAt))
    : null;
  return { nextStatus: nextWakeAt === null ? "completed" : "active", nextWakeAt };
}

export function evaluateDueLocalAutomation({ record, nowMs, misfireGraceMs = 5 * 60_000 }: {
  record: { trigger: AgentAutomationTrigger; misfirePolicy?: AgentAutomationMisfirePolicy };
  nowMs: number;
  misfireGraceMs?: number;
}): { action: "wait" } | { action: "run" } | ({ action: "skip"; reason: "misfire_skipped" } & LocalScheduleAdvance) {
  const { trigger } = record;
  const wakeAt = trigger.type === "once" ? trigger.runAt : trigger.nextWakeAt;
  if (!Number.isFinite(nowMs) || !Number.isFinite(wakeAt) || wakeAt > nowMs) return { action: "wait" };
  const graceMs = Number.isFinite(misfireGraceMs) ? Math.max(0, misfireGraceMs) : 5 * 60_000;
  if (record.misfirePolicy === "skip" && nowMs - wakeAt > graceMs) {
    return { action: "skip", ...advanceLocalAutomationSchedule(trigger, nowMs, nowMs), reason: "misfire_skipped" };
  }
  return { action: "run" };
}
