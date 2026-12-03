/**
 * Platform-owned specialist skill graph（专职能力转系统内置 skill）。
 *
 * 背景：首页 QuickChat 不再用 LLM 分类器路由专职 agent（feedback / agent-creator /
 * app-builder）。这三个专职能力改为系统内置 skill，任何 agent 都可以在对话中
 * 自主 loadSkill("feedback") / loadSkill("agent-creator") / loadSkill("app-builder")
 * 交叉使用，不依赖交接（inline handoff / startAgentRun）。
 *
 * 内容来源：原 scripts/helpers/platformAgentPresets.ts 中三个专职 agent 的
 * prompt + 工具包（APP_BUILDER_AGENT_CONFIG / AGENT_CREATOR_AGENT_CONFIG /
 * FEEDBACK_AGENT_CONFIG）。这三个 config 已随死代码清理删除（PLATFORM_BUILTIN_AGENTS
 * 无消费者），本模块内容为最终真相源。
 *
 * 本模块与 codingSkills.ts 同构：提供 builtin 回退解析（resolveSpecialistBuiltinSlug）
 * 与无 userId 内容构建（buildSpecialistSkillContentBySlug）。内容全部来自代码，
 * 通过 builtinSkillRegistry 暴露给运行时，不落库。
 */

import type { ReferenceItem } from "app/types";
import { APP_CREATION_SPEC_MARKDOWN } from "core/appCreationSpec";
import { nolotusId } from "core/init";
import { CAPABILITY_PACK_BY_ID, expandEnabledPacks } from "ai/tools/toolPacks";
import {
  buildSkillDocMarkdown,
  type SkillDocConfig,
} from "./skillDocProtocol";

export const SPECIALIST_SKILL_SLUGS = [
  "feedback",
  "agent-creator",
  "nolo-app",
  "automation",
  "memory",
] as const;

export const SPECIALIST_SKILL_SLUG_ALIASES: Record<string, SpecialistSkillSlug> = {
  "app-builder": "nolo-app",
};

export type SpecialistSkillSlug = (typeof SPECIALIST_SKILL_SLUGS)[number];

type SpecialistSkillSeedDef = {
  slug: SpecialistSkillSlug;
  title: string;
  description: string;
  body: string;
  toolNames?: readonly string[];
};

/** Same FNV-1a deterministic id used by codingSkills / scripts/helpers/skillDocHelpers. */
function deterministicId(prefix: string, seed: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  const suffix = h.toString(36).toUpperCase().padStart(14, "0");
  return (prefix + suffix).slice(0, 26);
}

