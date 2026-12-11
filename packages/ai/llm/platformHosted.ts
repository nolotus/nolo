// packages/ai/llm/platformHosted.ts
// Platform catalog for hosted models (upstream provider is abstracted).
// Public provider id is `nolo` (see providers.ts MODEL_MAP).

export * from "./platformHostedRoutingTable";
export * from "./platformHostedClientVersionGate";
export { isPlatformManagedProvider } from "./kimi";

import { asTrimmedLowercaseString } from "core/trimmedLowercaseString";
import { isPlatformManagedProvider } from "./kimi";
import type { Model } from "./types";
import {
  GEMINI_NEON_SERVICE_TIER_MULTIPLIERS,
  GEMINI_NEON_STANDARD_PRICE_USD,
} from "./geminiNeonPricing";
import { RUNINFRA_GLM_53_FLASH_PRICE } from "./runinfra";
import type { ImageSizeKey } from "./imagePricing";
import {
  PLATFORM_HOSTED_KIMI_K26_MODEL,
  PLATFORM_HOSTED_KIMI_K31_PRO_MODEL,
} from "./kimi";
import {
  PLATFORM_HOSTED_CLAUDE_SONNET_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_OPUS_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_FABLE_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_HAIKU_45_MODEL,
  PLATFORM_HOSTED_CLAUDE_HAIKU_55_MODEL,
  PLATFORM_HOSTED_CLAUDE_OPUS_5_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_FABLE_5_2_MODEL,
  PLATFORM_HOSTED_CLAUDE_SONNET_5_5_MODEL,
  PLATFORM_HOSTED_GROK_4_6_MODEL,
  PLATFORM_HOSTED_GPT_6_ASTRA_MODEL,
  PLATFORM_HOSTED_GPT_6_2_ASTRA_MODEL,
  PLATFORM_HOSTED_GPT_6_2_SOL_MODEL,
  PLATFORM_HOSTED_GPT_6_LUNA_MODEL,
  PLATFORM_HOSTED_GPT_6_1_SOL_MODEL,
  PLATFORM_HOSTED_GPT_6_1_TERRA_MODEL,
  PLATFORM_HOSTED_GLM_53_MODEL,
  PLATFORM_HOSTED_GLM_52_MODEL,
  PLATFORM_HOSTED_GLM_53_FLASH_MODEL,
  PLATFORM_HOSTED_GEMINI_38_FLASH_MODEL,
  PLATFORM_HOSTED_GEMINI_37_FLASH_MODEL,
  PLATFORM_HOSTED_GEMINI_4_ARGON_MODEL,
  PLATFORM_HOSTED_GEMINI_4_HYDROGEN_MODEL,
  PLATFORM_HOSTED_GEMINI_4_CARBON_MODEL,
  PLATFORM_HOSTED_GEMINI_4_NEON_MODEL,
  PLATFORM_HOSTED_GEMINI_NANO_BANANA_3_MODEL,
  PLATFORM_HOSTED_GEMINI_NANO_BANANA_21_MODEL,
  PLATFORM_HOSTED_GEMINI_FLASH_IMAGE_MODEL,
  PLATFORM_HOSTED_GEMINI_PRO_IMAGE_MODEL,
  PLATFORM_HOSTED_GEMINI_FLASH_LITE_IMAGE_MODEL,
  PLATFORM_HOSTED_OPENAI_IMAGE_MODEL,
  PLATFORM_HOSTED_DEEPSEEK_FLASH_MODEL,
  PLATFORM_HOSTED_DEEPSEEK_FLASH_VISION_EXP_MODEL,
  PLATFORM_HOSTED_DEEPSEEK_PRO_MODEL,
  PLATFORM_HOSTED_MIMO_FLASH_MODEL,
  PLATFORM_HOSTED_MIMO_PRO_MODEL,
  PLATFORM_HOSTED_MIMO_PRO_ULTRASPEED_MODEL,
  PLATFORM_HOSTED_MUSE_EMBER_1_1_MODEL,
  PLATFORM_HOSTED_MINIMAX_M4_MODEL,
  PLATFORM_HOSTED_KIMI_K3_MIN_CLIENT_VERSION,
  PLATFORM_HOSTED_GLM_53_FLASH_MIN_CLIENT_VERSION,
} from "./platformHostedRoutingTable";

/**
 * Claude 系旧模型名清单（兼容锚点）：2026-09-01 起不再上架/维护，仅用于
 * chatProxyRouting 识别存量 claude 请求并重映射到 glm-5-3-flash。
 */
export const PLATFORM_HOSTED_CLAUDE_MODELS = [
  PLATFORM_HOSTED_CLAUDE_SONNET_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_OPUS_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_FABLE_5_MODEL,
  PLATFORM_HOSTED_CLAUDE_HAIKU_45_MODEL,
  PLATFORM_HOSTED_CLAUDE_HAIKU_55_MODEL,
] as const;

export const isPlatformHostedClaudeModel = (
  model?: string | null,
): boolean =>
  PLATFORM_HOSTED_CLAUDE_MODELS.some(
    (m) => asTrimmedLowercaseString(model) === m,
  );

/**
 * nolo 平台内部价格单位：积分 / 1M tokens。
 */
export const PLATFORM_CREDITS_PER_USD = 8;
export const toPlatformCredits = (usdPerMillion: number): number =>
  Number((usdPerMillion * PLATFORM_CREDITS_PER_USD).toFixed(6));

/**
 * 人民币计价上游（DeepSeek / Qwen 等国内服务）的加价系数。
 *
 * 人民币上游若按官方价原样计入积分（¥1 → 1 积分），毛利恰好为 0——连退款与
 * 坏账都覆盖不了。这里统一乘 1.1 把缓冲拉到 ~9.1%。
 *
 * 注意：人民币上游不受美元汇率影响（收 ¥ 付 ¥），这个系数不需要随汇率调整。
 */
export const CNY_UPSTREAM_MULTIPLIER = 1.1;
export const toCnyCredits = (cnyPerMillion: number): number =>
  Number((cnyPerMillion * CNY_UPSTREAM_MULTIPLIER).toFixed(6));

/**
 * Grok 4.6（平台托管语义）：记录侧 provider=nolo（统一管理），实际上游为
 */
export const isPlatformHostedGrokModel = (model?: string | null): boolean =>
  asTrimmedLowercaseString(model) === PLATFORM_HOSTED_GROK_4_6_MODEL;

export const PLATFORM_HOSTED_GROK_PRICE = {
  input: toPlatformCredits(2), // 16 credits
  output: toPlatformCredits(6), // 48 credits
} as const;

/**
 * Meta Muse Ember 1.1（平台托管语义）：上游 Cloudflare AI 统一 Chat Completions
 * （catalog id `meta/muse-ember-1.1`，key 用 CLOUDFLARE_API_TOKEN，账号用 CLOUDFLARE_ACCOUNT_ID）。
 * 价格取自 CF 官方模型页 developers.cloudflare.com/ai/models/meta/muse-ember-1.1/（2026-12-09 核对）：
 */
export const PLATFORM_HOSTED_MUSE_EMBER_1_1_PRICE = {
  input: toPlatformCredits(0.07), // 0.56 credits
  inputCacheHit: toPlatformCredits(0.002), // 0.016 credits
  output: toPlatformCredits(0.35), // 2.8 credits
} as const;

/**
 * MiniMax M4（平台托管语义）：上游 Cloudflare AI 统一 Chat Completions
 * （catalog id `minimax/m4`，key 用 CLOUDFLARE_API_TOKEN，账号用 CLOUDFLARE_ACCOUNT_ID）。
 * 价格取自 CF 官方模型页 developers.cloudflare.com/ai/models/minimax/m4/（2026-12-09 核对）：
 */
export const PLATFORM_HOSTED_MINIMAX_M4_PRICE = {
  input: toPlatformCredits(0.8), // 6.4 credits
  inputCacheHit: toPlatformCredits(0.05), // 0.4 credits
  output: toPlatformCredits(3.1), // 24.8 credits
} as const;

/**
 * = 3.2 / 0.32 / 24.0 credits（in / cache-read / out）。
 *
 * 缓存读取单价来自上游回报的实际账单反推（cost_details.upstream_inference_*）：
 */
export const isPlatformHostedKimiK26Model = (
  model?: string | null,
): boolean => asTrimmedLowercaseString(model) === PLATFORM_HOSTED_KIMI_K26_MODEL;

export const PLATFORM_HOSTED_KIMI_PRICE = {
  input: toPlatformCredits(0.4), // 3.2 credits
  // 缺了这一项时 calculatePrice 的 nolo 分支会退回 calculateSimpleCost，
  // 把 cache_read_input_tokens 按 input 全价收 —— agentic 循环每轮重放整个
  // 上下文，实测 92% 的 input 是缓存读取，等于按原价重复收 10 倍以上。
  inputCacheHit: toPlatformCredits(0.04), // 0.32 credits
  output: toPlatformCredits(3.0), // 24.0 credits (24 = 24)
} as const;

/**
 * Kimi K3 上游为 Baseten（inference.baseten.co，key 用 BASETEN_API_KEY，body model
 * https://www.baseten.co/library/kimi-k3/ ，2026-09-15）× 8 = 24 / 2.4 / 120 credits。
 */
export const PLATFORM_HOSTED_KIMI_K3_PRICE = {
  input: toPlatformCredits(3), // 24.0 credits
  inputCacheHit: toPlatformCredits(0.3), // 2.4 credits
  output: toPlatformCredits(15), // 120.0 credits
} as const;

