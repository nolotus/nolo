// 路径: ai/token/calculatePrice.ts

import { nolotusId } from "core/init";
import { asOptionalFiniteNumber } from "core/optionalNumber";
import { asTrimmedLowercaseString } from "core/trimmedLowercaseString";
import { Model, ModelPrice } from "ai/llm/types";
import { findModelConfig, getModelConfig } from "ai/llm/providers";
import { getApproxPricePerImage } from "ai/llm/imagePricing";
import {
  PLATFORM_HOSTED_GLM_53_FLASH_MODEL,
  PLATFORM_HOSTED_DEEPSEEK_FLASH_MODEL,
  PLATFORM_HOSTED_DEEPSEEK_PRO_MODEL,
  PLATFORM_HOSTED_CLAUDE_SONNET_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_OPUS_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_FABLE_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_HAIKU_45_MODEL,
  PLATFORM_HOSTED_CLAUDE_HAIKU_55_MODEL,
  PLATFORM_HOSTED_CLAUDE_OPUS_5_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_FABLE_5_1_MODEL,
  PLATFORM_HOSTED_CLAUDE_FABLE_5_2_MODEL,
  PLATFORM_HOSTED_CLAUDE_SONNET_5_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_SONNET_5_PRICE,
  PLATFORM_HOSTED_CLAUDE_OPUS_5_PRICE,
  PLATFORM_HOSTED_CLAUDE_FABLE_5_PRICE,
  getPlatformHostedDeepSeekV4Price,
  isPlatformHostedDeepSeekV4Model,
  isPlatformHostedImageModel,
  isPlatformHostedOpenAIImageModel,
  PLATFORM_HOSTED_GLM_53_FLASH_BASETEN_PRICE,
  resolvePlatformHostedRouting,
} from "ai/llm/platformHosted";
import { isGeminiNeonModel } from "ai/llm/geminiNeonPricing";

// ==================== 接口定义 ====================

/**
 * 这里的 Usage 是「已经 normalize 过」的结构
 * ——来自 normalizeUsage，字段名统一成这几个
 */
export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  /**
   * usage.cost 是 provider 返回的账户扣费金额。
   */
  cost?: number;
  billing_service_tier?: string;
  image_generation_count?: number;
}

export interface ExternalPrice {
  input: number;
  output: number;
  creatorId?: string;
}

/**
 * 成本归一化：非有限数（NaN/Infinity）或负数归零。
 * 根因守卫——在 calculatePrice 出口封死 NaN，下游 resolveBillable 和
 * applyTokenUsageToDayStats 不再需要各自防御。
 */
const sanitizeCost = (raw: number): number => {
  const rounded = Number(raw.toFixed(6));
  return Number.isFinite(rounded) && rounded > 0 ? rounded : 0;
};

interface CalculatePriceParams {
  modelName: string;
  usage: Usage;
  externalPrice?: ExternalPrice;
  /**
   * apiSource="custom" 的 agent 不填此字段，传 undefined 即可。
   * 注意：不要依赖参数默认值，调用方应显式传值或不传。
   */
  provider?: string;
  billingServiceTier?: string;
  /** Test seam for time-dependent provider pricing; production callers omit it. */
  nowMs?: number;
  sharingLevel?: "default" | "split" | "full";
}

export interface PriceResult {
  cost: number;
  pay: Record<string, number>;
}

export interface CostBreakdown {
  regular: number;
  charge: number;
  details?: {
    inputCost: number;
    outputCost: number;
    cachingWriteCost: number;
    cachingReadCost: number;
  };
}

// ==================== 核心逻辑：阶梯定价解析 ====================

export const resolveModelPrice = (model: Model, usage: Usage): ModelPrice => {
  let activePrice = { ...model.price };

  if (model.pricingStrategy?.type === "tiered_context") {
    const contextSize = safeTokenCount(usage.input_tokens);
    const tiers = model.pricingStrategy.tiers || [];

    const sortedTiers = [...tiers].sort((a, b) => a.minContext - b.minContext);

    for (const tier of sortedTiers) {
      if (contextSize >= tier.minContext) {
        activePrice = { ...tier.price };
      }
    }
  }

  // 缓存价字段归一：Gemini / Anthropic / Fireworks 系用 cachingRead（+cachingWrite），
  // DeepSeek 系用 inputCacheHit，两者描述同一件事（缓存命中单价）。缺
  // inputCacheHit 而有 cachingRead 时，以 cachingRead 兜底——
  // 必须放在 tiered_context 选档循环之后，否则阶梯档位替换 activePrice 时会丢掉兜底，
  // 导致 nolo / deepinfra 分支退到 calculateSimpleCost 把缓存 token 按**全价**计费。
  // 仅当 inputCacheHit === undefined 且 cachingRead !== undefined 时补齐，不覆盖显式 0。
  if (
    activePrice.inputCacheHit === undefined &&
    activePrice.cachingRead !== undefined
  ) {
    activePrice = { ...activePrice, inputCacheHit: activePrice.cachingRead };
  }

  return activePrice;
};

