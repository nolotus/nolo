import { ANTHROPIC_FOLDED_USER_CONTENT } from "../integrations/anthropic/anthropicToolDiscovery";
import { filterToolDiscoveryHistory } from "./toolDiscovery";
import { hasAssembledAgentPrompt } from "./types";
import type { AgentRuntimeChatMessage } from "./types";
import { randomUUID } from "node:crypto";

import {
  anthropicPublishedMaxOutputTokens,
  isAdaptiveThinkingModelId,
} from "integrations/anthropic/anthropicModels";
import {
  createProviderCallTimingTracker,
  finalizeProviderCallTiming,
  observeMeaningfulProviderResponse,
  withProviderCallTimingFields,
} from "ai/token/providerCallTiming";
import { aggregateAnthropicMessageStream } from "./anthropicMessagesStream";
import type { AgentRuntimeAgentConfig } from "./hostAdapter";

import {
  resolveClaudeCodeVersion,
  getClaudeCodeUserAgent,
  adoptRequiredClaudeCodeVersion,
} from "./anthropicClaudeCodeFingerprint";

export const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_API_VERSION = "2023-06-01";
export const ANTHROPIC_OAUTH_BETA = "oauth-2025-04-20";

export const CLAUDE_CODE_VERSION = resolveClaudeCodeVersion();
export const CLAUDE_CODE_USER_AGENT = getClaudeCodeUserAgent();
export const ANTHROPIC_OAUTH_BETA_HEADER =
  `claude-code-20250219,${ANTHROPIC_OAUTH_BETA}`;

/**
 * Anthropic OAuth beta 请求头分层。
 *
 * 只宣告我们真正实现、且**已在真实上游验证过**的能力。Anthropic 对未知 beta
 * 名返回 400，所以"猜一个应该能用"= 让所有 Claude 请求全挂。
 *
 * 现在放进去的：
 * - claude-code-20250219: 仅 agent 档（请求带 tools）携带；Claude Code 身份与工具
 *   绑定该 beta。这是改动前就在用的组合，线上已验证。
 * - oauth-2025-04-20: OAuth 凭据必需。
 *
 * 已知但暂时不放进去的（都要先拿到真实 200 再开）：
 * - effort-2025-11-24: 我们确实发 output_config.effort，理论上需要它才不被静默忽略。
 *   名字取自 oh-my-pi 的生产实现，但我们自己没实测过 → 见 ANTHROPIC_EFFORT_BETA
 *   注释里的验证步骤，验证通过后加回下面的数组即可。
 * - interleaved-thinking-2025-05-14: 需要跨 tool_use 回传带 signature 的 thinking
 *   块，而 toAnthropicContent 不回传 thinking 块，硬加会在带工具的多轮对话中 400。
 * - structured-outputs / context-management / mid-conversation-system: 无实现。
 * - context-1m: 订阅凭据会硬 429（无长上下文额度）。
 */
export function buildAnthropicBetaHeader({ agentRequest }: { agentRequest: boolean }): string {
  // 两档都无重复项且顺序固定，直接 join；加 Set 只会掩盖将来引入重复的失误。
  return (agentRequest
    ? ["claude-code-20250219", ANTHROPIC_OAUTH_BETA]
    : [ANTHROPIC_OAUTH_BETA]
  ).join(",");
}

/**
 * 待验证的 effort beta 名（当前未启用）。
 *
 * 启用前必须做一次真实上游验证，步骤：拿一条可用的 Claude OAuth access token，
 * 发一条最小请求（`max_tokens: 16`、单条短消息、`output_config: { effort: "low" }`），
 * 把本常量放进 `anthropic-beta` 头：
 * - 200 → 可以启用（同时更新单测里的期望字符串）
 * - 400 且报文提到 unsupported/unexpected beta → 名字不对，别再试，去查上游当前值
 * 不要用多组变体并发试探，一次一条。
 */
export const ANTHROPIC_EFFORT_BETA_UNVERIFIED = "effort-2025-11-24";
export const CLAUDE_CODE_SYSTEM_INSTRUCTION =
  "You are a Claude agent, built on Anthropic's Claude Agent SDK.";
/** Legacy Claude Code identity phrases kept for dedupe only. */
const CLAUDE_CODE_IDENTITY_PATTERNS = [
  CLAUDE_CODE_SYSTEM_INSTRUCTION,
  "You are Claude Code",
] as const;

/**
 * reasoning_effort → Anthropic extended-thinking budget_tokens 映射。
 * Anthropic 没有 effort 枚举，只有 budget_tokens（1024..32000）。把 OpenAI
 * 风格的 effort 档位映射为 token 预算；缺省按 medium（8192）处理，对齐
 * createAgentSchema.ts 的 DEFAULT_REASONING_EFFORT。
 */
const REASONING_EFFORT_TO_BUDGET: Record<string, number> = {
  minimal: 2048,
  low: 4096,
  medium: 8192,
  high: 16384,
  xhigh: 32000,
  max: 32000,
};