/**
 * Kimi K3.1 Pro 上游同为 Baseten（key 用 BASETEN_API_KEY，body model 重映射为
 * https://www.baseten.co/pricing/ ，2026-11-18 抓取）× 8 = 16 / 1.6 / 80 credits。
 * 注意 Baseten model library 单模型页（/library/kimi-k31-pro/）把 cached input
 * calculatePrice 会把缓存读取按 input 全价收（见上方 K2.6 价格注释的同类坑）。
 */
export const PLATFORM_HOSTED_KIMI_K31_PRO_PRICE = {
  input: toPlatformCredits(2), // 16.0 credits
  inputCacheHit: toPlatformCredits(0.2), // 1.6 credits
  output: toPlatformCredits(10), // 80.0 credits
} as const;

/**
 * GLM 5.3（平台托管语义）：记录侧展示与主键为 `glm-5.3`（兼容历史 `glm-5.2` 的
 * legacy remap），实际上游为 Baseten 的 zai-org/GLM-5.3（key 用 BASETEN_API_KEY）。
 * https://www.baseten.co/library/glm-53/ ，2026-09-15）× 8 = 11.2 / 1.12 / 35.2 credits。
 */
export const isPlatformHostedGlmModel = (
  model?: string | null,
): boolean => {
  const m = asTrimmedLowercaseString(model);
  return m === PLATFORM_HOSTED_GLM_53_MODEL || m === PLATFORM_HOSTED_GLM_52_MODEL;
};
export const isPlatformHostedGlm52Model = isPlatformHostedGlmModel;
export const isPlatformHostedGlm53Model = isPlatformHostedGlmModel;

export const PLATFORM_HOSTED_GLM_PRICE = {
  input: 7.84, // 11.2 credits
  inputCacheHit: toPlatformCredits(0.14), // 1.12 credits
  output: 24.64, // 35.2 credits (35.2 = 35.2)
} as const;

/**
 * Claude 系（平台托管语义，Cloudflare Workers AI / AI Gateway 上游）。
 *
 */
export const PLATFORM_HOSTED_CLAUDE_FABLE_5_PRICE = {
  input: toPlatformCredits(10), // 80 credits
  output: toPlatformCredits(50), // 400 credits
  cachingWrite: toPlatformCredits(12.5), // 100 credits
  cachingRead: toPlatformCredits(1.0), // 8 credits
} as const;
export const PLATFORM_HOSTED_CLAUDE_OPUS_5_PRICE = {
  input: toPlatformCredits(5), // 40 credits
  output: toPlatformCredits(25), // 200 credits
  cachingWrite: toPlatformCredits(6.25), // 50 credits
  cachingRead: toPlatformCredits(0.5), // 4 credits
} as const;
export const PLATFORM_HOSTED_CLAUDE_SONNET_5_PRICE = {
  input: toPlatformCredits(2), // 16 credits
  output: toPlatformCredits(10), // 80 credits
  cachingWrite: toPlatformCredits(2.5), // 20 credits
  cachingRead: toPlatformCredits(0.2), // 1.6 credits
} as const;
export const PLATFORM_HOSTED_CLAUDE_HAIKU_45_PRICE = {
  input: toPlatformCredits(1), // 8 credits
  output: toPlatformCredits(5), // 40 credits
  cachingWrite: toPlatformCredits(1.25), // 10 credits
  cachingRead: toPlatformCredits(0.1), // 0.8 credits
} as const;

/**
 * 比 4.5（8 / 40）便宜一半。
 */
export const PLATFORM_HOSTED_CLAUDE_HAIKU_55_PRICE = {
  input: toPlatformCredits(0.5), // 4 credits
  output: toPlatformCredits(2.5), // 20 credits
  cachingWrite: toPlatformCredits(0.625), // 5 credits
  cachingRead: toPlatformCredits(0.05), // 0.4 credits
} as const;

/**
 * Claude Opus 5.5 / Fable 5.1（新一代 Claude，Cloudflare 上游），价格依据：
 */
export const PLATFORM_HOSTED_CLAUDE_OPUS_5_5_PRICE = {
  input: toPlatformCredits(4), // 32 credits
  output: toPlatformCredits(20), // 160 credits
  cachingWrite: toPlatformCredits(5), // 40 credits
  cachingRead: toPlatformCredits(0.2), // 1.6 credits
} as const;
export const PLATFORM_HOSTED_CLAUDE_FABLE_5_1_PRICE = {
  input: toPlatformCredits(10), // 80 credits
  output: toPlatformCredits(50), // 400 credits
  cachingWrite: toPlatformCredits(12.5), // 100 credits
  cachingRead: toPlatformCredits(0.25), // 2 credits
} as const;

/**
 * Claude Fable 5.2（2026-11-15 抓取实测）：
 * Cloudflare 官方模型页：https://developers.cloudflare.com/ai/models/anthropic/claude-fable-5.2/
 * 请求格式：Anthropic Messages。
 * 按 toPlatformCredits（USD × 8）换算为平台积分：
 * - input: toPlatformCredits(8) = 64 credits
 * - output: toPlatformCredits(40) = 320 credits
 * - cachingWrite: toPlatformCredits(10) = 80 credits
 * - cachingRead: toPlatformCredits(0.2) = 1.6 credits
 */
export const PLATFORM_HOSTED_CLAUDE_FABLE_5_2_PRICE = {
  input: toPlatformCredits(8), // 64 credits
  output: toPlatformCredits(40), // 320 credits
  cachingWrite: toPlatformCredits(10), // 80 credits
  cachingRead: toPlatformCredits(0.2), // 1.6 credits
} as const;

/**
 * Claude Sonnet 5.5（2026-09-28 发布）：官方价与 Sonnet 5 完全一致——
 * input → 16 credits，output → 80 credits，cachingWrite → 20 credits，
 * cachingRead → 1.6 credits。
 */
export const PLATFORM_HOSTED_CLAUDE_SONNET_5_5_PRICE = {
  input: toPlatformCredits(2), // 16 credits
  output: toPlatformCredits(10), // 80 credits
  cachingWrite: toPlatformCredits(2.5), // 20 credits
  cachingRead: toPlatformCredits(0.2), // 1.6 credits
} as const;

/**
 * GPT-6 / GPT-5.6 系（平台托管语义，OpenAI 官方 chat.completions）。
 *
 * 长上下文档（2026-10-20 owner 决定「按档浮动计价」）：平台价改为随上游长上下文档位
 * 浮动，不再按短档固定收。机制用仓库既有的 `pricingStrategy: { type: "tiered_context" }`
 * （types.ts 定义、calculatePrice / ratingResult 已在按 `usage.input_tokens` 选档），
 * tiers 只列长档，`minContext = PLATFORM_HOSTED_GPT_LONG_CONTEXT_MIN_TOKENS`
 * （272_001 ⇒ 272_000 及以下仍按基础价，272_001 起整笔请求进长档）。
 * 逐模型官方页核查结论见各价目常量注释；只有 astra / 6.1 sol / 6.1 terra / 6 luna
 * 四者在 CF 官方模型页上**列了长上下文档**，5.6 terra / 5.6 sol / 5.6 luna 的官方页
 * 只有单档。
 */
export const PLATFORM_HOSTED_GPT_6_ASTRA_PRICE = {
  input: toPlatformCredits(10), // 80 credits
  inputCacheHit: toPlatformCredits(1), // 8 credits
  cachingRead: toPlatformCredits(1), // 8 credits（CF 官方短档 cached in）
  cachingWrite: toPlatformCredits(12), // 96 credits（CF 官方短档 cache write）
  output: toPlatformCredits(50), // 400 credits
} as const;

/**
 * 平台托管 GPT-6 系长上下文档门槛：**>272K 输入 token**，即 272_001 起进长档。
 *
 * 出处（2026-10-20 核对原始页面）：OpenAI 官方模型页
 * developers.openai.com/api/docs/models/gpt-6-astra（同页规则亦见于 /gpt-6.1-sol、
 * /gpt-6-luna）原文：「Prompts with more than 272K input tokens are priced at 2x
 * input and cache rates and 1.5x output for the full request.」——注意「more than」
 * ⇒ 恰好 272_000 仍按短档，272_001 才是长档；与 calculatePrice 选档用的是
 * `contextSize >= tier.minContext` 一致，因此 minContext 取 272_001。
 * CF 官方模型页（developers.cloudflare.com/ai/models/openai/<model>/）只分别列出
 * 「Short-context / Long-context」四组美元单价，**未给阈值数值**，阈值口径以上游
 * OpenAI 官方页为准（CF 长档价目与该 2x/1.5x 规则吻合，可互相印证）。
 */
export const PLATFORM_HOSTED_GPT_LONG_CONTEXT_MIN_TOKENS = 272_001;

/**
 * GPT-6 Astra 长上下文档（CF 官方模型页 2026-10-20 核对）。
 *
 * developers.cloudflare.com/ai/models/openai/gpt-6-astra/ 明确列出四个 Long-context 价：
 * 官方规则「2x input and cache rates、1.5x output」与实际档位价一致
 */
export const PLATFORM_HOSTED_GPT_6_ASTRA_LONG_CONTEXT_PRICE = {
  input: toPlatformCredits(20), // 160 credits
  inputCacheHit: toPlatformCredits(2), // 16 credits
  cachingRead: toPlatformCredits(2), // 16 credits（CF 官方长档 cached in）
  cachingWrite: toPlatformCredits(25), // 200 credits（CF 官方长档 cache write）
  output: toPlatformCredits(75), // 600 credits
} as const;

/**
 * GPT-6.2 Astra（2026-11-17 发布，Global Standard）：
 */
export const PLATFORM_HOSTED_GPT_6_2_ASTRA_PRICE = {
  input: toPlatformCredits(8),
  inputCacheHit: toPlatformCredits(0.4),
  cachingRead: toPlatformCredits(0.4),
  cachingWrite: toPlatformCredits(10),
  output: toPlatformCredits(40),
} as const;