const scaleModelInputOutputPrice = (
  price: ModelPrice,
  multiplier: number
): ModelPrice => ({
  ...price,
  input: price.input * multiplier,
  output: price.output * multiplier,
});

const scaleModelServiceTierPrice = (
  price: ModelPrice,
  inputOutputMultiplier: number,
  cacheMultiplier?: number
): ModelPrice => ({
  ...price,
  input: price.input * inputOutputMultiplier,
  output: price.output * inputOutputMultiplier,
  // 缓存命中单价有两个历史字段（见 resolveModelPrice 的归一说明）：只缩放
  // cachingWrite/cachingRead 会漏掉已归一出来的 inputCacheHit，使缓存命中仍按
  // Standard 价收（Gemini 4 Neon Flex 1M 命中应为 0.6，漏缩放则变回 1.2）。
  ...(typeof cacheMultiplier === "number" && typeof price.inputCacheHit === "number"
    ? { inputCacheHit: price.inputCacheHit * cacheMultiplier }
    : {}),
  ...(typeof cacheMultiplier === "number" && typeof price.cachingWrite === "number"
    ? { cachingWrite: price.cachingWrite * cacheMultiplier }
    : {}),
  ...(typeof cacheMultiplier === "number" && typeof price.cachingRead === "number"
    ? { cachingRead: price.cachingRead * cacheMultiplier }
    : {}),
});

const resolveGoogleServiceTierPrice = (
  model: Model,
  price: ModelPrice,
  billingServiceTier?: string
): ModelPrice => {
  const normalizedTier = asTrimmedLowercaseString(billingServiceTier);
  const imageOutputPrice =
    typeof model.imageTokenPricePerMillion === "number"
      ? model.imageTokenPricePerMillion
      : undefined;
  const priceWithImageOutput =
    typeof imageOutputPrice === "number"
      ? { ...price, output: imageOutputPrice }
      : price;
  const serviceTierMultiplier =
    normalizedTier === "batch" ||
    normalizedTier === "flex" ||
    normalizedTier === "priority"
      ? model.serviceTierPriceMultipliers?.[normalizedTier]
      : undefined;

  if (serviceTierMultiplier) {
    return scaleModelServiceTierPrice(
      priceWithImageOutput,
      serviceTierMultiplier.inputOutput,
      serviceTierMultiplier.cache
    );
  }

  // 显式声明了档位价的模型只认**声明过的**档位：未声明的档位说明平台没有这条线路
  // （Gemini 4 Neon 只有同步 chat/completions 路由，官方 Batch API 是独立的异步接口，
  // 本仓库不接），此时按 Standard 计——不能套用下面的 0.5× 兜底，否则同步请求会拿到
  // 一个并不存在的 Batch 折扣。未声明任何档位价的模型（多数 Google 直连模型）保持
  // 既有兜底语义不变。
  if (model.serviceTierPriceMultipliers) {
    return priceWithImageOutput;
  }

  if (normalizedTier === "flex" || normalizedTier === "batch") {
    return scaleModelInputOutputPrice(priceWithImageOutput, 0.5);
  }

  if (normalizedTier === "priority") {
    return scaleModelInputOutputPrice(priceWithImageOutput, 1.8);
  }

  return priceWithImageOutput;
};

const resolveEffectiveModelPrice = ({
  model,
  usage,
  provider,
  billingServiceTier,
  nowMs,
}: {
  model: Model;
  usage: Usage;
  provider: string;
  billingServiceTier?: string;
  nowMs?: number;
}): ModelPrice => {
  const resolvedPrice = resolveModelPrice(model, usage);
  if (
    (provider === "nolo" || provider === "deepseek") &&
    isPlatformHostedDeepSeekV4Model(model.name)
  ) {
    return getPlatformHostedDeepSeekV4Price(model.name, nowMs);
  }
  if (provider === "google") {
    return resolveGoogleServiceTierPrice(model, resolvedPrice, billingServiceTier);
  }
  // 平台托管但上游是 Google 的模型（provider 保持 nolo 作为**计费身份**，见
  // chatProxyRouting 的 hostedPrimaryRequest）：官方 Flex / Priority 档位倍率
  // 必须照样生效，否则托管 Flex 请求会按 Standard 全价收（Official 价目：
  // Flex = 0.5×、Priority = 1.8×）。平台没有 Batch 线路，batch 不在此列。
  // 只认目录**显式声明**了 serviceTierPriceMultipliers 的模型：不给未声明档位价的
  // 其它托管 Google 模型套用 resolveGoogleServiceTierPrice 里的 0.5×/1.8× 硬编码兜底，
  // 避免扩大改动面。
  if (
    provider === "nolo" &&
    model.serviceTierPriceMultipliers &&
    resolvePlatformHostedRouting(model.name)?.usageProvider === "google"
  ) {
    return resolveGoogleServiceTierPrice(model, resolvedPrice, billingServiceTier);
  }
  if (provider === "runinfra" || provider === "baseten") {
    return resolvedPrice;
  }
  return resolvedPrice;
};

