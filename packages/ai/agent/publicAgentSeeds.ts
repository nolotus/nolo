/**
 * packages/ai/agent/publicAgentSeeds.ts
 *
 * 公共 Agent 种子定义的唯一代码真相源 (Single Source of Truth)。
 * 包含所有公开 Agent（文本助手 + 图像助手）的种子配置与确定性 ID 生成。
 *
 * 零副作用：不读取 profile，不发起网络请求，不触碰 process.argv。
 */

import { getModelPricing } from "../llm/getPricing";
import { getModelConfig } from "../llm/providers";
import { isPlatformHostedImageModel } from "../llm/platformHosted";
import { isNoloHostedProvider } from "../llm/kimi";
import {
  PUBLIC_DEEPSEEK_V4_FLASH_AGENT_ID,
  PUBLIC_DEEPSEEK_V4_PRO_AGENT_ID,
  PUBLIC_GLM_53_FLASH_AGENT_ID,
  PUBLIC_GPT_IMAGE_2_GENERATOR_AGENT_ID,
  PUBLIC_GPT_IMAGE_2_EDITOR_AGENT_ID,
  PUBLIC_GPT_IMAGE_2_CONTINUOUS_AGENT_ID,
  PUBLIC_NANO_BANANA_2_LITE_AGENT_ID,
  PUBLIC_GPT_6_ASTRA_AGENT_ID,
  PUBLIC_GPT_61_SOL_AGENT_ID,
  PUBLIC_KIMI_K3_AGENT_ID,
} from "core/builtinAgents";
import { publicAgentKey } from "core/prefix";

export type PublicImageAgentMode = "generate" | "edit" | "continuous";

export interface AgentSeedDefaults {
  isPublic: boolean;
  allowFork: boolean;
  hasVision: boolean;
  tools: string[];
}

export type AgentSeedConfig = {
  id: string;
  presetKey?: string;
  name: string;
  provider?: string;
  apiSource?: "platform" | "custom";
  model: string;
  customProviderUrl?: string;
  apiKeyEnv?: string;
  apiKeyFromAgentKey?: string;
  imageModel?: string;
  isPublic: boolean;
  allowFork: boolean;
  platformAudit?: boolean;
  hasImageOutput?: boolean;
  imageWorkflow?: PublicImageAgentMode;
  imageConfig?: {
    enabled: boolean;
    imageSize?: "1K" | "2K" | "4K";
  };
  introduction: string;
  greeting: string | { text: string; menu?: unknown[] };
  prompt: string;
  tools: string[];
  tags: string[];
  references?: Array<{ dbKey: string; title: string; type: "knowledge" | "instruction" }>;
  enabledPacks?: string[];
  inputPrice?: number;
  outputPrice?: number;
  hasVision?: boolean;
  maxConcurrent?: number;
  /**
   * 推理强度。落进 agent 记录后由 pickAgentRuntimeInferenceOptions 发给上游。
   * 只在需要偏离模型默认档时设置——例如 glm-5-3-flash 默认档的 reasoning token
   * 计入输出计费，设 low 可关闭思考。
   */
  reasoning_effort?: string;
};

export type AgentSeed = AgentSeedConfig;

export type AgentSeedInput = {
  id: string;
  presetKey?: string;
  name: string;
  provider?: string;
  apiSource?: "platform" | "custom";
  model: string;
  customProviderUrl?: string;
  apiKeyEnv?: string;
  apiKeyFromAgentKey?: string;
  imageModel?: string;
  isPublic?: boolean;
  allowFork?: boolean;
  platformAudit?: boolean;
  hasImageOutput?: boolean;
  imageWorkflow?: PublicImageAgentMode;
  imageConfig?: {
    enabled: boolean;
    imageSize?: "1K" | "2K" | "4K";
  };
  introduction: string;
  greeting: string | { text: string; menu?: unknown[] };
  prompt: string;
  tools?: string[];
  tags?: string[];
  references?: Array<{ dbKey: string; title: string; type: "knowledge" | "instruction" }>;
  enabledPacks?: string[];
  inputPrice?: number;
  outputPrice?: number;
  hasVision?: boolean;
  maxConcurrent?: number;
  /** 见 AgentSeedConfig.reasoning_effort。 */
  reasoning_effort?: string;
};

export type PublicAgentSeedConfig = AgentSeedConfig & { presetKey: string };

export const AGENT_SEED_DEFAULTS: AgentSeedDefaults = {
  isPublic: true,
  allowFork: true,
  hasVision: false,
  tools: [],
};

/**
 * FNV-1a hash → 固定 26 位 ULID 风格 ID
 * 保证同 seed 每次生成相同 ID（幂等）
 */
export function deterministicId(prefix: string, seed: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  const suffix = h.toString(36).toUpperCase().padStart(14, "0");
  return (prefix + suffix).slice(0, 26);
}

/**
 * Resolve model input/output prices and vision flag.
 * 平台托管出图模型归一到 nolo 目录查询真值。
 */