export const PLATFORM_HOSTED_GPT_6_2_ASTRA_LONG_CONTEXT_PRICE = {
  input: toPlatformCredits(16),
  inputCacheHit: toPlatformCredits(0.8),
  cachingRead: toPlatformCredits(0.8),
  cachingWrite: toPlatformCredits(20),
  output: toPlatformCredits(60),
} as const;

/**
 * GPT-6.2 Sol（2026-11-17 发布，Global Standard）：
 */
export const PLATFORM_HOSTED_GPT_6_2_SOL_PRICE = {
  input: toPlatformCredits(2),
  inputCacheHit: toPlatformCredits(0.1),
  cachingRead: toPlatformCredits(0.1),
  cachingWrite: toPlatformCredits(2.5),
  output: toPlatformCredits(10),
} as const;

export const PLATFORM_HOSTED_GPT_6_2_SOL_LONG_CONTEXT_PRICE = {
  input: toPlatformCredits(4),
  inputCacheHit: toPlatformCredits(0.2),
  cachingRead: toPlatformCredits(0.2),
  cachingWrite: toPlatformCredits(5),
  output: toPlatformCredits(15),
} as const;
/**
 * 历史计费价目（gpt-5.6-sol 自 2026-10-13 起是 gpt-6.1-sol 的兼容别名）：仅供读取 /
 * 审计既有 token 记录，**新调用一律按 6.1 目录价（16 / 0.8 / 20 / 80）计费**。
 * 数值保持 CF 官方短档 ×8 = 16 / 2 / 25 / 80 credits，不追溯、不重算。
 */
export const PLATFORM_HOSTED_GPT_56_SOL_PRICE = {
  input: toPlatformCredits(2), // 16 credits
  inputCacheHit: toPlatformCredits(0.25), // 2 credits
  cachingRead: toPlatformCredits(0.25), // 2 credits（CF 官方短档 cached in）
  cachingWrite: toPlatformCredits(3.125), // 25 credits（CF 官方短档 cache write）
  output: toPlatformCredits(10), // 80 credits
} as const;
export const PLATFORM_HOSTED_GPT_56_TERRA_PRICE = {
  input: toPlatformCredits(2), // 16 credits
  inputCacheHit: toPlatformCredits(0.2), // 1.6 credits
  cachingRead: toPlatformCredits(0.2), // 1.6 credits（CF 官方短档 cached in）
  cachingWrite: toPlatformCredits(2.5), // 20 credits（CF 官方短档 cache write）
  output: toPlatformCredits(12), // 96 credits
} as const;
export const PLATFORM_HOSTED_GPT_56_LUNA_PRICE = {
  input: toPlatformCredits(0.2), // 1.6 credits
  inputCacheHit: toPlatformCredits(0.02), // 0.16 credits
  cachingRead: toPlatformCredits(0.02), // 0.16 credits（CF 官方短档 cached in）
  cachingWrite: toPlatformCredits(0.25), // 2.0 credits（CF 官方短档 cache write）
  output: toPlatformCredits(1.2), // 9.6 credits
} as const;

/**
 * GPT-6 Luna（2026-09-22 随 GPT-6 Sol/Luna 上线；官方模型页
 * developers.openai.com/api/docs/models/gpt-6-luna，2026-09-23 核对）：
 * 2026-10-20 owner 决定「按档浮动计价」：CF 官方模型页
 * developers.cloudflare.com/ai/models/openai/gpt-6-luna/（2026-10-20 核对）同时列出
 * ⇒ 长档见 PLATFORM_HOSTED_GPT_6_LUNA_LONG_CONTEXT_PRICE，tiers.minContext = 272_001。
 *
 * 2026-10-13：上游切到 Cloudflare AI Gateway（Responses wire，见
 * platformHostedRoutingTable）。CF 的 canonical usage 里 input_tokens 是**总输入**
 * ＝常规输入＋cache write＋cache read（两个缓存桶是子集），且「只写不读」的首次调用
 * 只报 input_tokens_details.cache_write_tokens（cached_tokens=0）；实测两条日志
 * （run-2026-10-13T09-36-02-330Z-a61x5m / …-s1mrw7）write = 2783 / 6626，read = 0。
 * 同时显式声明后计费侧才切 canonical 4 桶（见 calculatePrice 的
 * resolvePlatformCloudflareCacheCost）。基数与短档口径不变：不加 5% 通道费；
 * 长上下文档改为按档浮动（见下方 LONG_CONTEXT 价目与模型条目的 pricingStrategy）。
 */
export const PLATFORM_HOSTED_GPT_6_LUNA_PRICE = {
  input: toPlatformCredits(0.1), // 0.8 credits
  inputCacheHit: toPlatformCredits(0.01), // 0.08 credits
  cachingRead: toPlatformCredits(0.01), // 0.08 credits（CF 官方短档 cached in）
  cachingWrite: toPlatformCredits(0.125), // 1.0 credits（CF 官方短档 cache write）
  output: toPlatformCredits(0.5), // 4.0 credits
} as const;

/**
 * GPT-6 Luna 长上下文档（CF 官方模型页 2026-10-20 核对，同页 Long-context 四组价）：
 * × 8 → 1.6 / 0.16 / 2 / 6 credits（恰为短档 2x，与官方「2x input/cache」规则一致）。
 */
export const PLATFORM_HOSTED_GPT_6_LUNA_LONG_CONTEXT_PRICE = {
  input: toPlatformCredits(0.2), // 1.6 credits
  inputCacheHit: toPlatformCredits(0.02), // 0.16 credits
  cachingRead: toPlatformCredits(0.02), // 0.16 credits（CF 官方长档 cached in）
  cachingWrite: toPlatformCredits(0.25), // 2 credits（CF 官方长档 cache write）
  output: 4.2, // 6 credits
} as const;

/**
 * GPT-6.1 Sol（2026-10-13 收进广场）：上游为 Cloudflare AI（Responses），
 * 价格取自 CF 官方模型页 developers.cloudflare.com/ai/models/openai/gpt-6.1-sol/
 * （2026-10-13 核对，fetch 记录：spill-fetchWebpage-c9b2fa37b105.log）：
 *
 * 口径（与既有 GPT 系一致，不新增算法）：
 * - 长上下文档（2026-10-20 owner 决定按档浮动）：CF 官方模型页同页列出
 *   → PLATFORM_HOSTED_GPT_6_1_SOL_LONG_CONTEXT_PRICE（32 / 1.6 / 40 / 120 credits），
 *   阈值 272K（OpenAI 官方页「more than 272K input tokens」）⇒ minContext 272_001；
 *   2026-10-13 复核 CF 官方模型页捕获（spill-fetchWebpage-c9b2fa37b105 /
 * - 不加任何 CF 通道手续费/加价（不设 5% uplift）。
 */
export const PLATFORM_HOSTED_GPT_6_1_SOL_PRICE = {
  input: toPlatformCredits(2), // 16 credits
  inputCacheHit: toPlatformCredits(0.1), // 0.8 credits
  cachingRead: toPlatformCredits(0.1), // 0.8 credits（CF 官方短档 cached in）
  cachingWrite: toPlatformCredits(2.5), // 20 credits（CF 官方短档 cache write）
  output: toPlatformCredits(10), // 80 credits
} as const;

/**
 * GPT-6.1 Sol 长上下文档（CF 官方模型页 2026-10-20 核对）：
 * × 8 → 32 / 1.6 / 40 / 120 credits（2x input&cache、1.5x output，与官方规则一致）。
 */
export const PLATFORM_HOSTED_GPT_6_1_SOL_LONG_CONTEXT_PRICE = {
  input: toPlatformCredits(4), // 32 credits
  inputCacheHit: toPlatformCredits(0.2), // 1.6 credits
  cachingRead: toPlatformCredits(0.2), // 1.6 credits（CF 官方长档 cached in）
  cachingWrite: toPlatformCredits(5), // 40 credits（CF 官方长档 cache write）
  output: toPlatformCredits(15), // 120 credits
} as const;

/**
 * GPT-6.1 Terra（2026-11-01 收进广场）：与 6.1 Sol 同代同通道，官方价约为 Sol 的一半
 * （效率档）。事实仅取 CF 官方模型页
 * developers.cloudflare.com/ai/models/openai/gpt-6.1-terra/（2026-11-01 核对）：
 * 口径与 6.1 Sol 完全一致：input/output 基数不加 5% 通道费、两个缓存桶均显式入价目
 * （计费侧 4 桶路径据此生效）；长上下文档见
 * PLATFORM_HOSTED_GPT_6_1_TERRA_LONG_CONTEXT_PRICE。
 */
export const PLATFORM_HOSTED_GPT_6_1_TERRA_PRICE = {
  input: toPlatformCredits(1), // 8 credits
  inputCacheHit: toPlatformCredits(0.05), // 0.4 credits
  cachingRead: toPlatformCredits(0.05), // 0.4 credits（CF 官方短档 cached in）
  cachingWrite: toPlatformCredits(1.25), // 10 credits（CF 官方短档 cache write）
  output: toPlatformCredits(5), // 40 credits
} as const;

/**
 * GPT-6.1 Terra 长上下文档（CF 官方模型页 2026-11-01 核对）：
 * × 8 → 16 / 0.8 / 20 / 60 credits（2x input&cache、1.5x output，与 272K 官方规则
 * 及 6.1 Sol 的档位结构一致）。
 */
export const PLATFORM_HOSTED_GPT_6_1_TERRA_LONG_CONTEXT_PRICE = {
  input: toPlatformCredits(2), // 16 credits
  inputCacheHit: toPlatformCredits(0.1), // 0.8 credits
  cachingRead: toPlatformCredits(0.1), // 0.8 credits（CF 官方长档 cached in）
  cachingWrite: toPlatformCredits(2.5), // 20 credits（CF 官方长档 cache write）
  output: toPlatformCredits(7.5), // 60 credits
} as const;

