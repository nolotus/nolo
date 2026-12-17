// 文件路径: ai/chat/updateTotalUsage.ts

import { CompletionUsage } from "chat/messages/types";
import { asOptionalTrimmedString } from "core/optionalString";

const isValidNonNegativeNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

const TOKEN_FIELDS = [
  "prompt_tokens",
  "completion_tokens",
  "total_tokens",
  "input_tokens",
  "output_tokens",
] as const;

const CACHE_TOKEN_FIELDS = [
  "cache_read_input_tokens",
  "cache_creation_input_tokens",
  "prompt_cache_hit_tokens",
  "prompt_cache_miss_tokens",
] as const;

const DETAILS_FIELDS = [
  "prompt_tokens_details",
  "completion_tokens_details",
  "input_tokens_details",
  "output_tokens_details",
] as const;

const mergeTokenDetails = (
  existing: Record<string, unknown> | undefined,
  incoming: Record<string, unknown> | undefined,
): Record<string, any> | undefined => {
  if (!existing && !incoming) return undefined;
  const merged: Record<string, unknown> = {};
  for (const source of [existing, incoming]) {
    if (!source || typeof source !== "object") continue;
    for (const [key, value] of Object.entries(source)) {
      if (value === undefined) continue;
      if (key.endsWith("_tokens") || typeof merged[key] === "number") {
        if (!isValidNonNegativeNumber(value)) continue;
      } else if (typeof value === "number" && !isValidNonNegativeNumber(value)) {
        continue;
      }
      merged[key] = value;
    }
  }
  return merged;
};

const sanitizeInitialChunk = (
  chunk: Partial<CompletionUsage>,
): Partial<CompletionUsage> => {
  const cleaned: Record<string, unknown> = { ...chunk };
  for (const field of [...TOKEN_FIELDS, ...CACHE_TOKEN_FIELDS, "cost"] as const) {
    if (field in cleaned && !isValidNonNegativeNumber(cleaned[field])) {
      delete cleaned[field];
    }
  }
  for (const field of DETAILS_FIELDS) {
    if (field in cleaned) {
      const value = cleaned[field];
      if (value && typeof value === "object") {
        cleaned[field] = mergeTokenDetails(undefined, value as Record<string, unknown>);
      } else {
        delete cleaned[field];
      }
    }
  }
  return cleaned as Partial<CompletionUsage>;
};

/**
 * ✨ 新增辅助函数 ✨
 * 根据新的数据块更新累积的 token 使用量。
 * @param currentUsage - 当前的累积 usage 对象，可能为 null。
 * @param newUsageChunk - 从流中收到的新 usage 数据块。
 * @returns 更新后的 usage 对象。
 */