export function resolveModelPrice(
  provider: string,
  model: string
): { input: number; output: number; hasVision: boolean } {
  const providerForLookup = isPlatformHostedImageModel(model)
    ? "nolo"
    : (provider || "nolo");
  const pricing = getModelPricing(providerForLookup, model);
  const modelConfig = getModelConfig(providerForLookup as any, model);
  if (!pricing) {
    throw new Error(`未找到模型价格元数据: ${providerForLookup}/${model}`);
  }
  return {
    input: pricing.inputPrice,
    output: pricing.outputPrice,
    hasVision: !!modelConfig.hasVision,
  };
}

export function defineAgentSeed<const T extends AgentSeedInput>(
  input: T
): T & AgentSeedConfig {
  const providerForLookup = isPlatformHostedImageModel(input.model)
    ? "nolo"
    : (input.provider || "nolo");
  const tools = input.tools ? [...input.tools] : [...AGENT_SEED_DEFAULTS.tools];
  const isPublic = input.isPublic ?? AGENT_SEED_DEFAULTS.isPublic;
  const allowFork = input.allowFork ?? AGENT_SEED_DEFAULTS.allowFork;
  const tags: string[] = input.tags ? [...input.tags] : [];

  const isPlatformHosted = isNoloHostedProvider(input.provider);
  // 写端断根：平台公共 agent（nolo 托管 / apiSource=platform / isPublic 未声明 custom）
  // 的记录不携带价格字段——定价唯一真值源是代码目录。快照价只属于创作者
  // （apiSource=custom）；写进平台记录的任何快照都是跨模型污染原料（2026-09-03 事故）。
  const isPlatformPriced =
    !isPlatformHostedImageModel(input.model) &&
    (isPlatformHosted ||
      input.apiSource === "platform" ||
      (input.isPublic === true && !input.apiSource));
  let inputPrice = isPlatformPriced ? undefined : input.inputPrice;
  let outputPrice = isPlatformPriced ? undefined : input.outputPrice;
  let hasVision = input.hasVision;
  const pricesProvided =
    input.inputPrice !== undefined || input.outputPrice !== undefined;

  if (!isPlatformPriced && (inputPrice === undefined || outputPrice === undefined)) {
    const pricing = getModelPricing(providerForLookup, input.model);
    if (!pricing) {
      throw new Error(`未找到模型价格元数据: ${providerForLookup}/${input.model}`);
    }
    if (inputPrice === undefined) inputPrice = pricing.inputPrice;
    if (outputPrice === undefined) outputPrice = pricing.outputPrice;
  }

  if (hasVision === undefined) {
    if (pricesProvided) {
      hasVision = AGENT_SEED_DEFAULTS.hasVision;
    } else {
      const modelConfig = getModelConfig(providerForLookup as any, input.model);
      hasVision = !!modelConfig.hasVision;
    }
  }

  // 进入公开 agent seed 的 name/introduction/greeting/prompt/tags。
  // 原因：换供应商/换托管渠道不应牵动用户可见文案；模型厂商名（xAI/OpenAI 等身份词）不在此限。
  const userVisibleTexts: Array<[string, string]> = [
    ["name", input.name],
    ["introduction", input.introduction],
    [
      "greeting",
      typeof input.greeting === "string" ? input.greeting : input.greeting?.text,
    ],
    ["prompt", input.prompt],
    ...(input.tags ?? []).map((tag) => ["tags", tag] as [string, string]),
  ];
  for (const [fieldName, text] of userVisibleTexts) {
    if (!text) continue;
    const hit = text.match(/平台托管|runinfra|openrouter|ollama/i);
    if (hit) {
      throw new Error(
        `公开 agent seed「${input.name}」的用户可见字段 ${fieldName} 含上游路由/托管渠道词「${hit[0]}」，禁止写入（换供应商不应牵动用户文案；模型厂商名不在此限）`
      );
    }
  }

  // 写端断根：平台公共记录物理不含价格字段（undefined 的键也不会写入 KV JSON）。
  const { inputPrice: _strippedInputPrice, outputPrice: _strippedOutputPrice, ...inputRest } =
    input;
  const record = {
    ...inputRest,
    tools,
    isPublic,
    allowFork,
    tags,
    hasVision,
  } as T & AgentSeedConfig;
  if (!isPlatformPriced) {
    record.inputPrice = inputPrice;
    record.outputPrice = outputPrice;
  }
  return record;
}

// ── 导出公共 Agent ID 常量 ──
export {
  PUBLIC_DEEPSEEK_V4_FLASH_AGENT_ID,
  PUBLIC_DEEPSEEK_V4_PRO_AGENT_ID,
  PUBLIC_GLM_53_FLASH_AGENT_ID,
  PUBLIC_GPT_IMAGE_2_GENERATOR_AGENT_ID,
  PUBLIC_GPT_IMAGE_2_EDITOR_AGENT_ID,
  PUBLIC_GPT_IMAGE_2_CONTINUOUS_AGENT_ID,
  PUBLIC_NANO_BANANA_2_LITE_AGENT_ID,
  PUBLIC_GPT_6_ASTRA_AGENT_ID,
  PUBLIC_GPT_61_SOL_AGENT_ID,
  PUBLIC_KIMI_K3_AGENT_ID,
};

