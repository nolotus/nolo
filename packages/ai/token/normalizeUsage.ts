// 文件路径: ai/token/normalizeUsage.ts

import { asOptionalFiniteNumber } from "core/optionalNumber";
import { asOptionalTrimmedString } from "core/optionalString";
import { asTrimmedNonEmptyStringArray } from "core/stringArray";

import {
  readCacheCreationInputTokens,
  readCacheReadInputTokens,
} from "./cacheTokenFields";
// Observed timing（firstOutputMs / callDurationMs）统一走共享归一化：
// 有限、非负、取整毫秒；无效值丢弃。见 providerCallTiming.normalizeTimingMs。
import { normalizeTimingMs } from "./providerCallTiming";
import { RawUsage, NormalizedUsage } from "./types";

const normalizeStringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const normalized = [...new Set(asTrimmedNonEmptyStringArray(value))];
  return normalized.length > 0 ? normalized : undefined;
};

const finiteTokenCount = (value: unknown): number | undefined => {
  const finite = asOptionalFiniteNumber(value);
  if (finite === undefined) return undefined;
  return Math.max(0, Math.floor(finite));
};

const readFiniteNumberField = (
  usage: unknown,
  field: string
): number | undefined => {
  if (!usage || typeof usage !== "object") return undefined;
  if (!(field in usage)) return undefined;
  const candidate = (usage as Record<string, unknown>)[field];
  return asOptionalFiniteNumber(candidate);
};

/** Observed output evidence without normalizeUsage's billing default of zero.
 * Nullish primary fields allow the completion alias; invalid non-nullish
 * primary fields remain unknown rather than trusting a conflicting alias.
 */
export const readOptionalOutputTokens = (usage: unknown): number | undefined => {
  if (!usage || typeof usage !== "object") return undefined;
  const field = "output_tokens" in usage && usage.output_tokens != null
    ? "output_tokens"
    : "completion_tokens";
  return readFiniteNumberField(usage, field);
};

const readCostInUsdTicks = (usage: unknown): number | undefined =>
  readFiniteNumberField(usage, "cost_in_usd_ticks");

// Observed timing 字段（firstOutputMs / callDurationMs）统一走共享归一化：
// 有限、非负、取整毫秒；无效值丢弃。见 ai/token/providerCallTiming。

export const normalizeUsage = (usage: RawUsage | null | undefined): NormalizedUsage => {
  if (!usage || typeof usage !== "object") {
    return {
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      cost: 0,
    };
  }

  // 与 readOptionalOutputTokens 保持同一口径：主字段为 null/undefined 时允许
  // 回退到 Chat Completions 别名，避免混合 schema 载荷把真实 token 静默归零；
  // 非 nullish 的非法主字段仍保持安全归零，不信任冲突别名。
  const inputTokens =
    finiteTokenCount(
      "input_tokens" in usage && usage.input_tokens != null
        ? usage.input_tokens
        : "prompt_tokens" in usage
          ? usage.prompt_tokens
          : 0
    ) ?? 0;

  const outputTokens =
    finiteTokenCount(
      "output_tokens" in usage && usage.output_tokens != null
        ? usage.output_tokens
        : "completion_tokens" in usage
          ? usage.completion_tokens
          : 0
    ) ?? 0;

  const cacheCreationInputTokens = readCacheCreationInputTokens(usage);

  const cacheReadInputTokens = readCacheReadInputTokens(usage);

  // ✅ 如果 provider 返回 usage.cost，则先原样透传（钳位到 >= 0）；
  // 后续由 calculatePrice 按各 provider 的账单单位再做换算。
  let cost = 0;
  const providedCost = readFiniteNumberField(usage, "cost");
  if (providedCost !== undefined) {
    cost = Math.max(0, providedCost);
  }

  // xAI returns cost_in_usd_ticks (1 tick = 1e-10 USD). It reflects the
  // actual billed amount (includes reasoning tokens and any cache
  // discounts). Only apply it when the caller did not already supply a
  // `cost` value, to avoid silently overwriting a caller-converted value
  // in a different unit (e.g. credits).
  const rawXaiTicks = readCostInUsdTicks(usage);
  const xaiTicks = rawXaiTicks !== undefined ? Math.max(0, rawXaiTicks) : undefined;
  if (xaiTicks !== undefined && providedCost === undefined) {
    cost = xaiTicks / 1e10;
  }

  const billingProvider = asOptionalTrimmedString(usage.billing_provider);
  const billingModel = asOptionalTrimmedString(usage.billing_model);
  const billingServiceTier = asOptionalTrimmedString(usage.billing_service_tier);
  const billingEstimated =
    "billing_estimated" in usage && usage.billing_estimated === true;
  // Chat proxy server-billed truth anchor (server_billed + provider_call_id).
  // Propagate verbatim so prepareTokenUsageData can mark the token record
  // stats-only and so the client echoes provider_call_id back to the server
  // for independent server-side double-charge verification in handleToken.
  const serverBilled =
    "server_billed" in usage && usage.server_billed === true;
  const providerCallId = asOptionalTrimmedString(usage.provider_call_id);
  const imageGenerationCount =
    "image_generation_count" in usage
      ? finiteTokenCount(usage.image_generation_count)
      : undefined;
  const providerResponseIds = normalizeStringArray(
    (usage as any).provider_response_ids
  );
  const providerRequestIds = normalizeStringArray(
    (usage as any).provider_request_ids
  );
  // Alpha/production rows written by Phase 1 before the canonical rename may
  // still arrive at this boundary. Read the legacy aliases only here; all
  // normalized output and new writes remain canonical.
  const firstOutputMs = normalizeTimingMs(
    readFiniteNumberField(usage, "firstOutputMs") ??
      readFiniteNumberField(usage, "firstTokenMs"),
  );
  const callDurationMs = normalizeTimingMs(
    readFiniteNumberField(usage, "callDurationMs") ??
      readFiniteNumberField(usage, "durationMs"),
  );

  const reportedTotalTokens = finiteTokenCount(
    (usage as Record<string, unknown>).total_tokens,
  );
  const summedTokens = inputTokens + outputTokens;
  const totalTokens =
    reportedTotalTokens !== undefined &&
    (reportedTotalTokens > 0 || summedTokens === 0)
      ? reportedTotalTokens
      : summedTokens;

  return {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: totalTokens,
    cache_creation_input_tokens: cacheCreationInputTokens,
    cache_read_input_tokens: cacheReadInputTokens,
    cost,
    ...(typeof imageGenerationCount === "number"
      ? { image_generation_count: imageGenerationCount }
      : {}),
    ...(providerResponseIds
      ? { provider_response_ids: providerResponseIds }
      : {}),
    ...(providerRequestIds ? { provider_request_ids: providerRequestIds } : {}),
    ...(billingProvider ? { billing_provider: billingProvider } : {}),
    ...(billingModel ? { billing_model: billingModel } : {}),
    ...(billingServiceTier
      ? { billing_service_tier: billingServiceTier }
      : {}),
    ...(billingEstimated ? { billing_estimated: true } : {}),
    ...(serverBilled ? { server_billed: true } : {}),
    ...(providerCallId ? { provider_call_id: providerCallId } : {}),
    ...(xaiTicks !== undefined ? { cost_in_usd_ticks: xaiTicks } : {}),
    ...(firstOutputMs !== undefined ? { firstOutputMs } : {}),
    ...(callDurationMs !== undefined ? { callDurationMs } : {}),
  };
};