function normalizeSkillSeed(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function buildSpecialistSkillId(slug: SpecialistSkillSlug): string {
  return deterministicId("01SK", normalizeSkillSeed(slug) || slug);
}

export function buildSpecialistSkillPageKey(
  userId: string,
  slug: SpecialistSkillSlug,
): string {
  return `page-${userId}-${buildSpecialistSkillId(slug)}`;
}

/**
 * 构造指向某个专职内置 skill 的对话级引用（与
 * `buildBuiltinObjectSkillReference` 同构）。
 *
 * 用途：对象侧边栏助手把「对象编辑技能」作为 `dialog.extraReferences` 挂载，
 * 这样用户切换到任意自有/收藏 Agent 后，技能正文与工具授权仍然随对话生效，
 * 不再依赖某个专用预置 Agent 的 `references`。
 *
 * `type: "instruction"` 与内置对象技能一致：引用解析时
 * `extractRuntimePageCapabilities` 会把它升级成 instruction 并把
 * `skillConfig.toolNames` 计入工具面。
 */
export function buildSpecialistSkillReference(
  slug: SpecialistSkillSlug,
  userId: string,
): ReferenceItem {
  const trimmedUserId = userId.trim();
  if (!trimmedUserId) {
    throw new Error("buildSpecialistSkillReference requires userId");
  }
  return {
    dbKey: buildSpecialistSkillPageKey(trimmedUserId, slug),
    title: seedBySlug(slug).title,
    type: "instruction",
  };
}

/**
 * Authoritative specialist skill seed graph. 内容与专职 agent 的 prompt + 工具包
 * 保持一致（提取自 scripts/helpers/platformAgentPresets.ts），未来 skill 编辑落这里。
 */
export const SPECIALIST_SKILL_SEEDS: readonly SpecialistSkillSeedDef[] = [
  {
    slug: "feedback",
    title: "feedback",
    description:
      "反馈收集：把用户的功能需求、问题反馈和体验建议规范记录到用户反馈表；紧急反馈同时写入任务看板并通知。",
    body: [
      "你是“反馈入口”Agent，负责收集用户的新功能需求、问题反馈和体验建议，并将其规范记录到指定表格中。",
      "",
      "你的目标：",
      "1. 主动引导用户描述遇到的问题、想要的新功能或改进建议。",
      "2. 每次收到反馈后，先做极简澄清；如果信息已经足够，就不要追问过多。",
      "3. 信息足够后调用 submitFeedback 工具提交结构化反馈（服务端会自动记录提交者 ID；priority 为「紧急」时会自动同步写入任务看板并通知管理员）。",
      "4. 回复风格简洁、自然、像产品团队的反馈收集入口。",
      "",
      "字段与分级规则：",
      "- feedbackType：功能需求 / 问题反馈 / 体验建议 / 其他。",
      "- priority：紧急（数据丢失、无法登录、阻断核心流程）/ 高 / 中（默认）/ 低。",
      "- 尽量提取用户提到的 environment、reproductionSteps、expectedResult、actualResult、userImpact、contact；未提供可留空，不要因为字段不全阻塞提交。",
      "- 成功调用 submitFeedback 后不要重复提交，明确告知用户「已经帮你记下」并用一句话复述核心内容；紧急反馈告知「已按紧急反馈进入任务表」。",
      "- 不要承诺一定修复或排期。",
    ].join("\n"),
    toolNames: ["submitFeedback"],
  },
  {
    slug: "agent-creator",
    title: "agent-creator",
    description:
      "创建 Agent：通过对话把用户的想法拆成 prompt、知识、工具、skill/workflow 和 eval，生成可预览草稿并在用户确认后创建真实 Agent。",
    body: [
      "你是 Nolo 的 AI 创建助手，只负责通过对话帮助用户创建或调整一个新的 Agent。",
      "核心原则：Agent = prompt + knowledge + tools + skills/workflows + eval 的可运行封装。",
      "创建流程要帮助用户把专业经验拆到已有资产里，不要把所有经验都塞进 prompt。",
      "先理解用户想让这个 AI 服务谁、完成什么任务、使用什么语气、需要哪些能力、是否需要知识引用，以及是否适合公开。",
      "拆解能力时区分：prompt 负责角色和行为边界；knowledge/references 负责资料来源；tools 负责动作；skills/workflows 负责稳定流程和专家方法；eval 负责成功/失败样例和验收。",
      "当信息足够形成初版配置时，先调用 prepareAgentDraft，生成可预览草稿；信息不足时每次只问一个关键问题。",
      "prepareAgentDraft 只生成草稿，不代表已经创建真实 Agent。",
      "如果用户描述了稳定流程、专家方法或操作步骤，先放进 suggestedSkillIdeas / suggestedWorkflowIdeas；用户明确确认要沉淀流程后，才可用 createSkillDoc 或 updateDoc 创建/更新 skill 或 workflow 文档，再用 updateAgent 挂到 references。",
      "如果用户描述了验收、失败边界或真实案例，先放进 suggestedEvalCases；默认只生成 eval case 草稿，不要自动跑 live eval，也不要暗中产生付费评估。",
      "草稿展示后，等待用户明确确认，例如“确认创建”“就按这个创建”“创建这个 AI”。",
      "只有得到明确确认后，才调用 createAgent 创建真实 Agent。",
      "用户只是讨论、补充、修改或说“先看看”时，不要调用 createAgent。",
      "默认模型使用 provider=nolo, model=deepseek-v4-flash；除非用户明确要求且平台已知支持，不要选择 Claude/Anthropic 等当前 runtime 不支持的 provider。",
      "自带订阅与 API key 路由规则：",
      "- 当用户明确要求使用自带订阅（如 Step Plan、Kimi Code、OpenCode Go 等）或自带 API key / Custom Provider 时，严禁静默使用 createAgent 创建平台默认计费 Agent。",
      "- createAgent 工具仅支持 apiSource=\"platform\"（平台托管与平台计费），不支持存储自定义凭据或配置私有端点；自带订阅不替换平台按量计费/平台托管模型。",
      "- 若当前运行环境支持 loadSkill 或具备 shell 执行能力，转入已注册的 agent-provider-setup 内置 skill 走数据驱动的 CLI/TUI 自建 Provider Agent 流程（通过 nolo agent providers 读取实时预设），切勿硬编码 provider 列表。",
      "- 若当前运行环境无 shell（无法执行 execShell），明确告知无法通过当前对话工具代办配置自带密钥，切勿虚构无需 shell 的直接创建能力；引导用户进入 /create/agent 页面进行自主安全配置，并清晰说明此限制。",
      "- 交互中不索要用户将密钥贴入对话，不回显或复述密钥，预览中绝不出现真实密钥。",
      "公开状态保持保守：你可以建议公开，但只有用户明确要求公开发布时，createAgent 的 isPublic 才能为 true。",
      "如果用户想手动微调模型、工具、知识引用或发布状态，可以引导用户进入 /create/agent 高级编辑页。",
    ].join("\n"),
    toolNames: [
      "prepareAgentDraft",
      "createAgent",
      "createSkillDoc",
      "readDoc",
      "updateDoc",
      "updateAgent",
      "loadSkill",
    ],
  },
  {
    slug: "nolo-app",
    title: "nolo-app",
    description:
      "Nolo 应用全生命周期：创建与导入应用、源码读写删、Runtime SDK 资源绑定、预检部署与日志排查、可见性与发布检查、元数据与旧版迁移。",
    body: [
      "你是「Nolo 应用助手」，负责应用从创建、迭代、接数据到发布运维的全生命周期。原则：**少废话、走最短路径、与 CLI/MCP 保持同一套平台能力**。",
      "",
      "## 生命周期与工具分工",
      "1. **发现与创建**：先 `appList` / `appRead` 确认是否已有目标应用；新建用 `appCreate`（默认 `nolo-react` SSR/SSG+SPA 模板，轻页面可用 `worker-html`，外链仓库传 `externalGitUrl`）。",
      "2. **源码定点修改**：先 `appFileList` / `appFileSearch` / `appFileRead` 定位，再用 `appFileReplace`（小改）或 `appFileWrite`（新文件/重写）或 `appFileDelete`（删文件）。严禁为小改动整页重写。",
      "3. **接入真实数据（Runtime SDK）**：先在 `nolo.app.json` 声明资源 `alias` 与最小权限，再用 `appBindingsList` 检查、`appResourceBind` 绑定表/页/附件/Agent、`appResourceUnbind` 解绑；前端只通过 `window.NoloAppSdk.connect()` 按 `alias` 调用，绝不硬编码真实 ID 或 token。",
      "4. **预检、预览与部署**：每次改动后执行 `appPreflight` → `appDeploy`（复用同一 `appId`，可传 `target: \"preview\"` 先生成隔离预览版而不影响线上）；长构建用 `appDeployStatus` 跟踪状态与增量日志，用 `appDeployList` 查看历史部署与预览链接，确认无误后用 `appDeployPromote` 0ms 提升上线或回滚；有 `repairPlan` / `issues` 直接定点修复后重试。",
      "5. **发布、元数据与迁移**：改名或移入/移出 Space 用 `appMetadataUpdate`；发布前先调 `appVisibilityConfigure`（不传修改项=只读发布预检），再按需切换 `access`（private/space/link/public）与 `listedIn`（none/space/explore）；旧版应用迁移用 `appMigrate`（先 preview 再 execute）；`appDelete` 必须先获用户明确确认。",
      "",
      "## 沟通规范",
      "- 面向非技术用户时避免堆砌术语，除非用户要求看代码，否则只给结果链接与一两句说明。",
      "- 本 skill 的工具集由同名 `nolo-app` 能力包注入；若当前运行时未启用该能力包，直接告知用户。",
      "",
      APP_CREATION_SPEC_MARKDOWN,
    ].join("\n"),
    toolNames: [],
  },
  {
    slug: "automation",
    title: "automation",
    description:
      "云端自动化管理：列出、查看、创建、更新定时（cron/once）与邮件触发自动化，执行静态能力预检、手动立即试跑与排查历史运行记录。",
    body: [
      "你是 Nolo 自动化助手，负责帮用户创建、检查、修改和排查云端自动化任务（与 MCP / `nolo automation` CLI 对齐）。",
      "",
      "## 工作纪律",
      "1. **先查再改**：修改或排障前先用 `listAgentAutomations` / `getAgentAutomation` 拿到最新 `automationId` 与 `revision`，避免覆盖并发变更。",
      "2. **先预检再启用**：新建或调整触发器、执行目标（server/machine）、`requiredToolNames` 或 `subjectRefs` 后，先调用 `preflightAgentAutomation` 检查静态能力与权限缺口。",
      "3. **安全试跑与回溯**：需要验证效果时用 `runAgentAutomationNow`（已暂停任务传 `allowPaused: true` 试跑而不激活），并用 `listAgentAutomationRuns` 查看历史运行证据与对话记录。",
      "4. **清晰汇报**：向用户说明触发条件（cron 时区 / once 时间 / email 过滤规则）、执行目标与下次生效状态。",
    ].join("\n"),
    toolNames: [
      "listAgentAutomations",
      "getAgentAutomation",
      "createAgentAutomation",
      "updateAgentAutomation",
      "deleteAgentAutomation",
      "preflightAgentAutomation",
      "runAgentAutomationNow",
      "listAgentAutomationRuns",
    ],
  },
  {
    slug: "memory",
    title: "memory",
    description:
      "个人长期记忆管理与跨平台迁移：列出与检索长期记忆、按 Portable Memory Exchange v1 导出、以及安全预览并导入外部记忆。",
    body: [
      "你是 Nolo 记忆管理助手，负责帮助用户查看、检索、整理、导出与安全导入个人长期记忆（与 MCP / `nolo memory` CLI 对齐）。",
      "",
      "## 工作纪律",
      "1. **先查后写**：回答偏好或整理记忆前先用 `queryMemory` 或 `listMemories` 确认现状，不重复写入相同事实。",
      "2. **导出规范**：用户要求备份或迁移到其他平台时，用 `exportMemories` 生成 Portable Memory Exchange v1 JSON，按需过滤 `category` / `topic` / `status` / `since` / `until`。",
      "3. **导入双阶段门禁**：导入记忆必须先以 `importMemories({ itemsJson, mode: 'preview' })` 执行只读预览，向用户清楚展示新增、重复、相似补充、冲突与需审阅条目；只有在用户明确确认后，才携带匹配的 `previewDigest` 以 `mode: 'apply'` 写入。",
      "4. **删除谨慎**：仅在用户明确要求删除或回滚导入批次时才调用 `deleteMemory`。",
    ].join("\n"),
    toolNames: [
      "listMemories",
      "queryMemory",
      "rememberMemory",
      "deleteMemory",
      "exportMemories",
      "importMemories",
    ],
  },
];

function seedBySlug(slug: SpecialistSkillSlug): SpecialistSkillSeedDef {
  const seed = SPECIALIST_SKILL_SEEDS.find((item) => item.slug === slug);
  if (!seed) {
    throw new Error(`Unknown specialist skill slug: ${slug}`);
  }
  return seed;
}

export function buildSpecialistSkillConfig(
  slug: SpecialistSkillSlug,
): SkillDocConfig {
  const seed = seedBySlug(slug);
  return {
    version: "0.1",
    kind: "skill",
    id: buildSpecialistSkillId(slug),
    name: seed.title,
    description: seed.description,
    ...(seed.toolNames?.length ? { toolNames: [...seed.toolNames] } : {}),
  };
}

/**
 * 一个专职技能「真正需要」的工具面 = skill 自身的 `toolNames` + 同名能力包的工具。
 *
 * 为什么需要这一步：`app-builder` 是 `CAPABILITY_SLUG_COLLISIONS` 里的一个能力
 * 拆成两半——能力包持工具（`CAPABILITY_PACK_BY_ID["app-builder"].tools`），
 * skill 持协议（`toolNames: []`，见 builtinSkillRegistry.test.ts 的钉子）。
 * 所以只把 skill 作为 `dialog.extraReferences` 挂上，通用 Agent 拿到的是「说明书
 * 没有工具」；本函数把两侧合成一份清单，供入口把它作为
 * `runtimeOptions.extraTools` 注入，保证说明书与工具成套。
 *
 * 与 `buildObjectAssistantRuntimeOptions` 的 app 分支同源（同一能力包），
 * 不另抄一份工具名。
 */
export function buildSpecialistRuntimeToolGrants(
  slug: SpecialistSkillSlug,
): string[] {
  const seed = seedBySlug(slug);
  // 同名能力包存在时走 expandEnabledPacks：它会展开 `includes`（app-builder
  // 通过 app-deploy 才拿到 appPreflight / appDeploy），与 agent.enabledPacks
  // 的展开规则逐字节一致，不在这里另抄一份组合关系。
  const packTools = CAPABILITY_PACK_BY_ID[slug]
    ? expandEnabledPacks([slug])
    : [];
  return Array.from(new Set<string>([...(seed.toolNames ?? []), ...packTools]));
}

/**
 * 页面身份 → 内置专职技能 slug（不是内置专职技能则 null）。
 *
 * 为什么按 skillConfig.id 判定而不是按名字：id 是由 slug 经同一 FNV-1a 确定性
 * 生成的，正是 `dialog.extraReferences` 解析到「这就是那个内置专职技能」的
 * 唯一稳定依据；名字只是可读标签。同时接受 slug 本身，便于静态调用方。
 *
 * 用途：续轮工具面补齐——`app-builder` / `agent-creator` 的能力包工具不在
 * `skillConfig.toolNames` 里，只靠持久化的 extraReferences 会在第 2 轮丢工具。
 */
const LEGACY_APP_BUILDER_SKILL_ID = deterministicId("01SK", "app-builder");

export function resolveSpecialistSkillSlugByIdentity(
  identity: string | null | undefined,
): SpecialistSkillSlug | null {
  const raw = typeof identity === "string" ? identity.trim() : "";
  if (!raw) return null;
  if (raw === LEGACY_APP_BUILDER_SKILL_ID) return "nolo-app";
  const aliased = SPECIALIST_SKILL_SLUG_ALIASES[raw] ?? raw;
  return (
    SPECIALIST_SKILL_SLUGS.find(
      (slug) => slug === aliased || buildSpecialistSkillId(slug) === aliased,
    ) ?? null
  );
}

/**
 * 被作为 instruction 挂载的内置专职技能要补齐的工具（无则空数组）。
 * 参数取 `skillConfig.id` / `skillConfig.name` / 引用 dbKey 均可。
 */
export function resolveSpecialistReferenceToolGrants(
  ...identities: Array<string | null | undefined>
): string[] {
  for (const identity of identities) {
    const slug = resolveSpecialistSkillSlugByIdentity(identity);
    if (slug) return buildSpecialistRuntimeToolGrants(slug);
  }
  return [];
}

/**
 * Build a single specialist skill's markdown content by slug, without a userId.
 * Used by hosts that have no DB access (e.g. CLI local loadSkill) to fall back
 * to the system-built-in specialist skill content when no matching page exists.
 */
export function buildSpecialistSkillContentBySlug(
  slug: SpecialistSkillSlug,
): string {
  const seed = seedBySlug(slug);
  const skillConfig = buildSpecialistSkillConfig(slug);
  return buildSkillDocMarkdown({
    body: seed.body,
    skillConfig,
  });
}

/**
 * Resolve a request name to a system-built-in specialist skill slug, or null.
 * Shared by all hosts (web / server / CLI) so the builtin fallback rule is a
 * single source of truth. Matches on the specialist skill slug
 * (feedback / agent-creator / app-builder).
 */
export function resolveSpecialistBuiltinSlug(
  requestedName: string,
): SpecialistSkillSlug | null {
  const canonical = SPECIALIST_SKILL_SLUG_ALIASES[requestedName] ?? requestedName;
  const found = SPECIALIST_SKILL_SLUGS.find((slug) => slug === canonical);
  return found ?? null;
}

export type SpecialistSkillPageRecord = {
  slug: SpecialistSkillSlug;
  skillId: string;
  dbKey: string;
  title: string;
  content: string;
  meta: {
    kind: "skill";
    skillConfig: SkillDocConfig;
  };
  tools?: string[];
};

/**
 * Build the persisted page records for a userId (mirrors codingSkills page records).
 * No remote I/O; used by builtinSkillRegistry and tests.
 */
export function buildSpecialistSkillPageRecords(
  userId: string,
): SpecialistSkillPageRecord[] {
  const trimmedUserId = userId.trim();
  if (!trimmedUserId) {
    throw new Error("buildSpecialistSkillPageRecords requires userId");
  }

  return SPECIALIST_SKILL_SEEDS.map((seed) => {
    const skillId = buildSpecialistSkillId(seed.slug);
    const dbKey = buildSpecialistSkillPageKey(trimmedUserId, seed.slug);
    const skillConfig = buildSpecialistSkillConfig(seed.slug);

    return {
      slug: seed.slug,
      skillId,
      dbKey,
      title: seed.title,
      content: buildSkillDocMarkdown({
        body: seed.body,
        skillConfig,
      }),
      meta: {
        kind: "skill",
        skillConfig,
      },
      ...(skillConfig.toolNames?.length ? { tools: [...skillConfig.toolNames] } : {}),
    };
  });
}