/**
 * GLM 5.3 Flash（平台托管语义）：RunInfra 独家上游，作为廉价快档（provider=nolo，
 * key 用 RUNINFRA_API_KEY）。模型 id 与 RunInfra 一致（glm-5-3-flash，无需映射）。
 * 注意：默认档强制 reasoning，但 reasoning_effort=low 可关闭（10/10 样本 reasoning
 * 输出为 0，输出 token 降到约 1/5），故 supportsReasoningEffort=true。
 */
/**
 */
export const PLATFORM_HOSTED_GLM_53_FLASH_PRICE = RUNINFRA_GLM_53_FLASH_PRICE;

export const PLATFORM_HOSTED_GLM_53_FLASH_BASETEN_PRICE = {
  input: toPlatformCredits(0.1),
  inputCacheHit: 0.168,
  output: toPlatformCredits(0.4),
} as const;

export const isPlatformHostedGlm53FlashModel = (
  model?: string | null,
): boolean => {
  const m = asTrimmedLowercaseString(model);
  return m === PLATFORM_HOSTED_GLM_53_FLASH_MODEL || m === "glm-5.3-flash";
};

/**
 * Gemini 3.8 Flash（平台托管语义）：直连 Google 官方原生 API（gemini-3.8-flash，
 * key 用 GEMINI_API_KEY / GOOGLE_API_KEY）。
 */
export const PLATFORM_HOSTED_GEMINI_38_FLASH_PRICE = {
  input: 4.2, // 6.0 credits
  output: 21, // 30.0 credits
  cachingWrite: 0.42, // 0.6 credits
  cachingRead: 0.42, // 0.6 credits
} as const;

/**
 * Gemini 2.5 Pro（平台托管语义）：直连 Google 官方原生 API（gemini-2.5-pro，
 * key 用 GEMINI_API_KEY / GOOGLE_API_KEY）。
 */
export const PLATFORM_HOSTED_GEMINI_25_PRO_PRICE = {
  input: toPlatformCredits(1.25), // 10.0 credits
  output: toPlatformCredits(5.0), // 40.0 credits
  cachingWrite: toPlatformCredits(0.3125), // 2.5 credits
  cachingRead: toPlatformCredits(0.3125), // 2.5 credits
} as const;

/**
 * Gemini 4 Argon（平台托管语义）：直连 Google 官方原生 API（gemini-4-argon，
 * key 用 GEMINI_API_KEY / GOOGLE_API_KEY）。
 * × 8 = 16.0 / 80.0 / 0.8 credits（常量保留作历史只读重放）。
 * 2026-12-01 起从平台目录撤下（由 Gemini 4 Neon 接替）：PRICING_HIDDEN_MODELS 隐藏、
 * 仅隐式缓存，无单独缓存写入价，cachingWrite 与 cachingRead 同价。
 */
export const PLATFORM_HOSTED_GEMINI_4_ARGON_PRICE = {
  input: toPlatformCredits(2.0), // 16.0 credits
  output: toPlatformCredits(10.0), // 80.0 credits
  cachingWrite: toPlatformCredits(0.1), // 0.8 credits
  cachingRead: toPlatformCredits(0.1), // 0.8 credits
} as const;

/**
 * Gemini 4 Hydrogen（平台托管语义）：直连 Google 官方原生 API（gemini-4-hydrogen，
 * key 用 GEMINI_API_KEY / GOOGLE_API_KEY）。
 * 价格来源：cloud.google.com/vertex-ai/generative-ai/pricing（核对日期 2026-11-15，Global 区域）。
 * × 8 = 12.0 / 60.0 / 15.0 / 0.6 credits。
 */
export const PLATFORM_HOSTED_GEMINI_4_HYDROGEN_PRICE = {
  input: toPlatformCredits(1.5), // 12.0 credits
  output: toPlatformCredits(7.5), // 60.0 credits
  cachingWrite: toPlatformCredits(1.875), // 15.0 credits
  cachingRead: 0.42, // 0.6 credits
} as const;

/**
 * Gemini 4 Carbon（平台托管语义）：直连 Google 官方原生 API（gemini-4-carbon，
 * key 用 GEMINI_API_KEY / GOOGLE_API_KEY）。
 * 价格来源：cloud.google.com/vertex-ai/generative-ai/pricing（核对日期 2026-11-15，Global 区域）。
 * × 8 = 32.0 / 160.0 / 1.6 credits。
 * 仅隐式缓存，无单独缓存写入价，cachingWrite 与 cachingRead 同价。
 */
export const PLATFORM_HOSTED_GEMINI_4_CARBON_PRICE = {
  input: toPlatformCredits(4.0), // 32.0 credits
  output: toPlatformCredits(20.0), // 160.0 credits
  cachingWrite: toPlatformCredits(0.2), // 1.6 credits
  cachingRead: toPlatformCredits(0.2), // 1.6 credits
} as const;

/**
 * Gemini 4 Neon（平台托管语义）：直连 Google 官方原生 API（gemini-4-neon，
 * key 用 GEMINI_API_KEY / GOOGLE_API_KEY）。
 * 数字真值在 ai/llm/geminiNeonPricing.ts：Neon 同时出现在 Google 直连目录
 * （packages/integrations/google/models.ts），两处必须报同一上游价，这里只做积分折算。
 * 仅隐式缓存（官方明示 explicit caching 不支持），无单独缓存写入价，
 * cachingWrite 与 cachingRead 同价。
 */
export const PLATFORM_HOSTED_GEMINI_4_NEON_PRICE = {
  input: toPlatformCredits(GEMINI_NEON_STANDARD_PRICE_USD.input), // 24.0 credits
  output: toPlatformCredits(GEMINI_NEON_STANDARD_PRICE_USD.output), // 120.0 credits
  cachingWrite: toPlatformCredits(GEMINI_NEON_STANDARD_PRICE_USD.cache), // 1.2 credits
  cachingRead: toPlatformCredits(GEMINI_NEON_STANDARD_PRICE_USD.cache), // 1.2 credits
} as const;

/**
 * 出图模型（平台托管语义）：记录侧 provider=nolo，实际上游分别是
 * OpenAI（gpt-image-2，key 用 OPENAI_API_KEY）与 Google 官方原生 API
 * （gemini-3.x image，key 用 GEMINI_API_KEY / GOOGLE_API_KEY）。
 * 模型 id 与上游一致，出图 tool / handler 按模型名分发，不能改名。
 * 价格沿用原 openai / google 目录中的定义。
 */
export const isPlatformHostedOpenAIImageModel = (
  model?: string | null,
): boolean =>
  asTrimmedLowercaseString(model) === PLATFORM_HOSTED_OPENAI_IMAGE_MODEL;

export const PLATFORM_HOSTED_GEMINI_IMAGE_MODELS = [
  PLATFORM_HOSTED_GEMINI_NANO_BANANA_3_MODEL,
  PLATFORM_HOSTED_GEMINI_NANO_BANANA_21_MODEL,
  PLATFORM_HOSTED_GEMINI_FLASH_LITE_IMAGE_MODEL,
  PLATFORM_HOSTED_GEMINI_FLASH_IMAGE_MODEL,
  PLATFORM_HOSTED_GEMINI_PRO_IMAGE_MODEL,
] as const;

export const isPlatformHostedGeminiImageModel = (
  model?: string | null,
): boolean =>
  PLATFORM_HOSTED_GEMINI_IMAGE_MODELS.some(
    (m) => asTrimmedLowercaseString(model) === m,
  );

export const isPlatformHostedImageModel = (model?: string | null): boolean =>
  isPlatformHostedOpenAIImageModel(model) ||
  isPlatformHostedGeminiImageModel(model);

const PLATFORM_HOSTED_IMAGE_ASPECT_RATIOS: NonNullable<
  Model["supportedAspectRatios"]
> = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];

const PLATFORM_HOSTED_IMAGE_SIZES: ImageSizeKey[] = ["1K", "2K", "4K"];

const createPlatformHostedGeminiImageModel = ({
  name,
  displayName,
  inputPrice,
  outputPrice,
  imageTokenPricePerMillion,
  imageOutputTokenEstimateBySize,
  pricePerImage,
  maxOutputTokens,
  contextWindow,
  imageGenerationWaitTimeSeconds,
  imageGenerationProfiles,
  supportedImageSizes,
}: {
  name: string;
  displayName: string;
  inputPrice: number;
  outputPrice: number;
  imageTokenPricePerMillion?: number;
  imageOutputTokenEstimateBySize?: NonNullable<
    Model["imageOutputTokenEstimateBySize"]
  >;
  pricePerImage?: number;
  maxOutputTokens: number;
  contextWindow: number;
  imageGenerationWaitTimeSeconds?: Model["imageGenerationWaitTimeSeconds"];
  imageGenerationProfiles?: Model["imageGenerationProfiles"];
  supportedImageSizes?: string[];
}) => ({
  name,
  displayName,
  hasVision: true,
  hasImageOutput: true,
  supportsImageOutput: true,
  supportsImageConfig: true,
  requiresImageModalities: true,
  defaultModalities: ["image", "text"] as NonNullable<
    Model["defaultModalities"]
  >,
  supportedAspectRatios: PLATFORM_HOSTED_IMAGE_ASPECT_RATIOS,
  supportedImageSizes: supportedImageSizes ?? PLATFORM_HOSTED_IMAGE_SIZES,
  price: {
    input: inputPrice,
    output: outputPrice,
  },
  imageTokenPricePerMillion,
  imageOutputTokenEstimateBySize,
  pricePerImage,
  maxOutputTokens,
  contextWindow,
  imageGenerationWaitTimeSeconds,
  imageGenerationProfiles,
  supportsTool: false,
});

