/**
 * Per-turn objective resource meter footer for `localLoop`.
 *
 * Appends a single factual line to the last tool message of the provider-facing
 * `working` transcript after each completed tool round:
 *   [meter] round=2 | ctx=14.2k/128k (11%) | total_in=26.5k (cached=12.1k) out=890 | elapsed=4.8s
 *
 * Design invariants:
 * - Purely factual: never prescribes strategy, compaction, or stopping rules.
 * - Strictly append-only on the current round's final tool message before it is
 *   sent to the provider, preserving KV prefix cache across subsequent rounds.
 * - Never enters `executedToolResults` (progressGuard stays untouched) and never
 *   mutates persisted `raw` transcript history.
 */
import { readCacheReadInputTokens } from "../ai/token/cacheTokenFields";

export const TURN_METER_PREFIX = "[meter]";
export const DEFAULT_SOFT_WATERMARK_RATIO = 0.65;

export type TurnMeterInput = {
  /** 1-based completed tool round number. */
  round: number;
  /** Last provider call's raw usage (current context occupancy). */
  contextUsage?: Record<string, unknown>;
  /** Cumulative turn usage (total input / cached / output tokens). */
  accountingUsage?: Record<string, unknown>;
  /** Resolved model context window in tokens, if known. */
  contextWindow?: number;
  /** Elapsed wall-clock time since turn start in milliseconds. */
  elapsedMs: number;
  /** When true and occupancy >= softWatermarkRatio, appends a one-time watermark marker. */
  emitSoftWatermark?: boolean;
  /** Context ratio threshold for soft watermark (defaults to 0.65). */
  softWatermarkRatio?: number;
};

function readPositiveNumber(
  usage: Record<string, unknown> | undefined,
  ...keys: string[]
): number {
  if (!usage) return 0;
  for (const key of keys) {
    const raw = usage[key];
    if (typeof raw !== "number" && (typeof raw !== "string" || raw.trim() === "")) {
      continue;
    }
    const value = Number(raw);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return 0;
}

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 999_500) {
    const m = tokens / 1_000_000;
    return `${m >= 10 ? Math.round(m) : m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(Math.round(tokens));
}

export function formatElapsedDuration(elapsedMs: number): string {
  const safeMs = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  const roundedTenths = Math.round(safeMs / 100) / 10;
  if (roundedTenths < 60) {
    return `${roundedTenths.toFixed(1)}s`;
  }
  const wholeSec = Math.round(safeMs / 1000);
  const hours = Math.floor(wholeSec / 3600);
  const minutes = Math.floor((wholeSec % 3600) / 60);
  const seconds = wholeSec % 60;
  if (hours > 0) return `${hours}h${minutes}m${seconds}s`;
  return `${minutes}m${seconds}s`;
}

/**
 * Formats a single-line objective meter footer.
 * Returns `undefined` when provider usage telemetry is absent (e.g., mock
 * providers or gateways that do not report token counts), keeping tool output
 * unchanged when no factual context metric exists.
 */
export function isAtOrAboveSoftWatermark(args: {
  contextUsage?: Record<string, unknown>;
  contextWindow?: number;
  thresholdRatio?: number;
}): boolean {
  const ctxTokens = readPositiveNumber(args.contextUsage, "input_tokens", "prompt_tokens");
  if (
    ctxTokens <= 0 ||
    typeof args.contextWindow !== "number" ||
    !Number.isFinite(args.contextWindow) ||
    args.contextWindow <= 0
  ) {
    return false;
  }
  const threshold =
    typeof args.thresholdRatio === "number" &&
    Number.isFinite(args.thresholdRatio) &&
    args.thresholdRatio > 0 &&
    args.thresholdRatio <= 1
      ? args.thresholdRatio
      : DEFAULT_SOFT_WATERMARK_RATIO;
  return ctxTokens / args.contextWindow >= threshold;
}

export function formatTurnMeterFooter(input: TurnMeterInput): string | undefined {
  const ctxTokens = readPositiveNumber(
    input.contextUsage,
    "input_tokens",
    "prompt_tokens",
  );
  if (ctxTokens <= 0) return undefined;

  const round = Number.isFinite(input.round) ? Math.max(1, Math.floor(input.round)) : 1;
  const ctxWindow =
    typeof input.contextWindow === "number" &&
    Number.isFinite(input.contextWindow) &&
    input.contextWindow > 0
      ? input.contextWindow
      : undefined;

  const ctxPart = ctxWindow
    ? `ctx=${formatCompactTokens(ctxTokens)}/${formatCompactTokens(ctxWindow)} (${Math.round((ctxTokens / ctxWindow) * 100)}%)`
    : `ctx=${formatCompactTokens(ctxTokens)}`;

  const totalIn = readPositiveNumber(
    input.accountingUsage,
    "input_tokens",
    "prompt_tokens",
  ) || ctxTokens;
  const cachedIn = readCacheReadInputTokens(input.accountingUsage ?? input.contextUsage);
  const totalOut = readPositiveNumber(
    input.accountingUsage ?? input.contextUsage,
    "output_tokens",
    "completion_tokens",
  );

  const tokensPart = `total_in=${formatCompactTokens(totalIn)} (cached=${formatCompactTokens(cachedIn)}) out=${formatCompactTokens(totalOut)}`;
  const elapsedPart = `elapsed=${formatElapsedDuration(input.elapsedMs)}`;

  const threshold =
    typeof input.softWatermarkRatio === "number" &&
    Number.isFinite(input.softWatermarkRatio) &&
    input.softWatermarkRatio > 0 &&
    input.softWatermarkRatio <= 1
      ? input.softWatermarkRatio
      : DEFAULT_SOFT_WATERMARK_RATIO;
  const watermarkPart =
    input.emitSoftWatermark === true && ctxWindow && ctxTokens / ctxWindow >= threshold
      ? ` | watermark=${Math.round(threshold * 100)}%+`
      : "";

  return `${TURN_METER_PREFIX} round=${round} | ${ctxPart} | ${tokensPart} | ${elapsedPart}${watermarkPart}`;
}