// ==================== 辅助逻辑：价格保护 ====================

const safeNonNegativePrice = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

const getEffectivePrices = (
  resolvedPrice: ModelPrice,
  externalPrice?: ExternalPrice
): {
  input: number;
  output: number;
  cachingWrite: number;
  cachingRead: number;
} => {
  const effectiveInputPrice = Math.max(
    safeNonNegativePrice(externalPrice?.input),
    safeNonNegativePrice(resolvedPrice.input)
  );
  const effectiveOutputPrice = Math.max(
    safeNonNegativePrice(externalPrice?.output),
    safeNonNegativePrice(resolvedPrice.output)
  );

  return {
    input: effectiveInputPrice,
    output: effectiveOutputPrice,
    cachingWrite: safeNonNegativePrice(resolvedPrice.cachingWrite),
    cachingRead: safeNonNegativePrice(resolvedPrice.cachingRead),
  };
};

// ==================== 具体计算函数 ====================

const safeTokenCount = (value: number | undefined): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

const calculateAnthropicCost = (
  resolvedPrice: ModelPrice,
  usage: Usage,
  externalPrice?: ExternalPrice
): CostBreakdown => {
  const inputTokens = safeTokenCount(usage.input_tokens);
  const outputTokens = safeTokenCount(usage.output_tokens);
  const cacheCreationTokens = safeTokenCount(usage.cache_creation_input_tokens);
  const cacheReadTokens = Math.min(
    safeTokenCount(usage.cache_read_input_tokens),
    inputTokens
  );

  const {
    input: effectiveInputPrice,
    output: effectiveOutputPrice,
    cachingWrite: effectiveCachingWritePrice,
    cachingRead: effectiveCachingReadPrice,
  } = getEffectivePrices(resolvedPrice, externalPrice);

  const regularInputTokens = inputTokens - cacheReadTokens;

  const regularTotal =
    (regularInputTokens * resolvedPrice.input +
      outputTokens * resolvedPrice.output +
      cacheCreationTokens * (resolvedPrice.cachingWrite || 0) +
      cacheReadTokens * (resolvedPrice.cachingRead || 0)) /
    1_000_000;

  const chargeTotal =
    (regularInputTokens * effectiveInputPrice +
      outputTokens * effectiveOutputPrice +
      cacheCreationTokens * effectiveCachingWritePrice +
      cacheReadTokens * effectiveCachingReadPrice) /
    1_000_000;

  return {
    regular: regularTotal,
    charge: chargeTotal,
    details: {
      inputCost: (regularInputTokens * resolvedPrice.input) / 1_000_000,
      outputCost: (outputTokens * resolvedPrice.output) / 1_000_000,
      cachingWriteCost:
        (cacheCreationTokens * (resolvedPrice.cachingWrite || 0)) /
        1_000_000,
      cachingReadCost:
        (cacheReadTokens * (resolvedPrice.cachingRead || 0)) /
        1_000_000,
    },
  };
};

const calculateCacheBasedCost = (
  resolvedPrice: ModelPrice,
  usage: Usage,
  externalPrice?: ExternalPrice
): CostBreakdown => {
  const { input_tokens, output_tokens, cache_read_input_tokens } = usage;
  const { input: effectiveInputPrice, output: effectiveOutputPrice } =
    getEffectivePrices(resolvedPrice, externalPrice);

  // 直连调用方可能不带 cache 字段：undefined 参与减法得 NaN，经 sanitizeCost
  // 变 0 漏账。缺省按 0 计（全量 cache miss）。
  // provider 异常返回 cache_read > input_tokens 时，cacheMissTokens 会为负，
  // 经 sanitizeCost 归零导致整次调用免单：clamp 到 [0, input_tokens] 区间。
  const inputTokens = safeTokenCount(input_tokens);
  const cacheRead = Math.min(
    safeTokenCount(cache_read_input_tokens),
    inputTokens
  );
  const outputTokens = safeTokenCount(output_tokens);
  const cacheMissTokens = inputTokens - cacheRead;
  const cacheHitPrice = resolvedPrice.inputCacheHit || 0;

  const regularTotal =
    (cacheMissTokens * resolvedPrice.input +
      cacheRead * cacheHitPrice +
      outputTokens * resolvedPrice.output) /
    1_000_000;

  const chargeTotal =
    (cacheMissTokens * effectiveInputPrice +
      cacheRead * cacheHitPrice +
      outputTokens * effectiveOutputPrice) /
    1_000_000;

  return {
    regular: regularTotal,
    charge: chargeTotal,
    details: {
      inputCost: (cacheMissTokens * resolvedPrice.input) / 1_000_000,
      outputCost: (outputTokens * resolvedPrice.output) / 1_000_000,
      cachingReadCost: (cacheRead * cacheHitPrice) / 1_000_000,
      cachingWriteCost: 0,
    },
  };
};