/** 返回 effort 对应的 thinking budget；none/off/未知返回 undefined（不开启）。 */
function resolveThinkingBudget(effort: string | undefined): number | undefined {
  if (!effort) return undefined;
  const normalized = effort.toLowerCase();
  if (normalized === "none" || normalized === "off") return undefined;
  return REASONING_EFFORT_TO_BUDGET[normalized];
}

// ── 默认档位常量（单一事实源，避免散落） ─────────────────────────────────────
/** effort 缺省时的档位（用户要求默认 medium，对齐 createAgentSchema.DEFAULT_REASONING_EFFORT）。 */
const DEFAULT_THINKING_EFFORT = "medium";
/** enabled 分支 effort 缺省时的默认 budget（medium=8192）。 */
const DEFAULT_ENABLED_BUDGET = 8192;
/** max_tokens when neither the caller nor the model table gives one. */
const DEFAULT_MAX_TOKENS = 8192;
/**
 * Ceiling for a default max_tokens (no explicit agent value). Originally the
 * bound the official SDKs enforce for non-streaming calls (~10 min request
 * window: 600s × 128k / 3600s). Upstream now streams by default, which has no
 * such window, but the cap is intentionally kept for both modes so that the
 * NOLO_ANTHROPIC_STREAM=0 fallback stays safe and default output budgets do
 * not change with the transport. Explicit agent max_tokens is never clamped.
 */
export const NON_STREAMING_MAX_TOKENS = 21_333;
/** enableThinking=true 但未给 thinkingBudget 时的历史默认值（保留旧行为，与 8192 不一致是有意的）。 */
const DEFAULT_ENABLE_THINKING_BUDGET = 8000;

/**
 * Anthropic output_config.effort 枚举：max/xhigh/high/medium/low（无 minimal）。
 * minimal 是 OpenAI 风格最小思考档，Anthropic 不认，映射到最低档 low。
 */
const ANTHROPIC_EFFORT_ALIASES: Record<string, string> = { minimal: "low" };

type JsonRecord = Record<string, unknown>;

/** resolveThinkingSpec 输入：effort 原始值（大小写不敏感）、当前 maxTokens/temperature、调用方注入的 thinking。 */
type ThinkingSpecInput = {
  model: string | undefined;
  /** 原始 reasoning_effort（可能 undefined / none / off / minimal / low ...）。 */
  reasoningEffort: string | undefined;
  maxTokens: number;
  temperature: number | undefined;
  /** openAiBody.thinking（调用方已注入的 thinking，如 loopRequestBody 的 enableThinking 通道）。 */
  injectedThinking: unknown;
  enableThinking: unknown;
  thinkingBudget: unknown;
};

type ThinkingSpec = {
  thinkingBlock: JsonRecord | undefined;
  outputConfig: JsonRecord | undefined;
  maxTokens: number;
  temperature: number | undefined;
};

/**
 * 解析 Anthropic thinking 请求体（纯函数，可按 provider 复用）。
 * 官方 Models overview + steering 文档（2026-08 实测确认）：
 * - adaptive 模型（5 代 fable/opus/sonnet-5 + 4.6/4.7/4.8 系）：
 *   effort 在 output_config.effort，thinking:{type:"adaptive", display:"summarized"}
 *   （display 默认 omitted 思考不可见）；5 代默认 thinking-on，none/off 必须发
 *   {type:"disabled"} 才能关；无 budget 约束，不强改 max_tokens/temperature。
 * - extended 模型（4.5 及更早含 haiku-4-5，官方 Adaptive=No）：
 *   effort → budget_tokens 映射 + 硬约束（temperature=1、max_tokens>budget，否则 400）。
 * - 未知模型走 extended 分支（保守，向后兼容）。
 */