export function updateTotalUsage(
  currentUsage: CompletionUsage | null,
  newUsageChunk: Partial<CompletionUsage>
): CompletionUsage | null {
  if (!newUsageChunk) {
    return currentUsage;
  }

  // 如果是第一次接收，先过滤非法 NaN/负数/Infinity 字段再克隆
  if (!currentUsage) {
    const sanitized = sanitizeInitialChunk(newUsageChunk);
    const hasExplicitTokenField = TOKEN_FIELDS.some((field) =>
      isValidNonNegativeNumber((sanitized as Record<string, unknown>)[field]),
    );
    const first: CompletionUsage = {
      // Do not synthesize zero token fields for metadata-only events such as
      // `{provider_call_id}`. Explicit provider zeros remain real reported
      // usage; only pure metadata is eligible for estimated fallback.
      ...(hasExplicitTokenField
        ? { completion_tokens: 0, prompt_tokens: 0, total_tokens: 0 }
        : {}),
      ...sanitized,
    } as CompletionUsage;
    applyResponsesUsageFields(first, sanitized);
    return first;
  }

  // 否则，在现有基础上进行累加或更新
  const updatedUsage: CompletionUsage = { ...currentUsage };

  // 保持原逻辑：覆盖（仅接受有限非负数，避免 NaN/负数/Infinity 污染已有统计）
  if (isValidNonNegativeNumber(newUsageChunk.completion_tokens)) {
    updatedUsage.completion_tokens = newUsageChunk.completion_tokens;
  }
  if (isValidNonNegativeNumber(newUsageChunk.prompt_tokens)) {
    updatedUsage.prompt_tokens = newUsageChunk.prompt_tokens;
  }
  if (isValidNonNegativeNumber(newUsageChunk.total_tokens)) {
    updatedUsage.total_tokens = newUsageChunk.total_tokens;
  }

  // 保留 Anthropic / DeepSeek 顶层 cache token 字段（避免首包为 provider_call_id 时后续流包静默丢失缓存统计）
  const chunkRecord = newUsageChunk as Record<string, unknown>;
  const updatedRecord = updatedUsage as unknown as Record<string, unknown>;
  for (const field of CACHE_TOKEN_FIELDS) {
    const value = chunkRecord[field];
    if (isValidNonNegativeNumber(value)) {
      updatedRecord[field] = value;
    }
  }

  // Responses API（OpenAI / DeepSeek 官方 /v1/responses）使用 input_tokens /
  // output_tokens 命名，归一化到内部 prompt_tokens / completion_tokens，
  // 否则 token 用量会显示为 0/0（消费点的 `??` fallback 不会救 0）。
  applyResponsesUsageFields(updatedUsage, newUsageChunk);

  if (newUsageChunk.prompt_tokens_details) {
    updatedUsage.prompt_tokens_details = mergeTokenDetails(
      updatedUsage.prompt_tokens_details,
      newUsageChunk.prompt_tokens_details,
    );
  }
  if (newUsageChunk.completion_tokens_details) {
    updatedUsage.completion_tokens_details = mergeTokenDetails(
      updatedUsage.completion_tokens_details,
      newUsageChunk.completion_tokens_details,
    );
  }

  if (isValidNonNegativeNumber(newUsageChunk.cost)) {
    updatedUsage.cost = newUsageChunk.cost;
  }

  if (newUsageChunk.cost_details) {
    updatedUsage.cost_details = {
      ...(updatedUsage.cost_details || {}),
      ...newUsageChunk.cost_details,
    };
  }

  const billingProvider = asOptionalTrimmedString(newUsageChunk.billing_provider);
  if (billingProvider) {
    updatedUsage.billing_provider = billingProvider;
  }

  const billingModel = asOptionalTrimmedString(newUsageChunk.billing_model);
  if (billingModel) {
    updatedUsage.billing_model = billingModel;
  }

  const providerCallId = asOptionalTrimmedString(newUsageChunk.provider_call_id);
  if (providerCallId) {
    updatedUsage.provider_call_id = providerCallId;
  }

  return updatedUsage;
}

/**
 * 把 Responses API 的 usage 命名（input_tokens / output_tokens 及其 details）
 * 归一化到内部 Chat Completions 命名（prompt_tokens / completion_tokens）。
 * 见 sendOpenAIResponseRequest 消费点：`prompt_tokens ?? input_tokens`，
 * 若 prompt_tokens 是 0（首次初始化占位），?? 不会回退，必须在这里归一。
 */
function applyResponsesUsageFields(
  target: CompletionUsage,
  chunk: Partial<CompletionUsage>,
): void {
  if (isValidNonNegativeNumber(chunk.input_tokens)) {
    target.prompt_tokens = chunk.input_tokens;
  }
  if (isValidNonNegativeNumber(chunk.output_tokens)) {
    target.completion_tokens = chunk.output_tokens;
  }
  if (chunk.input_tokens_details) {
    target.prompt_tokens_details = mergeTokenDetails(
      target.prompt_tokens_details,
      chunk.input_tokens_details,
    );
  }
  if (chunk.output_tokens_details) {
    target.completion_tokens_details = mergeTokenDetails(
      target.completion_tokens_details,
      chunk.output_tokens_details,
    );
  }
}
