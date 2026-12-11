/**
 * Model upgrade table — 长期维护的「旧模型 → 新模型」迁移表（单一真相源）。
 *
 * 背景：模型会不断更新、旧的会不断下线（如 2026-08-13 官方 DeepSeek provider
 * 移除；平台 GLM 5.2 曾下线、已于 2026-08-14 恢复上架，不再迁移）。
 * 存量 agent 记录可能仍引用已下线模型，导致
 * 对话失败。本表集中描述「遇到旧 provider/model 时迁移到什么」，配套脚本
 * `scripts/migrateAgentModels.ts` 扫描存量记录并按表更新。
 *
 * 原则：
 * - **尽量迁移到 nolo 平台托管**（provider: "nolo"），减少第三方 key 依赖。
 * - from 与 to 都是「provider + model」二元组，避免同名模型误迁。
 * - 只放「已下线/不可用 → 可用」的真实映射；模型换代（如 flash 微调）不进表。
 * - 下线动作必须同步在本表加条目（见 docs 下线 SOP），否则视为流程遗漏。
 * - **兜底规则**：显式条目未命中时，无兼容替代的已下架模型（DELISTED_MODELS）
 *   一律迁移到 nolo DeepSeek V4 Flash，保证存量记录不因模型下线而对话失败。
 *
 * 本表只管**用户自建** agent 引用的已下线模型（运行时按表改 provider/model）。
 * 平台预设不走本表：其身份真值是 catalog，由 publicAgentCatalogOverride 在读取时
 * 覆写，改 catalog 一行即换代，无需迁移数据。
 */

export type ModelUpgradeKind = "migrate" | "upgrade";

export interface ModelUpgrade {
  /** 旧（已下线/不可用）的 provider + model */
  from: { provider: string; model: string };
  /** 新的 provider + model（尽量 nolo 平台托管） */
  to: { provider: string; model: string };
  /** 迁移原因（写进迁移日志，方便事后审计） */
  reason: string;
  /**
   * migrate=跨 provider 统一管理（目标尽量 nolo）；
   * upgrade=同 provider 内模型换代（to.provider 与 from 相同，如 grok-4.5 -> 4.6）。
   * 缺省 migrate。
   */
  kind?: ModelUpgradeKind;
}