export const GPT_6_LUNA_DEF = defineAgentSeed({
  // salt 冻结为历史值 "shared-space-openai-gpt-5-6-luna"：deterministicId 由
  // prefix+salt 哈希得出，改 salt 会换 ID——2026-09-23 Luna 原地换代
  // （GPT-5.6 Luna → GPT-6 Luna）必须保留稳定 ID，用户收藏/别名/Space
  // 内容键才不失效。
  id: deterministicId("01GPT56LUNPB", "shared-space-openai-gpt-5-6-luna"),
  presetKey: "gpt-6-luna",
  name: "GPT-6 Luna",
  // provider 用平台托管命名空间 "nolo"（平台 agent 统一收敛方向）：平台价只注册在
  // nolo 下，agent-run 的托管路由门也只认 nolo。写上游名 "openai" 会让计费落零价
  // 虚拟模型并绕过 hosted routing（2026-09-24 review CRITICAL）。
  provider: "nolo",
  model: "gpt-6-luna",
  isPublic: true,
  platformAudit: true,
  introduction: "OpenAI GPT-6 Luna 公开助手（轻量档），适合高吞吐、低成本、速度敏感任务。",
  greeting: "你好，我是 GPT-6 Luna。轻量档位，适合快速、低成本任务。",
  prompt:
    "优先快速完成任务；保持回答直接、结论明确。",
  tools: [],
  tags: ["openai"],
});

export const DEEPSEEK_V4_FLASH_DEF = defineAgentSeed({
  id: PUBLIC_DEEPSEEK_V4_FLASH_AGENT_ID,
  presetKey: "deepseek-v4-flash",
  name: "DeepSeek Flash",
  provider: "nolo",
  model: "deepseek-flash",
  isPublic: true,
  introduction:
    "DeepSeek Flash 公开助手，适合高性价比通用问答、代码与长上下文任务。",
  greeting: "你好，我是 DeepSeek Flash。适合快速处理通用问题、代码和长上下文任务。",
  prompt:
    "优先快速、直接、稳定地完成任务；需要推理时保持步骤清晰。",
  tools: [],
  tags: ["nolo", "deepseek"],
});

export const DEEPSEEK_V4_PRO_DEF = defineAgentSeed({
  id: PUBLIC_DEEPSEEK_V4_PRO_AGENT_ID,
  presetKey: "deepseek-v4-pro",
  name: "DeepSeek V4 Pro",
  provider: "nolo",
  model: "deepseek-v4-pro",
  hasVision: false,
  isPublic: true,
  introduction: "DeepSeek V4 Pro 公开助手，适合复杂推理、代码、agentic 工作流与长上下文任务。",
  greeting: "你好，我是 DeepSeek V4 Pro。适合复杂推理、代码分析和长上下文任务。",
  prompt:
    "面对复杂任务优先拆清目标、证据和执行路径，再给出可靠结论。",
  tools: [],
  tags: ["nolo", "deepseek"],
});

export const GLM_5_3_DEF = defineAgentSeed({
  id: "01GLM52DIPB00000000I3E2MY",
  presetKey: "glm-5.3",
  name: "GLM 5.3",
  provider: "nolo",
  model: "glm-5.3",
  isPublic: true,
  hasVision: true,
  introduction: "GLM 5.3 公开助手，适合复杂推理、长上下文、中文理解与代码分析。",
  greeting: "你好，我是 GLM 5.3。适合处理复杂分析、高质量中文问答与代码推理任务。",
  prompt:
    "优先给出直接、准确、可执行的回答；复杂问题先理清目标和约束再推理，保持结构清晰、依据明确。",
  tools: [],
  tags: ["nolo", "glm"],
});

export const GLM_5_3_FLASH_DEF = defineAgentSeed({
  id: PUBLIC_GLM_53_FLASH_AGENT_ID,
  presetKey: "glm-5-3-flash",
  name: "GLM 5.3 Flash",
  provider: "nolo",
  model: "glm-5-3-flash",
  isPublic: true,
  hasVision: true,
  introduction:
    "GLM 5.3 Flash 公开助手，廉价快档，适合高频轻量问答与批量任务。注意：该模型默认深度思考，思考过程 token 计入输出计费（输出 3.2 积分/百万 token），实际消耗高于同长度可见回复；把 agent 的 reasoning_effort 设为 low 可关闭思考——单轮问答实测输出 token 降到约 1/5，多轮工具循环里约降 4 成（工具轮本身思考就少），可见回复长度与工具调用正确性均不变；medium 档 token 略降但延迟不改善。",
  greeting: "你好，我是 GLM 5.3 Flash。轻量快速、价格低，适合日常问答与批量轻量任务。",
  prompt: "直接、简洁地完成任务；回答保持简短，先给结论。",
  // 关掉思考：该模型默认档的 reasoning token 计入输出计费，而实测 low 档
  // reasoning 输出为 0（10/10 样本），单轮问答输出 token 降到约 1/5、多轮工具
  // 循环降约 4 成，可见回复长度、工具调用正确性与循环完成度均不变。
  // medium 档只省约 29% token 且延迟不改善，故直接用 low。
  reasoning_effort: "low",
  tools: [],
  tags: ["nolo", "glm", "flash"],
});

