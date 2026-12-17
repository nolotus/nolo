/**
 * CLI provider agent helpers.
 *
 * Extracted from localRuntimeAdapter.ts. Functions for detecting CLI-provider
 * agents, resolving provider name, and formatting messages (system/task split,
 * image URL collection) for external CLI agents (codex, agy, etc.).
 *
 * No module state — pure transforms.
 */
import type {
  AgentRuntimeAgentConfig,
  AgentRuntimeChatMessage,
} from "../../agent-runtime";
import { buildCliPrompt } from "../../ai/agent/cliPrompt";
import { computeCliTurnDeltaInput } from "../../ai/agent/cliTurnDeltaBridge";
import { estimateTokenCount } from "../../ai/context/tokenUtils";
import type { DelegatedPayloadMetrics } from "../../agent-runtime/executionObservation";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import { asTrimmedLowercaseString } from "core/trimmedLowercaseString";
import { isCliProviderAgentConfig } from "./agentRunTypes";
import { CLI_PROVIDER_VALUES, isCliProvider, type CliProvider } from "../../ai/agent/cliProviders";
import { extractResourceInputsFromMessages } from "../../ai/agent/cliResourceInputs";
import { resolveModelTier } from "../../ai/agent/dispatchSelectionPolicy";

export { resolveModelTier };
export type { DelegatedPayloadMetrics };

/**
 * 快速循环引用预检。
 *
 * Bun (JSC) 的 JSON.stringify 遇到循环引用会病态慢（单次 ~1.5s 才抛
 * TypeError），委托 payload 序列化路径会因此卡住调用方数秒。这里在原生
 * stringify 之前先做一次显式 DFS 环检测：发现环立即抛错，走调用方既有的
 * catch → "[Unserializable Input]" 分支（语义与原生一致，只是快）。
 *
 * 预算语义：
 * - 访问节点数超过预算时放弃预检并返回 false，落回原生 stringify——超大
 *   正常对象的行为与开销同从前完全一致（预检自身只多花预算内的毫秒级时间）。
 * - 只沿"当前路径"判环（onPath = 祖先链），共享的非环引用（DAG）不会误报，
 *   原生 stringify 会对 DAG 重复序列化，这里保持一致。
 * - 带 toJSON 的对象跳过下钻（无法廉价推断其序列化结果），交给原生处理。
 */
const CYCLE_SCAN_NODE_BUDGET = 20_000;

function keysForJson(value: object): string[] {
  if (Array.isArray(value)) {
    const keys: string[] = [];
    for (let i = 0; i < value.length; i++) keys.push(String(i));
    return keys;
  }
  return Object.keys(value);
}

function hasJsonCycle(root: unknown): boolean {
  if (typeof root !== "object" || root === null) return false;
  if (typeof (root as { toJSON?: unknown }).toJSON === "function") return false;

  const onPath = new Set<object>([root]);
  const stack: Array<{ holder: object; keys: string[]; index: number }> = [
    { holder: root, keys: keysForJson(root), index: 0 },
  ];
  let visited = 1;

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];
    if (frame.index >= frame.keys.length) {
      onPath.delete(frame.holder);
      stack.pop();
      continue;
    }
    const key = frame.keys[frame.index++];
    let child: unknown;
    try {
      child = (frame.holder as Record<string, unknown>)[key];
    } catch {
      continue; // getter 抛错时交给原生 stringify 走既有报错路径
    }
    if (typeof child !== "object" || child === null) continue;
    if (typeof (child as { toJSON?: unknown }).toJSON === "function") continue;
    if (onPath.has(child)) return true;
    if (++visited > CYCLE_SCAN_NODE_BUDGET) return false; // 超预算：放弃预检
    onPath.add(child);
    stack.push({ holder: child, keys: keysForJson(child), index: 0 });
  }
  return false;
}

/**
 * Build the unified task+input content for delegated agent calls.
 *
 * This is the CLI-side copy. The AI tool layer (ai/tools/agent/agentRunDisplayHelpers.ts)
 * has its own identical copy because importing from packages/cli would create
 * a cross-package circular dependency. To fully dedup, this function should be
 * hoisted to packages/core — tracked as follow-up.
 *
 * 优化点：
 * 1. 无 input 或 input 为空串时直接返回 task，不产生额外 section。
 * 2. 当 string input 与 task 去除首尾空白后完全相同时，自动去重返回 task，
 *    避免编排方无意识的 parent->leaf 双重复制。
 * 3. 完整保留正文内容，绝不静默截断。
 */