export const MODEL_UPGRADE_TABLE: readonly ModelUpgrade[] = [
  {
    from: { provider: "deepinfra", model: "deepseek-v4-flash" },
    to: { provider: "nolo", model: "deepseek-flash" },
    reason: "deepinfra 不托管 deepseek-v4-flash 命名，统一走 nolo 平台托管",
  },
  {
    from: { provider: "deepseek", model: "deepseek-v4-flash" },
    to: { provider: "nolo", model: "deepseek-flash" },
    reason: "deepseek provider 已下架（2026-08-13），统一走 nolo 平台托管",
  },
  {
    from: { provider: "deepseek", model: "deepseek-v4-pro" },
    to: { provider: "nolo", model: "deepseek-v4-pro" },
    reason: "deepseek provider 已下架（2026-08-13），统一走 nolo 平台托管",
  },
  {
    from: { provider: "nolo", model: "deepseek-v4-flash" },
    to: { provider: "nolo", model: "deepseek-flash" },
    reason: "DeepSeek 系列整合为 nolo DeepSeek Flash（deepseek-flash）",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "deepseek-v4-flash-vision-exp" },
    to: { provider: "nolo", model: "deepseek-flash" },
    reason: "DeepSeek 系列整合为 nolo DeepSeek Flash（deepseek-flash）",
    kind: "upgrade",
  },
  // Gemini 图片线收敛到 Nano Banana 3（2026-12 GA，同价跨代升级）：
  // 官方已退役全部 -preview id 与 1 代 2.5 Flash Image，2.1 / 3.1 / 3 Pro Image
  // 也不再作为新预设候选。旧 agent 记录统一换代，避免落到无价虚拟模型。
  {
    from: { provider: "nolo", model: "gemini-nano-banana-2.1" },
    to: { provider: "nolo", model: "gemini-nano-banana-3" },
    reason: "图片线升级收敛到 Nano Banana 3",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "gemini-3.1-flash-image-preview" },
    to: { provider: "nolo", model: "gemini-nano-banana-3" },
    reason: "preview id 已退役，收敛到 Nano Banana 3",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "gemini-3-pro-image-preview" },
    to: { provider: "nolo", model: "gemini-nano-banana-3" },
    reason: "preview id 已退役，收敛到 Nano Banana 3",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "gemini-2.5-flash-image" },
    to: { provider: "nolo", model: "gemini-nano-banana-3" },
    reason: "1 代图片模型退役，收敛到 Nano Banana 3",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "gemini-3.1-flash-lite-image" },
    to: { provider: "nolo", model: "gemini-nano-banana-3" },
    reason: "图片线只保留 Nano Banana 3",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "gemini-3.1-flash-image" },
    to: { provider: "nolo", model: "gemini-nano-banana-3" },
    reason: "图片线只保留 Nano Banana 3",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "gemini-3-pro-image" },
    to: { provider: "nolo", model: "gemini-nano-banana-3" },
    reason: "图片线只保留 Nano Banana 3",
    kind: "upgrade",
  },
  // 注意：nolo/deepseek-v4-pro 不迁移——V4 Pro 已于 2026-09-14 恢复为平台托管
  // 一等模型，存量 pro 记录留在 pro。
  // Claude 系 2026-09-15 起恢复为真实平台托管（DeepInfra 官方上游，
  // anthropic/claude-{fable,opus,sonnet}-5 + haiku-4-5），存量 claude 记录
  // 不再被改写到 GLM/DeepSeek，直接命中路由表的真实 Claude 分流。
  // 2026-09-24 / 09-28 起平台只托管最新一代（Opus 5.5 / Fable 5.1 / Sonnet 5.5）：
  // 旧代 nolo 记录在同一 nolo 命名空间内换代升级，目标必须已登记上游路由
  // （platformHostedRoutingTable.ts）与平台价（platformHosted.ts），否则计费落
  // 零价虚拟模型（2026-09-24 Sol/Luna 教训）。
  // 模型 id 由用户自填，平台不改写。
  {
    from: { provider: "nolo", model: "anthropic/claude-sonnet-5" },
    to: { provider: "nolo", model: "anthropic/claude-sonnet-5-5" },
    reason:
      "Sonnet 5 升级为 Sonnet 5.5（2026-09-28 起平台新一代）：官方价与 Sonnet 5 完全一致——$2/$10 每 1M、5m 缓存写 $2.50、5m 缓存读 $0.20（×8 折积分），换代不涨价",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "anthropic/claude-opus-5" },
    to: { provider: "nolo", model: "anthropic/claude-opus-5-5" },
    reason:
      "Opus 5 升级为 Opus 5.5（2026-09-24 起的平台新一代）：官方价 $4/$20、5m 缓存写 $5.00 / 缓存读 $0.20 每 1M（×8 折积分），比 Opus 5 的 $5/$25、缓存读 $0.50 更便宜，换代降价",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "anthropic/claude-fable-5" },
    to: { provider: "nolo", model: "anthropic/claude-fable-5-1" },
    reason:
      "Fable 5 升级为 Fable 5.1（2026-09-24 起的平台新一代）：官方价 $10/$50 每 1M 不变（缓存写 $12.50 不变），5m 缓存读由 $1.00 降到 $0.25，换代不涨价",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "anthropic/claude-fable-5-1" },
    to: { provider: "nolo", model: "anthropic/claude-fable-5-2" },
    reason:
      "Fable 5.1 升级为 Fable 5.2（2026-11-15 起的平台新一代）：换代降价——官方价 $10/$50 → $8/$40 每 1M，缓存写 $12.5 → $10，缓存读 $0.25 → $0.20",
    kind: "upgrade",
  },
  // 2026-11-18：Haiku 4.5 从平台目录撤下，存量记录升级到接替它的 Haiku 5.5
  // （1M 上下文；目标已登记上游路由与平台价，不落零价虚拟模型）。
  {
    from: { provider: "nolo", model: "anthropic/claude-haiku-4-5" },
    to: { provider: "nolo", model: "anthropic/claude-haiku-5-5" },
    reason:
      "Haiku 4.5 从平台目录撤下（2026-11-18，由 Haiku 5.5 接替）：升级到 Haiku 5.5 获得 1M 上下文，单价不变",
    kind: "upgrade",
  },
  // 2026-11-18：Kimi 平台目录只保留 K3.1 Pro（K3 / K2.6 撤下）。K3.1 Pro 上游
  {
    from: { provider: "nolo", model: "kimi-k3" },
    to: { provider: "nolo", model: "kimi-k3.1-pro" },
    reason:
      "Kimi K3 升级为 K3.1 Pro（2026-11-18 上架）：Baseten 官方价 $3/$15 → $2/$10 每 1M，换代降价",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "kimi-k2.6" },
    to: { provider: "nolo", model: "kimi-k3.1-pro" },
    reason:
      "Kimi K2.6 从平台目录撤下（2026-11-18，owner 决定 Kimi 只保留 3.1 Pro）：升级到 K3.1 Pro",
    kind: "upgrade",
  },
  {
    from: { provider: "fireworks", model: "accounts/fireworks/models/minimax-m3" },
    to: { provider: "fireworks", model: "accounts/fireworks/models/minimax-m3p1-flash" },
    reason: "MiniMax M3 记录升级到 M3.1 Flash（2026-11-04 owner 决定：仍走 fireworks 通道）",
  },
  {
    from: { provider: "fireworks", model: "accounts/fireworks/models/kimi-latest" },
    to: { provider: "fireworks", model: "accounts/fireworks/models/kimi-k3" },
    reason: "Kimi 历史 id 统一到 Kimi K3.1 Pro（2026-11-04 owner 决定：Kimi 只保留 3.1 Pro）",
  },
  {
    from: { provider: "fireworks", model: "accounts/fireworks/models/kimi-k2p7-code" },
    to: { provider: "fireworks", model: "accounts/fireworks/models/kimi-k3" },
    reason: "Kimi 历史 id 统一到 Kimi K3.1 Pro",
  },
  {
    from: { provider: "fireworks", model: "accounts/fireworks/models/kimi-k2p6" },
    to: { provider: "fireworks", model: "accounts/fireworks/models/kimi-k3" },
    reason: "Kimi 历史 id 统一到 Kimi K3.1 Pro",
  },
  {
    from: { provider: "xai", model: "grok-4.5" },
    to: { provider: "nolo", model: "grok-4.6" },
    reason: "xai provider 记录统一到 nolo（Grok 4.5 升级为 4.6），OAuth 订阅通道保留",
  },
  {
    from: { provider: "xai", model: "grok-4.6" },
    to: { provider: "nolo", model: "grok-4.6" },
    reason: "xai provider 记录统一到 nolo 平台托管（上游 xAI 官方 API）",
  },
  // Gemini 3.1 Pro 平台下线（2026-10，被 Gemini 4 Argon 取代）：nolo/google 直连存量记录升级。
  // 2026-12-01 起 Argon 也撤下（由 Neon 接替），迁移目标直接指向 Neon，避免落到已下架 id。
  {
    from: { provider: "nolo", model: "gemini-3.1-pro" },
    to: { provider: "nolo", model: "gemini-4-neon" },
    reason:
      "Gemini 3.1 Pro 下线，由 Gemini 4 Neon 接替（nolo 平台托管，官方价 $3/$15 每 1M）",
    kind: "upgrade",
  },
  {
    from: { provider: "google", model: "gemini-3.1-pro" },
    to: { provider: "nolo", model: "gemini-4-neon" },
    reason:
      "Gemini 3.1 Pro 下线，google provider 记录统一到 nolo Gemini 4 Neon（官方价 $3/$15 每 1M）",
  },
  // 2026-11-18：Gemini 2.5 Pro 从平台目录撤下，存量记录统一指向 Gemini 4 Carbon。
  // ⚠️ 换代附带规格变化：Carbon 输出上限 32K（2.5 Pro 为 64K），上下文同为 1M。
  {
    from: { provider: "nolo", model: "gemini-2.5-pro" },
    to: { provider: "nolo", model: "gemini-4-carbon" },
    reason:
      "Gemini 2.5 Pro 从平台目录撤下（2026-11-18）：存量升级到 Gemini 4 Carbon（上下文同为 1M，输出上限由 64K 降为 32K）",
    kind: "upgrade",
  },
  {
    from: { provider: "google", model: "gemini-2.5-pro" },
    to: { provider: "nolo", model: "gemini-4-carbon" },
    reason:
      "Gemini 2.5 Pro 从平台目录撤下（2026-11-18）：google provider 记录统一到 nolo Gemini 4 Carbon（上下文同为 1M，输出上限由 64K 降为 32K）",
  },
  {
    from: { provider: "nolo", model: "gemini-4-argon" },
    to: { provider: "nolo", model: "gemini-4-neon" },
    reason:
      "Gemini 4 Argon 从平台目录撤下（2026-12-01，由 Gemini 4 Neon 接替）：升级到 Neon（官方 $3/$15 每 1M），执行与计费按 Neon",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "gpt-6.1-sol" },
    to: { provider: "nolo", model: "gpt-6.2-sol" },
    reason:
      "GPT-6.1 Sol 从平台目录撤下（2026-12-01，由 GPT-6.2 Sol 接替）：升级到 6.2，执行与计费按 6.2",
    kind: "upgrade",
  },
  {
    from: { provider: "nolo", model: "glm-5.2" },
    to: { provider: "nolo", model: "glm-5.3" },
    reason: "GLM 5.2 升级为 GLM 5.3（baseten zai-org/GLM-5.3），统一走 nolo 平台托管",
    kind: "upgrade",
  },
  {
    from: { provider: "zai", model: "glm-5.2" },
    to: { provider: "nolo", model: "glm-5.3" },
    reason: "GLM 5.2 升级为 GLM 5.3（baseten zai-org/GLM-5.3），统一走 nolo 平台托管",
  },
  // MiniMax M 系旧模型 → MiniMax-M3.1-Flash 的兼容指向（2026-10-19 官方公告）：
  // 开放平台 models.md 已把 M2.7 / M2.5 / M2.1 / M2 系列列入「历史模型（均已下线）」，
  // 其中 M2.5、M2.7 系列自 2026-10-19 起停止向新用户开放、2026-11-18 正式下线；
  // 旧 preset 默认的 MiniMax-Text-01 也已不在官方可用模型清单里。
  // 这里只在同一 provider 内换代（保留用户自带 Key 的 minimax 通道，不劫持到 nolo），
  // 让存量 agent 提前指向仍受支持的旗舰，而不是等到下线当日才对话失败。
  {
    from: { provider: "minimax", model: "MiniMax-Text-01" },
    to: { provider: "minimax", model: "MiniMax-M3.1-Flash" },
    reason:
      "MiniMax-Text-01 已不在官方可用模型清单（models.md），换代到 MiniMax-M3.1-Flash",
    kind: "upgrade",
  },
  {
    from: { provider: "minimax", model: "MiniMax-M2.7" },
    to: { provider: "minimax", model: "MiniMax-M3.1-Flash" },
    reason: "M2.7 系列 2026-11-18 正式下线（2026-10-19 起停止向新用户开放），换代到 M3.1 Flash",
    kind: "upgrade",
  },
  {
    from: { provider: "minimax", model: "MiniMax-M2.7-highspeed" },
    to: { provider: "minimax", model: "MiniMax-M3.1-Flash" },
    reason: "M2.7 系列 2026-11-18 正式下线（2026-10-19 起停止向新用户开放），换代到 M3.1 Flash",
    kind: "upgrade",
  },
  {
    from: { provider: "minimax", model: "MiniMax-M2.5" },
    to: { provider: "minimax", model: "MiniMax-M3.1-Flash" },
    reason: "M2.5 系列 2026-11-18 正式下线（2026-10-19 起停止向新用户开放），换代到 M3.1 Flash",
    kind: "upgrade",
  },
  {
    from: { provider: "minimax", model: "MiniMax-M2.5-highspeed" },
    to: { provider: "minimax", model: "MiniMax-M3.1-Flash" },
    reason: "M2.5 系列 2026-11-18 正式下线（2026-10-19 起停止向新用户开放），换代到 M3.1 Flash",
    kind: "upgrade",
  },
  {
    from: { provider: "minimax", model: "MiniMax-M2.1" },
    to: { provider: "minimax", model: "MiniMax-M3.1-Flash" },
    reason: "M2.1 系列已在官方历史模型（均已下线），换代到 M3.1 Flash",
    kind: "upgrade",
  },
  {
    from: { provider: "minimax", model: "MiniMax-M2.1-highspeed" },
    to: { provider: "minimax", model: "MiniMax-M3.1-Flash" },
    reason: "M2.1 系列已在官方历史模型（均已下线），换代到 M3.1 Flash",
    kind: "upgrade",
  },
  {
    from: { provider: "minimax", model: "MiniMax-M2" },
    to: { provider: "minimax", model: "MiniMax-M3.1-Flash" },
    reason: "MiniMax-M2 已在官方历史模型（均已下线），换代到 M3.1 Flash",
    kind: "upgrade",
  },
] as const;