/**
 * MiMo V2.6 系（平台托管语义）：记录侧 provider=nolo，实际上游是小米官方按量计费
 * API（api.xiaomimimo.com，OpenAI 兼容 chat.completions，key 用 MIMO_API_KEY）。
 * 模型 id 与上游一致，直传不做 remap。
 *
 * 7.14 汇率下逐项一致），经 toCnyCredits（×1.1）计入积分：
 *   flash       ¥1.00 / ¥2.00   / 缓存命中 ¥0.02
 *   pro         ¥3.00 / ¥6.00   / 缓存命中 ¥0.025
 *   ultraspeed  ¥30.00 / ¥60.00 / 缓存命中 ¥0.25
 * 缓存命中价不是笔误：pro / ultraspeed 的命中价是 input 的 0.83%（与官方 Token
 * Plan 的 Credits 折算比 2.5:300 一致），flash 是 2%（Token Plan 2:100）。
 */
export const PLATFORM_HOSTED_MIMO_MODELS = [
  PLATFORM_HOSTED_MIMO_FLASH_MODEL,
  PLATFORM_HOSTED_MIMO_PRO_MODEL,
  PLATFORM_HOSTED_MIMO_PRO_ULTRASPEED_MODEL,
] as const;

export const isPlatformHostedMimoModel = (model?: string | null): boolean => {
  const m = asTrimmedLowercaseString(model);
  return PLATFORM_HOSTED_MIMO_MODELS.includes(m as any);
};

/**
 * 平台托管（nolo / legacy ollama-cloud / deepseek）路径上的 MiMo 模型判定。
 *
 * MiMo 的 `thinking` 在上游默认 enabled，平台在未显式开启思考时要补
 * `{type:"disabled"}`；这个 quirk 原先只看 provider=mimo / xiaomimimo.com 端点，
 * 平台托管路径的记录 provider 是 "nolo"、也没有 customProviderUrl，会整条漏掉。
 * 三条出口（server loop / 本地 runtime / 本地 proxy body）共用这一份判据。
 */
export const isPlatformMimoProviderModel = (
  provider?: string | null,
  model?: string | null,
): boolean =>
  isPlatformManagedProvider(provider) && isPlatformHostedMimoModel(model);

export const PLATFORM_HOSTED_MIMO_FLASH_PRICE = {
  input: toCnyCredits(1), // ¥1.00
  inputCacheHit: toCnyCredits(0.02), // ¥0.02
  output: toCnyCredits(2), // ¥2.00
} as const;

export const PLATFORM_HOSTED_MIMO_PRO_PRICE = {
  input: toCnyCredits(3), // ¥3.00
  inputCacheHit: toCnyCredits(0.025), // ¥0.025
  output: toCnyCredits(6), // ¥6.00
} as const;

export const PLATFORM_HOSTED_MIMO_PRO_ULTRASPEED_PRICE = {
  input: toCnyCredits(30), // ¥30.00
  inputCacheHit: toCnyCredits(0.25), // ¥0.25
  output: toCnyCredits(60), // ¥60.00
} as const;

/**
 * DeepSeek V4 peak/off-peak pricing.
 * 官方价为人民币（¥/1M tokens），经 toCnyCredits 加价后计入积分。
 * 括号内为官方原价。
 */
// 官方 2026-09-10 12:00 起降价：高峰 ¥2/¥0.04/¥8，空闲 ¥1/¥0.02/¥4。
export const PLATFORM_HOSTED_DEEPSEEK_FLASH_PEAK_PRICE = {
  input: toCnyCredits(2), // ¥2
  inputCacheHit: toCnyCredits(0.04), // ¥0.04
  output: toCnyCredits(8), // ¥8
} as const;

export const PLATFORM_HOSTED_DEEPSEEK_FLASH_OFF_PEAK_PRICE = {
  input: toCnyCredits(1), // ¥1
  inputCacheHit: toCnyCredits(0.02), // ¥0.02
  output: toCnyCredits(4), // ¥4
} as const;

// 官方 2026-09-14 宣布之后继续提供 V4 Pro，计费不变：
// 高峰 ¥9 / ¥0.30(缓存命中) / ¥27，空闲减半 ¥4.5 / ¥0.15 / ¥13.5（每 1M tokens）。
export const PLATFORM_HOSTED_DEEPSEEK_PRO_PEAK_PRICE = {
  input: toCnyCredits(9), // ¥9
  inputCacheHit: toCnyCredits(0.3), // ¥0.30
  output: toCnyCredits(27), // ¥27
} as const;

export const PLATFORM_HOSTED_DEEPSEEK_PRO_OFF_PEAK_PRICE = {
  input: toCnyCredits(4.5), // ¥4.5
  inputCacheHit: toCnyCredits(0.15), // ¥0.15
  output: toCnyCredits(13.5), // ¥13.5
} as const;

/** 已并入 deepseek-flash 计费的旧名（官方仍接受但按 flash 计费）。 */
export const PLATFORM_HOSTED_LEGACY_DEEPSEEK_MODELS = [
  "deepseek-v4-flash",
  "deepseek-v4-flash-vision-exp",
] as const;

export const isDeepSeekOffPeakBeijingTime = (nowMs = Date.now()): boolean => {
  // 旧实现只按北京钟点判断（00:00-08:00 为低谷），缺少星期维度，导致周末白天
  // 误按高峰计费。这里改用 +8h 后的 UTC 读取"北京日期/星期/小时"，确保星期与
  // 小时都取自北京时间。北京无夏令时（全年 UTC+8），该移位是精确的。
  const beijing = new Date(nowMs + 8 * 60 * 60 * 1000);
  const beijingDay = beijing.getUTCDay(); // 0=周日, 6=周六
  const beijingHour = beijing.getUTCHours();

  // 官方 2026-08-23（周日）00:00 起：周末（周六/周日）全天不再区分峰谷，
  // 统一按低谷价收费，故周末任何时刻都算低谷。
  if (beijingDay === 0 || beijingDay === 6) return true;

  // 工作日高峰时段为北京时间 9:00-12:00、14:00-18:00，其余为空闲时段；
  // 空闲时段价格 = 高峰价格的一半。
  const isPeakWindow =
    (beijingHour >= 9 && beijingHour < 12) ||
    (beijingHour >= 14 && beijingHour < 18);
  return !isPeakWindow;
};

export const getPlatformHostedDeepSeekV4Price = (
  model?: string | null,
  nowMs = Date.now(),
) => {
  const isOffPeak = isDeepSeekOffPeakBeijingTime(nowMs);
  // pro 与 flash 官方价不同（pro 更贵）；legacy flash 旧名按 flash 计费。
  if (asTrimmedLowercaseString(model) === PLATFORM_HOSTED_DEEPSEEK_PRO_MODEL) {
    return isOffPeak
      ? PLATFORM_HOSTED_DEEPSEEK_PRO_OFF_PEAK_PRICE
      : PLATFORM_HOSTED_DEEPSEEK_PRO_PEAK_PRICE;
  }
  return isOffPeak
    ? PLATFORM_HOSTED_DEEPSEEK_FLASH_OFF_PEAK_PRICE
    : PLATFORM_HOSTED_DEEPSEEK_FLASH_PEAK_PRICE;
};

export const getPlatformHostedDeepSeekPrice = getPlatformHostedDeepSeekV4Price;

export const isPlatformHostedDeepSeekModel = (
  model?: string | null,
): boolean => {
  const m = asTrimmedLowercaseString(model);
  return (
    m === PLATFORM_HOSTED_DEEPSEEK_FLASH_MODEL ||
    m === PLATFORM_HOSTED_DEEPSEEK_PRO_MODEL ||
    PLATFORM_HOSTED_LEGACY_DEEPSEEK_MODELS.includes(m as any)
  );
};

export const isPlatformHostedDeepseekModel = isPlatformHostedDeepSeekModel;
export const isPlatformHostedDeepSeekV4Model = isPlatformHostedDeepSeekModel;
export const isPlatformHostedDeepseekFlashModel = isPlatformHostedDeepSeekModel;

export const PLATFORM_HOSTED_DEEPSEEK_CHAT_COMPLETIONS_URL =
  "https://api.deepseek.com/chat/completions";
export const PLATFORM_HOSTED_DEEPSEEK_RESPONSES_URL =
  "https://api.deepseek.com/responses";

export type PlatformDeepseekFlashRoutePlan =
  | { kind: "configured" }
  | { kind: "missing_key" }
  | {
      kind: "hosted";
      primaryProvider: "nolo";
      credentialProvider: "deepseek";
      wire: "responses";
    };

export const isPlatformDeepseekHosted = (
  provider?: string | null,
  model?: string | null,
): boolean => {
  if (!isPlatformHostedDeepseekModel(model)) return false;
  const p = asTrimmedLowercaseString(provider);
  return (
    p === "nolo" ||
    p === "ollama-cloud" ||
    p === "deepseek"
  );
};