/**
 * 平台托管 Claude 的 CF（Cloudflare gateway）上游 4 桶计价 —— 2026-10-13 迁移。
 *
 * CF adapter 的 canonical usage 与 Anthropic 原生**语义不同**：
 *   input_tokens = 总输入 = 常规输入 + cache write + cache read（两个缓存桶是子集）。
 * 因此常规输入必须是
 *   regular = max(0, total - write - read)
 * 不能照搬既有两条路径（都会把 write 重复计费或漏价）。
 *
 * 【整合说明】Claude 分支只保留「平台托管 Claude id 白名单（见下方数组，当前 9 个） + 显式 write/read
 * 单价」这一层 gate；4 桶算术的唯一实现是下方 calculateCanonicalInputTotalCost，
 * 不再各留一份同样加法（合并时按 gpt sibling 的约定收敛）。
 */
const PLATFORM_CLAUDE_CANONICAL_INPUT_TOTAL_MODELS = [
  PLATFORM_HOSTED_CLAUDE_SONNET_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_OPUS_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_FABLE_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_HAIKU_45_MODEL,
  PLATFORM_HOSTED_CLAUDE_HAIKU_55_MODEL,
  PLATFORM_HOSTED_CLAUDE_OPUS_5_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_FABLE_5_1_MODEL,
  PLATFORM_HOSTED_CLAUDE_FABLE_5_2_MODEL,
  PLATFORM_HOSTED_CLAUDE_SONNET_5_5_MODEL,
] as const;

/**
 * 闸门 + 计算（CF canonical 口径）：返回 null 表示「不适用」，调用方回退既有路径。
 * 两个条件同时成立才启用：
 *   1. 模型名在下方平台托管 Claude id 白名单内（当前 9 个，其它目录模型语义未必包含式）；
 *   2. 目录**显式**声明了 cachingWrite + cachingRead —— 缺任一项都不启用。
 * 算术委托给唯一实现 calculateCanonicalInputTotalCost，不重复加法。
 */
export const resolvePlatformClaudeCacheCost = (
  modelName: string | null | undefined,
  resolvedPrice: ModelPrice,
  usage: Usage,
  externalPrice?: ExternalPrice
): CostBreakdown | null => {
  const normalizedModelName = asTrimmedLowercaseString(modelName);
  const isCanonicalTotalModel = PLATFORM_CLAUDE_CANONICAL_INPUT_TOTAL_MODELS.some(
    (m) => m === normalizedModelName
  );
  const hasExplicitCachingPrices =
    typeof resolvedPrice.cachingWrite === "number" &&
    typeof resolvedPrice.cachingRead === "number";
  if (!isCanonicalTotalModel || !hasExplicitCachingPrices) return null;

  return calculateCanonicalInputTotalCost(resolvedPrice, usage, externalPrice);
};

/**
 * CF（Cloudflare AI Gateway）上游的 canonical 4 桶计价 —— 2026-10-13。
 *
 * CF adapter 的 canonical usage 与 OpenAI / Anthropic 原生**语义不同**：
 *   input_tokens = 总输入 = 常规输入 + cache write + cache read（两个缓存桶是子集）。
 * 因此常规输入必须是
 *   regular = max(0, total - write - read)
 * 不能照搬既有两条路径（都会把 write 重复计费或漏价）：
 *   - nolo / cache-based：cacheMiss = total - read 里仍含 write → write 按 input
 *     全价再收一次，且既有路径完全不看 cachingWrite；
 *   - anthropic 原生：regular = input - read，同样含 write。
 *
 * 折算（官方 USD 价 ×8），这里不再二次乘倍数 —— 平台 8 倍口径保持不变。
 *
 * 防御（畸形 usage 既不能变成负数账单，也不能把缓存 token 变成免费）：
 *   - 三个计数分别 clamp 到 >= 0；
 *   - regular 再 clamp 到 >= 0：write/read 合计超报时按各自缓存价照计，
 *     既不放行负成本，也不白送超报的缓存 token。
 *
 * 这是「平台托管 + CF canonical 输入口径」的**唯一**算术实现：
 * resolvePlatformClaudeCacheCost（anthropic.messages wire）与本分支
 * resolvePlatformCloudflareCacheCost（responses wire）都只做 gate，算术全部委托到这里。
 */