export interface ModelIdentity {
  provider?: string | null;
  model?: string | null;
}

/** DeepSeek 家族模型：第三方 provider 托管时一律迁到 nolo（规则级兜底，不维护 provider 列表）。 */
const DEEPSEEK_FAMILY_MODELS = new Set([
  "deepseek-flash",
  "deepseek-v4-flash",
  "deepseek-v4-flash-vision-exp",
  "deepseek-v4-pro",
]);

/**
 * 已下架且无兼容替代的模型（跨 provider 判定，name 大小写不敏感）。
 * 表内无显式条目时兜底到 nolo DeepSeek Flash。来源：git 下线记录 +
 * modelRegistry 移除清单（kimi-k2.7-code、kimi-k2.5、minimax-m2p7、
 * qwen3p6-plus、devstral、o3-pro 等）。
 * 注意：有显式兼容目标的（如 minimax-m3 → deepseek-flash）不进本集合。
 */
const DELISTED_MODELS = new Set([
  "kimi-k2.7-code", // 2026-08 Kimi K2.7 Coding 支持移除
  "accounts/fireworks/models/kimi-k2p7-code", // Fireworks 平台 Kimi K2.7 Coding 真实 ID（历史 createSpaceAgents）
  "kimi-k2.5", // 2026-05-25 Kimi K2.5 下线
  "moonshotai/kimi-k2.5", // 同名 registry 路径写法
  "accounts/fireworks/models/kimi-k2p5", // Fireworks 平台 Kimi K2.5 真实 ID（历史 createSpaceAgents）
  "kimi-k2p5", // 短名变体
  "accounts/fireworks/models/minimax-m2p5", // MiniMax M2.5 移除
  "accounts/fireworks/models/minimax-m2p7", // MiniMax M2.7 移除
  "minimax-m2p5", // 短名变体
  "minimax-m2p7", // 短名变体
  "accounts/fireworks/models/qwen3p6-plus", // Qwen 3.6 Plus 移除
  "qwen3p6-plus", // 短名变体
  "devstral-2512", // devstral 移除
  "devstral", // 短名变体
  "grok-4.3",
  "grok-3", // 早期 Grok 3 移除
  "grok-3-beta", // 早期 Grok 3 Beta 移除
  "grok-3-fast-beta", // 早期 Grok 3 Fast Beta 移除
  "grok-2-vision", // 早期 Grok 2 Vision 移除
  "o3-pro", // o3-pro 移除
  "mimo-v2.5-pro", // Xiaomi MiMo provider 移除（2026-08）
]);

