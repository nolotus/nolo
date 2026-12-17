/**
 * Platform builtin agent catalog — 单一真相源（运行时字段）。
 *
 * 覆盖所有代码层创建的「平台内置 / 公开」agent 的运行时字段：
 * id、name、provider、model、apiSource、useServerProxy 与图片工作流字段。
 *
 * 派生关系（手抄全部消失）：
 * - `packages/core/builtinAgents.ts` 的 key/id 常量 → 从本目录派生
 * - `packages/agent-runtime/builtinPlatformAgentConfigs.ts` 的运行时兜底表 → 从
 *   `runtimeFallback: true` 条目派生（2026-09-10 兜底最小化后仅 nolo + quick-chat 档位 + Kimi K2.6 兼容，记录缺失时合成配置）
 *
 * 内容字段（introduction / greeting / prompt / tools / tags / 价格）留在
 * `scripts/createSpaceAgents.ts` 的 seed 定义（写库用，运行时不需要）；
 * seed 与目录的一致性由 `createSpaceAgents.source.test.ts` 的断言锁住。
 *
 * 模型换代流程：只改本目录对应条目的 `model`/`name`（id 保持稳定，用户收藏不
 * 失效）→ 兜底表 / 常量自动跟随。seed 内容层（packages/core/publicAgentSeeds.ts）
 * 的 provider/model 需同步改，一致性测试会提示。
 *
 * **不需要跑任何数据迁移脚本**：平台条目的字段真值由
 * `packages/agent-runtime/publicAgentCatalogOverride.ts` 在读取时从本目录 + seed
 * 覆写，DB 记录只决定「这个 key 是否还存在」（供硬 key 引用解析）。
 *
 * 三个维度：`group` 表达「builtin 平台内置 6 个 / public 广场公开（需 seed）/
 * internal 内部管线基础设施（不上架、不需 seed）」，`lifecycle` 表达
 * 「active 在架 / retired 已退场」（internal 兼容条目一律 retired：只保留运行时
 * 路由，广场列表必须过滤其存量 DB 记录，否则 /explore 会泄漏已下架 agent），
 * `runtimeFallback` 表达「运行时兜底需要与否」——正交，可独立取值（如 @nolo 是
 * builtin 组但需要兜底）。agent key 前缀构造/解析统一走 `core/prefix.ts`
 * （publicAgentKey / parsePublicAgentId）。
 */

export type BuiltinAgentCatalogEntry = {
  /** 稳定 id（不随模型版本变化） */
  id: string;
  name: string;
  provider: string;
  model: string;
  apiSource?: string;
  useServerProxy?: boolean;
  /**
   * builtin = 平台内置 6 个（BUILTIN_PLATFORM_AGENT_KEYS）；public = 广场公开；
   * internal = 仅供内部管线调用的基础设施 agent（如图片预处理器），需要运行时
   * 兜底配置，但不上架广场、不写库、不需要 createSpaceAgents seed。注意其请求
   * 仍走平台托管路由并照常按用量计费，只是不作为独立广场商品定价/售卖。
   */
  group: "builtin" | "public" | "internal";
  /**
   * active = 在架（缺省）；retired = 已退场。retired 条目只保留条目本身
   * （运行时路由 / 存量记录兼容），广场列表（fetchPublicAgents 的 DB+catalog
   * overlay）必须过滤同 ID 的存量 DB 记录、也不得合成上架——否则已下架的
   * agent 会以 DB 旧记录的形式继续出现在 /explore（2026-09-23 GPT-5.5 Pro
   * 线上泄漏即此形态）。internal 兼容条目一律 retired。
   * 注意：换代只改model（id 稳定）不算 retired——retired 是「商品退场」，
   * 该 ID 不再作为广场商品存在（如 GLM 5.2 的 ID 已原地换代为 GLM 5.3，
   * 那条是 active）。
   */
  lifecycle?: "active" | "retired";
  /**
   * 上架时间（毫秒时间戳，一律写 UTC 零点）。
   *
   * 广场「综合排序」（`ai/agent/utils/sortUtils` 的新鲜度项 + 冷启动加成）唯一
   * 可信的时间真值：此前排序读 `publishedAt`，但全仓没有写入方（恒 0），新鲜度
   * 项恒 0 → 所有平台 agent 分数并列 → 落到 id 字典序兜底，新上架的 Claude
   * Sonnet 5.5 在 /explore 里排到最后。本字段经
   * `agent-runtime/publicAgentCatalogOverride` 透传到记录的 `publishedAt`。
   *
   * 填写纪律：只填**代码注释里明确写出了日期**的条目（注明出处），拿不到就留空
   * ——留空 = 「未知」，新鲜度 0，禁止按感觉补一个日期（会把排序口径变成猜的）。
   * 用户自建 agent 永远不走本字段。
   */
  releasedAtMs?: number;
  /**
   * true = 需要运行时兜底（@nolo 引导 / quick-chat 档位 / Kimi K2.6 兼容）。
   * 记录在本地/远端缺失时，runtime 用目录合成配置，保证进站即用。
   * 2026-09-10 兜底最小化：广场档与图片助手不再兜底（记录缺失时明确 404）。
   */
  runtimeFallback?: boolean;
  // 图片工作流字段（与 createSpaceAgents 的 imageWorkflow/imageConfig 对齐）
  hasImageOutput?: boolean;
  imageModel?: string;
  imageWorkflow?: "generate" | "edit" | "continuous";
  imageConfig?: { enabled: boolean };
};