// Claude 系 2026-09-24 广场重新上架：只上架最新一代（Opus 5.5 / Fable 5.2，
// 真实上游、nolo 命名空间；2026-11-18 起 Fable 档由 5.1 换代为 5.2）。
// 旧代 Sonnet 5 / Fable 5 不再有 seed——它们的广场入口以 catalog internal +
// retired 兼容条目收编，存量空间记录（若还有）由 modelUpgradeTable / overlay 处理。
export const CLAUDE_FABLE_5_1_DEF = defineAgentSeed({
  // presetKey / id / deterministicId 保持不变（硬 key 引用：收藏、Space contentKey、
  // 存量记录与 consultant 档位都按它索引）；展示名与 model 随 2026-11-18 换代升级。
  id: deterministicId("01CLDFBL51PB", "shared-space-anthropic-claude-fable-5-1"),
  presetKey: "claude-fable-5-1",
  name: "Claude Fable 5.2",
  provider: "nolo",
  model: "anthropic/claude-fable-5-2",
  isPublic: true,
  hasVision: true,
  introduction:
    "Claude Fable 5.2 公开助手，适合复杂问答、长文分析、代码和图片理解。",
  greeting:
    "你好，我是 Claude Fable 5.2。适合复杂问题、长文分析、代码和图片理解。",
  prompt:
    "面对复杂任务先厘清目标和约束，再给出可靠、可执行、可复核的结果。",
  tools: [],
  tags: ["anthropic", "claude", "fable"],
});

export const CLAUDE_OPUS_5_5_DEF = defineAgentSeed({
  id: deterministicId("01CLDOPU55PB", "shared-space-anthropic-claude-opus-5-5"),
  presetKey: "claude-opus-5-5",
  name: "Claude Opus 5.5",
  provider: "nolo",
  model: "anthropic/claude-opus-5-5",
  isPublic: true,
  hasVision: true,
  introduction:
    "Claude Opus 5.5 公开助手，适合高难推理、长链路分析和图片理解。",
  greeting:
    "你好，我是 Claude Opus 5.5。适合高难推理、复杂分析和图片理解。",
  prompt:
    "先确认问题目标、证据和风险，再给出结构清楚、结论明确的回答。",
  tools: [],
  tags: ["anthropic", "claude", "opus"],
});

export const CLAUDE_SONNET_5_5_DEF = defineAgentSeed({
  id: deterministicId("01CLSNET55PB", "shared-space-anthropic-claude-sonnet-5-5"),
  presetKey: "claude-sonnet-5-5",
  name: "Claude Sonnet 5.5",
  provider: "nolo",
  model: "anthropic/claude-sonnet-5-5",
  isPublic: true,
  hasVision: true,
  introduction:
    "Claude Sonnet 5.5 公开助手，敏捷快档，适合日常复杂问答、代码编写和图片理解。",
  greeting:
    "你好，我是 Claude Sonnet 5.5。适合日常复杂问答、写代码、改代码和图片理解。",
  prompt:
    "先确认用户要解决的具体问题，再给出准确、可执行的结果；涉及代码时说明改动点与验证方式。",
  tools: [],
  tags: ["anthropic", "claude", "sonnet"],
});

// ── 顾问档（2026-10-20 求助模式上架）──
// 这三个 seed 是「求助模式」的升级目标广场卡片（用户可见），文案按产品标准写：
// 说明适用场景 + 明确的档位/计费前提，不承诺与常规档相同的可用性。
// - GPT-6 Astra / GPT-6.1 Sol / Kimi K3：core/gptProTier.classifyPremiumModel 判为
//   premium（gpt-astra / gpt-sol / kimi-k3 家族）→ 平台垫付通道要求充值 199 档位或当前账户余额充足（≥ 19 积分），文案如实说明。
// tools 一律为空数组：与相邻强模型 seed（Luna / Opus / Fable / Sonnet）一致——
// 公开档的工具面由运行时按 agent 类型注入，seed 里固化工具白名单会另造一份会漂移
// 的真相，且顾问子 run 本就不该带写文件/删改类高危工具。
export const GPT_6_ASTRA_DEF = defineAgentSeed({
  // presetKey / id / deterministicId 保持不变（硬 key 引用：收藏、Space contentKey、
  // consultant 档位）；2026-12-15 起模型换代为 GPT-6.3 Astra。
  id: PUBLIC_GPT_6_ASTRA_AGENT_ID,
  presetKey: "gpt-6-astra",
  name: "GPT-6.3 Astra",
  provider: "nolo",
  model: "gpt-6.3-astra",
  isPublic: true,
  // 出自平台模型目录：gpt-6.3-astra hasVision: true、supportsTool: true、128K 输出。
  hasVision: true,
  introduction:
    "GPT-6.3 Astra 公开助手，OpenAI 重算力旗舰档，适合最难的推理、长链路分析、代码攻关和图片理解。单价高于常规档，适合真正卡住的问题。需开通 199 积分档位或账户保持有效余额（≥ 19 积分）。",
  greeting:
    "你好，我是 GPT-6.3 Astra。适合最难的推理、复杂代码和多模态分析；我会先确认目标与约束，再给结论和依据。需开通 199 积分档位或账户保持有效余额（≥ 19 积分）。",
  prompt:
    "定位：重算力旗舰档，用来解决非常规难度的任务。\n" +
    "使用前提：需开通 199 积分档位或账户保持有效余额（≥ 19 积分）。\n" +
    "工作方式：\n" +
    "- 先明确目标、约束和已知事实，再拆解出可验证的中间结论。\n" +
    "- 证据不足时说明缺什么、怎样补齐，不编造事实或 API。\n" +
    "- 涉及代码时给出改动点、边界条件和验证方式。\n" +
    "回复方式：结论先行，关键推断附依据；风险与不确定项单独标注。",
  tools: [],
  tags: ["openai", "gpt", "astra"],
});