/** 无兼容替代的下架模型统一兜底目标。 */
export const DELISTED_MODEL_FALLBACK = {
  provider: "nolo",
  model: "deepseek-flash",
} as const;

/** 查表：给定 provider + model，返回命中迁移（无则 undefined）。provider/model 大小写不敏感。 */
export function lookupModelUpgrade(
  provider?: string | null,
  model?: string | null,
): ModelUpgrade | undefined {
  if (!provider || !model) return undefined;
  const p = provider.trim().toLowerCase();
  const m = model.trim().toLowerCase();
  const exact = MODEL_UPGRADE_TABLE.find(
    (u) =>
      u.from.provider.toLowerCase() === p && u.from.model.toLowerCase() === m,
  );
  if (exact) return exact;
  // 规则级兜底：任何非 nolo provider 的 DeepSeek 系列模型（fireworks / deepinfra /
  // deepseek 等，含未来新增 provider）统一迁移到 nolo 平台托管。
  if (p !== "nolo" && DEEPSEEK_FAMILY_MODELS.has(m)) {
    return {
      from: { provider: p, model: m },
      // deepseek-v4-pro 已恢复上架，保持 pro 身份；其余旧名统一到 flash。
      to: {
        provider: "nolo",
        model: m === "deepseek-v4-pro" ? "deepseek-v4-pro" : "deepseek-flash",
      },
      reason: "第三方 provider 的 DeepSeek 系列模型统一迁移到 nolo 平台托管",
    };
  }
  // 兜底规则：已下架且无显式兼容映射的模型，一律迁移到 nolo DeepSeek Flash。
  if (DELISTED_MODELS.has(m)) {
    return {
      from: { provider: p, model: m },
      to: { ...DELISTED_MODEL_FALLBACK },
      reason: `模型 ${m} 已下架且无兼容替代，统一兜底到 nolo DeepSeek Flash`,
    };
  }
  return undefined;
}

/** 给定 provider + model，返回应迁移到的目标（无命中返回原值）。 */
export function resolveModelUpgrade(
  provider?: string | null,
  model?: string | null,
): ModelIdentity {
  const hit = lookupModelUpgrade(provider, model);
  if (!hit) return { provider, model };
  return { provider: hit.to.provider, model: hit.to.model };
}
