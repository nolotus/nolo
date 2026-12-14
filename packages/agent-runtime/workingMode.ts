/**
 * Proactive Working Modes — runtime types, skill-slug resolution, and
 * Goal charter budget guardrails (pure logic, zero I/O).
 */
import { GOAL_BUDGET_REACHED_NOTICE_PREFIX } from "../ai/agent/dispatchIntent";

export { GOAL_BUDGET_REACHED_NOTICE_PREFIX };

export type WorkingModeId = "direct" | "grill-me" | "plan" | "boost" | "goal";

export type ActiveWorkingMode = {
  mode: WorkingModeId;
  auto: boolean;
  round?: number;
  maxRounds?: number;
  startedAtMs?: number;
};

export type GoalCharterGrant = {
  goal: string;
  acceptanceCriteria: string;
  maxRounds: number;
  maxPlatformCredits?: number;
  maxWallClockMs?: number;
  approvedAtMs: number;
  paused?: boolean;
};

export const ASK_USER_QUOTA_HINT =
  "[访谈配额已达上限 2/2] 请基于现有回答与推荐默认项直接收敛方案或执行，勿继续追问。";

const WORKING_MODE_SKILL_SLUG_SET = new Set<Exclude<WorkingModeId, "direct">>([
  "grill-me",
  "plan",
  "boost",
  "goal",
]);

/**
 * Resolve a working mode id from a `loadSkill` slug or builtin skill id.
 * Returns `null` for non-mode skills or unknown values.
 */
export function resolveWorkingModeFromSkillSlug(slug: string): WorkingModeId | null {
  if (typeof slug !== "string") return null;
  let normalized = slug.trim().toLowerCase();
  if (!normalized) return null;
  // Support builtin skill IDs like `builtin-grill-me-skill-v1` as well as bare slugs.
  if (normalized.startsWith("builtin-") && normalized.endsWith("-skill-v1")) {
    normalized = normalized.slice("builtin-".length, -"-skill-v1".length);
  }
  if (WORKING_MODE_SKILL_SLUG_SET.has(normalized as Exclude<WorkingModeId, "direct">)) {
    return normalized as Exclude<WorkingModeId, "direct">;
  }
  return null;
}

export type GoalCharterBudgetUsage = {
  rounds: number;
  platformCredits?: number;
  elapsedMs?: number;
};

export type GoalCharterBudgetEvaluation = {
  exceeded: boolean;
  reason?: "rounds" | "credits" | "wallClock";
  notice?: string;
};

/**
 * Evaluate whether an active Goal charter has reached any configured budget ceiling
 * (rounds, platform credits, or wall-clock time).
 *
 * When exceeded, returns a deterministic notice prefixed with
 * `GOAL_BUDGET_REACHED_NOTICE_PREFIX` so `localLoop` can append it once as an
 * `internalNotice` without polluting intent classification or breaking prefix cache.
 */
export function evaluateGoalCharterBudget(
  grant: GoalCharterGrant,
  usage: GoalCharterBudgetUsage,
): GoalCharterBudgetEvaluation {
  if (grant.paused) {
    return { exceeded: false };
  }

  if (
    Number.isFinite(grant.maxRounds) &&
    grant.maxRounds > 0 &&
    Number.isFinite(usage.rounds) &&
    usage.rounds >= grant.maxRounds
  ) {
    return {
      exceeded: true,
      reason: "rounds",
      notice:
        `${GOAL_BUDGET_REACHED_NOTICE_PREFIX} 已达到本轮目标章程的最大轮次上限（${usage.rounds}/${grant.maxRounds} 轮）。` +
        "请立即暂停继续推进，向用户汇报已完成进展、验收结果与剩余工作，并询问是否追加预算或调整目标。",
    };
  }

  if (
    grant.maxPlatformCredits !== undefined &&
    Number.isFinite(grant.maxPlatformCredits) &&
    grant.maxPlatformCredits > 0 &&
    usage.platformCredits !== undefined &&
    Number.isFinite(usage.platformCredits) &&
    usage.platformCredits >= grant.maxPlatformCredits
  ) {
    return {
      exceeded: true,
      reason: "credits",
      notice:
        `${GOAL_BUDGET_REACHED_NOTICE_PREFIX} 已达到本轮目标章程的平台积分上限（${usage.platformCredits}/${grant.maxPlatformCredits}）。` +
        "请立即暂停继续推进，向用户汇报已完成进展、验收结果与剩余工作，并询问是否追加预算或调整目标。",
    };
  }

  if (
    grant.maxWallClockMs !== undefined &&
    Number.isFinite(grant.maxWallClockMs) &&
    grant.maxWallClockMs > 0 &&
    usage.elapsedMs !== undefined &&
    Number.isFinite(usage.elapsedMs) &&
    usage.elapsedMs >= grant.maxWallClockMs
  ) {
    const elapsedSec = Math.round(usage.elapsedMs / 1000);
    const maxSec = Math.round(grant.maxWallClockMs / 1000);
    return {
      exceeded: true,
      reason: "wallClock",
      notice:
        `${GOAL_BUDGET_REACHED_NOTICE_PREFIX} 已达到本轮目标章程的时间上限（${elapsedSec}s/${maxSec}s）。` +
        "请立即暂停继续推进，向用户汇报已完成进展、验收结果与剩余工作，并询问是否追加预算或调整目标。",
    };
  }

  return { exceeded: false };
}