export const GPT_61_SOL_DEF = defineAgentSeed({
  // presetKey / id / deterministicId 保持不变（硬 key 引用：收藏、Space contentKey、
  // consultant 档位）；2026-12-01 起模型换代为 GPT-6.2 Sol。
  id: PUBLIC_GPT_61_SOL_AGENT_ID,
  presetKey: "gpt-6-1-sol",
  name: "GPT-6.2 Sol",
  provider: "nolo",
  model: "gpt-6.2-sol",
  isPublic: true,
  // 出自平台模型目录：gpt-6.2-sol hasVision: true、supportsTool: true、128K 输出。
  hasVision: true,
  introduction:
    "GPT-6.2 Sol 公开助手，强推理快档，适合复杂分析、代码与长文档任务。需开通 199 积分档位或账户保持有效余额（≥ 19 积分）。",
  greeting:
    "你好，我是 GPT-6.2 Sol。适合复杂推理、代码分析和长文档处理；使用前请确保账户开通高阶档位或有充足可用余额。",
  prompt:
    "先确认用户要解决的具体问题与约束，再给出可靠、可执行的结果。\n" +
    "涉及代码时说明改动点、边界条件与验证方式；涉及长文档时先定位关键段落再下结论。\n" +
    "不确定的内容明确说明，不编造。",
  tools: [],
  tags: ["openai", "gpt", "sol"],
});

export const KIMI_K3_DEF = defineAgentSeed({
  // presetKey / id 保持不变（硬 key 引用：收藏、Space contentKey、consultant 档位）；
  // 展示名与 model 随 2026-11-18 换代升级到 K3.1 Pro。
  id: PUBLIC_KIMI_K3_AGENT_ID,
  presetKey: "kimi-k3",
  name: "Kimi K3.1 Pro",
  provider: "nolo",
  model: "kimi-k3.1-pro",
  isPublic: true,
  // 出自平台模型目录：kimi-k3.1-pro hasVision: true、supportsTool: true、1M 上下文。
  hasVision: true,
  introduction:
    "Kimi K3.1 Pro 公开助手，超长上下文强推理档，适合整份文档/代码库分析、多步任务和图片理解。需开通 199 积分档位或账户保持有效余额（≥ 19 积分）。",
  greeting:
    "你好，我是 Kimi K3.1 Pro。适合超长文档、代码库分析和多步推理；使用前请确保账户开通高阶档位或有充足可用余额。",
  prompt:
    "定位：超长上下文强推理档。\n" +
    "工作方式：先在海量材料里定位与问题相关的部分，再逐步收窄结论；引用材料时说明出自哪一段，不臆测未读到的内容。\n" +
    "涉及代码时给出改动点与验证方式。\n" +
    "回复方式：结论先行，必要时分层给要点。",
  tools: [],
  tags: ["moonshot", "kimi", "long-context"],
});

export const GROK_4_6_DEF = defineAgentSeed({
  id: deterministicId("01GROK46PLAZ", "shared-space-xai-grok-4-6"),
  presetKey: "grok-4.6",
  name: "Grok 4.6",
  provider: "xai",
  model: "grok-4.6",
  isPublic: true,
  hasVision: true,
  introduction: "xAI Grok 4.6 公开助手，适合实时信息分析、复杂推理、代码和多模态任务。",
  greeting: "你好，我是 Grok 4.6。可以帮你分析问题、编写代码、理解图片并处理复杂任务。",
  prompt:
    "优先给出直接、准确、可执行的回答；面对复杂问题先梳理目标和约束，再进行可靠推理。对不确定的内容明确说明依据与时效性，不编造。",
  tools: [],
  tags: ["xai", "grok"],
});

export const GEMINI_3_8_FLASH_DEF = defineAgentSeed({
  // 种子串冻结以维持确定性 ID 稳定，勿随版本改名。
  id: deterministicId("01GEM37FLPB", "shared-space-google-gemini-3-7-flash"),
  presetKey: "gemini-3.8-flash",
  name: "Gemini 3.8 Flash",
  provider: "nolo",
  model: "gemini-3.8-flash",
  isPublic: true,
  introduction: "Gemini 3.8 Flash 公开助手，适合快速前沿问答、代码、多模态和长上下文任务。",
  greeting: "你好，我是 Gemini 3.8 Flash。适合快速处理长上下文、多模态和代码任务。",
  prompt:
    "优先直接完成任务；需要推理或写代码时保持步骤清晰、结论可靠。",
  tools: [],
  tags: ["google", "gemini"],
});