export function resolveThinkingSpec(input: ThinkingSpecInput): ThinkingSpec {
  const { model, maxTokens } = input;
  const normalizedEffort = input.reasoningEffort?.toLowerCase();
  const effortDisabled =
    normalizedEffort === "none" || normalizedEffort === "off";
  const effectiveEffort =
    normalizedEffort !== undefined && !effortDisabled
      ? (ANTHROPIC_EFFORT_ALIASES[normalizedEffort] ?? normalizedEffort)
      : DEFAULT_THINKING_EFFORT;

  let thinkingBlock: JsonRecord | undefined;
  let outputConfig: JsonRecord | undefined;
  let finalMaxTokens = maxTokens;
  let finalTemperature = input.temperature;

  if (isAdaptiveThinkingModelId(model)) {
    // adaptive：官方 effort 在 output_config.effort；summarized 让思考可见；
    // 5 代默认 thinking-on，显式 none/off 必须发 disabled 才能关。
    if (effortDisabled || (normalizedEffort === undefined && input.enableThinking === false)) {
      thinkingBlock = { type: "disabled" };
    } else {
      thinkingBlock = { type: "adaptive", display: "summarized" };
      outputConfig = { effort: effectiveEffort };
    }
  } else {
    // extended(enabled)：effort → budget_tokens + Anthropic 硬约束。
    const injected = input.injectedThinking as
      | { type?: unknown; budget_tokens?: unknown }
      | undefined;
    const injectedBudget =
      injected?.type === "enabled" && typeof injected.budget_tokens === "number"
        ? injected.budget_tokens
        : undefined;
    const effortBudget = resolveThinkingBudget(input.reasoningEffort);
    // effort 缺失（未显式关闭）时，回退到调用方注入的 thinking / enableThinking
    // / 默认 medium；effort 显式为 none/off 时不注入。
    const fallbackBudget =
      input.reasoningEffort === undefined && input.enableThinking !== false
        ? injectedBudget ??
          (input.enableThinking === true
            ? (typeof input.thinkingBudget === "number"
                ? input.thinkingBudget
                : DEFAULT_ENABLE_THINKING_BUDGET)
            : DEFAULT_ENABLED_BUDGET)
        : undefined;
    const thinkingBudget = effortBudget ?? fallbackBudget;
    if (thinkingBudget !== undefined) {
      thinkingBlock = { type: "enabled", budget_tokens: thinkingBudget };
      // 硬约束：max_tokens 必须大于 budget（extended 模型缺省 max_tokens 为
      // DEFAULT_MAX_TOKENS=8192，与 medium budget 相等），不够就提升。
      finalMaxTokens = Math.max(maxTokens, thinkingBudget + 1);
      finalTemperature = 1;
    }
  }

  return {
    thinkingBlock,
    outputConfig,
    maxTokens: finalMaxTokens,
    temperature: finalTemperature,
  };
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

// Cache TTL policy. NOLO_ANTHROPIC_CACHE_TTL:
//   "turn" (default): tools/system stable block/turn-start user message use 1h,
//                     the last message uses 5m (in-turn incremental writes stay 1.25x).
//   "5m": legacy behaviour, no ttl field. Unknown values fall back to "turn".
// Anthropic requires 1h breakpoints to precede any 5m one (enforceCacheTtlOrder).
// No beta header needed.
type CacheSlot = "prefix" | "turnStart" | "tail";
type CacheMode = "turn" | "5m";
function resolveCacheMode(): CacheMode {
  return (process.env.NOLO_ANTHROPIC_CACHE_TTL ?? "turn").trim().toLowerCase() === "5m" ? "5m" : "turn";
}
function ephemeralCache(mode: CacheMode, slot: CacheSlot): { type: "ephemeral"; ttl?: "1h" } {
  if (mode === "5m") return { type: "ephemeral" };
  return slot === "tail" ? { type: "ephemeral" } : { type: "ephemeral", ttl: "1h" };
}

// Index of the user message that opened the current turn: last role=user
// message that carries no tool_result block. -1 when none.
function findTurnStartIndex(messages: JsonRecord[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user") continue;
    const content = Array.isArray(m.content) ? (m.content as JsonRecord[]) : [];
    if (content.length === 0) continue;
    if (content.some((c) => c && c.type === "tool_result")) continue;
    return i;
  }
  return -1;
}

function enforceCacheTtlOrder(...groups: JsonRecord[][]): void {
  let seenShort = false;
  const visit = (cc: unknown, holder: JsonRecord) => {
    if (!isCacheControl(cc)) return;
    const rec = cc as Record<string, unknown>;
    if (rec.ttl === "1h" && seenShort) {
      // Downgrade only the TTL; keep any other fields the caller set.
      const { ttl: _ttl, ...rest } = rec;
      holder.cache_control = rest;
    }
    else if (rec.ttl !== "1h") seenShort = true;
  };
  for (const group of groups) {
    for (const item of group) {
      visit(item.cache_control, item);
      if (Array.isArray(item.content)) {
        for (const part of item.content as JsonRecord[]) {
          if (part && typeof part === "object") visit(part.cache_control, part);
        }
      }
    }
  }
}

function isCacheControl(value: unknown): value is { type: string } {
  return Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).type === "string",
  );
}

