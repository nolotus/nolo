import { buildConsultationModeBlock } from "./consultationMode";
import type { ContextBlockScope } from "./contextBlockScope";
import { CREDENTIAL_HYGIENE_RULE } from "./credentialHygiene";
import { DELETE_SAFETY_RED_LINE } from "./deleteSafety";
import { DISPATCH_BACKEND_POLICY } from "./dispatchBackendPolicy";
import { DISPATCH_CANDIDATE_POLICY } from "./dispatchCandidatePolicy";
import { PARALLEL_DISPATCH_DEFAULT_RULE } from "./parallelDispatchDefault";
import { VERIFY_BEFORE_CONCLUDING_RULE } from "./verifyBeforeConcluding";
import { canonicalizeToolName } from "./toolNameAliases";
import { WORKTREE_ISOLATION_PRELUDE } from "./worktreeIsolationPrelude";

export type PlatformStaticContextLayer = {
  id: string;
  owner: "platform";
  cacheScope: "static";
  content: string;
};

/**
 * 顶部固定平台层的权威有序清单（四条装配线唯一真源）。
 *
 * 顺序与层 ID 属于前缀缓存契约，不得随意重排或改名：
 * 1. buildSystemPrompt (`packages/ai/agent/buildSystemPrompt.ts`)
 * 2. runtimeSystemMessages (`packages/server/handlers/agentRun/runtimeSystemMessages.ts`)
 * 3. localLoop (`packages/agent-runtime/localLoop.ts`)
 * 4. estimateCliContext (`packages/cli/client/estimateCliContext.ts`)
 */
export const PLATFORM_STATIC_LAYER_IDS = [
  "delete-safety-red-line",
  "credential-hygiene",
  "verify-before-concluding",
  "parallel-dispatch-default",
  "dispatch-backend-policy",
  "dispatch-candidate-policy",
  "consultation-mode",
  "worktree-isolation-prelude",
] as const;

export const DISPATCH_POLICY_TRIGGER_TOOLS: ReadonlySet<string> = new Set([
  "startAgentRun",
  "runStreamingAgent",
  "controlAgentRun",
]);

export const DISPATCH_GATED_PLATFORM_LAYER_IDS: ReadonlySet<string> = new Set([
  "dispatch-backend-policy",
  "dispatch-candidate-policy",
]);

export const WORKTREE_PRELUDE_TRIGGER_TOOLS: ReadonlySet<string> = new Set([
  "execShell",
  "exec_command",
  "launchProcess",
  "manageProcess",
  "writeFile",
  "editFile",
  "applyPatch",
  "apply_patch",
  "patchFile",
  "deleteFile",
  "removeFile",
  "moveFile",
  "renameFile",
  "startAgentRun",
  "runStreamingAgent",
  "controlAgentRun",
]);

export type PlatformStaticLayersOptions = {
  /**
   * 有效工具名列表。传入时：
   * - 不含任何派发工具（startAgentRun / runStreamingAgent / controlAgentRun）时，
   *   跳过 dispatch-backend-policy 与 dispatch-candidate-policy；
   * - 不含任何本地 shell / 写文件 / 派发工具时，跳过 worktree-isolation-prelude；
   * 缺省时保持全量 8 层向后兼容。
   */
  toolNames?: readonly string[];
  /**
   * 派发意图门控（单调锁定的 `dispatchIntent`）：
   * - 显式 `false`：本轮未进入派发意图（普通问答/单文件编辑），跳过
   *   `dispatch-backend-policy` 与 `dispatch-candidate-policy`（省 ~775 tok/轮）；
   * - `true` 或缺省（`undefined`）：仍由 `toolNames` 是否含派发工具决定（向后兼容）。
   */
  dispatchIntent?: boolean;
};

function normalizeStaticLayerToolName(raw: string): string {
  const stripped = raw.trim().replace(/^functions\./, "").trim();
  return canonicalizeToolName(stripped);
}

export function hasDispatchCapabilityTools(toolNames?: readonly string[]): boolean {
  if (!toolNames) return true;
  for (const raw of toolNames) {
    if (DISPATCH_POLICY_TRIGGER_TOOLS.has(normalizeStaticLayerToolName(raw))) return true;
  }
  return false;
}

export function hasWorktreeMutationCapabilityTools(toolNames?: readonly string[]): boolean {
  if (!toolNames) return true;
  for (const raw of toolNames) {
    if (WORKTREE_PRELUDE_TRIGGER_TOOLS.has(normalizeStaticLayerToolName(raw))) return true;
  }
  return false;
}

export function buildPlatformStaticContextLayers(
  options?: PlatformStaticLayersOptions,
): PlatformStaticContextLayer[] {
  const includeDispatchPolicies =
    options?.dispatchIntent !== false && hasDispatchCapabilityTools(options?.toolNames);
  const includeWorktreePrelude = hasWorktreeMutationCapabilityTools(options?.toolNames);
  const allLayers: PlatformStaticContextLayer[] = [
    {
      id: "delete-safety-red-line",
      owner: "platform",
      cacheScope: "static",
      content: DELETE_SAFETY_RED_LINE,
    },
    {
      id: "credential-hygiene",
      owner: "platform",
      cacheScope: "static",
      content: CREDENTIAL_HYGIENE_RULE,
    },
    {
      id: "verify-before-concluding",
      owner: "platform",
      cacheScope: "static",
      content: VERIFY_BEFORE_CONCLUDING_RULE,
    },
    {
      id: "parallel-dispatch-default",
      owner: "platform",
      cacheScope: "static",
      content: PARALLEL_DISPATCH_DEFAULT_RULE,
    },
    {
      id: "dispatch-backend-policy",
      owner: "platform",
      cacheScope: "static",
      content: DISPATCH_BACKEND_POLICY,
    },
    {
      id: "dispatch-candidate-policy",
      owner: "platform",
      cacheScope: "static",
      content: DISPATCH_CANDIDATE_POLICY,
    },
    {
      id: "consultation-mode",
      owner: "platform",
      cacheScope: "static",
      content: buildConsultationModeBlock(),
    },
    {
      id: "worktree-isolation-prelude",
      owner: "platform",
      cacheScope: "static",
      content: WORKTREE_ISOLATION_PRELUDE,
    },
  ];
  return allLayers.filter((layer) => {
    if (!includeDispatchPolicies && DISPATCH_GATED_PLATFORM_LAYER_IDS.has(layer.id)) {
      return false;
    }
    if (!includeWorktreePrelude && layer.id === "worktree-isolation-prelude") {
      return false;
    }
    return true;
  });
}

/**
 * localLoop 兼容投影：localLoop 块作用域只有 `session | turn`（无 `static`），
 * 顶部固定层以 `session` 占位，由数组首位保证最顶位置。
 */
export function buildPlatformStaticScopedBlocks(
  options?: PlatformStaticLayersOptions,
): ContextBlockScope[] {
  return buildPlatformStaticContextLayers(options).map((layer) => ({
    content: layer.content,
    cacheScope: "session" as const,
  }));
}

/**
 * 纯文本块列表投影：供上下文 token 估算器（estimateCliContext）使用。
 */
export function buildPlatformStaticPromptBlocks(
  options?: PlatformStaticLayersOptions,
): string[] {
  return buildPlatformStaticContextLayers(options).map((layer) => layer.content);
}