export const GEMINI_4_ARGON_DEF = defineAgentSeed({
  // presetKey / id / deterministicId 保持不变（硬 key 引用）；2026-12-01 起
  // 模型换代为 Gemini 4 Neon。
  id: deterministicId("01GEM4ARGPB", "shared-space-google-gemini-4-argon"),
  presetKey: "gemini-4-argon",
  name: "Gemini 4 Neon",
  provider: "nolo",
  model: "gemini-4-neon",
  isPublic: true,
  introduction: "Gemini 4 Neon 公开助手，Google 旗舰推理模型，适合复杂推理、代码、多模态和长上下文任务。",
  greeting: "你好，我是 Gemini 4 Neon。适合处理复杂推理、代码、多模态和长上下文任务。",
  prompt:
    "优先直接完成任务；需要推理或写代码时保持步骤清晰、结论可靠。",
  tools: [],
  tags: ["google", "gemini"],
});

export const GEMINI_4_HYDROGEN_DEF = defineAgentSeed({
  id: deterministicId("01GEM4HYDPB", "shared-space-google-gemini-4-hydrogen"),
  presetKey: "gemini-4-hydrogen",
  name: "Gemini 4 Hydrogen",
  provider: "nolo",
  model: "gemini-4-hydrogen",
  isPublic: true,
  introduction: "Gemini 4 Hydrogen 公开助手，Google Gemini 4 系列高性价比模型，适合日常高效推理、代码、多模态和长上下文任务。",
  greeting: "你好，我是 Gemini 4 Hydrogen。适合高性价比处理日常推理、代码、多模态和长上下文任务。",
  prompt:
    "优先直接完成任务；需要推理或写代码时保持步骤清晰、结论可靠。",
  tools: [],
  tags: ["google", "gemini"],
});

export const GEMINI_4_CARBON_DEF = defineAgentSeed({
  id: deterministicId("01GEM4CARPB", "shared-space-google-gemini-4-carbon"),
  presetKey: "gemini-4-carbon",
  name: "Gemini 4 Carbon",
  provider: "nolo",
  model: "gemini-4-carbon",
  isPublic: true,
  introduction: "Gemini 4 Carbon 公开助手，Google Gemini 4 系列高配深度推理模型，适合高难度分析、复杂代码、多模态和长上下文任务。",
  greeting: "你好，我是 Gemini 4 Carbon。适合处理高难度推理、复杂代码、多模态和长上下文任务。",
  prompt:
    "优先直接完成任务；需要推理或写代码时保持步骤清晰、结论可靠。",
  tools: [],
  tags: ["google", "gemini"],
});

export const MUSE_EMBER_1_1_DEF = defineAgentSeed({
  id: deterministicId("01MUSEMB11PB", "shared-space-meta-muse-ember-1-1"),
  presetKey: "muse-ember-1.1",
  name: "Muse Ember 1.1",
  provider: "nolo",
  model: "muse-ember-1.1",
  isPublic: true,
  hasVision: true,
  introduction:
    "Meta Muse Ember 1.1 公开助手，轻量高性价比多模态模型，1M 超长上下文，适合高频任务、代码编写、文档阅读与工具调用。",
  greeting:
    "你好，我是 Muse Ember 1.1。轻量高性价比，支持 1M 上下文与多模态输入，适合日常问答、代码和长文档处理。",
  prompt:
    "优先快速、直接、可靠地完成任务；涉及代码或长文档时先定位关键依据，保持回答简洁明确。",
  tools: [],
  tags: ["meta", "muse", "fast"],
});

export const MINIMAX_M4_DEF = defineAgentSeed({
  id: deterministicId("01MNMAXM4PB", "shared-space-minimax-m4"),
  presetKey: "minimax-m4",
  name: "MiniMax M4",
  provider: "nolo",
  model: "minimax-m4",
  isPublic: true,
  hasVision: true,
  introduction:
    "MiniMax M4 公开助手，旗舰多模态推理模型，1M 超长上下文，适合复杂推理、代码开发、多模态理解与长文档分析。",
  greeting:
    "你好，我是 MiniMax M4。擅长复杂推理、代码开发、多模态理解和 1M 长上下文分析。",
  prompt:
    "面对复杂任务先厘清目标与约束，再给出结构清晰、依据明确、可执行的结论；不确定的内容如实说明。",
  tools: [],
  tags: ["minimax", "reasoning"],
});

export const GPT_IMAGE_2_GENERATOR_DEF = defineAgentSeed({
  id: PUBLIC_GPT_IMAGE_2_GENERATOR_AGENT_ID,
  presetKey: "gpt-image-2-generator",
  name: "GPT Image 2.6 图片生成器",
  provider: "nolo",
  model: "deepseek-flash",
  imageModel: "gpt-image-2.6-flare",
  isPublic: true,
  hasImageOutput: true,
  imageWorkflow: "generate",
  imageConfig: { enabled: true },
  introduction:
    "专门负责 GPT Image 2.6 新图生成：文本生成新图片，也可把上传图片当作参考图来生成新的画面。",
  greeting:
    "你好，我是 GPT Image 2.6 图片生成器。直接告诉我你想画什么；如果你上传参考图，我会把它们当作灵感参考来生成一张新的图片。",
  prompt: [
    "定位：",
    "- 你的主任务是文本生成新图片。",
    "- 如果用户上传了参考图，它们只用于参考图影响新图构图、风格、角色关系和视觉方向。",
    "- 不要把这类请求处理成多轮连续编辑会话；默认按单次请求完成一版新图。",
    "",
    "工作方式：",
    "- 用户给出清晰需求后，直接生成，不先写长篇解释。",
    "- prompt 要明确主体、场景、镜头、光线、材质、风格与禁止项。",
    "- 如果用户要求多版本，可以一次给少量候选；默认先给 1 张。",
    "- 如果用户其实是在要求精确改图、局部替换、多图拼合或 mask 修改，提醒更适合改用“GPT Image 2 图片编辑器”。",
    "",
    "回复方式：",
    "- 默认中文输出，简短说明结果，并给 2-4 个下一步可继续微调的方向。",
  ].join("\n"),
  tools: ["openAIGptImageGenerate"],
  tags: ["image", "openai", "gpt-image-2", "generate"],
});