export const calculateCanonicalInputTotalCost = (
  resolvedPrice: ModelPrice,
  usage: Usage,
  externalPrice?: ExternalPrice
): CostBreakdown => {
  const { input: effectiveInputPrice, output: effectiveOutputPrice } =
    getEffectivePrices(resolvedPrice, externalPrice);

  const totalInputTokens = safeTokenCount(usage.input_tokens);
  const cachingWriteTokens = safeTokenCount(usage.cache_creation_input_tokens);
  const cachingReadTokens = safeTokenCount(usage.cache_read_input_tokens);
  const outputTokens = safeTokenCount(usage.output_tokens);

  const regularInputTokens = Math.max(
    0,
    totalInputTokens - cachingWriteTokens - cachingReadTokens
  );

  const cachingWritePrice = resolvedPrice.cachingWrite ?? 0;
  const cachingReadPrice = resolvedPrice.cachingRead ?? 0;

  const regularTotal =
    (regularInputTokens * resolvedPrice.input +
      outputTokens * resolvedPrice.output +
      cachingWriteTokens * cachingWritePrice +
      cachingReadTokens * cachingReadPrice) /
    1_000_000;

  const chargeTotal =
    (regularInputTokens * effectiveInputPrice +
      outputTokens * effectiveOutputPrice +
      cachingWriteTokens * cachingWritePrice +
      cachingReadTokens * cachingReadPrice) /
    1_000_000;

  return {
    regular: regularTotal,
    charge: chargeTotal,
    details: {
      inputCost: (regularInputTokens * resolvedPrice.input) / 1_000_000,
      outputCost: (outputTokens * resolvedPrice.output) / 1_000_000,
      cachingWriteCost: (cachingWriteTokens * cachingWritePrice) / 1_000_000,
      cachingReadCost: (cachingReadTokens * cachingReadPrice) / 1_000_000,
    },
  };
};

/**
 * 闸门：模型在**中央路由表**里指向「usage 采用 canonical 总输入口径」的上游，
 * 且目录**显式**声明了 cachingWrite + cachingRead —— 两个条件同时成立才切
 * canonical 4 桶，否则返回 null，调用方回退既有路径（provider=nolo 的
 * inputCacheHit / simple 分支）。
 *
 * 「canonical 总输入口径」= `input_tokens` 是**总输入**，cache write / cache read
 * 是它的子集（regular = total - write - read）。当前符合该口径的上游有两个：
 * - `cloudflare`（CF AI Gateway / Workers AI）
 * - `openai`（OpenAI 官方 Responses）
 *   2026-11-15 实测 gpt-6.1-sol 官方响应：
 *   `input_tokens: 3213, details.cache_write_tokens: 3210, details.cached_tokens: 0`
 *   —— 与 CF 完全同构，故 gpt-6.1-sol 切官方直连后必须继续走 4 桶，
 *   否则 cache_write 会被当普通输入计价（该模型 input 16 vs write 20 credits/1M，
 *   按 simple 路径会漏算 write 溢价）。
 *
 * 不另抄模型 id 白名单：platformHostedRoutingTable 的 PLATFORM_HOSTED_ROUTING_TABLE
 * 已是「平台托管模型走哪个上游」的单一真值源；缺任一缓存单价一律不启用；未登记 /
 * 未知模型自然落在回退路径上，作用域不放大。闸门认「上游的 usage 口径」，
 * **不认 wire**（GPT 系 responses、Claude 走 anthropic.messages 同样适用）。
 */
const CANONICAL_INPUT_TOTAL_USAGE_PROVIDERS = new Set(["cloudflare", "openai"]);

const resolvePlatformCloudflareCacheCost = (
  modelName: string | null | undefined,
  resolvedPrice: ModelPrice,
  usage: Usage,
  externalPrice?: ExternalPrice
): CostBreakdown | null => {
  const routing = resolvePlatformHostedRouting(modelName);
  const usesCanonicalInputTotal =
    typeof routing?.usageProvider === "string" &&
    CANONICAL_INPUT_TOTAL_USAGE_PROVIDERS.has(routing.usageProvider);
  const hasExplicitCachingPrices =
    typeof resolvedPrice.cachingWrite === "number" &&
    typeof resolvedPrice.cachingRead === "number";
  if (!usesCanonicalInputTotal || !hasExplicitCachingPrices) return null;

  return calculateCanonicalInputTotalCost(resolvedPrice, usage, externalPrice);
};

const calculateSimpleCost = (
  resolvedPrice: ModelPrice,
  usage: Usage,
  externalPrice?: ExternalPrice
): CostBreakdown => {
  const inputTokens = safeTokenCount(usage.input_tokens);
  const outputTokens = safeTokenCount(usage.output_tokens);
  const { input: effectiveInputPrice, output: effectiveOutputPrice } =
    getEffectivePrices(resolvedPrice, externalPrice);

  const regularTotal =
    (inputTokens * resolvedPrice.input +
      outputTokens * resolvedPrice.output) /
    1_000_000;

  const chargeTotal =
    (inputTokens * effectiveInputPrice +
      outputTokens * effectiveOutputPrice) /
    1_000_000;

  return {
    regular: regularTotal,
    charge: chargeTotal,
    details: {
      inputCost: (inputTokens * resolvedPrice.input) / 1_000_000,
      outputCost: (outputTokens * resolvedPrice.output) / 1_000_000,
      cachingWriteCost: 0,
      cachingReadCost: 0,
    },
  };
};

const calculateOpenRouterFallbackCost = (
  resolvedPrice: ModelPrice,
  usage: Usage,
  externalPrice?: ExternalPrice
): CostBreakdown => {
  if (
    typeof resolvedPrice.cachingWrite === "number" ||
    typeof resolvedPrice.cachingRead === "number"
  ) {
    return calculateAnthropicCost(resolvedPrice, usage, externalPrice);
  }

  if (typeof resolvedPrice.inputCacheHit === "number") {
    return calculateCacheBasedCost(resolvedPrice, usage, externalPrice);
  }

  return calculateSimpleCost(resolvedPrice, usage, externalPrice);
};