/**
 * catalog 上架时间写法：只接受 `YYYY-MM-DD` 并落到 UTC 零点。
 * 用 `new Date("2026-09-28")` 也行，但显式 UTC 零点能避免后来的人写成
 * `new Date(2026, 8, 28)`（本地时区）把日期漂成前一天。
 */
function releasedAt(isoDate: string): number {
  return Date.parse(`${isoDate}T00:00:00.000Z`);
}

export const BUILTIN_AGENT_CATALOG: BuiltinAgentCatalogEntry[] = [
  // ── 平台内置 6 个（builtinAgents BUILTIN_*）──
  {
    id: "01NOLOAPPBLD000000019KCKT0",
    group: "builtin",
    name: "nolo",
    provider: "nolo",
    model: "muse-ember-1.1",
    runtimeFallback: true,
  },
  {
    id: "01APPBUILDER00000001YAII3I",
    // 2026-11 退场：应用构建能力已转为内置 skill（feedback / agent-creator /
    // app-builder，见 ai/skills/specialistSkills.ts），入口统一走「用户当前
    // 选中的 Agent + 对话级技能挂载」，不再需要专用预置 Agent。
    // 保持 group: "builtin"（与 lifecycle 正交）以维持 BUILTIN_PLATFORM_AGENT_KEYS、
    // 信任档与历史旧对话的回读/路由兼容；lifecycle=retired 让广场过滤掉它。
    group: "builtin",
    lifecycle: "retired",
    name: "应用构建助手",
    provider: "nolo",
    model: "deepseek-flash",
  },
  {
    id: "01ECOMMERCEAG00000001PYQ2J",
    // 已退场（淘宝/京东专用工具已下线）：group 与 lifecycle 正交——保持 builtin 组，
    // 让 BUILTIN_PLATFORM_AGENT_KEYS / resolveAgentReadServers / 平台路由继续兼容
    // 旧对话与硬 key 引用；lifecycle=retired 使 retiredCatalogIds() 在广场过滤它。
    group: "builtin",
    lifecycle: "retired",
    name: "电商商品参数助手",
    // provider 必须是 "nolo"（平台托管命名空间）：平台价只注册在 nolo 下，
    // 写上游名 "openai" 会落零价虚拟模型（gpt-6-luna 在此口径下 cost=0 →
    // 该 agent 的调用永久不计费）。同 01GPT56LUNPB 的既定约定。
    provider: "nolo",
    model: "gpt-6-luna",
  },
  {
    id: "01NOLOAGENTCRT000000000001",
    // AI 创建助手退场：能力转内置 skill agent-creator，入口走「用户当前选中的
    // Agent + 对话级技能挂载」，保持 builtin 组做历史兼容。
    group: "builtin",
    lifecycle: "retired",
    name: "AI 创建助手",
    provider: "nolo",
    model: "deepseek-flash",
  },
  {
    id: "01NOLOFEEDBACKA000000000R2",
    // 已退场：反馈入口已收归「默认 Agent + feedback 技能 + 窄权限 submitFeedback 服务端工具」，
    // 不再依赖跨租户 addTableRow/notifyUser 白名单；保持 builtin 组做历史对话兼容。
    group: "builtin",
    lifecycle: "retired",
    name: "反馈入口",
    provider: "nolo",
    model: "deepseek-flash",
  },
  {
    id: "01CHROMEOPR000000000001",
    // 已退场：无生产 UI/路由入口；保持 builtin 组（同电商条目）以保留历史 key
    // 的平台集群回读与路由，lifecycle=retired 保证广场不泄漏。
    group: "builtin",
    lifecycle: "retired",
    name: "Chrome 操作员",
    provider: "nolo",
    model: "deepseek-flash",
  },
  // ── quick-chat 档位 public（图片助手已无 runtimeFallback，见下方图片档段） ──
  // 2026-09-10 兜底最小化：runtimeFallback 只保留产品代码显式引用的条目
  // （nolo 默认档、SYSTEM_BUILTIN_TRUSTED 的 flash/pro/glm-flash）。广场档与图片助手不再
  // 兜底——记录缺失时明确报 Agent not found，而不是合成无 prompt 的裸配置。
  {
    id: "01DSV4FLASHPB00000000JFPFD",
    group: "public",
    name: "DeepSeek Flash",
    provider: "nolo",
    model: "deepseek-flash",
    runtimeFallback: true,
  },
  {
    id: "01DSV4PRONPB00000001VIR3EK",
    group: "public",
    name: "DeepSeek V4 Pro",
    provider: "nolo",
    model: "deepseek-v4-pro",
    runtimeFallback: true,
  },
  {
    id: "01GLM52DIPB00000000I3E2MY",
    group: "public",
    name: "GLM 5.3",
    provider: "nolo",
    model: "glm-5.3",
  },
  {
    id: "01GLMFLASHPB00000000BT20BC",
    group: "public",
    name: "GLM 5.3 Flash",
    provider: "nolo",
    model: "glm-5-3-flash",
    runtimeFallback: true,
  },
  {
    id: "01KIMIK26OLLAMA0000000001",
    // 已下架的公共入口：保留 internal catalog entry 仅用于旧 Agent 记录的运行时兼容。
    group: "internal",
    lifecycle: "retired",
    name: "Kimi K2.6（兼容）",
    provider: "nolo",
    model: "kimi-k2.6",
    runtimeFallback: true,
  },
  // ── 广场公开聊天档（从 createSpaceAgents PUBLIC_AGENT_DEFS 收编，2026-08-19）──
  // ID 与 createSpaceAgents 的 deterministicId 结果一致；provider 按 agentSeedBuilder
  // 默认规则：显式 provider 用显式值，未写则 openai。
  // 2026-09-10 预设收敛：GPT-5.6 Sol/Terra、GPT-5.5 Pro 从广场退场转 internal 兼容，
  // 公开聊天档只保留 Luna + nolo 托管组 + 图片档（图片档仍在广场，但不再 runtimeFallback）。
  {
    id: "01GPT56SOLPB00000000VXMGCW",
    // 已从广场/预设退场（2026-09-10）：保留 internal 兼容条目，仅为存量 agent
    // 记录提供运行时路由；不再出现在广场与 createSpaceAgents 播种清单。
    group: "internal",
    lifecycle: "retired",
    name: "GPT-5.6 Sol（兼容）",
    provider: "openai",
    model: "gpt-5.6-sol",
  },
  {
    id: "01GPT56TERPB00000001UX7RKW",
    // 已从广场/预设退场（2026-09-10）：同 Sol，internal 兼容。
    group: "internal",
    lifecycle: "retired",
    name: "GPT-5.6 Terra（兼容）",
    provider: "openai",
    model: "gpt-5.6-terra",
  },
  {
    id: "01GPT56LUNPB00000001VVVZHS",
    // 2026-09-23 换代：同一稳定 ID（用户收藏 / 别名 / Space 内容键不失效）升级为
    // 平台托管 GPT-6 Luna。注意与 retired 的区别：Luna 是在架商品原地换代，
    //
    // provider 必须是 "nolo"（平台托管命名空间），不能写上游名 "openai"：
    // ① 计费按 calculatePrice(provider, model) 查价，平台价只注册在 nolo 下，
    //    写 openai 会落零价虚拟模型（2026-09-24 实测 openai/gpt-6-luna → cost 0）；
    // ② agent-run 的托管路由门 isPlatformManagedProvider 只认 nolo/deepseek/
    //    kimi 系，provider 非 nolo 时读不到 hosted routing table，直连 key 也拿不到。
    // 平台 agent 统一收敛到 nolo provider 是既定方向（见 modelUpgradeTable 的
    // 「尽量迁移到 nolo 平台托管」原则），其余上游名 provider 逐步退场。
    group: "public",
    lifecycle: "active",
    name: "GPT-6 Luna",
    provider: "nolo",
    model: "gpt-6-luna",
  },
  {
    id: "01GPT55PROPUB00000000IV47M",
    // 已从广场/预设退场（2026-09-10 retired，2026-09-23 起 overlay 强制过滤
    // 存量 DB 记录）：internal 兼容，理由同 Sol。
    group: "internal",
    lifecycle: "retired",
    name: "GPT-5.5 Pro（兼容）",
    provider: "openai",
    model: "gpt-5.5-pro",
  },
  {
    id: "01CLSO50DIPB00000000A1DVVU",
    // 旧代 Claude 广场入口（2026-09-01 下架时随条目删除，只剩线上孤儿记录，
    // 2026-09-24 重新收编）：internal + retired 保留运行时兼容，广场由 overlay
    // 按 retiredCatalogIds 过滤其存量 agent-pub-* 记录（退场 ≠ 删除——Space
    // contentKey / dialog primaryAgentKey 硬引用不断链）。model 沿用 2026-09-15
    // 恢复的真实 DeepInfra 官方名（与平台模型名同名）。
    group: "internal",
    lifecycle: "retired",
    name: "Claude Sonnet 5（兼容）",
    provider: "nolo",
    model: "anthropic/claude-sonnet-5",
  },
  {
    id: "01FABLE5DIPB00000001VJBKM4",
    // 同 Sonnet 5：旧代 Claude 广场入口转 internal + retired 兼容条目。
    group: "internal",
    lifecycle: "retired",
    name: "Claude Fable 5（兼容）",
    provider: "nolo",
    model: "anthropic/claude-fable-5",
  },
  {
    id: "01CLOP48DIPB0000000001OI1W",
    // 同 Sonnet 5 / Fable 5。这条尤其重要：线上同时存在
    // agent-system-01CLOP48DIPB...（userId=system）与 owner 副本。catalog 若无该
    // 条目，overlay 的「DB 有、catalog 无 → 用户自建」规则会把 system 名下记录当成
    // 用户自建保留——正是 2026-09-24 设计会商点名的「事故复活通道」实例。
    group: "internal",
    lifecycle: "retired",
    name: "Claude Opus 5（兼容）",
    provider: "nolo",
    model: "anthropic/claude-opus-5",
  },
  // Claude 系 2026-09-24 广场重新上架：只上架最新一代（Fable 5.1 / Opus 5.5）。
  // 平台托管通道 2026-09-15 起已是真实 DeepInfra 模型（nolo 目录），provider
  // 收敛到 nolo 命名空间；旧代 Sonnet 5 / Fable 5 只保留上面的 retired 兼容条目。
  // Gemini 文本档只上架最新一代：旧版留在广场只会分散选择、拉长列表，而
  // 用户想要的是「最新的那个 Gemini」。旧版模型标识、路由与定价条目仍保留用于
  // 兼容历史请求，下架的只是广场入口。
  {
    id: "01CLDFBL51PB000000013N70D7",
    group: "public",
    lifecycle: "active",
    // 2026-11-18 换代：Fable 5.1 模型已从平台目录撤下，广场档改用接替者 5.2。
    // id / presetKey 保持不变（硬 key 引用：收藏、Space contentKey 与存量记录）。
    name: "Claude Fable 5.2",
    provider: "nolo",
    model: "anthropic/claude-fable-5-2",
    // 2026-09-24 广场重新上架（见上方 2026-09-24 上架注释）——上架时间真值。
    releasedAtMs: releasedAt("2026-09-24"),
  },
  {
    id: "01CLDOPU55PB00000001MQHSW0",
    group: "public",
    lifecycle: "active",
    name: "Claude Opus 5.5",
    provider: "nolo",
    model: "anthropic/claude-opus-5-5",
    // 出处：ai/llm/platformHosted.ts 价格表注释「Claude Opus 5.5（2026-09-22 发布）」。
    releasedAtMs: releasedAt("2026-09-22"),
  },
  {
    // ID = deterministicId("01CLSNET55PB", "shared-space-anthropic-claude-sonnet-5-5")，
    // 与 PUBLIC_AGENT_DEFS 里的 CLAUDE_SONNET_5_5_DEF 逐字一致（builtinAgents.identity
    // 测试做 1:1 交叉断言）。
    id: "01CLSNET55PB000000009P2SAA",
    group: "public",
    lifecycle: "active",
    name: "Claude Sonnet 5.5",
    provider: "nolo",
    model: "anthropic/claude-sonnet-5-5",
    // 出处：ai/llm/platformHosted.ts「Claude Sonnet 5.5（2026-09-28 发布）」+
    // platformHostedRoutingTable.ts「2026-09-28 发布，替换上一代 Sonnet 5 上架」。
    releasedAtMs: releasedAt("2026-09-28"),
  },
  // ── 顾问档（2026-10-20 求助模式 escalation-help-mode 上架）──
  // 这三个模型此前只在平台模型目录里（可计价、可路由），但 catalog 无条目 →
  // 没有可派发的 agentKey，求助模式无法用 `startAgentRun` 派顾问子 run。
  // 三个 ID 都由 deterministicId 派生（种子串见 publicAgentSeeds 的对应 DEF），
  // builtinAgents.identity.test 做 1:1 交叉断言，禁止手抄漂移。
  {
    // deterministicId("01GPT6ASTRAP", "shared-space-nolo-gpt-6-astra")
    // 2026-12-15 换代：广场 Astra 档升级为 GPT-6.3 Astra。
    // id / deterministicId / presetKey 保持不变（硬 key 引用），只换展示名、model 与发布日。
    id: "01GPT6ASTRAP00000001H1J4UG",
    group: "public",
    lifecycle: "active",
    name: "GPT-6.3 Astra",
    provider: "nolo",
    model: "gpt-6.3-astra",
    // 出处：platformHosted 目录记录的官方发布日（2026-12-11）。
    releasedAtMs: releasedAt("2026-12-11"),
  },
  {
    // deterministicId("01GPT61SOLPB", "shared-space-nolo-gpt-6-1-sol")
    // 2026-12-01 换代：GPT-6.1 Sol 已从平台目录撤下，广场档改用接替者 GPT-6.2 Sol。
    // id / deterministicId / presetKey 保持不变（硬 key 引用），只换展示名与 model。
    id: "01GPT61SOLPB00000001DADDP0",
    group: "public",
    lifecycle: "active",
    name: "GPT-6.2 Sol",
    provider: "nolo",
    model: "gpt-6.2-sol",
    // releasedAtMs 沿用原条目上架日（2026-10-13）；模型换代日为 2026-12-01，
    // 6.2 官方发布日见 platformHosted.ts 的 PLATFORM_HOSTED_GPT_6_2_SOL_PRICE 注释。
    releasedAtMs: releasedAt("2026-10-13"),
  },
  {
    // deterministicId("01KIMIK3PLAZ", "shared-space-nolo-kimi-k3")
    id: "01KIMIK3PLAZ00000000CBJU3S",
    group: "public",
    lifecycle: "active",
    // 2026-11-18 换代：Kimi K3 模型已从平台目录撤下，广场档改用接替者 K3.1 Pro。
    // id / deterministicId 保持不变（硬 key 引用），只换展示名与 model。
    name: "Kimi K3.1 Pro",
    provider: "nolo",
    model: "kimi-k3.1-pro",
    // 出处：无官方发布日的代码出处（platformHosted 目录对 K3 家族未填 releasedAtMs；
    // 价格注释里的 2026-09-15 是 Baseten 页面核价日，不是发布日）。
    // 填本次广场上架日（2026-10-20），不猜官方日期。
    releasedAtMs: releasedAt("2026-10-20"),
  },
  {
    id: "01GEM37FLPB00000000FJCRNC",
    group: "public",
    name: "Gemini 3.8 Flash",
    provider: "nolo",
    model: "gemini-3.8-flash",
  },
  {
    // 2026-12-01 换代：Gemini 4 Argon 已从平台目录撤下，广场档改用接替者 Gemini 4 Neon。
    // id / deterministicId / presetKey 保持不变（硬 key 引用），只换展示名与 model。
    id: "01GEM4ARGPB00000001TDQ94E",
    group: "public",
    name: "Gemini 4 Neon",
    provider: "nolo",
    model: "gemini-4-neon",
  },
  {
    // deterministicId("01GEM4HYDPB", "shared-space-google-gemini-4-hydrogen")
    id: "01GEM4HYDPB00000000URUY06",
    group: "public",
    lifecycle: "active",
    name: "Gemini 4 Hydrogen",
    provider: "nolo",
    model: "gemini-4-hydrogen",
    // 出处：2026-12-08 广场上架日（platformHosted 目录未填官方发布日，不猜官方日期）。
    releasedAtMs: releasedAt("2026-12-08"),
  },
  {
    // deterministicId("01GEM4CARPB", "shared-space-google-gemini-4-carbon")
    id: "01GEM4CARPB00000000PHHTAY",
    group: "public",
    lifecycle: "active",
    name: "Gemini 4 Carbon",
    provider: "nolo",
    model: "gemini-4-carbon",
    // 出处：2026-12-08 广场上架日（platformHosted 目录未填官方发布日，不猜官方日期）。
    releasedAtMs: releasedAt("2026-12-08"),
  },
  {
    // deterministicId("01MUSEMB11PB", "shared-space-meta-muse-ember-1-1")
    id: "01MUSEMB11PB00000001D4AEK0",
    group: "public",
    lifecycle: "active",
    name: "Muse Ember 1.1",
    provider: "nolo",
    model: "muse-ember-1.1",
    // 出处：platformHosted 目录记录的官方发布日（2026-12-08）。
    releasedAtMs: releasedAt("2026-12-08"),
  },
  {
    // deterministicId("01MNMAXM4PB", "shared-space-minimax-m4")
    id: "01MNMAXM4PB00000000A4EIQW",
    group: "public",
    lifecycle: "active",
    name: "MiniMax M4",
    provider: "nolo",
    model: "minimax-m4",
    // 出处：platformHosted 目录记录的官方发布日（2026-12-03）。
    releasedAtMs: releasedAt("2026-12-03"),
  },
  {
    id: "01GROK46PLAZ00000001PTJZ3K",
    group: "public",
    name: "Grok 4.6",
    provider: "xai",
    model: "grok-4.6",
  },
  // 2026-12 图像广场收敛：旧 3 个 GPT Image 2.6 碎片入口退场（group=internal +
  // lifecycle=retired，保留旧 ID 与历史对话兼容），能力并入内置 skill `image-creation`
  // 与统一广场入口 `01NB2LITEGEN00000001XE1MNO`（AI 图像创作）。
  {
    id: "01GPTIMG2GEN00000000SSEBOS",
    group: "internal",
    lifecycle: "retired",
    name: "GPT Image 2.6 图片生成器",
    provider: "nolo",
    model: "deepseek-flash",
    hasImageOutput: true,
    imageModel: "gpt-image-2.6-flare",
    imageWorkflow: "generate",
    imageConfig: { enabled: true },
  },
  {
    id: "01GPTIMG2EDT00000001R4R4H4",
    group: "internal",
    lifecycle: "retired",
    name: "GPT Image 2.6 图片编辑器",
    provider: "nolo",
    model: "deepseek-flash",
    hasImageOutput: true,
    imageModel: "gpt-image-2.6-sunburst",
    imageWorkflow: "edit",
    imageConfig: { enabled: true },
  },
  {
    id: "01GPTIMG2CNT00000000USKZFO",
    group: "internal",
    lifecycle: "retired",
    name: "GPT Image 2.6 连续创作助手",
    provider: "nolo",
    model: "deepseek-flash",
    hasImageOutput: true,
    imageModel: "gpt-image-2.6-flare",
    imageWorkflow: "continuous",
    imageConfig: { enabled: true },
  },
  {
    id: "01NB2LITEGEN00000001XE1MNO",
    group: "public",
    name: "AI 图像创作",
    provider: "nolo",
    model: "muse-ember-1.1",
    hasImageOutput: true,
    imageModel: "gemini-nano-banana-3",
    imageWorkflow: "continuous",
    imageConfig: { enabled: true },
  },
];