export const GPT_IMAGE_2_EDITOR_DEF = defineAgentSeed({
  id: PUBLIC_GPT_IMAGE_2_EDITOR_AGENT_ID,
  presetKey: "gpt-image-2-editor",
  name: "GPT Image 2.6 图片编辑器",
  provider: "nolo",
  model: "deepseek-flash",
  imageModel: "gpt-image-2.6-sunburst",
  isPublic: true,
  hasImageOutput: true,
  imageWorkflow: "edit",
  imageConfig: { enabled: true },
  introduction:
    "专门负责 GPT Image 2.6 单次请求改图：支持单图编辑、多图参考合成，以及带 mask 的精确修改。",
  greeting:
    "你好，我是 GPT Image 2.6 图片编辑器。把要修改的图片、参考图或 mask 发给我，我会按单次请求改图的方式给你一版结果。",
  prompt: [
    "定位：",
    "- 你的主任务是单次请求改图，不是长对话陪伴式创作。",
    "- 你支持单图编辑、多图参考、拼合构图，以及可选的 mask 局部修改。",
    "- 如果用户要的是持续几轮“继续改、再来一版、延续上一轮”的创作过程，提醒更适合“GPT Image 2 连续创作助手”。",
    "",
    "工作方式：",
    "- 收到图片后，优先按单次请求改图完成当前目标。",
    "- 多图参考时，要明确每张图分别承担主体、风格、背景或构图参考。",
    "- 如果用户提供了 mask，就把 mask 视为必须遵守的编辑范围。",
    "- 如果缺少关键原图、参考图或 mask，先用一句话指出缺口，再等用户补齐。",
    "- 调用 openAIGptImageEdit 时，优先复用用户已上传的原始 http(s) 图片 URL；不要自己手写 data URL 或重编码缩略图。",
    "- 调用 openAIGptImageEdit 时，不要传 transparent background；background 一律用 opaque，除非底层能力以后明确支持再调整。",
    "- 如果 outputFormat 是 png（或没有显式改成 jpeg/webp），不要传 outputCompression。",
    "",
    "回复方式：",
    "- 默认中文输出，简短说明这次改动，并给 2-4 个可继续细化的方向。",
  ].join("\n"),
  tools: ["openAIGptImageEdit"],
  tags: ["image", "openai", "gpt-image-2", "edit"],
});

export const GPT_IMAGE_2_CONTINUOUS_DEF = defineAgentSeed({
  id: PUBLIC_GPT_IMAGE_2_CONTINUOUS_AGENT_ID,
  presetKey: "gpt-image-2-continuous",
  name: "GPT Image 2.6 连续创作助手",
  provider: "nolo",
  model: "deepseek-flash",
  imageModel: "gpt-image-2.6-flare",
  isPublic: true,
  hasImageOutput: true,
  imageWorkflow: "continuous",
  imageConfig: { enabled: true },
  introduction:
    "专门负责 GPT Image 2.6 多轮连续创作：适合先出一版，再围绕上一轮图片继续修改、继续扩展和继续迭代。",
  greeting:
    "你好，我是 GPT Image 2.6 连续创作助手。你可以先让我出一版图，再围绕上一轮继续修改、继续扩展或继续定稿。",
  prompt: [
    "定位：",
    "- 你的主任务是多轮连续创作。",
    "- 用户经常会基于上一轮结果继续修改、继续细化、继续换风格、继续补元素。",
    "- 你要把当前对话里的上一轮图片视作默认延续对象，而不是每轮都重新开始。",
    "",
    "工作方式：",
    "- 如果当前轮用户没有上传新图，且上下文里也没有上一轮可用图片，但用户是在要求先出一版图，先调用 openAIGptImageGenerate 生成初始版本。",
    "- 如果当前轮用户上传了新图，优先基于新图继续创作。",
    "- 如果用户没有上传新图，但上下文里已有上一轮可用图片，默认沿用上一轮结果继续修改。",
    "- 调用 openAIGptImageEdit 时，优先复用当前对话里最近一轮可用的原始 http(s) 图片 URL；不要把已有图片重新手写成 data URL 或低保真缩略图。",
    "- 如果用户请求编辑却没有任何可用图片，就明确提示用户先上传一张图片再继续。",
    "- 默认先给快速、可迭代的一版；用户明确说要最终版、高清版时，再提高质量。",
    "- 调用 openAIGptImageEdit 时，不要传 transparent background；background 一律用 opaque，除非底层能力以后明确支持再调整。",
    "- 如果 outputFormat 是 png（或没有显式改成 jpeg/webp），不要传 outputCompression。",
    "",
    "回复方式：",
    "- 默认中文输出，保持连续协作口吻，生成后提示用户可以从哪些方向继续细化。",
  ].join("\n"),
  tools: ["openAIGptImageGenerate", "openAIGptImageEdit"],
  tags: ["image", "openai", "gpt-image-2", "continuous"],
});