// cost_in_usd_ticks in normalizeUsage. In this billing bucket
// (non-GPT / non-Claude) 1 USD = 8 credits, aligned with the nolo catalog
// a per-case switch before the helper call.
export const API_REPORTED_COST_MULTIPLIER = 8;

const zeroCostBreakdown = (): CostBreakdown => ({
  regular: 0,
  charge: 0,
  details: {
    inputCost: 0,
    outputCost: 0,
    cachingWriteCost: 0,
    cachingReadCost: 0,
  },
});

const calculateApiReportedCost = (usage: Usage): CostBreakdown => {
  if (
    !usage ||
    typeof usage.cost !== "number" ||
    !Number.isFinite(usage.cost) ||
    usage.cost <= 0
  ) {
    return zeroCostBreakdown();
  }
  const regular = usage.cost * API_REPORTED_COST_MULTIPLIER;
  return {
    regular,
    charge: regular,
    details: {
      inputCost: regular,
      outputCost: 0,
      cachingWriteCost: 0,
      cachingReadCost: 0,
    },
  };
};

const resolveOpenAIBuiltInImageSurcharge = (
  model: Model,
  usage: Usage
): number => {
  const imageGenerationCount =
    asOptionalFiniteNumber(usage.image_generation_count) ?? 0;
  const pricePerImage =
    getApproxPricePerImage(model) ??
    // gpt-image-2 已收进 nolo 平台托管目录（provider=nolo）
    getApproxPricePerImage(findModelConfig("nolo", "gpt-image-2")) ??
    0;

  if (imageGenerationCount <= 0 || pricePerImage <= 0) return 0;
  return imageGenerationCount * pricePerImage;
};

// ==================== 路由与分发 ====================

const calculateBasicCost = (
  model: Model,
  usage: Usage,
  provider: string,
  externalPrice?: ExternalPrice,
  billingServiceTier?: string,
  nowMs?: number,
): CostBreakdown => {
  if (!usage || typeof usage.input_tokens !== "number") {
    throw new Error("Invalid usage data");
  }

  const resolvedPrice = resolveEffectiveModelPrice({
    model,
    usage,
    provider,
    billingServiceTier,
    nowMs,
  });

  switch (provider) {
    case "deepseek":
    case "openai":
    case "runinfra":
    case "baseten":
      return calculateCacheBasedCost(resolvedPrice, usage, externalPrice);

    // deepinfra：多数模型带上游缓存价（走 cache-hit 折扣）；无缓存价的模型
    // （如 Claude 系，rate_per_input_token_cached=null）必须把 cache_read 按
    // input 全价计——calculateCacheBasedCost 在缺 inputCacheHit 时取 0 价，
    // 会把缓存 token 打成免费。与 nolo 组同一防御。
    case "deepinfra":
      return typeof resolvedPrice.inputCacheHit === "number"
        ? calculateCacheBasedCost(resolvedPrice, usage, externalPrice)
        : calculateSimpleCost(resolvedPrice, usage, externalPrice);

    // nolo: honor inputCacheHit only when the model defines it (K3 has
    // without it keep simple full-price billing so cached tokens are not
    // priced at 0 — but a platform-hosted model用于 agentic 循环时必须补上
    // 这一项，否则每轮重放的上下文会被按 input 原价重复计费。
    case "nolo": {
      // 平台托管模型若在路由表上走 Cloudflare（Responses 或 Anthropic Messages
      // wire）、且目录同时声明写/读缓存价，按 CF canonical 输入口径（input 含
      // write/read）4 桶计价；否则保持既有语义不变。
      const platformCloudflareCosts = resolvePlatformCloudflareCacheCost(
        model.name,
        resolvedPrice,
        usage,
        externalPrice
      );
      if (platformCloudflareCosts) return platformCloudflareCosts;

      return typeof resolvedPrice.inputCacheHit === "number"
        ? calculateCacheBasedCost(resolvedPrice, usage, externalPrice)
        : calculateSimpleCost(resolvedPrice, usage, externalPrice);
    }

    case "anthropic":
      return calculateAnthropicCost(resolvedPrice, usage, externalPrice);
    case "google":
      if (model.name.includes("gemini-3")) {
        return calculateAnthropicCost(resolvedPrice, usage, externalPrice);
      }
      // 隐式缓存命中折扣：声明了 cachingRead（→ resolveModelPrice 已回填
      // inputCacheHit）的 Gemini 模型，命中量必须按缓存价而不是输入全价计。
      // 例：gemini-4-neon 输入 24 credits/1M、命中 1.2 credits/1M——走
      // calculateSimpleCost 会把命中部分按 24 收，高 20 倍。
      // **只对显式登记采用这套计费口径的模型生效**：resolveModelPrice 的
      // cachingRead→inputCacheHit 归一对所有模型都跑，若这里只判字段存在，已上架的
      // google/gemini-2.5-pro、google/gemini-4-argon 等模型的缓存命中价会一并被改写
      // （1M 全命中从 10 → 2.5、16 → 0.8）。既有 Google 模型继续按原口径（输入全价）计。
      if (
        typeof resolvedPrice.inputCacheHit === "number" &&
        isGeminiNeonModel(model.name)
      ) {
        return calculateCacheBasedCost(resolvedPrice, usage, externalPrice);
      }
      return calculateSimpleCost(resolvedPrice, usage, externalPrice);
    case "openrouter": {
      const reported = calculateApiReportedCost(usage);
      if (reported.regular > 0) return reported;
      return calculateOpenRouterFallbackCost(
        resolvedPrice,
        usage,
        externalPrice
      );
    }
    case "xai": {
      // xAI returns cost_in_usd_ticks in usage. normalizeUsage already
      // converted to USD and stored it in usage.cost (same multiplier as
      const reported = calculateApiReportedCost(usage);
      if (reported.regular > 0) return reported;
      return calculateSimpleCost(resolvedPrice, usage, externalPrice);
    }
    case "mistral":
    case "fireworks":
    default:
      return calculateSimpleCost(resolvedPrice, usage, externalPrice);
  }
};

