// integrations/anthropic/anthropicModels.ts
import { Model } from "ai/llm/types";

export const anthropicModels: Model[] = [
  {
    name: "claude-3-5-sonnet-latest",
    displayName: "Claude 3.5 Sonnet",
    hasVision: true,
    description: "Our most intelligent model to date",
    contextWindow: 200000,
    maxOutputTokens: 8192,
    price: {
      input: 27.0,
      output: 135.0,
      cachingWrite: 33.75,
      cachingRead: 2.7,
    },
  },
  {
    name: "claude-3-7-sonnet-latest",
    displayName: "Claude 3.7 Sonnet",
    hasVision: true,
    description: "Our most intelligent model to date",
    contextWindow: 200000,
    maxOutputTokens: 8192,
    price: {
      input: 27.0,
      output: 135.0,
      cachingWrite: 33.75,
      cachingRead: 2.7,
    },
  },
  {
    name: "claude-3-5-haiku-20241022",
    displayName: "Claude 3.5 Haiku",
    hasVision: false,
    description: "Fastest, most cost-effective model",
    contextWindow: 200000,
    maxOutputTokens: 8192,
    price: {
      input: 7.2,
      output: 36.0,
      cachingWrite: 9.0,
      cachingRead: 0.72,
    },
  },
];

/**
 * 模型的 thinking 模式代际判定：5 代（fable/opus/sonnet/haiku-5）与
 * 4.6/4.7/4.8 系是官方 Adaptive thinking；4.5 及更早是 Extended thinking。
 *
 * 这是**模型 id 形状**的判定，与凭证类型无关：API-key 线与引用型通道共用同一口径。
 */
export function isAdaptiveThinkingModelId(model: string | undefined): boolean {
  if (!model) return false;
  const n = model.toLowerCase();
  return (
    n.includes("fable-5") ||
    n.includes("opus-5") ||
    n.includes("sonnet-5") ||
    n.includes("haiku-5") ||
    n.includes("opus-4-8") ||
    n.includes("opus-4-7") ||
    n.includes("sonnet-4-6") ||
    n.includes("opus-4-6")
  );
}

/**
 * 官方公布的 max output（模型 id → tokens）。
 *
 * 与 `isAdaptiveThinkingModelId` 同一处维护：这是**模型能力**真值，与凭证类型无关
 * （API Key 线与任何引用型通道共用同一口径）。未公布的模型（4.x 系）不在表内，
 * 由调用方回落到自己的默认值。
 */
const PUBLISHED_MAX_OUTPUT_TOKENS: Readonly<Record<string, number>> = {
  // 5 代与 5.5 代：官方 max output 128k
  "claude-opus-5-5": 128_000,
  "claude-sonnet-5-5": 128_000,
  "claude-haiku-5-5": 128_000,
  "claude-fable-5": 128_000,
  "claude-opus-5": 128_000,
  "claude-sonnet-5": 128_000,
};

/** 已公布的 max output；未公布返回 undefined（4.x 系官方未单列）。 */
export function anthropicPublishedMaxOutputTokens(
  model: string | undefined,
): number | undefined {
  if (!model) return undefined;
  return PUBLISHED_MAX_OUTPUT_TOKENS[model];
}