const isPlatformDefaultDeepseekResponsesEndpoint = (
  endpoint?: string | null,
): boolean => {
  if (!endpoint || !endpoint.trim()) return false;
  const normalized = endpoint.split(/[?#]/)[0].replace(/\/+$/, "").toLowerCase();
  return (
    normalized ===
    PLATFORM_HOSTED_DEEPSEEK_RESPONSES_URL.split(/[?#]/)[0]
      .replace(/\/+$/, "")
      .toLowerCase()
  );
};

export const resolvePlatformDeepseekRoute = (args: {
  provider?: string | null;
  model?: string | null;
  endpoint?: string | null;
  isCustomApi: boolean;
  hasExplicitCredential: boolean;
  hasDeepseekKey: boolean;
}): PlatformDeepseekFlashRoutePlan => {
  const usesResponsesApi =
    typeof args.endpoint === "string" &&
    /\/responses(?:[/?#]|$)/i.test(args.endpoint) &&
    !isPlatformDefaultDeepseekResponsesEndpoint(args.endpoint);
  const eligible =
    isPlatformDeepseekHosted(args.provider, args.model) &&
    !usesResponsesApi &&
    !args.isCustomApi &&
    !args.hasExplicitCredential;

  if (!eligible) return { kind: "configured" };
  if (args.hasDeepseekKey) {
    return {
      kind: "hosted",
      primaryProvider: "nolo",
      credentialProvider: "deepseek",
      wire: "responses",
    };
  }
  return { kind: "missing_key" };
};

export const resolvePlatformDeepseekFlashRoute = resolvePlatformDeepseekRoute;

/** DeepSeek Flash 默认走官方 Responses；官方 key 缺失时保留 Lithos 通路。 */

/** LithosAI OpenAI 兼容端点（平台服务器持有 LITHOS_API_KEY）。 */
export const LITHOS_DEEPSEEK_FLASH_BASE_URL = "https://api.lithosai.cloud/v1";
export const LITHOS_DEEPSEEK_FLASH_CHAT_COMPLETIONS_URL =
  `${LITHOS_DEEPSEEK_FLASH_BASE_URL}/chat/completions`;
/** LithosAI 侧的上游模型 id（与 Baseten 兜底线的同名 id 不是一家，勿混）。 */
export const LITHOS_DEEPSEEK_FLASH_UPSTREAM_MODEL =
  "deepseek-ai/DeepSeek-V4.1-Flash";

/** flash 线（deepseek-flash + legacy 别名）；deepseek-v4-pro 不在内——pro 恒官方。 */
export const isPlatformHostedDeepSeekFlashLine = (
  model?: string | null,
): boolean => {
  const m = asTrimmedLowercaseString(model);
  return (
    m === PLATFORM_HOSTED_DEEPSEEK_FLASH_MODEL ||
    PLATFORM_HOSTED_LEGACY_DEEPSEEK_MODELS.includes(m as any)
  );
};

export type DeepseekFlashUpstreamChoice = "official" | "lithos";

/**
 * chat proxy / server agentRun / key 预检共用选择：官方优先，缺官方 key 才选 Lithos。
 * 会话 pin 与已选 Lithos 的故障回落仍由调用点处理；不改变模型或计费身份。
 */
export const selectDeepseekFlashUpstream = (args: {
  model?: string | null;
  hasLithosKey: boolean;
  hasOfficialKey: boolean;
}): DeepseekFlashUpstreamChoice => {
  if (!isPlatformHostedDeepSeekFlashLine(args.model)) return "official";
  if (args.hasOfficialKey || !args.hasLithosKey) return "official";
  return "lithos";
};

/**
 * Lithos 主路错误 → 回落官方（fail-open）。含 402（余额耗尽，必须回落，
 * 不能把平台默认档打成不可用）与 429/5xx；比官方主路多挂 402。
 */
export const PLATFORM_HOSTED_DEEPSEEK_LITHOS_FALLBACK_STATUSES = [
  402, 408, 429, 500, 502, 503, 504,
] as const;

/**
 * 目录用「发布 / 上架时间」毫秒值（喂 Model.releasedAtMs，见 ai/llm/types）。
 *
 * 一律走 Date.UTC：`Date.parse("2026-09-28")` 会按**本地时区**午夜解析，同一常量
 * 在 UTC+8 与 UTC 机器上差 8 小时，跨时区 CI / 客户端会漂成前一天，新鲜度打分随之抖动。
 * month 取自然月 1..12，内部转 0 基，省掉调用处「9 月写成 8」这类错误。
 */
const catalogReleasedAt = (year: number, month: number, day: number): number =>
  Date.UTC(year, month - 1, day);

/**
 * 平台托管模型目录（客户端/价格页/广场的唯一来源）。
 *
 * 显式标注 `Model[]`：目录条目要提供 `releasedAtMs`（新鲜度）与 `featuredRank`
 * （运营置顶）这两个**可选**目录字段，未标注时数组元素类型由字面量推断，
 * 消费方（价格页/排序真值）拿不到这两个字段的类型信息。
 */
export const platformHostedModels: Model[] = [
  {
    // Kimi K3.1 Pro（2026-11-18 上架，接替 K3）：Baseten 上游、1M 上下文。
    // K3 / K2.6 已从**上架目录**撤下：下架 ≠ 删除，两者常量、价格与 routing
    // 条目保留，供存量 agent/消息记录继续解析上游并计价。
    name: PLATFORM_HOSTED_KIMI_K31_PRO_MODEL,
    displayName: "Kimi K3.1 Pro",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_KIMI_K31_PRO_PRICE },
    maxOutputTokens: 262144,
    contextWindow: 1_000_000,
    supportsTool: true,
    supportsReasoningEffort: true,
    // 客户端版本闸门第 1 层（目录标注）：随模型列表下发，新客户端据此置灰 +
    // 提示升级。真值在 platformHostedRoutingTable（见
    // platformHosted.clientVersionGate.test.ts 的目录↔路由表对齐断言）。
    // 与 K3 同闸门：家族共享同一组 body quirk（见 providerBodyCompatibility）。
    minClientVersion: PLATFORM_HOSTED_KIMI_K3_MIN_CLIENT_VERSION,
  },
  {
    name: PLATFORM_HOSTED_GLM_53_MODEL,
    displayName: "GLM 5.3",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_GLM_PRICE },
    maxOutputTokens: 131072,
    contextWindow: 1_050_000,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  {
    name: PLATFORM_HOSTED_GEMINI_38_FLASH_MODEL,
    displayName: "Gemini 3.8 Flash",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_GEMINI_38_FLASH_PRICE },
    maxOutputTokens: 65536,
    contextWindow: 1_048_576,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  // Gemini 4 Argon 已从**上架目录**撤下（2026-12-01，接替者为 Gemini 4 Neon）：
  // 下架 ≠ 删除，PLATFORM_HOSTED_GEMINI_4_ARGON_PRICE 与 routing 条目保留，供存量
  // agent/消息记录继续解析上游并计价（PLATFORM_MODEL_ALIASES 透明映射到 Neon）。
  {
    name: PLATFORM_HOSTED_GEMINI_4_HYDROGEN_MODEL,
    displayName: "Gemini 4 Hydrogen",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_GEMINI_4_HYDROGEN_PRICE },
    maxOutputTokens: 65536,
    contextWindow: 1_048_576,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  {
    name: PLATFORM_HOSTED_GEMINI_4_CARBON_MODEL,
    displayName: "Gemini 4 Carbon",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_GEMINI_4_CARBON_PRICE },
    maxOutputTokens: 32768,
    contextWindow: 1_048_576,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  {
    // 官方规格（aistudio.google.com/docs/models/gemini-4-neon，2026-11-19 核对）：
    // 上下文 1,048,576（输入输出合计）；同步最大输出 65,536（long decode 可到 1M，
    // 平台按同步默认值登记）；输入 Text/Image/Video/Audio/PDF，输出 Text；
    // thinking 支持 low/medium/high/xhigh。
    name: PLATFORM_HOSTED_GEMINI_4_NEON_MODEL,
    displayName: "Gemini 4 Neon",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_GEMINI_4_NEON_PRICE },
    maxOutputTokens: 65536,
    contextWindow: 1_048_576,
    supportsTool: true,
    supportsReasoningEffort: true,
    serviceTierPriceMultipliers: { ...GEMINI_NEON_SERVICE_TIER_MULTIPLIERS },
  },
  {
    name: PLATFORM_HOSTED_DEEPSEEK_FLASH_MODEL,
    displayName: "DeepSeek Flash",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_DEEPSEEK_FLASH_PEAK_PRICE },
    peakPrice: { ...PLATFORM_HOSTED_DEEPSEEK_FLASH_PEAK_PRICE },
    offPeakPrice: { ...PLATFORM_HOSTED_DEEPSEEK_FLASH_OFF_PEAK_PRICE },
    maxOutputTokens: 384_000,
    contextWindow: 1_000_000,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  {
    name: PLATFORM_HOSTED_DEEPSEEK_PRO_MODEL,
    displayName: "DeepSeek V4 Pro",
    hasVision: false,
    price: { ...PLATFORM_HOSTED_DEEPSEEK_PRO_PEAK_PRICE },
    peakPrice: { ...PLATFORM_HOSTED_DEEPSEEK_PRO_PEAK_PRICE },
    offPeakPrice: { ...PLATFORM_HOSTED_DEEPSEEK_PRO_OFF_PEAK_PRICE },
    // 官方「输出长度 最大 384K」= 384_000（与 flash 条目同口径，非 384×1024）
    maxOutputTokens: 384_000,
    contextWindow: 1_000_000,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  {
    name: PLATFORM_HOSTED_GLM_53_FLASH_MODEL,
    displayName: "GLM 5.3 Flash",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_GLM_53_FLASH_PRICE },
    maxOutputTokens: 98304,
    contextWindow: 1_048_576,
    supportsTool: true,
    supportsReasoningEffort: true,
    minClientVersion: PLATFORM_HOSTED_GLM_53_FLASH_MIN_CLIENT_VERSION,
  },
  // MiMo V2.6 系（小米官方按量计费 API，key 用 MIMO_API_KEY）：1M 上下文、
  // 最大输出 128K、原生多模态输入（文本/图/音/视频）、函数调用与深度思考。
  // 能力值来源：mimo.mi.com 模型列表页 + 官方模型目录（max_output_length
  // 131072、context 1048576、input_modalities 含 image/audio/video），2026-09-21。
  {
    name: PLATFORM_HOSTED_MIMO_FLASH_MODEL,
    displayName: "MiMo V2.6 Flash",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_MIMO_FLASH_PRICE },
    maxOutputTokens: 131_072,
    contextWindow: 1_048_576,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  {
    name: PLATFORM_HOSTED_MIMO_PRO_MODEL,
    displayName: "MiMo V2.6 Pro",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_MIMO_PRO_PRICE },
    maxOutputTokens: 131_072,
    contextWindow: 1_048_576,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  {
    name: PLATFORM_HOSTED_MIMO_PRO_ULTRASPEED_MODEL,
    displayName: "MiMo V2.6 Pro Ultraspeed",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_MIMO_PRO_ULTRASPEED_PRICE },
    maxOutputTokens: 131_072,
    contextWindow: 1_048_576,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  // Claude 系（Cloudflare Workers AI 上游）：全面支持 5m TTL 缓存写入与命中读取
  // （cachingWrite / cachingRead）；官方 API 统一按 Anthropic Messages 协议暴露。
  //
  // ⚠️ 2026-10-18：上一代 Sonnet 5 / Opus 5 / Fable 5 已从**上架目录**撤下（新装
  // 客户端不再看到）。下架 ≠ 删除：对应的 PLATFORM_HOSTED_CLAUDE_SONNET_5_PRICE /
  // OPUS_5 / FABLE_5 价格常量与 routing 条目一律保留，供存量 agent/消息记录继续
  // 解析上游并计价，绝不因目录下架而让历史记录解析失败。
  // Claude Haiku 4.5 已从**上架目录**撤下（2026-11-18，接替者为 Haiku 5.5）：
  // 下架 ≠ 删除，PLATFORM_HOSTED_CLAUDE_HAIKU_45_PRICE 与 routing 条目保留，
  // 供存量 agent/消息记录继续解析上游并计价。
  {
    // Claude Haiku 5.5（2026-10-18）：接替 4.5，官方 1M 上下文。
    name: PLATFORM_HOSTED_CLAUDE_HAIKU_55_MODEL,
    displayName: "Claude Haiku 5.5",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_CLAUDE_HAIKU_55_PRICE },
    maxOutputTokens: 8192,
    contextWindow: 1_000_000,
    supportsTool: false,
  },
  {
    // Claude Opus 5.5（2026-09-22 发布）：官方 1M 上下文 / 128K 输出。
    name: PLATFORM_HOSTED_CLAUDE_OPUS_5_5_MODEL,
    displayName: "Claude Opus 5.5",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_CLAUDE_OPUS_5_5_PRICE },
    // 2026-09-22 发布（出处：本条目注释与上方 PLATFORM_HOSTED_CLAUDE_OPUS_5_5_PRICE 注释）。
    releasedAtMs: catalogReleasedAt(2026, 9, 22),
    maxOutputTokens: 128_000,
    contextWindow: 1_000_000,
    supportsTool: false,
  },
  // Claude Fable 5.1 已从**上架目录**撤下（2026-11-18，接替者为 Fable 5.2）：
  // 下架 ≠ 删除，PLATFORM_HOSTED_CLAUDE_FABLE_5_1_PRICE 与 routing 条目保留，
  // 供存量 agent/消息记录继续解析上游并计价。
  {
    // Claude Fable 5.2：CF 官方文档规格 1M 上下文、最高 128K 输出 tokens。
    // https://developers.cloudflare.com/ai/models/anthropic/claude-fable-5.2/
    name: PLATFORM_HOSTED_CLAUDE_FABLE_5_2_MODEL,
    displayName: "Claude Fable 5.2",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_CLAUDE_FABLE_5_2_PRICE },
    // 2026-11-15：CF 官方文档未注明 Fable 5.2 的官方发布日，此值按当次抓取实测日暂填
    // （照 5.1 做法标注来源不确定）。拿到官方日期后请以官方为准替换。
    releasedAtMs: catalogReleasedAt(2026, 11, 15),
    maxOutputTokens: 128_000,
    contextWindow: 1_000_000,
    supportsTool: false,
  },
  {
    // Claude Sonnet 5.5（2026-09-28 发布）：官方价与 Sonnet 5 相同
    name: PLATFORM_HOSTED_CLAUDE_SONNET_5_5_MODEL,
    displayName: "Claude Sonnet 5.5",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_CLAUDE_SONNET_5_5_PRICE },
    // 2026-09-28 发布（出处：本条目注释与 PLATFORM_HOSTED_CLAUDE_SONNET_5_5_PRICE 注释）。
    releasedAtMs: catalogReleasedAt(2026, 9, 28),
    maxOutputTokens: 128_000,
    contextWindow: 1_000_000,
    supportsTool: false,
  },
  // GPT-6 / GPT-5.6 系：OpenAI 官方 chat.completions，平台价按短上下文价目。
  {
    name: PLATFORM_HOSTED_GPT_6_2_ASTRA_MODEL,
    displayName: "GPT-6.2 Astra",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_GPT_6_2_ASTRA_PRICE },
    pricingStrategy: {
      type: "tiered_context",
      tiers: [
        {
          minContext: PLATFORM_HOSTED_GPT_LONG_CONTEXT_MIN_TOKENS,
          price: { ...PLATFORM_HOSTED_GPT_6_2_ASTRA_LONG_CONTEXT_PRICE },
        },
      ],
    },
    releasedAtMs: catalogReleasedAt(2026, 11, 17),
    maxOutputTokens: 128_000,
    contextWindow: 1_050_000,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  {
    name: PLATFORM_HOSTED_GPT_6_2_SOL_MODEL,
    displayName: "GPT-6.2 Sol",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_GPT_6_2_SOL_PRICE },
    pricingStrategy: {
      type: "tiered_context",
      tiers: [
        {
          minContext: PLATFORM_HOSTED_GPT_LONG_CONTEXT_MIN_TOKENS,
          price: { ...PLATFORM_HOSTED_GPT_6_2_SOL_LONG_CONTEXT_PRICE },
        },
      ],
    },
    releasedAtMs: catalogReleasedAt(2026, 11, 17),
    maxOutputTokens: 128_000,
    contextWindow: 1_050_000,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  {
    name: PLATFORM_HOSTED_GPT_6_ASTRA_MODEL,
    displayName: "GPT-6 Astra",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_GPT_6_ASTRA_PRICE },
    // 长上下文档（>272K 输入）按档浮动：上游 CF 官方长档价 ×8。
    pricingStrategy: {
      type: "tiered_context",
      tiers: [
        {
          minContext: PLATFORM_HOSTED_GPT_LONG_CONTEXT_MIN_TOKENS,
          price: { ...PLATFORM_HOSTED_GPT_6_ASTRA_LONG_CONTEXT_PRICE },
        },
      ],
    },
    maxOutputTokens: 128_000,
    contextWindow: 1_050_000,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  {
    // GPT-6 Luna：官方 1.05M 上下文 / 128k 输出 / 文本+图像输入、文本输出 /
    // reasoning effort none-max（默认 medium）；官方 Chat Completions 端点在
    // reasoning_effort=none 时支持 function calling（与 astra 同线）。
    name: PLATFORM_HOSTED_GPT_6_LUNA_MODEL,
    displayName: "GPT-6 Luna",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_GPT_6_LUNA_PRICE },
    pricingStrategy: {
      type: "tiered_context",
      tiers: [
        {
          minContext: PLATFORM_HOSTED_GPT_LONG_CONTEXT_MIN_TOKENS,
          price: { ...PLATFORM_HOSTED_GPT_6_LUNA_LONG_CONTEXT_PRICE },
        },
      ],
    },
    // 2026-09-22 随 GPT-6 Sol/Luna 上线（出处：PLATFORM_HOSTED_GPT_6_LUNA_PRICE 注释）。
    releasedAtMs: catalogReleasedAt(2026, 9, 22),
    maxOutputTokens: 128_000,
    contextWindow: 1_050_000,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  // GPT-6.1 Sol 已从**上架目录**撤下（2026-12-01，接替者为 GPT-6.2 Sol）：
  // 下架 ≠ 删除，PLATFORM_HOSTED_GPT_6_1_SOL_PRICE / 长档价目与 routing 条目保留，
  // 供存量 agent/消息记录继续解析上游并计价（PLATFORM_MODEL_ALIASES 透明映射到 6.2）。
  {
    // GPT-6.1 Terra（2026-11-01 收进广场，上游 Cloudflare AI Responses）：
    // 事实仅取 CF 官方模型页（developers.cloudflare.com/ai/models/openai/gpt-6.1-terra/，
    // 2026-11-01 核对）：上下文 1,050,000 tokens；请求格式 Responses / Chat Completions；
    // 官方示例使用 reasoning.effort（→ supportsReasoningEffort）；价格见
    // PLATFORM_HOSTED_GPT_6_1_TERRA_PRICE。
    // hasVision：官方页模型描述明写「visual reasoning」「match product photos to catalog
    // entries / interpret technical drawings」= 官方声明了图像理解，故为 true（有文字依据，
    // 不是猜测；与 6.1 Sol 的 false 是按同一口径——Sol 页无任何视觉声明）。
    // 同 6.1 Sol：官方页无模型级 tools 能力与 max output 声明 → 不声明 supportsTool、
    // 不填 maxOutputTokens（沿用缺省，不猜数值）。
    name: PLATFORM_HOSTED_GPT_6_1_TERRA_MODEL,
    displayName: "GPT-6.1 Terra",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_GPT_6_1_TERRA_PRICE },
    pricingStrategy: {
      type: "tiered_context",
      tiers: [
        {
          minContext: PLATFORM_HOSTED_GPT_LONG_CONTEXT_MIN_TOKENS,
          price: { ...PLATFORM_HOSTED_GPT_6_1_TERRA_LONG_CONTEXT_PRICE },
        },
      ],
    },
    // 2026-11-01 收进广场（= 平台上架日）：CF 官方页未给发布日，故不冒称发布日。
    releasedAtMs: catalogReleasedAt(2026, 11, 1),
    contextWindow: 1_050_000,
    supportsReasoningEffort: true,
  },
  // gpt-5.6 系列（2026-11 全部下架）：旧 id 均已是指向 6.x 的兼容别名（PLATFORM_MODEL_ALIASES：
  // gpt-5.6-sol → gpt-6.1-sol、gpt-5.6-terra → gpt-6.1-terra、gpt-5.6-luna → gpt-6-luna），
  // 不再作为可选商品上架；平台托管请求透明落到 6.x 对应模型的上游与目录价。
  // 旧价目常量 PLATFORM_HOSTED_GPT_56_*_PRICE 保留给历史记录只读重放（不追溯）。
  {
    name: PLATFORM_HOSTED_GROK_4_6_MODEL,
    displayName: "Grok 4.6",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_GROK_PRICE },
    maxOutputTokens: 100_000,
    contextWindow: 500000,
    supportsTool: true,
  },
  {
    // Meta Muse Ember 1.1（2026-12-08 发布，上游 Cloudflare AI Chat Completions）：
    // 官方规格（dev.meta.ai/docs/muse-ember & developers.cloudflare.com/ai/models/meta/muse-ember-1.1/，
    // 2026-12-09 核对）：1,048,576 上下文 / 524,288 最大输出 / 文本+图+音视频+PDF 输入 /
    // 工具调用 / reasoning effort minimal-max（默认 max）。
    name: PLATFORM_HOSTED_MUSE_EMBER_1_1_MODEL,
    displayName: "Muse Ember 1.1",
    endpointKey: "responses",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_MUSE_EMBER_1_1_PRICE },
    releasedAtMs: catalogReleasedAt(2026, 12, 8),
    maxOutputTokens: 524_288,
    contextWindow: 1_048_576,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  {
    // MiniMax M4（2026-12-03 发布，上游 Cloudflare AI Chat Completions）：
    // 官方规格（developers.cloudflare.com/ai/models/minimax/m4/，2026-12-09 核对）：
    // 1,000,000 上下文 / 512,000 最大输出 / 文本+图像+视频输入 / 工具调用 /
    // 始终推理，支持 5 档 reasoning_effort（low/medium/high/xhigh/max，默认 max）。
    name: PLATFORM_HOSTED_MINIMAX_M4_MODEL,
    displayName: "MiniMax M4",
    hasVision: true,
    price: { ...PLATFORM_HOSTED_MINIMAX_M4_PRICE },
    releasedAtMs: catalogReleasedAt(2026, 12, 3),
    maxOutputTokens: 512_000,
    contextWindow: 1_000_000,
    supportsTool: true,
    supportsReasoningEffort: true,
  },
  {
    name: PLATFORM_HOSTED_OPENAI_IMAGE_MODEL,
    displayName: "GPT Image 2",
    endpointKey: "responses",
    hasVision: true,
    hasImageOutput: true,
    supportsImageOutput: true,
    supportsTool: false,
    contextWindow: 128_000,
    maxOutputTokens: 32_768,
    price: { input: 40, output: 0, inputCacheHit: 10 },
    pricePerImage: undefined, // Dynamic cost via imageTokenPricePerMillion and quality/size
    imageTokenPricePerMillion: 240,
    // Official GPT Image 2 output estimates from the OpenAI image guide:
    imageOutputTokenEstimateBySize: {
      "1K": { low: 200, medium: 1766, high: 7033 },
      "2K": { low: 166, medium: 1366, high: 5500 },
      "4K": { low: 166, medium: 1366, high: 5500 },
    },
  },
  createPlatformHostedGeminiImageModel({
    name: PLATFORM_HOSTED_GEMINI_PRO_IMAGE_MODEL,
    displayName: "Nano Banana Pro (Gemini 3 Pro Image Preview)",
    inputPrice: 16,
    outputPrice: 96,
    imageTokenPricePerMillion: 960,
    imageOutputTokenEstimateBySize: {
      "1K": 1120,
      "2K": 1120,
      "4K": 2000,
    },
    maxOutputTokens: 8192,
    contextWindow: 65536,
    imageGenerationWaitTimeSeconds: {
      min: 25,
      max: 60,
    },
    imageGenerationProfiles: [
      {
        key: "speed",
        label: "速度优先",
        imageModel: "gemini-nano-banana-2.1",
        waitTimeSeconds: {
          min: 10,
          max: 25,
        },
      },
      {
        key: "quality",
        label: "质量优先",
        imageModel: "gemini-3-pro-image",
        waitTimeSeconds: {
          min: 25,
          max: 60,
        },
      },
    ],
  }),
  // Nano Banana 3（gemini-nano-banana-3）：2026-12 GA，与 2.1 同价，新增原生透明底、
  // SVG_LAYERING 分层矢量、Interactions API 有状态连续编辑与 8K 输出。
  createPlatformHostedGeminiImageModel({
    name: PLATFORM_HOSTED_GEMINI_NANO_BANANA_3_MODEL,
    displayName: "Nano Banana 3 (Gemini Image)",
    inputPrice: 12,
    outputPrice: 60,
    imageTokenPricePerMillion: 240,
    imageOutputTokenEstimateBySize: {
      "1K": 1120,
      "2K": 1680,
      "4K": 3780,
      "8K": 11340,
    },
    supportedImageSizes: ["1K", "2K", "4K", "8K"],
    maxOutputTokens: 65536,
    contextWindow: 65536,
    imageGenerationWaitTimeSeconds: {
      min: 10,
      max: 25,
    },
    imageGenerationProfiles: [
      {
        key: "speed",
        label: "速度优先",
        imageModel: PLATFORM_HOSTED_GEMINI_NANO_BANANA_3_MODEL,
        waitTimeSeconds: {
          min: 10,
          max: 25,
        },
      },
      {
        key: "quality",
        label: "质量优先",
        imageModel: PLATFORM_HOSTED_GEMINI_NANO_BANANA_3_MODEL,
        waitTimeSeconds: {
          min: 15,
          max: 45,
        },
      },
    ],
  }),
  // Nano Banana 2.1（gemini-nano-banana-2.1）：2026-10-06 GA（保留供存量兼容）。
  createPlatformHostedGeminiImageModel({
    name: PLATFORM_HOSTED_GEMINI_NANO_BANANA_21_MODEL,
    displayName: "Nano Banana 2.1 (Gemini 2.1 Image)",
    inputPrice: 12,
    outputPrice: 60,
    imageTokenPricePerMillion: 240,
    imageOutputTokenEstimateBySize: {
      "1K": 1120,
      "2K": 1680,
      "4K": 3780,
    },
    maxOutputTokens: 65536,
    contextWindow: 65536,
    imageGenerationWaitTimeSeconds: {
      min: 10,
      max: 25,
    },
    imageGenerationProfiles: [
      {
        key: "speed",
        label: "速度优先",
        imageModel: PLATFORM_HOSTED_GEMINI_NANO_BANANA_21_MODEL,
        waitTimeSeconds: {
          min: 10,
          max: 25,
        },
      },
      {
        key: "quality",
        label: "质量优先",
        imageModel: "gemini-3-pro-image",
        waitTimeSeconds: {
          min: 25,
          max: 60,
        },
      },
    ],
  }),
  createPlatformHostedGeminiImageModel({
    name: PLATFORM_HOSTED_GEMINI_FLASH_IMAGE_MODEL,
    displayName: "Nano Banana 2 (Gemini 3.1 Flash Image Preview)",
    inputPrice: 12,
    outputPrice: 60,
    imageTokenPricePerMillion: 240,
    imageOutputTokenEstimateBySize: {
      "1K": 1120,
      "2K": 1680,
      "4K": 3780,
    },
    maxOutputTokens: 65536,
    contextWindow: 65536,
    imageGenerationWaitTimeSeconds: {
      min: 10,
      max: 25,
    },
    imageGenerationProfiles: [
      {
        key: "speed",
        label: "速度优先",
        imageModel: "gemini-nano-banana-2.1",
        waitTimeSeconds: {
          min: 10,
          max: 25,
        },
      },
      {
        key: "quality",
        label: "质量优先",
        imageModel: "gemini-3-pro-image",
        waitTimeSeconds: {
          min: 25,
          max: 60,
        },
      },
    ],
  }),
  createPlatformHostedGeminiImageModel({
    name: PLATFORM_HOSTED_GEMINI_FLASH_LITE_IMAGE_MODEL,
    displayName: "Nano Banana 2 Lite (Gemini 3.1 Flash Lite Image)",
    inputPrice: 2,
    outputPrice: 12,
    pricePerImage: 0.2688,
    maxOutputTokens: 65536,
    contextWindow: 65536,
    imageGenerationWaitTimeSeconds: {
      min: 4,
      max: 10,
    },
    imageGenerationProfiles: [
      {
        key: "speed",
        label: "速度优先",
        imageModel: "gemini-3.1-flash-lite-image",
        waitTimeSeconds: {
          min: 4,
          max: 10,
        },
      },
      {
        key: "quality",
        label: "质量优先",
        imageModel: "gemini-3-pro-image",
        waitTimeSeconds: {
          min: 25,
          max: 60,
        },
      },
    ],
  }),
];


/** MiMo's Chat Completions wire is also used by custom Xiaomi endpoints. */
export function usesMimoThinkingWire(provider: string | undefined, model: string, endpoint?: string | null): boolean {
  return /xiaomimimo\.com/i.test(endpoint ?? "") ||
    provider?.toLowerCase() === "mimo" || isPlatformMimoProviderModel(provider, model);
}