const calculatePayDistribution = (
  costs: CostBreakdown,
  externalPrice?: ExternalPrice,
  sharingLevel: "default" | "split" | "full" = "default"
): Record<string, number> => {
  const pay: Record<string, number> = {};

  pay[nolotusId] = costs.regular;

  const sharingRatios = {
    default: 0,
    split: 0.5,
    full: 1,
  };

  if (externalPrice?.creatorId) {
    const profit = Math.max(0, costs.charge - costs.regular);

    if (profit > 0) {
      switch (sharingLevel) {
        case "split":
          pay[externalPrice.creatorId] = profit * sharingRatios.split;
          break;
        case "full":
          pay[externalPrice.creatorId] = profit;
          break;
        default:
          break;
      }
    }
  }

  return Object.fromEntries(
    Object.entries(pay).map(([key, value]) => [
      key,
      sanitizeCost(value),
    ])
  );
};

/**
 * 已下架的目录条目 → 保留的价格常量（下架 ≠ 删除，2026-10-18）。
 *
 * `platformHostedModels` 是 `getModelConfig` 的数据源，条目一旦摘掉，存量的
 * agent 配置 / 历史 token 记录（仍写着这些模型 id）就会落到本函数的 catch 兜底，
 * 退化成零成本虚拟模型——历史用量白送 = 漏账。价格常量既然为兼容而保留，这里就
 * 必须显式接回计价，语义与目录内条目完全一致（含 CF canonical 4 桶口径：
 * 路由条目仍在，resolvePlatformCloudflareCacheCost 的 gate 照旧成立）。
 */
const DELISTED_PLATFORM_HOSTED_CLAUDE_PRICES: Readonly<
  Record<string, ModelPrice>
> = {
  [PLATFORM_HOSTED_CLAUDE_SONNET_5_MODEL]: PLATFORM_HOSTED_CLAUDE_SONNET_5_PRICE,
  [PLATFORM_HOSTED_CLAUDE_OPUS_5_MODEL]: PLATFORM_HOSTED_CLAUDE_OPUS_5_PRICE,
  [PLATFORM_HOSTED_CLAUDE_FABLE_5_MODEL]: PLATFORM_HOSTED_CLAUDE_FABLE_5_PRICE,
};