export function buildDelegatedTaskContent(task: string, input?: any): string {
  if (input === undefined || input === null) {
    return task;
  }
  if (typeof input === "string") {
    const trimmedInput = input.trim();
    if (!trimmedInput || trimmedInput === task.trim()) {
      return task;
    }
    return `${task}\n\n--- INPUT (text) ---\n${input}`;
  }
  let jsonStr: string;
  try {
    if (hasJsonCycle(input)) {
      throw new TypeError("Converting circular structure to JSON");
    }
    const serialized = JSON.stringify(input, null, 2);
    if (serialized === undefined) {
      return task;
    }
    jsonStr = serialized;
  } catch {
    jsonStr = "[Unserializable Input]";
  }
  return `${task}\n\n--- INPUT (json) ---\n${jsonStr}`;
}

/**
 * 计算委托 payload 的尺寸和预估 token 数量。
 */
export function calculateDelegatedPayloadMetrics(
  task: string,
  input?: any,
  delegatedContent?: string,
): DelegatedPayloadMetrics {
  const taskText = typeof task === "string" ? task : "";
  const taskChars = taskText.length;

  let inputChars = 0;
  let serializedInputForTokens: string | undefined = undefined;

  if (input !== undefined && input !== null) {
    if (typeof input === "string") {
      inputChars = input.length;
      serializedInputForTokens = input;
    } else {
      try {
        if (hasJsonCycle(input)) {
          throw new TypeError("Converting circular structure to JSON");
        }
        const serialized = JSON.stringify(input, null, 2);
        if (serialized !== undefined) {
          inputChars = serialized.length;
          serializedInputForTokens = serialized;
        } else {
          inputChars = 0;
        }
      } catch {
        const fallback = "[Unserializable Input]";
        inputChars = fallback.length;
        serializedInputForTokens = fallback;
      }
    }
  }

  const finalContent = delegatedContent ?? buildDelegatedTaskContent(task, input);
  const totalChars = finalContent.length;
  const estimatedTaskTokens = estimateTokenCount(taskText);
  const estimatedTotalTokens = estimateTokenCount(finalContent);
  const estimatedInputTokens =
    serializedInputForTokens && inputChars > 0
      ? estimateTokenCount(serializedInputForTokens)
      : 0;

  return {
    taskChars,
    inputChars,
    totalChars,
    estimatedTaskTokens,
    estimatedInputTokens,
    estimatedTotalTokens,
  };
}

export function parseJsonObject(raw: string) {
  try {
    return asRecordOrEmpty(JSON.parse(raw) as unknown);
  } catch {
    return {};
  }
}

export const isCliProviderAgent = isCliProviderAgentConfig;

export function resolveCliProviderName(
  agentConfig: AgentRuntimeAgentConfig,
): CliProvider {
  const explicit = asTrimmedLowercaseString(agentConfig?.cliProvider);
  if (explicit) {
    if (isCliProvider(explicit)) return explicit;
    throw new Error(
      `Unknown CLI provider: "${agentConfig?.cliProvider}". Expected one of: ${CLI_PROVIDER_VALUES.join(", ")}`,
    );
  }
  const providerName = asTrimmedLowercaseString(agentConfig?.provider);
  if (providerName) {
    if (isCliProvider(providerName)) return providerName;
    if (providerName === "cli") return "codex";
    throw new Error(
      `Unknown CLI provider: "${agentConfig?.provider}". Expected one of: ${CLI_PROVIDER_VALUES.join(", ")}`,
    );
  }
  return "codex";
}

export function stringifyRuntimeMessageContent(
  content: AgentRuntimeChatMessage["content"],
) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      let text: string;
      if (typeof part === "string") {
        text = part;
      } else if (part && typeof part === "object" && "text" in part) {
        text = String(part.text ?? "");
      } else {
        text = JSON.stringify(part);
      }
      if (text.trim()) parts.push(text);
    }
    return parts.join("\n");
  }
  return content == null ? "" : String(content);
}

export function buildPromptForCliProvider(messages: AgentRuntimeChatMessage[]) {
  const systemParts: string[] = [];
  const taskParts: string[] = [];
  for (const message of messages) {
    if (message.role === "system") {
      const content = stringifyRuntimeMessageContent(message.content).trim();
      if (content) systemParts.push(content);
    } else {
      const content = stringifyRuntimeMessageContent(message.content).trim();
      if (content) {
        taskParts.push(`[${message.role}]\n${content}`);
      }
    }
  }
  const systemPrompt = systemParts.join("\n\n");
  const taskPrompt = taskParts.join("\n\n");
  return buildCliPrompt(systemPrompt, taskPrompt);
}

/**
 * 为本地常驻 `agy acp` 会话构造稳定的 session key。
 * - 有 dialogId：`local-acp:<dialogId>:<agentKey>:<cwd>`
 * - 尚无 dialogId（预热或新对话第 1 轮）：`local-acp:pending:<agentKey>:<cwd>`
 */
