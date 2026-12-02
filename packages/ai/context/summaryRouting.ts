import { isTruncatedCompletion } from "./summaryContract";
import { PLATFORM_HOSTED_DEEPSEEK_FLASH_MODEL } from "../llm/platformHostedRoutingTable";

/** Surface adapters supply authenticated account truth, never token-derived balance. */
export function selectSummaryRoute(input: {
  userId?: string | null;
  authenticated: boolean;
  platformAvailable: boolean;
  credits?: unknown;
}): { kind: "platform"; model: typeof PLATFORM_HOSTED_DEEPSEEK_FLASH_MODEL } | { kind: "current" } {
  return input.authenticated && input.platformAvailable && !!input.userId
    && input.userId !== "local" && input.userId !== "guest"
    && typeof input.credits === "number" && Number.isFinite(input.credits) && input.credits > 0
    ? { kind: "platform", model: PLATFORM_HOSTED_DEEPSEEK_FLASH_MODEL }
    : { kind: "current" };
}
export {
  createSummaryBudget, classifySummaryError, SUMMARY_TOTAL_BUDGET_MS,
} from "./summaryContract";
export type {
  SummaryMode, SummaryClock, SummaryBudget, SummaryAttemptContext,
  SummaryFailure, SummaryErrorCategory, SummaryAttemptMetadata, SummaryCompletion,
  SummaryAttempt, SummaryAttemptRoute, SummaryAttemptReport, SummaryResult,
} from "./summaryContract";

import { classifySummaryError } from "./summaryContract";
import type {
  SummaryBudget, SummaryAttempt, SummaryAttemptRoute, SummaryAttemptReport, SummaryResult,
} from "./summaryContract";

/**
 * Strict opt-in contract. Create budget BEFORE eligibility lookup and share it throughout.
 * No retries; reserve time for one current attempt after any non-cancelled platform failure.
 * The owner must dispose the budget in finally, after all preparation and attempts.
 */
export async function runSummaryWithContract(args: {
  eligibility: Parameters<typeof selectSummaryRoute>[0];
  budget: SummaryBudget;
  platform: SummaryAttempt;
  current: SummaryAttempt;
}): Promise<SummaryResult> {
  const attempts: SummaryAttemptReport[] = [];
  const execute = async (route: SummaryAttemptRoute, budget = args.budget): Promise<SummaryResult> => {
    const attempt = args[route];
    try {
      const completion = await budget.run((context) => attempt.run(context));
      if (typeof completion?.text !== "string") {
        throw { code: "INVALID_SUMMARY_COMPLETION", stage: "decode" };
      }
      const text = completion.text.trim();
      const kind = isTruncatedCompletion(completion)
        ? "truncated" : text ? "success" : "empty";
      attempts.push({ route, outcome: kind });
      if (kind === "empty") return { kind, route, attempts, completion };
      return { kind, text, route, attempts, completion };
    } catch (cause) {
      // Shared cancellation/deadline wins over a late provider rejection.
      const error = classifySummaryError(args.budget.signal.aborted ? args.budget.signal.reason : cause, attempt);
      const kind = error.category === "cancelled" ? "cancelled" : "error";
      attempts.push({ route, outcome: kind, error });
      return { kind, error, route, attempts };
    }
  };
  if (selectSummaryRoute(args.eligibility).kind === "platform") {
    const primary = args.budget.child(Math.min(25_000, Math.floor(args.budget.remainingMs() / 2)));
    try {
      const result = await execute("platform", primary);
      if (result.kind === "success" || result.kind === "cancelled" || args.budget.signal.aborted) return result;
    } finally { primary.dispose(); }
  }
  return execute("current");
}