function toAnthropicContent(content: unknown): JsonRecord[] {
  // Anthropic Messages API rejects empty text blocks with HTTP 400
  // "text content blocks must be non-empty". Skip empty strings and empty
  // text parts so they never reach the wire.
  if (typeof content === "string") {
    return content.length > 0 ? [{ type: "text", text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const blocks: JsonRecord[] = [];
  for (const raw of content) {
    if (!raw || typeof raw !== "object") continue;
    const part = raw as JsonRecord;
    if ((part.type === "text" || part.type === "input_text") && typeof part.text === "string") {
      if (part.text.length > 0) {
        const block: JsonRecord = { type: "text", text: part.text };
        if (isCacheControl(part.cache_control)) block.cache_control = part.cache_control;
        blocks.push(block);
      }
      continue;
    }
    if (part.type !== "image_url") continue;
    const imageUrl =
      typeof part.image_url === "string"
        ? part.image_url
        : stringValue((part.image_url as JsonRecord | undefined)?.url);
    if (!imageUrl) continue;
    const dataMatch = imageUrl.match(/^data:([^;,]+);base64,(.+)$/s);
    const block: JsonRecord = {
      type: "image",
      source: dataMatch
        ? { type: "base64", media_type: dataMatch[1], data: dataMatch[2] }
        : { type: "url", url: imageUrl },
    };
    if (isCacheControl(part.cache_control)) block.cache_control = part.cache_control;
    blocks.push(block);
  }
  return blocks;
}

function pushMessage(
  messages: JsonRecord[],
  role: "user" | "assistant",
  content: JsonRecord[],
  trackFoldedUserContent = false,
): void {
  if (content.length === 0) return;
  const previous = messages.at(-1);
  if (previous?.role === role && Array.isArray(previous.content)) {
    const previousBlocks = previous.content as JsonRecord[];
    if (role === "user" && foldIntoTrailingToolResult(previousBlocks, content, trackFoldedUserContent)) return;
    previousBlocks.push(...content);
    return;
  }
  messages.push({ role, content });
}

/**
 * 工具结果后紧跟的 user text/image（回合内注入、后台 run 完成通知、空轮修复
 * 提示等）折进最后一个 tool_result 的 content，而不是作为独立 text 块跟在
 * tool_result 后面。
 *
 * Anthropic 官方「Empty responses with end_turn」：在 tool_result 后直接追加
 * text 块，会让 Claude 学到「工具结果之后用户总会插话」，从而直接以 end_turn
 * 返回 2–3 token 的空回复。localLoop 的空轮修复提示本身也是一条紧跟工具结果
 * 的 user 消息，旧实现下它恰好复现了这个反模式，所以重试同样为空。
 *
 * 折叠后 user 消息始终以 tool_result 结尾；tool_result.content 支持 text 与
 * image 块。纯函数、输入相同则输出字节相同，不影响前缀缓存稳定性。
 */
function foldIntoTrailingToolResult(
  blocks: JsonRecord[],
  extra: JsonRecord[],
  trackFoldedUserContent: boolean,
): boolean {
  const last = blocks.at(-1);
  if (!last || last.type !== "tool_result") return false;
  if (!extra.every((block) => block.type === "text" || block.type === "image")) {
    return false;
  }
  const existing: JsonRecord[] = typeof last.content === "string"
    ? (last.content.length > 0 ? [{ type: "text", text: last.content }] : [])
    : Array.isArray(last.content)
      ? (last.content as JsonRecord[])
      : [];
  last.content = [...existing, ...extra];
  if (trackFoldedUserContent) {
    const source = last as JsonRecord & { [ANTHROPIC_FOLDED_USER_CONTENT]?: JsonRecord[] };
    source[ANTHROPIC_FOLDED_USER_CONTENT] = [...(source[ANTHROPIC_FOLDED_USER_CONTENT] ?? []), ...extra];
  }
  return true;
}

/**
 * Anthropic rejects a tool_result whose content is missing or empty. Emptiness can
 * only be judged after the trailing-text fold runs (a folded user text turns an
 * empty string into a non-empty text block), so repair the whole list once here
 * instead of substituting a placeholder at construction time.
 */
function assertNonEmptyToolResults(messages: JsonRecord[]): void {
  const placeholder = EMPTY_TOOL_RESULT_TEXT;
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content as JsonRecord[]) {
      if (!block || block.type !== "tool_result") continue;
      if (typeof block.content === "string") {
        if (block.content.trim() === "") block.content = placeholder;
      } else if (Array.isArray(block.content)) {
        if (block.content.length === 0) block.content = placeholder;
      } else if (block.content === undefined || block.content === null) {
        block.content = placeholder;
      }
    }
  }
}

function hasClaudeCodeIdentity(system: JsonRecord[]): boolean {
  return system.some((block) => {
    if (!block || typeof block !== "object") return false;
    const text = stringValue((block as JsonRecord).text);
    return Boolean(
      text &&
        CLAUDE_CODE_IDENTITY_PATTERNS.some((pattern) => text.includes(pattern)),
    );
  });
}

function normalizeAnthropicWireModel(model: string): string {
  if (model === "claude-opus-5.5") return "claude-opus-5-5";
  if (model === "claude-sonnet-5.5") return "claude-sonnet-5-5";
  if (model === "claude-haiku-5.5") return "claude-haiku-5-5";
  return model;
}

import {
  EMPTY_TOOL_RESULT_TEXT,
  hadToolImages,
  toolImages,
  createToolImageBudget,
  toolImageSource,
  toolImageOmission,
  toolImageNotices,
} from "./toolImages";
import { resolveAgentImageInputSupport, resolveToolImagePolicy } from "../ai/llm/agentCapabilities";

export function buildAnthropicMessagesBody(args: {
  agentConfig: AgentRuntimeAgentConfig;
  openAiBody: JsonRecord;
  retainToolDiscoveryHistory?: boolean;
}): JsonRecord {
  const mode = resolveCacheMode();
  const rawMessages = Array.isArray(args.openAiBody.messages)
    ? filterToolDiscoveryHistory(args.openAiBody.messages as AgentRuntimeChatMessage[], args.retainToolDiscoveryHistory)
    : [];
  const system: JsonRecord[] = [];
  if (!hasAssembledAgentPrompt(rawMessages) && args.agentConfig.prompt?.trim()) {
    system.push({ type: "text", text: args.agentConfig.prompt.trim() });
  }
  const messages: JsonRecord[] = [];
  const imageBudget = createToolImageBudget(resolveToolImagePolicy({ ...args.agentConfig, routeKind: "anthropic" }).maxImagesPerRequest);

  for (const raw of rawMessages) {
    if (!raw || typeof raw !== "object") continue;
    const message = raw as unknown as JsonRecord;
    const role = String(message.role ?? "");
    if (role === "system" || role === "developer") {
      const stablePrefixChars = Number(message.stable_prefix_chars);
      if (
        typeof message.content === "string" &&
        Number.isFinite(stablePrefixChars) &&
        stablePrefixChars > 0 &&
        stablePrefixChars <= message.content.length
      ) {
        const stable = message.content.slice(0, stablePrefixChars);
        // Keep the suffix byte-for-byte, including the separator inserted by
        // localLoop. Splitting for cache_control must not change model input.
        const dynamic = message.content.slice(stablePrefixChars);
        system.push({ type: "text", text: stable, cache_control: ephemeralCache(mode, "prefix") });
        if (dynamic) system.push({ type: "text", text: dynamic });
      } else {
        system.push(...toAnthropicContent(message.content));
      }
      continue;
    }
    if (role === "tool") {
      const toolUseId = stringValue(message.tool_call_id);
      if (toolUseId) {
        pushMessage(messages, "user", [{
          type: "tool_result",
          tool_use_id: toolUseId,
          content: (() => {
            const text = typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "");
            const images = toolImages(message);
            // Ordinary results retain the legacy string contract. Fold trailing
            // text before the final empty-result repair, not before it.
            if (!hadToolImages(message)) return text;
            // Image-bearing results keep a text block from their first send,
            // including after runtime payloads have been stripped from history.
            const effective = text.trim() ? text : EMPTY_TOOL_RESULT_TEXT;
            const notices = toolImageNotices(message);
            const imageBlocks: JsonRecord[] = [];
            // 合并两边意图：能力判定走统一策略（anthropic 路由），循环带 imageIndex 供归属标签使用
            if (resolveToolImagePolicy({ ...args.agentConfig, routeKind: "anthropic" }).supportsToolImages) {
              for (const [imageIndex, image] of images.entries()) {
                const decision = imageBudget(image);
                if (decision === "duplicate") continue;
                if (decision !== "delivered") {
                  if (!notices.seen.has(image)) {
                    notices.seen.add(image);
                    notices.text.push(toolImageOmission(toolImageSource(message as unknown as AgentRuntimeChatMessage, imageIndex), decision === "impossible"));
                  }
                } else {
                  imageBlocks.push({ type: "image", source: {
                    type: "base64", media_type: image.mimeType, data: image.dataBase64,
                  } });
                }
              }
            }
            // A deferred notice is a stable historical block, not a placeholder
            // to replace. Supplemental image blocks only append after it.
            return [
              { type: "text", text: effective },
              ...notices.text.map((text) => ({ type: "text", text })),
              ...imageBlocks,
            ];
          })(),
        }]);
      }
      continue;
    }
    if (role !== "user" && role !== "assistant") continue;
    const blocks = toAnthropicContent(message.content);
    if (role === "assistant" && Array.isArray(message.tool_calls)) {
      for (const rawCall of message.tool_calls) {
        if (!rawCall || typeof rawCall !== "object") continue;
        const call = rawCall as JsonRecord;
        const fn = call.function as JsonRecord | undefined;
        const name = stringValue(fn?.name);
        if (!name) continue;
        let input: unknown = {};
        try {
          input = typeof fn?.arguments === "string" ? JSON.parse(fn.arguments) : fn?.arguments ?? {};
        } catch {
          input = { value: fn?.arguments };
        }
        blocks.push({
          type: "tool_use",
          id: stringValue(call.id) ?? `toolu_${randomUUID()}`,
          name,
          input,
        });
      }
    }
    pushMessage(messages, role, blocks, args.retainToolDiscoveryHistory);
  }

  assertNonEmptyToolResults(messages);

  // Anthropic currently rejects third-party OAuth Sonnet/Opus unless the
  // request carries Claude Code identity + beta fingerprint.
  if (!hasClaudeCodeIdentity(system)) {
    system.unshift({ type: "text", text: CLAUDE_CODE_SYSTEM_INSTRUCTION });
  }
  if (system.length > 0 && !system.some((block) => isCacheControl(block.cache_control))) {
    // Legacy callers provide one undifferentiated system prompt. Scope-aware
    // callers already mark the stable block; never move that breakpoint onto
    // a dynamic suffix such as current time, memory, or summary.
    system[system.length - 1].cache_control = ephemeralCache(mode, "prefix");
  }

  const tools = Array.isArray(args.openAiBody.tools)
    ? args.openAiBody.tools.flatMap((raw): JsonRecord[] => {
        if (!raw || typeof raw !== "object") return [];
        const fn = (raw as JsonRecord).function as JsonRecord | undefined;
        const name = stringValue(fn?.name);
        if (!name) return [];
        return [{
          name,
          ...(stringValue(fn?.description) ? { description: fn?.description } : {}),
          input_schema:
            fn?.parameters && typeof fn.parameters === "object"
              ? fn.parameters
              : { type: "object", properties: {} },
        }];
      })
    : [];

  // Inject a cache_control breakpoint on the last tool definition so the entire
  // toolset is cached as part of the initial prefix (tools -> system -> messages).
  // Idempotent: skip when any tool already carries a cache_control breakpoint
  // (mirrors the system/messages injection guards below).
  if (tools.length > 0 && !tools.some((tool) => isCacheControl(tool.cache_control))) {
    tools[tools.length - 1].cache_control = ephemeralCache(mode, "prefix");
  }
  const model =
    stringValue(args.openAiBody.model) ?? args.agentConfig.model ?? "claude-sonnet-5";
  const maxTokensRaw =
    args.openAiBody.max_completion_tokens ??
    args.openAiBody.max_tokens ??
    args.agentConfig.max_tokens;
  // Anthropic requires max_tokens. Without an explicit value, use the model's
  // published output limit capped at NON_STREAMING_MAX_TOKENS. Upstream streams
  // by default; the cap is intentionally kept for both modes (see the constant)
  // so the non-streaming fallback stays safe. A flat 8192 made adaptive-thinking
  // turns hit finish_reason=length once thinking + answer passed 8k, which the
  // loop surfaces as "output truncated / context exceeded".
  const maxTokens =
    typeof maxTokensRaw === "number" && Number.isFinite(maxTokensRaw)
      ? Math.max(1, Math.floor(maxTokensRaw))
      : Math.min(
          anthropicPublishedMaxOutputTokens(model) ?? DEFAULT_MAX_TOKENS,
          NON_STREAMING_MAX_TOKENS,
        );

  // 推理强度：openAiBody（客户端）优先，fallback agentConfig；分流逻辑见
  // resolveThinkingSpec（adaptive/enabled 按模型代际，effort 默认 medium）。
  const reasoningEffort =
    stringValue(args.openAiBody.reasoning_effort) ??
    stringValue(args.agentConfig.reasoning_effort);
  const spec = resolveThinkingSpec({
    model,
    reasoningEffort,
    maxTokens,
    temperature:
      typeof args.openAiBody.temperature === "number"
        ? args.openAiBody.temperature
        : args.agentConfig.temperature,
    injectedThinking: args.openAiBody.thinking,
    enableThinking: args.agentConfig.enableThinking,
    thinkingBudget: args.agentConfig.thinkingBudget,
  });
  const { thinkingBlock, outputConfig } = spec;
  const finalMaxTokens = spec.maxTokens;
  const finalTemperature = spec.temperature;

  // Breakpoints: tools(1h) -> system stable(1h) -> A turn-start user msg (1h)
  // -> B last message (5m). If A is the last message only one (1h) is placed.
  // Mode 5m = legacy single tail breakpoint. Max 4 breakpoints total.
  if (messages.length > 0) {
    const lastIdx = messages.length - 1;
    const startIdx = mode === "5m" ? -1 : findTurnStartIndex(messages as JsonRecord[]);
    const mark = (idx: number, slot: CacheSlot) => {
      const content = Array.isArray(messages[idx].content) ? messages[idx].content : [];
      if (content.length === 0) return;
      const block = content[content.length - 1];
      if (!isCacheControl(block.cache_control)) block.cache_control = ephemeralCache(mode, slot);
    };
    if (startIdx === lastIdx) mark(lastIdx, "turnStart");
    else {
      if (startIdx >= 0) mark(startIdx, "turnStart");
      mark(lastIdx, "tail");
    }
  }
  enforceCacheTtlOrder(tools, system, messages as JsonRecord[]);

  return {
    model: normalizeAnthropicWireModel(model),
    messages,
    max_tokens: finalMaxTokens,
    stream: false,
    ...(thinkingBlock ? { thinking: thinkingBlock } : {}),
    ...(outputConfig ? { output_config: outputConfig } : {}),
    ...(system.length > 0 ? { system } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(typeof finalTemperature === "number" ? { temperature: finalTemperature } : {}),
    ...(typeof args.openAiBody.top_p === "number" ? { top_p: args.openAiBody.top_p } : {}),
  };
}

/**
 * Anthropic stop_reason → OpenAI finish_reason。
 * - 有信息量的异常终止映射到客户端契约内的对应值：
 *   max_tokens / model_context_window_exceeded → length，refusal → content_filter；
 * - 其余（pause_turn、未知、缺失）收敛为 "stop"：客户端 finish_reason 是封闭
 *   联合（packages/chat/messages/types.ts CompletionFinishReason），越界值会被
 *   拼成「[流结束原因: …]」写进正文并落库。原始值由 choice 上的
 *   anthropic_stop_reason 诊断字段承载，不靠 finish_reason 区分。
 */
export type AnthropicMappedFinishReason = "stop" | "tool_calls" | "length" | "content_filter";

export function mapAnthropicStopReason(
  stopReason: string,
  hasToolCalls: boolean,
): AnthropicMappedFinishReason {
  if (hasToolCalls || stopReason === "tool_use") return "tool_calls";
  if (stopReason === "max_tokens" || stopReason === "model_context_window_exceeded") return "length";
  if (stopReason === "refusal") return "content_filter";
  return "stop";
}

export function mapAnthropicMessageToOpenAi(payload: JsonRecord): JsonRecord {
  const content = Array.isArray(payload.content) ? payload.content : [];
  let text = "";
  let reasoning = "";
  const toolCalls: JsonRecord[] = [];
  for (const raw of content) {
    if (!raw || typeof raw !== "object") continue;
    const block = raw as JsonRecord;
    if (block.type === "text" && typeof block.text === "string") text += block.text;
    if (block.type === "thinking" && typeof block.thinking === "string") reasoning += block.thinking;
    if (block.type === "tool_use" && typeof block.name === "string") {
      toolCalls.push({
        id: stringValue(block.id) ?? `toolu_${randomUUID()}`,
        type: "function",
        function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
      });
    }
  }
  const usage = (payload.usage as JsonRecord | undefined) ?? {};
  const inputTokens =
    (typeof usage.input_tokens === "number" ? usage.input_tokens : 0) +
    (typeof usage.cache_creation_input_tokens === "number" ? usage.cache_creation_input_tokens : 0) +
    (typeof usage.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0);
  const cacheCreationInputTokens =
    typeof usage.cache_creation_input_tokens === "number" ? usage.cache_creation_input_tokens : 0;
  const cacheReadInputTokens =
    typeof usage.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0;
  const outputTokens = typeof usage.output_tokens === "number" ? usage.output_tokens : 0;
  const stopReason = stringValue(payload.stop_reason) ?? "";
  const message: JsonRecord = { role: "assistant", content: text || null };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.length > 0) message.tool_calls = toolCalls;
  const contentBlockTypes = content.flatMap((raw) =>
    raw && typeof raw === "object" && typeof (raw as JsonRecord).type === "string"
      ? [String((raw as JsonRecord).type)]
      : [],
  );
  return {
    id: stringValue(payload.id) ?? `chatcmpl_${randomUUID()}`,
    object: "chat.completion",
    model: stringValue(payload.model) ?? "claude",
    choices: [{
      index: 0,
      message,
      finish_reason: mapAnthropicStopReason(stopReason, toolCalls.length > 0),
      // 原始 Anthropic 终止原因与内容块类型，仅供诊断空回复/异常终止；
      // 不进入模型可见内容。
      anthropic_stop_reason: stopReason || null,
      anthropic_content_block_types: contentBlockTypes,
    }],
    usage: {
      // prompt_tokens/input_tokens are total input, including cache read/write.
      // Preserve Anthropic's components so normalization and billing can apply
      // the correct cache prices without double-counting them.
      prompt_tokens: inputTokens,
      input_tokens: inputTokens,
      completion_tokens: outputTokens,
      output_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
      cache_creation_input_tokens: cacheCreationInputTokens,
      cache_read_input_tokens: cacheReadInputTokens,
      // 5m/1h TTL 写入分项（遥测用；provider 未给则不带）。
      ...(usage.cache_creation && typeof usage.cache_creation === "object"
        ? { cache_creation: usage.cache_creation }
        : {}),
    },
  };
}