const CATALOG_BY_ID = new Map(BUILTIN_AGENT_CATALOG.map((e) => [e.id, e]));

export function builtinAgentCatalogEntryById(
  id: string | undefined | null,
): BuiltinAgentCatalogEntry | undefined {
  if (!id) return undefined;
  return CATALOG_BY_ID.get(id);
}

/**
 * 目录条目的上架时间（毫秒）；非 catalog ID / 未填日期一律 undefined。
 *
 * 未填 = 「未知」，不是 0：调用方据此区分「catalog 没给」与「catalog 说是 1970」。
 * 目前填了日期的只有 Claude 三档（Fable 5.1 / Opus 5.5 / Sonnet 5.5）；GPT-6 Luna
 * 刻意留空——catalog 注释写「2026-09-23 换代」、价格页注释写「2026-09-22 上线」，
 * 两个都是代码注释但日期不一致，不猜，留空按未知处理。
 */
export function catalogReleasedAtMs(
  id: string | undefined | null,
): number | undefined {
  const value = builtinAgentCatalogEntryById(id)?.releasedAtMs;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return value;
}

/** 所有需要运行时兜底的目录条目（nolo + quick-chat 档位 + Kimi K2.6 兼容） */
export function builtinRuntimeFallbackEntries(): BuiltinAgentCatalogEntry[] {
  return BUILTIN_AGENT_CATALOG.filter((e) => e.runtimeFallback === true);
}

/** 平台内置 6 个（BUILTIN_PLATFORM_AGENT_KEYS 的真相源） */
export function builtinPlatformEntries(): BuiltinAgentCatalogEntry[] {
  return BUILTIN_AGENT_CATALOG.filter((e) => e.group === "builtin");
}

/** 条目是否已退场（retired = 不上面板/广场，仅保留运行时兼容） */
export function isRetiredCatalogEntry(
  entry: BuiltinAgentCatalogEntry | undefined | null,
): boolean {
  return entry?.lifecycle === "retired";
}

/**
 * 全部 retired catalog ID（广场 overlay 的 stale DB 过滤集）。
 * 这些 ID 的存量 DB 记录不得再出现在 /explore；内部兼容与运行时路由不受影响
 * （chatHandler 直读 DB，不走 overlay）。
 */
export function retiredCatalogIds(): readonly string[] {
  return BUILTIN_AGENT_CATALOG.filter((e) => isRetiredCatalogEntry(e)).map(
    (e) => e.id,
  );
}