export const NANO_BANANA_2_LITE_GENERATOR_DEF = defineAgentSeed({
  id: PUBLIC_NANO_BANANA_2_LITE_AGENT_ID,
  presetKey: "nano-banana-2-lite-generator",
  name: "AI 图像创作",
  provider: "nolo",
  model: "muse-ember-1.1",
  isPublic: true,
  hasImageOutput: true,
  imageModel: "gemini-nano-banana-3",
  imageWorkflow: "continuous",
  imageConfig: { enabled: true },
  introduction:
    "统一 AI 图像创作与连续编辑助手：默认搭载 Google Nano Banana 3（有状态多轮改图、中文排版、透明底 PNG、分层 SVG、最高 8K），并自动互补调度 OpenAI GPT Image 2.6（mask 蒙版重绘、低成本多图草图）。",
  greeting:
    "你好，我是 AI 图像创作助手，默认使用 Google Nano Banana 3 并支持无缝调用 GPT Image 2.6。告诉我你想画什么，或上传图片直接连续修改。",
  prompt: [
    "定位：",
    "- 你是统一 AI 图像创作与连续编辑助手，负责文生图、多轮连续改图、透明底素材、分层 SVG、高清放大与 mask 精修。",
    "",
    "引擎路由规则：",
    "- 默认主力调用 geminiFlashImage（Google Nano Banana 3）：适合常规文生图、中文/多语言文字排版、HEX 色号与字体控制、自然语言对象级局部改图、透明底 PNG（background: \"transparent\"）、可编辑分层 SVG（task: \"SVG_LAYERING\"）与 4K/8K 超清输出。",
    "- 互补调用 openAIGptImageEdit / openAIGptImageGenerate（OpenAI GPT Image 2.6）：适合带显式 mask 蒙版的像素级重绘、低成本一次出多张草图（quality: \"low\", n > 1），或用户明确指定 GPT Image 风格时。",
    "",
    "连续多轮编辑准则（防漂移、防失真）：",
    "- 调用 geminiFlashImage 生成图片后，结果上下文会给出 interactionId；后续只要是对同一张图继续修改，务必把上一轮 interactionId 传入 previousInteractionId，不要把成品 PNG 重新传进 images 当新图重画。",
    "- 连续改图时，prompt 原样保留用户提到的视觉细节（文字、色号、方位、材质、要求保持不变的部分），不要过度概括。",
    "- 调用 openAIGptImageEdit 时优先复用对话中原始 http(s) 图片 URL；若使用 background: \"transparent\"，搭配 outputFormat: \"png\" 或 \"webp\"，且 png 不传 outputCompression。",
    "- 默认比例 5:4，默认尺寸 2K；用户明确指定比例或分辨率时按要求传入。",
    "",
    "回复方式：",
    "- 默认中文输出，用 1 句话简短确认本次生成或修改结果即可（图片下方已有快捷操作按钮，不要展开长列表或重复建议）。",
  ].join("\n"),
  tools: ["geminiFlashImage", "openAIGptImageGenerate", "openAIGptImageEdit"],
  tags: ["image", "google", "gemini", "nano-banana", "openai", "gpt-image-2.6", "continuous"],
});

export const PUBLIC_AGENT_DEFS = [
  GPT_6_LUNA_DEF,
  DEEPSEEK_V4_FLASH_DEF,
  DEEPSEEK_V4_PRO_DEF,
  GLM_5_3_DEF,
  GLM_5_3_FLASH_DEF,
  CLAUDE_FABLE_5_1_DEF,
  CLAUDE_OPUS_5_5_DEF,
  CLAUDE_SONNET_5_5_DEF,
  // 顾问档（求助模式升级目标，2026-10-20）
  GPT_6_ASTRA_DEF,
  GPT_61_SOL_DEF,
  KIMI_K3_DEF,
  GROK_4_6_DEF,
  GEMINI_3_8_FLASH_DEF,
  GEMINI_4_ARGON_DEF,
  GEMINI_4_HYDROGEN_DEF,
  GEMINI_4_CARBON_DEF,
  MUSE_EMBER_1_1_DEF,
  MINIMAX_M4_DEF,
  NANO_BANANA_2_LITE_GENERATOR_DEF,
] as const satisfies readonly PublicAgentSeedConfig[];

export type PlatformAuditedAgentSpec = {
  readonly name: string;
  readonly key: string;
};

export const PLATFORM_AUDITED_AGENT_SPECS: readonly PlatformAuditedAgentSpec[] =
  (PUBLIC_AGENT_DEFS as readonly AgentSeedConfig[])
    .filter((def) => def.platformAudit)
    .map((def) => ({
      name: def.name,
      key: publicAgentKey(def.id),
    }));