/**
 * Claude OAuth 上游是否走 Messages SSE（stream:true）。只有流式才能按
 * providerCallTiming 契约观测 firstOutputMs；流被就地聚合回一次性 message，
 * 下游（mapAnthropicMessageToOpenAi 及所有调用方）形状不变。
 * 默认开启（2026-10-06 OAuth 门禁线上实测：opus/sonnet × 纯文本/tool_use 流式均 200，
 * 内容/工具调用/usage 与非流式一致）。`NOLO_ANTHROPIC_STREAM=0|false|off|no` 回退非流式。
 */
export function resolveAnthropicUpstreamStream(rawEnv: string | undefined): boolean {
  const value = rawEnv?.trim().toLowerCase();
  return !(value === "0" || value === "false" || value === "off" || value === "no");
}

export async function fetchAnthropicMessagesCompletion(args: {
  agentConfig: AgentRuntimeAgentConfig;
  accessToken: string;
  openAiBody: JsonRecord;
  signal?: AbortSignal;
  noRetries?: true;
  fetchImpl?: typeof fetch;
  /** 覆盖上游是否流式；缺省按 NOLO_ANTHROPIC_STREAM（默认流式）。 */
  upstreamStream?: boolean;
}): Promise<{ status: number; body: JsonRecord; headers?: Headers }> {
  // Observed Nolo logical invocation timing（见 ai/token/providerCallTiming）：
  // 锚点在上游 fetch 发出前（含 fetchImpl 内的 transient retry/backoff）。
  // 流式：首个有效输出（text/thinking/tool_use）记 firstOutputMs；非流式
  // （一次性 JSON body）没有 first-output 语义，不伪造，只落 callDurationMs。
  const timingTracker = createProviderCallTimingTracker();
  const upstreamStream =
    args.upstreamStream ?? resolveAnthropicUpstreamStream(process.env.NOLO_ANTHROPIC_STREAM);
  const requestBody = buildAnthropicMessagesBody(args);
  if (upstreamStream) requestBody.stream = true;

  const isAgentRequest = Array.isArray(requestBody.tools) && requestBody.tools.length > 0;
  const buildHeaders = () => ({
    Authorization: `Bearer ${args.accessToken}`,
    "Content-Type": "application/json",
    Accept: upstreamStream ? "text/event-stream" : "application/json",
    "anthropic-version": ANTHROPIC_API_VERSION,
    "anthropic-beta": buildAnthropicBetaHeader({ agentRequest: isAgentRequest }),
    "User-Agent": getClaudeCodeUserAgent(),
    "x-app": "cli",
  });

  let response = await (args.fetchImpl ?? fetch)(ANTHROPIC_MESSAGES_URL, {
    method: "POST",
    headers: buildHeaders(),
    body: JSON.stringify(requestBody),
    signal: args.signal,
  });

  const readJsonResponse = async (res: Response): Promise<JsonRecord> => {
    const raw = await res.text().catch(() => "");
    if (raw.trim()) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as JsonRecord;
        }
      } catch {
        // Fall through to structured error body carrying the raw text.
      }
    }
    return { error: { message: raw.trim() || res.statusText } };
  };

  let payload: JsonRecord;
  if (response.status === 400) {
    const errorBody = await readJsonResponse(response);
    if (!args.noRetries && adoptRequiredClaudeCodeVersion(errorBody)) {
      response = await (args.fetchImpl ?? fetch)(ANTHROPIC_MESSAGES_URL, {
        method: "POST",
        headers: buildHeaders(),
        body: JSON.stringify(requestBody),
        signal: args.signal,
      });
    } else {
      return { status: response.status, body: errorBody, headers: response.headers };
    }
  }

  if (upstreamStream && response.ok) {
    // We asked for stream:true, so a 2xx body is aggregated as SSE regardless of
    // content-type (intermediaries may drop/rewrite the header). A body that is
    // not a complete SSE message (missing / JSON / truncated) yields an explicit
    // error from the aggregator — never a 200 with an empty reply.
    if (!response.body) {
      return {
        status: 502,
        body: {
          type: "error",
          error: {
            type: "stream_truncated",
            message: "Anthropic stream response had no body",
          },
        },
        headers: response.headers,
      };
    }
    const aggregated = await aggregateAnthropicMessageStream(response.body, () =>
      observeMeaningfulProviderResponse(timingTracker),
    );
    if (!aggregated.ok) {
      return { status: aggregated.status, body: aggregated.body, headers: response.headers };
    }
    payload = aggregated.payload;
  } else {
    payload = await readJsonResponse(response);
    if (!response.ok) return { status: response.status, body: payload, headers: response.headers };
  }
  const mapped = mapAnthropicMessageToOpenAi(payload);
  const timing = finalizeProviderCallTiming(timingTracker);
  const usage = (mapped as { usage?: Record<string, unknown> }).usage;
  if (usage && typeof usage === "object") {
    (mapped as { usage: Record<string, unknown> }).usage = withProviderCallTimingFields(
      usage,
      timing,
    ) as Record<string, unknown>;
  }
  return { status: 200, body: mapped };
}

export function isAnthropicOAuthAgent(
  agent: Pick<AgentRuntimeAgentConfig, "apiKeyRef">,
): boolean {
  return agent.apiKeyRef?.trim().toLowerCase() === "claude";
}