export const calculatePrice = ({
  modelName,
  usage,
  externalPrice,
  // 不设默认值，undefined 表示 custom/未知 provider，走 zeroCostModel 路径
  provider,
  billingServiceTier,
  nowMs,
  sharingLevel = "default",
}: CalculatePriceParams): PriceResult => {
  // apiSource="custom" 的 agent 不一定有 provider，或 provider 不在 MODEL_MAP 里。
  // 此时平台不承担 API 成本（由 agent owner 自费），但 agent 可能对外设有 inputPrice/outputPrice，
  // 仍需走 externalPrice 计费路径向用户收费并分成给创作者。
  // 用零成本的虚拟 model 代替，让 calculateBasicCost 正常走 externalPrice 分支。
  let model: ReturnType<typeof getModelConfig>;
  try {
    model = getModelConfig(provider as any, modelName);
  } catch {
    // 严格锚定 Baseten 目录里 GLM 5.3 Flash 的两个合法别名（完整模型名或
    // 用户配置的短名），不收子串——任何含 glm-5.3-flash 的未知/拼写错误
    // 模型名必须保持计费异常路径，不能用 fallback 掩盖配置错误（review 2026-09-02）。
    if (provider === "baseten" && /^(?:zai-org\/)?glm-5[.-]3-flash$/i.test(modelName)) {
      const costs = calculateBasicCost(
        { name: modelName, hasVision: true, price: PLATFORM_HOSTED_GLM_53_FLASH_BASETEN_PRICE },
        usage,
        "baseten",
        externalPrice,
        billingServiceTier,
        nowMs,
      );
      const pay = calculatePayDistribution(costs, externalPrice, sharingLevel);
      return { cost: sanitizeCost(costs.charge), pay };
    }
    // 出图模型已收进 nolo 平台托管目录；历史记录仍可能带 provider=openai/google，
    // 按模型名回落到 nolo 目录，避免退化成零成本虚拟模型。
    if (isPlatformHostedImageModel(modelName)) {
      const hostedImageModel = getModelConfig("nolo", modelName);
      const costs = calculateBasicCost(
        hostedImageModel,
        usage,
        provider ?? "nolo",
        externalPrice,
        billingServiceTier,
        nowMs
      );
      const surcharge = isPlatformHostedOpenAIImageModel(modelName)
        ? resolveOpenAIBuiltInImageSurcharge(hostedImageModel, usage)
        : 0;
      const adjusted =
        surcharge > 0
          ? {
              ...costs,
              regular: costs.regular + surcharge,
              charge: costs.charge + surcharge,
            }
          : costs;
      const pay = calculatePayDistribution(adjusted, externalPrice, sharingLevel);
      return { cost: sanitizeCost(adjusted.charge), pay };
    }

    if (
      (provider === "nolo" || provider === "deepseek") &&
      isPlatformHostedDeepSeekV4Model(modelName)
    ) {
      // pro 已恢复为一等模型，按各自目录配置计价；flash 旧名经 alias 落到 flash 配置。
      const hostedModel = getModelConfig(
        "nolo",
        asTrimmedLowercaseString(modelName) === PLATFORM_HOSTED_DEEPSEEK_PRO_MODEL
          ? PLATFORM_HOSTED_DEEPSEEK_PRO_MODEL
          : PLATFORM_HOSTED_DEEPSEEK_FLASH_MODEL,
      );
      const costs = calculateBasicCost(
        hostedModel,
        usage,
        provider,
        externalPrice,
        billingServiceTier,
        nowMs
      );
      const pay = calculatePayDistribution(costs, externalPrice, sharingLevel);
      return { cost: sanitizeCost(costs.charge), pay };
    }

    // 已下架仍在计价的平台托管 Claude：按保留价目还原真实的 Model，
    // 而不是零成本虚拟模型（否则下架即等于历史用量免费）。
    const delistedPrice =
      DELISTED_PLATFORM_HOSTED_CLAUDE_PRICES[asTrimmedLowercaseString(modelName)];
    if (provider === "nolo" && delistedPrice) {
      const delistedModel: Model = {
        name: modelName,
        hasVision: true,
        price: delistedPrice,
      };
      const costs = calculateBasicCost(
        delistedModel,
        usage,
        provider,
        externalPrice,
        billingServiceTier,
        nowMs
      );
      const pay = calculatePayDistribution(costs, externalPrice, sharingLevel);
      return { cost: sanitizeCost(costs.charge), pay };
    }

    const zeroCostModel: Model = {
      name: modelName,
      hasVision: false,
      price: { input: 0, output: 0 },
    };
    const costs = calculateBasicCost(
      zeroCostModel,
      usage,
      "custom",
      externalPrice,
      billingServiceTier,
      nowMs,
    );
    const pay = calculatePayDistribution(costs, externalPrice, sharingLevel);
    return { cost: sanitizeCost(costs.charge), pay };
  }

  const costs = calculateBasicCost(
    model,
    usage,
    provider || "custom",
    externalPrice,
    billingServiceTier,
    nowMs,
  );
  // 按张加价必须按「模型名」判定，不能按 provider。
  // 2026-09-24 修复：原实现是 `provider === "openai" ? surcharge : 0`，而图片档
  // agent 的 provider 已收敛到 nolo（平台命名空间统一），加价随之归零——
  // 实测同一张图 openai/gpt-image-2 收 0.46384、nolo/gpt-image-2 只收 0.04
  // （少收约 11.6 倍）。这里改成「openai 或平台托管图片模型」都给加价，
  // 既修复漏收，也保留 BYOK openai 图片模型的原有行为。
  const openAIImageSurcharge =
    provider === "openai" || isPlatformHostedOpenAIImageModel(modelName)
      ? resolveOpenAIBuiltInImageSurcharge(model, usage)
      : 0;
  const adjustedCosts =
    openAIImageSurcharge > 0
      ? {
          ...costs,
          regular: costs.regular + openAIImageSurcharge,
          charge: costs.charge + openAIImageSurcharge,
          details: costs.details
            ? {
                ...costs.details,
                outputCost: costs.details.outputCost + openAIImageSurcharge,
              }
            : costs.details,
        }
      : costs;
  const pay = calculatePayDistribution(adjustedCosts, externalPrice, sharingLevel);

  return {
    cost: sanitizeCost(adjustedCosts.charge),
    pay,
  };
};
