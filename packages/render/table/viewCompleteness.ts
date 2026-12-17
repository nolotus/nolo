import type { TableDataCompleteness } from "./types";

export type ViewCoverage = Omit<ViewCompletenessInput, "sampledRowCount">;

export interface ViewCompletenessInput {
  sampledRowCount: number;
  totalRowCount?: number | null;
  queryLimit?: number | null;
  truncated?: boolean;
  hasMore?: boolean;
  nextCursor?: string | null;
  /** Explicit server flag indicating the full dataset was returned. */
  complete?: boolean;
}

/**
 * Compute explicit data completeness metadata so partial paginated rows
 * are NEVER misrepresented as full-table totals.
 */
export function computeViewCompleteness(
  input: ViewCompletenessInput,
): TableDataCompleteness {
  const sampledRowCount =
    typeof input.sampledRowCount === "number" && Number.isFinite(input.sampledRowCount)
      ? Math.max(0, Math.floor(input.sampledRowCount))
      : 0;
  const totalRowCount =
    typeof input.totalRowCount === "number" && Number.isFinite(input.totalRowCount)
      ? Math.max(0, Math.floor(input.totalRowCount))
      : null;
  const queryLimit =
    typeof input.queryLimit === "number" && Number.isFinite(input.queryLimit)
      ? Math.max(1, Math.floor(input.queryLimit))
      : null;

  const isPartialByFlag =
    input.truncated === true ||
    input.hasMore === true ||
    (typeof input.nextCursor === "string" && input.nextCursor.length > 0) ||
    input.complete === false;

  const isPartialByTotal =
    totalRowCount !== null && totalRowCount > sampledRowCount;

  const isComplete = input.complete === true && !(isPartialByFlag || isPartialByTotal);

  let truncationWarning: string | null = null;
  if (!isComplete) {
    if (totalRowCount !== null && totalRowCount > sampledRowCount) {
      truncationWarning = `当前视图仅基于已加载的 ${sampledRowCount} / ${totalRowCount} 行（数据未全量加载），汇总值不代表全表总计。`;
    } else if (queryLimit !== null && sampledRowCount >= queryLimit) {
      truncationWarning = `当前视图结果达到查询上限（limit=${queryLimit}，已采样 ${sampledRowCount} 行），可能存在未加载数据，不代表全表总计。`;
    } else {
      truncationWarning = `当前视图仅基于已加载的 ${sampledRowCount} 行（部分数据或完整性未确认），不代表全表总计。`;
    }
  }

  return {
    isComplete,
    sampledRowCount,
    totalRowCount,
    queryLimit,
    truncationWarning,
  };
}
