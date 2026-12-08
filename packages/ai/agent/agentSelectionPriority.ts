/**
 * Agent 选人与排序真值解析器（统一真值源）
 *
 * 产品真源：docs/product/skill-model.md「统一选人基础与用途边界」。
 * 分组谓词与注入描述共用 AGENT_SELECTION_PRIORITY_GROUPS；不按费用标签分组。
 * 同组时间排序保持原行为；这不是模型能力评分或派发授权。
 */

import { MODEL_TIER_GUIDANCE } from "./dispatchSelectionPolicy";

export interface AgentSelectionCandidate {
  isOwned?: boolean;
  isOAuth?: boolean;
  apiSource?: string | null;
  isFavorite?: boolean;
  favoritedAt?: number | string | null;
  updatedAt?: number | string | null;
  createdAt?: number | string | null;
}

export function parseAgentTimestamp(value: number | string | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/**
 * 判断 Agent 是否属于用户配置的私有通道（OAuth 或 自定义 API）
 */
export function isUserConfiguredAgent(agent: AgentSelectionCandidate): boolean {
  return agent.isOAuth === true || (agent.isOwned === true && agent.apiSource === "custom");
}

/** Ordered predicates and prompt descriptions share one definition; final group is fallback. */
export const AGENT_SELECTION_PRIORITY_GROUPS: ReadonlyArray<{
  description: string;
  matches: (agent: AgentSelectionCandidate) => boolean;
}> = [
  { description: "用户配置的 OAuth / 自定义 Agent（isOAuth=true 或 (isOwned=true 且 apiSource=custom)）",
    matches: isUserConfiguredAgent },
  { description: "其他自建 Agent（isOwned=true）", matches: agent => agent.isOwned === true },
  { description: "公开 / 平台 Agent（其余候选；不是费用判据）", matches: () => true },
];

export function resolveAgentSelectionPriority(agent: AgentSelectionCandidate): number {
  return AGENT_SELECTION_PRIORITY_GROUPS.findIndex(group => group.matches(agent));
}

/**
 * Agent 统一排序比较器
 */
export function compareAgentSelection<T extends AgentSelectionCandidate>(left: T, right: T): number {
  const priorityDiff = resolveAgentSelectionPriority(left) - resolveAgentSelectionPriority(right);
  if (priorityDiff !== 0) return priorityDiff;

  const leftUpdated = parseAgentTimestamp(left.updatedAt ?? left.createdAt);
  const rightUpdated = parseAgentTimestamp(right.updatedAt ?? right.createdAt);
  return rightUpdated - leftUpdated;
}

/**
 * 注入给 Agent System Prompt 的统一选人规则说明。
 *
 * 本常量只承载「选中谁」的排序规则，插入 toolGuidedSections 的「选人」段。
 * 「要不要派」的判断（派发价值 / 三杠杆 / 反约束）不属于选人——它由
 * AGENT_COLLABORATION_INSTRUCTIONS 顶部的「派发价值」小节单独承载并前置，
 * 保证“先判断值不值得派”先于分档与选人被读到。
 */
export const AGENT_SELECTION_PRIORITY_INSTRUCTIONS = `   - 优先级契约（listAgents 默认 scope="all" 扫全池；授权见「平台积分扣费硬闸门」），分组排序（仅候选优先级，非能力 tier，与列表同源）：
${AGENT_SELECTION_PRIORITY_GROUPS.map((group, index) => `     (${index + 1}) ${group.description}`).join("\n")}
   - 每次 startAgentRun 建独立 run/dialog（同 batchId）；tools 仅反映额外能力，代码工具由 host 自动注入，tools=[] 也可写代码。
   - 经济：同档可用且 requiresPaidApproval=false 优先 tierHints（reset-aware economics）或低价/私有凭据并可静默换代（禁静默改需扣费平台通道）；isOwned/isOAuth/custom 不证明费用授权。
   - 领域与档位（领域优先于档位，用户点名 > 记忆禁忌 > 近期失败证据）：dimension=general / design_frontend / writing；跨档保留真实 difficulty 并写具体 selectionReason（仅升 ≥2 档硬校验，不须先制造低档失败）。能力档映射（共享人工映射，唯一真源 dispatchSelectionPolicy.ts）：
${MODEL_TIER_GUIDANCE}
     图像模型只用于图像任务；未知模型保持 unknown 且仍可用（不由 LLM 自封档位、不默认顶档）。
     领域偏好（同档且无需平台扣费时）：design_frontend 偏 Claude → Gemini → GPT；writing 偏 Gemini；系统架构/严苛独立审查偏 GPT、前端设计/重构偏 Claude、长上下文统筹偏 Gemini；偏好不覆盖费用授权、作者回避与当次可用性。
   - 429 限流与知情权契约：任何私有/自建 Agent（user_subscription/owner_subscription/user_api/local/isOwned=true）availabilityStatus 为 rate_limited/quota_exhausted 时禁静默跳过；改派平台 Agent 前必须告知用户限流对象、nextAvailableAt 与本次将扣平台积分；availabilityStatus/nextAvailableAt 仅作参考不拦派发。`;