export function buildAgyAcpSessionKey(params: {
  dialogId?: string;
  agentKey?: string;
  cwd: string;
}): string {
  const scope = params.dialogId?.trim() || "pending";
  const agent = params.agentKey?.trim() || "agy";
  return `local-acp:${scope}:${agent}:${params.cwd}`;
}

/**
 * 为高档（complex / extreme）ACP 主座挂载 Nolo `/mcp` 时注入的精简指派与成本纪律（零动态熵，保护前缀缓存）。
 */
export const ACP_DISPATCH_ECONOMICS_GUIDANCE = [
  "【Nolo 单核热缓存与多核指派盈亏纪律】",
  "1. 默认单核直通（禁无效拆单）：强依赖当前已热上下文、预计 <=3 步工具调用且中间读取 <10k tokens、无并行收益的顺手任务，直接由你原地完成（吃满热缓存且零传话损耗，盲目外派反而白付冷启动税）。",
  "2. 仅在越过以下 4 条物理盈亏线之一时调用已挂载的 `nolo` MCP（`list_agents` + `start_agent_run`）外派：",
  "   - 高噪读取隔离：大范围代码/文档/日志扫描（中间读取 >15k tokens 但结论 <1.5k），派 `tierHints.easy` / `tierHints.normal` 低价快模型用完即弃，防污染主会话缓存；",
  "   - 冻结契约并行：接口或大纲已定、>=2 个无共享写冲突的独立切片并发卸载；",
  "   - 窄输入异构盲审：关键交付且确定性检查（typecheck/test/脚本退出码）全绿后，派只读异构模型盲审，仅传验收契约与 git diff/产物路径，严禁复制整段聊天历史；",
  "   - 额度或模态接力：当前通道限流或需跨模态专长互补。",
  "3. 扣费硬门：`requiresPaidApproval=true` 的平台积分候选未经用户当次明确批准不得派发。",
].join("\n");

/**
 * 为 `agy acp` 提取本轮增量输入与干净的 agent 系统提示词：
 * - 优先使用 `agentSystemPrompt`（用户在 Nolo 中为该 agent 写的角色设定），不把 Nolo 本地
 *   tool-call 协议说明塞进 agy（减少首轮 prefill token，且符合 Antigravity 原生 Agent 边界）。
 * - 若常驻 ACP 会话已有历史（`hasExistingHistory === true`）且未发生跨模型换人，只发最新一条 user 消息；
 * - 若同一对话中切换过其他模型后切回（`syncedNonSystemCount < lastUserIndex`），仅桥接换人期间的差额轮次；
 * - 若常驻会话为冷启动（首轮或重启后恢复旧 dialog），若仅有一条 user 消息直接发送，
 *   若有多轮历史则做一次性上下文引导，后续轮次自动转为纯增量。
 */
export function extractAgyAcpTurnInput(
  messages: AgentRuntimeChatMessage[],
  options: {
    hasExistingHistory: boolean;
    agentSystemPrompt?: string;
    injectDispatchEconomics?: boolean;
    syncedNonSystemCount?: number;
  },
): {
  systemPrompt?: string;
  input: string;
  bridgedCount: number;
  nextSyncedNonSystemCount: number;
} {
  const nonSystem: Array<{ role: string; content: string }> = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    const content = stringifyRuntimeMessageContent(message.content).trim();
    if (content) nonSystem.push({ role: message.role, content });
  }

  const baseSystemPrompt = options.agentSystemPrompt?.trim() || undefined;
  const systemPrompt =
    options.injectDispatchEconomics === true
      ? baseSystemPrompt
        ? `${baseSystemPrompt}\n\n${ACP_DISPATCH_ECONOMICS_GUIDANCE}`
        : ACP_DISPATCH_ECONOMICS_GUIDANCE
      : baseSystemPrompt;

  const delta = computeCliTurnDeltaInput(nonSystem, {
    hasExistingHistory: options.hasExistingHistory,
    syncedNonSystemCount: options.syncedNonSystemCount,
  });
  return { systemPrompt, ...delta };
}

export function collectCliProviderImageInputs(messages: AgentRuntimeChatMessage[]) {
  const urls: string[] = [];
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (
        part &&
        typeof part === "object" &&
        (part as any).type === "image_url" &&
        typeof (part as any).image_url?.url === "string" &&
        (part as any).image_url.url.trim()
      ) {
        urls.push((part as any).image_url.url.trim());
      }
    }
  }
  return urls;
}

export function collectCliProviderResourceInputs(messages: AgentRuntimeChatMessage[]) {
  return extractResourceInputsFromMessages(messages);
}