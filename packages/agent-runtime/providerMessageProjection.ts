// packages/agent-runtime/providerMessageProjection.ts
// Provider-visible message projection（纯函数层）。
//
// 职责：把 durable 历史/turn 内消息投影为 provider 可见请求消息。核心不变量：
// 1. 持久化历史不被改写：所有函数输入只读，返回新对象，绝不 mutate 入参。
// 2. 投影幂等：同一 (content, toolName, metadata) 输入反复投影逐字节相同
//    （stable provider-visible projection，见 docs/plans/2026-09-05-tool-output-cache-stability.md）。
// 3. 单一投影函数：fresh 消息、同 turn 历史、跨 turn 重建（prepareHistoryForNextTurn）
//    与压缩重建共用 projectToolContentForProvider 的同一预算与 label，前缀缓存不漂移。
// 4. 纯函数：无 DB/网络/日志副作用；唯一例外是超预算输出经 spillToolOutput 内容寻址
//    落盘（(toolName, content) 纯函数，失败 fail-open 不影响投影文本）。
//
// runLocalAgentTurn 主状态机不在这里；这里只有消息形状变换。
import { AGENT_PROMPT_IN_MESSAGES } from "./types";
import { evaluateRequestBudget } from "../ai/context/requestBudget";
import { IMAGE_OMITTED_PLACEHOLDER } from "../ai/agent/imagePreprocessing";
import { TOOL_HAD_IMAGES, stripToolImages } from "./toolImages";
import { clipCompactText } from "core/clipCompactText";
import type {
  AgentRuntimeChatMessage,
  AgentRuntimeMessageContent,
  AgentRuntimeOutputBlock,
  AgentRuntimeToolCall,
} from "./types";
import type { AgentExecutionContextMetrics } from "./executionObservation";
import { sanitizeToolCallPairing } from "./toolCallPairing";
import {
  clipToolOutputForTool,
  isCompleteInstructionOutput,
  resolveToolOutputProfile,
} from "../ai/agent/toolOutputPolicy";
import { spillToolOutput } from "./toolSpillStore";
import { isSpilledToolOutput, spillLargeToolOutput } from "./toolOutputSpillProjection";
import { planContextUsage } from "../ai/context/retention";
import { getMessageTokenCount } from "../ai/context/planCompression";
import { getModelContextWindow } from "../ai/llm/getModelContextWindow";
import { stripImagePartsFromMessages } from "../ai/agent/imagePreprocessing";
import {
  downgradeUnparsableToolCalls,
  transferDowngradedToolTurnOrigin,
} from "./outboundHistorySanitize";
import type {
  DowngradeResult,
  ToolArgsProjectionStats,
} from "./outboundHistorySanitize";
import {
  estimateContextTokens,
  hashStablePrefixContent,
} from "../ai/agent/contextCompiler";
import type { ContextBlockScope } from "./contextBlockScope";
import { scrubObjectSecrets, scrubSecrets } from "./secretScrubber";
import { sanitizeToolOutputText } from "./toolOutputSanitizer";
import { projectUserPartForModel } from "../ai/attachments/projectUserPart";

/**
 * 纯观测字段：只随 tool_result_metadata 持久化，不进入模型可见内容。
 *
 * 新增这类字段时有**三处**必须同时确认，漏一处就会出事：
 *  1. 加进下面的 OBSERVATION_ONLY_METADATA_KEYS —— 否则 formatToolMessageContent
 *     会把它拼进 globFiles/codeSearch/readFile 三个工具发给模型的 prompt 字节。
 *  2. 确认它不在 compactToolMetadata 的 TOOL_METADATA_KEYS 允许清单里 ——
 *     那条路（in-turn 投影与跨轮历史摘要共用）是白名单制，另一道独立闸门。
 *  3. **不要**把它混进推给 progressGuard 的 executedToolResults ——
 *     buildToolResultsSignature 对 metadata 整体做指纹，掺进任何逐次抖动的值
 *     都会让 repetition_loop / stagnant_tool_calls 两条死循环熔断静默失效。
 *     这一条被真实踩中过（见 executedToolResults.push 处的注释）。
 */
export const TOOL_DURATION_METADATA_KEY = "toolExecMs";
const OBSERVATION_ONLY_METADATA_KEYS = new Set<string>([
  TOOL_DURATION_METADATA_KEY,
  TOOL_HAD_IMAGES,
]);

const PROGRESS_BAR_LINE_RE =
  /^\s*[█▒▓░#=-]{6,}\s+(?:\d{1,3}%|\d+(?:\.\d+)?\s*[KMGT]?B\s*\/\s*\d+(?:\.\d+)?\s*[KMGT]?B)\s*$/;
const LONE_SPINNER_LINE_RE = /^\s*[-\\|/]\s*$/;
const WHITESPACE_ONLY_LINE_RE = /^[ \t]+$/;

/**
 * 折叠终端进度条与旋转动画噪声（如 winget 的 0%..100% 块字符行、`- \ | /` 旋转帧与
 * 120 空格清行），只保留连续进度条的最后一帧，绝不改动任何业务文本。
 */
export function collapseShellProgressNoise(text: string): string {
  if (!text || (!text.includes("\n") && !PROGRESS_BAR_LINE_RE.test(text))) return text;
  const lines = text.split("\n");
  const out: string[] = [];
  let pendingProgress: string | null = null;
  let sawNoise = false;

  const flushProgress = () => {
    if (pendingProgress !== null) {
      out.push(pendingProgress);
      pendingProgress = null;
    }
  };

  for (const line of lines) {
    if (PROGRESS_BAR_LINE_RE.test(line)) {
      pendingProgress = line.trimEnd();
      sawNoise = true;
      continue;
    }
    if (LONE_SPINNER_LINE_RE.test(line)) {
      sawNoise = true;
      continue;
    }
    if (WHITESPACE_ONLY_LINE_RE.test(line)) {
      if (out.length > 0 && out[out.length - 1] !== "") {
        flushProgress();
        out.push("");
      }
      sawNoise = true;
      continue;
    }
    flushProgress();
    out.push(line);
  }
  flushProgress();
  return sawNoise ? out.join("\n") : text;
}

const SHELL_ENVELOPE_KEYS = new Set([
  "command",
  "cwd",
  "stdout",
  "stderr",
  "exitCode",
  "timedOut",
  "blocked",
]);

function isShellEnvelopeObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0 || !keys.every((key) => SHELL_ENVELOPE_KEYS.has(key))) {
    return false;
  }
  if (typeof record.command !== "string") return false;
  if (typeof record.stdout !== "string" && typeof record.stderr !== "string") return false;
  if (
    "exitCode" in record &&
    record.exitCode !== null &&
    record.exitCode !== undefined &&
    typeof record.exitCode !== "number"
  ) {
    return false;
  }
  return true;
}

/**
 * 对 provider 侧的 shell 工具输出做零信息损失精简：
 * 1. 若内容是 JSON 包装的 shell 结果（如 Desktop/UI 持久化的 `{ command, cwd, stdout, stderr, exitCode, timedOut, blocked }`），
 *    在反序列化后对 stdout/stderr 折叠终端进度条噪声，并剔除冗余默认字段（`cwd: null/""`、`timedOut: false`、`blocked: false`、空 `stdout`/`stderr`）；
 * 2. 若是纯文本输出，直接折叠进度条噪声。
 */
export function compactShellToolContentForProvider(text: string): string {
  if (!text) return text;
  const trimmed = text.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (isShellEnvelopeObject(parsed)) {
        const compact: Record<string, unknown> = {};
        let changed = false;
        for (const [key, value] of Object.entries(parsed)) {
          if (key === "cwd" && (value === null || value === "")) {
            changed = true;
            continue;
          }
          if ((key === "timedOut" || key === "blocked") && value === false) {
            changed = true;
            continue;
          }
          if ((key === "stdout" || key === "stderr") && typeof value === "string") {
            const denoised = collapseShellProgressNoise(value);
            if (denoised !== value) changed = true;
            if (denoised === "") {
              changed = true;
              continue;
            }
            compact[key] = denoised;
            continue;
          }
          compact[key] = value;
        }
        return changed ? JSON.stringify(compact) : text;
      }
    } catch {
      // Fall through to plain-text progress denoising.
    }
  }
  return collapseShellProgressNoise(text);
}

export function formatToolMessageContent(args: {
  toolName: string;
  content: string;
  metadata?: Record<string, unknown>;
  workspaceRoot?: string;
}) {
  // 控制序列清洗要在脱敏之前：先删掉不可见序列，正则看到的是模型真正会看到的文本。
  const sanitizedContent = sanitizeToolOutputText(args.content ?? "");
  const denoisedContent =
    args.toolName === "execShell" ||
    args.toolName === "run_command" ||
    args.toolName === "readProcessOutput"
      ? compactShellToolContentForProvider(sanitizedContent)
      : sanitizedContent;
  const scrubbedContent = spillLargeToolOutput(scrubSecrets(denoisedContent).cleaned, args.toolName, args.workspaceRoot);
  if (
    (
      args.toolName !== "globFiles" &&
      args.toolName !== "codeSearch" &&
      args.toolName !== "readFile"
    ) ||
    !args.metadata ||
    Object.keys(args.metadata).length === 0
  ) {
    return scrubbedContent;
  }
  // 剔除纯观测字段后再判空：只带观测字段的 metadata 必须与「无 metadata」
  // 走同一条路径，否则会凭空多出一个空的 [tool metadata] 块。
  const visible: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args.metadata)) {
    if (!OBSERVATION_ONLY_METADATA_KEYS.has(key)) {
      visible[key] = scrubObjectSecrets(value);
    }
  }
  if (Object.keys(visible).length === 0) return scrubbedContent;
  return `${scrubbedContent}\n\n[tool metadata]\n${JSON.stringify(visible)}`;
}

/**
 * 把 provider 返回的有序 output blocks（text→toolCall→text）展开为 OpenAI 扁平消息：
 * assistant(text_before | null, tool_calls[]) → tool(tool_call_id, content) → …
 * 连续 toolCall 无中间 text → 合并进同一条 assistant 的 tool_calls[]。
 * thinking → 折进该段 assistant 的 reasoning_content（不单独成 role）。
 * 末尾 text → 追加一条无 tool_calls 的 assistant。
 * 仅供 localLoop output 分支调用，不重跑工具（result 已由流内执行填充）。
 */
export function blocksToOpenAiMessages(
  blocks: AgentRuntimeOutputBlock[],
  workspaceRoot?: string,
): AgentRuntimeChatMessage[] {
  const out: AgentRuntimeChatMessage[] = [];
  let text = "";
  let reasoning = "";
  let pendingToolCalls: AgentRuntimeToolCall[] = [];
  let pendingToolResults: { content: string; metadata?: Record<string, unknown> }[] = [];

  const flushSegment = () => {
    if (text === "" && pendingToolCalls.length === 0 && reasoning === "") return;
    out.push({
      role: "assistant",
      content: text || null,
      ...(reasoning ? { reasoning_content: reasoning } : {}),
      ...(pendingToolCalls.length > 0 ? { tool_calls: pendingToolCalls } : {}),
    });
    for (let i = 0; i < pendingToolCalls.length; i += 1) {
      const tc = pendingToolCalls[i];
      const res = pendingToolResults[i];
      out.push({
        role: "tool",
        content: formatToolMessageContent({
          toolName: tc.function.name,
          workspaceRoot,
          content: res?.content ?? "",
          ...(res?.metadata ? { metadata: res.metadata } : {}),
        }),
        tool_call_id: tc.id,
        toolName: tc.function.name,
        ...(res?.metadata ? { tool_result_metadata: res.metadata } : {}),
      });
    }
    text = "";
    reasoning = "";
    pendingToolCalls = [];
    pendingToolResults = [];
  };

  for (const block of blocks) {
    if (block.type === "text") {
      // toolCalls 已挂起 → 先 flush assistant+tools，再开新 text 段
      if (pendingToolCalls.length > 0) {
        flushSegment();
      }
      text += block.text;
      continue;
    }
    if (block.type === "thinking") {
      reasoning += block.thinking;
      continue;
    }
    if (block.type === "toolCall") {
      pendingToolCalls.push(block.toolCall);
      pendingToolResults.push({
        content: block.result?.content ?? "",
        ...(block.result?.metadata ? { metadata: block.result.metadata } : {}),
      });
    }
  }
  flushSegment();
  return out;
}

const TOOL_METADATA_KEYS = [
  "path",
  "query",
  "effectivePattern",
  "startLine",
  "endLine",
  "totalLines",
  "totalBytes",
  "bytes",
  "totalChars",
  "count",
  "matchCount",
  "matchedFiles",
  "truncated",
  "limitedByMaxResults",
  "limitedByMaxDepth",
  "visitedEntries",
  "maxResults",
  "exitCode",
  "status",
  "timedOut",
  "shellKind",
  "aborted",
  "replacements",
  "code",
  "error",
  "message",
  "warnings",
  "pasteId",
  "source",
] as const;

/**
 * 按模型上下文预算裁掉最老的历史消息。
 *
 * 为什么需要：localLoop 此前把完整历史无条件发给 provider，没有任何窗口或压缩。
 * 实测本地对话里有末轮上下文达 10.2M token 的会话，而 deepseek-v4-flash 的窗口
 * 是 100 万——这类请求要么失败，要么被 provider 静默截断（模型在缺失上下文的
 * 情况下继续作答，且无人知晓）。
 *
 * 预算判定复用 web 端同一个纯函数 `planContextUsage`，不在 CLI 侧另造一套阈值。
 * 该规划器是 cache-first 的：1M 窗口模型的历史预算约 94 万 token，所以本裁剪
 * 只在接近撞窗口时才生效，正常会话完全不受影响、provider 前缀缓存不被破坏。
 *
 * 裁剪后必须过 `sanitizeToolCallPairing`：从头部丢消息可能丢掉声明 tool_calls 的
 * assistant 却留下对应的 tool 结果，provider 会直接报错。
 */
export function trimHistoryToContextBudget(
  history: AgentRuntimeChatMessage[],
  model: string | undefined,
  contextWindowOverride?: number,
  projectedRequestView?: AgentRuntimeChatMessage[],
): {
  history: AgentRuntimeChatMessage[];
  droppedCount: number;
  /** The projected request (or keep-last fallback) exceeds its budget. */
  overBudget?: boolean;
} {
  if (history.length === 0 && !projectedRequestView) return { history, droppedCount: 0 };

  const { rawMessageBudget } = planContextUsage({
    contextWindow: contextWindowOverride ?? getModelContextWindow(model ?? ""),
    summaryTokens: 0,
    // localLoop 没有 web 端的负载分档器；medium 是中性默认值，
    // 不为了省几个 token 在这里复制一份分类逻辑。
    recentLoad: "medium",
  });

  // 与压缩决策共用同一口径：ai/context/planCompression 的 getMessageTokenCount
  // （中文感知的 estimateTokenCount + tool_calls 的函数名/参数）。此前这里另算
  // 一份「content 级」估算，与压缩的「message 级」口径差约 2-3%，于是出现
  // 「压缩认为不用压、裁剪认为装不下」——历史明明没超压缩预算，裁到这里却非丢
  // 不可，本轮直接拒发（2026-11-06 实测：gpt-6.1-sol 500k 窗口下误判丢 21 条）。
  const messageTokens = (message: AgentRuntimeChatMessage): number =>
    getMessageTokenCount(message as any);

  // The optional full request includes stable prefix and current input. Never
  // tail-trim this view: callers must compact canonical sources or reject.
  if (projectedRequestView) {
    const used = projectedRequestView.reduce((sum, message) => sum + messageTokens(message), 0);
    // Reserve output/protocol room, rather than applying a second history-only
    // retention ratio to a view that already includes system and pending input.
    const requestBudget = Math.max(0, (contextWindowOverride ?? getModelContextWindow(model ?? "")) - 8192);
    return { history, droppedCount: 0, ...(used > requestBudget ? { overBudget: true } : {}) };
  }
  const projectedHistory = prepareHistoryForNextTurn(history);
  let used = 0;
  let start = history.length;
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const cost = messageTokens(projectedHistory[i]);
    // 至少保留最后一条，否则预算极小时会裁成空历史
    if (used + cost > rawMessageBudget && start < history.length) break;
    used += cost;
    start = i;
  }

  const overflow = used > rawMessageBudget ? { overBudget: true } : {};
  if (start === 0) return { history, droppedCount: 0, ...overflow };
  return {
    history: sanitizeToolCallPairing(history.slice(start)),
    droppedCount: start,
    ...overflow,
  };
}

/** 把结构化 content 摊平成文本。 */

export function contentCharCount(content: AgentRuntimeMessageContent): number {
  if (typeof content === "string") return content.length;
  if (!Array.isArray(content)) return 0;
  return content.reduce((total, part) => {
    if (part?.type === "text" && typeof part.text === "string") return total + part.text.length;
    if (part?.type === "image_url" && typeof part.image_url?.url === "string") {
      return total + part.image_url.url.length;
    }
    return total;
  }, 0);
}

function compactToolMetadata(
  metadata: Record<string, unknown> | undefined,
): string {
  if (!metadata) return "";
  const selected: Record<string, unknown> = {};
  for (const key of TOOL_METADATA_KEYS) {
    const value = metadata[key];
    if (value === undefined) continue;
    if (typeof value === "string") {
      selected[key] = clipCompactText(value, 240);
      continue;
    }
    if (Array.isArray(value)) {
      selected[key] = value.slice(0, 20).map((item) =>
        typeof item === "string"
          ? clipCompactText(item, 180)
          : clipCompactText(JSON.stringify(item), 180),
      );
      continue;
    }
    selected[key] = value;
  }
  return Object.keys(selected).length > 0
    ? clipCompactText(JSON.stringify(selected), 1200)
    : "";
}

export function projectToolContentForProvider(args: {
  content: AgentRuntimeMessageContent;
  toolName?: string;
  metadata?: Record<string, unknown>;
  maxChars: number;
  label: string;
}): AgentRuntimeMessageContent {
  const rawContent = args.content;
  // 历史回放/压缩重建的兜底清洗：修复前落库的旧行里可能已经带着原始控制序列，
  // 不能只依赖写入侧的清洗。幂等，故与新写入内容叠加无副作用。
  const content = typeof rawContent === "string"
    ? sanitizeToolOutputText(rawContent)
    : rawContent;
  if (typeof content !== "string") return content;
  const maxChars = Number.isFinite(args.maxChars) ? Math.max(0, Math.floor(args.maxChars)) : 0;
  if (isSpilledToolOutput(content)) return content;
  // The executor identifies root instruction candidates and bounds their size.
  // Keep the already formatted message stable on fresh and historical turns.
  if (isCompleteInstructionOutput(args.toolName, args.metadata, content)) return content;
  const metadataText = compactToolMetadata(args.metadata);
  // Some tool formatters already append the full metadata JSON to the durable
  // content. Remove that provider-side duplicate and re-add the bounded
  // projection below so metadata cannot disappear in the clipped middle/tail.
  const embeddedMetadataIndex = metadataText
    ? content.indexOf("\n\n[tool metadata]\n")
    : -1;
  const contentForProjection = embeddedMetadataIndex >= 0
    ? content.slice(0, embeddedMetadataIndex)
    : content;
  const metadataSuffix = metadataText
    ? `\n\n[tool metadata]\n${metadataText}`
    : "";
  // Keep already-bounded durable tool messages byte-for-byte stable. This is
  // important for short read/search results whose metadata is already part of
  // the canonical message; projection is only needed once the provider bound
  // would actually be exceeded.
  if (embeddedMetadataIndex >= 0 && content.length <= maxChars) {
    return content;
  }
  // Idempotence guard (stable-projection contract): buildMessages projects
  // cross-turn history via summarizeHistoricalToolContent, then
  // prepareMessagesForProviderCall projects the SAME message again in the same
  // request. The second pass must be a no-op for already-projected content,
  // otherwise the diagnostic suffix would be re-clipped (initialBudget =
  // maxChars - 120 < projected length) and the bytes would drift between
  // provider calls — exactly the cache-prefix break this policy exists to
  // prevent. Only content that still fits the budget short-circuits; oversized
  // raw output is always projected.
  if (
    content.length <= maxChars &&
    content.includes(`\n\n[${args.label}; originalChars=`)
  ) {
    return content;
  }
  const headRatio = resolveToolOutputProfile(args.toolName).headRatio;
  const initialBudget = Math.max(
    1,
    maxChars - metadataSuffix.length - 120,
  );
  let clipped = clipToolOutputForTool({
    content: contentForProjection,
    toolName: args.toolName,
    maxChars: initialBudget,
    headRatio,
  });
  const wasClipped = clipped.length < contentForProjection.trim().length;
  const needsProjection = wasClipped || Boolean(metadataSuffix) || embeddedMetadataIndex >= 0;
  if (!needsProjection) return content;

  let spillNote = "";
  if (wasClipped) {
    try {
      const spill = spillToolOutput({
        content: contentForProjection,
        toolName: args.toolName,
      });
      spillNote = `; spillFile=${spill.displayPath}; totalLines=${spill.totalLines}; hint=read a range, not the whole spill (readFile lines=A-B or sed -n 'A,Bp'); a full read re-injects ${spill.totalChars} chars`;
    } catch {
      // Ignore spill write failures to prevent breaking prompt generation
    }
  }

  const diagnostic = (clippedLength: number) =>
    `[${args.label}; originalChars=${content.length}; omittedChars=${Math.max(
      0,
      content.length - clippedLength,
    )}${spillNote}]`;
  const suffix = (clippedLength: number) =>
    [diagnostic(clippedLength), metadataSuffix.trimStart()]
      .filter(Boolean)
      .join("\n\n");

  let projected = wasClipped || metadataSuffix
    ? `${clipped}\n\n${suffix(clipped.length)}`
    : clipped;
  // Tighten so maxChars is a real provider bound, including metadata and the truncation marker.
  if (projected.length > maxChars) {
    const boundedBudget = Math.max(
      1,
      maxChars - suffix(clipped.length).length - 2,
    );
    clipped = clipToolOutputForTool({
      content: contentForProjection,
      toolName: args.toolName,
      maxChars: boundedBudget,
      headRatio,
    });
    projected = `${clipped}\n\n${suffix(clipped.length)}`;
  }
  return projected.length <= maxChars
    ? projected
    : projected.slice(0, maxChars);
}

export type PreparedProviderMessages = {
  messages: AgentRuntimeChatMessage[];
  metrics: AgentExecutionContextMetrics;
};

// 单一稳定 label：同一条 tool 消息在 fresh、同 turn 更早轮、跨 turn 历史三个
// 投影点必须携带完全相同的诊断后缀文本，否则跨 turn 后缀变化本身就是一次
// byte 漂移（前缀缓存断裂）。沿用 in-turn 历史文本：desktop-runtime 的披露
// 折叠按 `"\n\n[in-turn tool result"` 切分，改文案会破坏该解析。
const TOOL_OUTPUT_PROJECTION_LABEL =
  "in-turn tool result truncated/projected before next provider call";

// Exported for the cross-turn retention regression test: the ledger gate in
// the read executors and this projection must agree on the same cap, or the
// dedup notice can claim "still in context" for content history already cut.
export function summarizeHistoricalToolContent(
  content: AgentRuntimeMessageContent,
  toolName?: string,
  metadata?: Record<string, unknown>,
): AgentRuntimeMessageContent {
  return projectToolContentForProvider({
    content,
    toolName,
    metadata,
    // Stable projection contract: the SAME per-tool profile budget and label
    // as prepareMessagesForProviderCall, so the first provider-visible
    // representation of a tool execution is byte-identical on every later
    // round and across turns. Read-family profiles keep their ledger cap
    // (4800); unprofiled tools use the default profile (4000) instead of the
    // old flat 1600 — a historical rewrite below the fresh budget was itself
    // a cache-prefix break (see docs/plans/2026-09-05-tool-output-cache-stability.md).
    maxChars: resolveToolOutputProfile(toolName).maxChars,
    label: TOOL_OUTPUT_PROJECTION_LABEL,
  });
}

type ToolProjectionMemo = {
  projectedContent: AgentRuntimeMessageContent;
  rawChars: number;
  projectedChars: number;
  isTruncated: boolean;
};

const toolProjectionMemoMap = new WeakMap<AgentRuntimeChatMessage, ToolProjectionMemo>();

export function prepareMessagesForProviderCall(
  messages: AgentRuntimeChatMessage[],
): PreparedProviderMessages {
  // 发 provider 前的唯一咽喉点：先修掉 tool_calls/tool 配对违规（孤儿 tool、悬空 tool_calls），
  // 再走原 map。脏历史不能原样发给 OpenAI 兼容接口。
  const paired = sanitizeToolCallPairing(messages);
  // Stable provider-visible projection：所有 in-turn tool 消息（含刚产出的 fresh
  // 消息）使用与跨 turn 历史（summarizeHistoricalToolContent）完全相同的
  // per-tool 预算与 label。投影因此是 (content, toolName, metadata) 的纯函数，
  // 同一 tool execution 第一次进入 provider transcript 后每轮 byte-identical。
  // 超预算部分仍由 projectToolContentForProvider 通过 spillToolOutput 完整落盘。
  // 通过 toolProjectionMemoMap 实施不可变消息级的 WeakMap 记忆化，前序历史工具消息
  // 的衍生截断与字符统计通过 O(1) 直接复用，大幅削减长上下文下的重复正则脱敏与字符串切片开销。
  let toolMessageCount = 0;
  let rawToolContentChars = 0;
  let projectedToolContentChars = 0;
  let truncatedToolResults = 0;
  const projected = paired.map((message) => {
    const {
      context_reference: _contextReference,
      internalNotice: _internalNotice,
      ...providerMessage
    } = message;
    const sanitizedContent =
      providerMessage.content == null
        ? ""
        : typeof providerMessage.content === "string"
          ? providerMessage.content
          : providerMessage.content;

    if (providerMessage.role !== "tool") {
      // 重建消息对象时必须**显式转移**整体降级来源标记：上面的 rest 解构与
      // `{ ...providerMessage }` 都只复制可枚举属性，非枚举 Symbol 会在这里丢
      // （2026-10-10 复核 P1）。本函数在 CLI 本地链路里紧随
      // composeProviderMessages（已在其中完成降级并打标）运行，
      // 若不转移，标记会在到达出站注入点之前就消失。
      return transferDowngradedToolTurnOrigin(message, {
        ...providerMessage,
        content: sanitizedContent,
      });
    }
    toolMessageCount += 1;
    let memo = toolProjectionMemoMap.get(message);
    if (!memo) {
      const rawChars = contentCharCount(sanitizedContent);
      const projectedContent = projectToolContentForProvider({
        content: sanitizedContent,
        toolName: providerMessage.toolName,
        metadata: providerMessage.tool_result_metadata,
        maxChars: resolveToolOutputProfile(providerMessage.toolName).maxChars,
        label: TOOL_OUTPUT_PROJECTION_LABEL,
      });
      const projectedChars = contentCharCount(projectedContent);
      memo = {
        projectedContent,
        rawChars,
        projectedChars,
        isTruncated: projectedChars < rawChars,
      };
      toolProjectionMemoMap.set(message, memo);
    }
    rawToolContentChars += memo.rawChars;
    projectedToolContentChars += memo.projectedChars;
    if (memo.isTruncated) {
      truncatedToolResults += 1;
    }
    return {
      ...providerMessage,
      content: memo.projectedContent,
    };
  });
  return {
    messages: projected,
    metrics: {
      messageCount: projected.length,
      contentChars: projected.reduce((total, message) => total + contentCharCount(message.content), 0),
      toolMessageCount,
      rawToolContentChars,
      projectedToolContentChars,
      truncatedToolResults,
      stableContextChars: 0,
      dynamicContextChars: 0,
    },
  };
}

export function prepareHistoryForNextTurn(
  history: AgentRuntimeChatMessage[],
  contextReferenceResolver?: (reference: AgentRuntimeMessageContent) => boolean,
): AgentRuntimeChatMessage[] {
  return history.map((message) => {
    if (
      message.role === "user" &&
      message.context_reference !== undefined &&
      contextReferenceResolver?.(message.context_reference)
    ) {
      return { ...message, content: message.context_reference };
    }
    if (message.role !== "tool") return message;
    return {
      ...message,
      content: summarizeHistoricalToolContent(
        message.content,
        message.toolName,
        message.tool_result_metadata,
      ),
    };
  });
}

/**
 * 按 vision 能力过滤整条消息数组。supportsImages 为 true 时原样返回（catalog 默认）；
 * 为 false 时逐条剥离 image_url parts，保留 text/tool_calls 等其他内容。
 */
export function filterImagePartsFromMessages(
  messages: AgentRuntimeChatMessage[],
  supportsImages: boolean,
): AgentRuntimeChatMessage[] {
  if (supportsImages) return messages;
  // stripImagePartsFromMessages 用 `{ ...msg }` 重建**每一条**消息，非枚举的整体降级
  // 来源标记会在那里丢掉（2026-10-10 复核 P1 同类点）。这里逐条把标记转移到重建后的
  // 对象上（index 对齐，因为 callee 是纯 map）；源消息无标记时是 no-op。
  return stripImagePartsFromMessages(messages).map((stripped, index) =>
    stripToolImages(transferDowngradedToolTurnOrigin(messages[index], stripped)),
  );
}

/**
 * Provider 发送边界的 user-part 投影（durable 消息可以比 provider 视图携带更多内容）。
 *
 * durable 消息（跨轮持久化历史 + 本轮 persistedInput/persistedInputReference）可以带
 * `attachment` / `media_job` part —— 例如 TUI 本机原件 = `local-file` source，含
 * `path` / `machineId` / `workspaceRoot` 定位信息。这些**定位信息绝不允许进入 provider
 * 请求**，故发送视图中把这两类 part 投影为模型侧安全文本卡（复用
 * `projectUserPartForModel` → `describeAttachmentForModel`，只含 name/mime/size/kind）。
 *
 * 边界（刻意收窄，不是全量过滤）：
 * - 只改写 `attachment` / `media_job` 两类 part；未知 part type、`page` 引用、
 *   `context_reference`、tool / assistant 消息一律原样保留（未知类型不降级、不丢字段）。
 * - 非数组 content（纯文本 user 消息）与非 user 角色逐字节不变。
 * - 纯函数且幂等：投影结果只含 text / image_url，重复投影逐字节相同（前缀缓存稳定）。
 * - 不 mutate 入参：未投影的 part 保持原对象引用，只在本轮投影出的新数组里重排。
 */
const MODEL_PROJECTED_USER_PART_TYPES = new Set(["attachment", "media_job"]);

const isModelProjectedUserPart = (part: unknown): boolean =>
  typeof part === "object" &&
  part !== null &&
  MODEL_PROJECTED_USER_PART_TYPES.has(
    (part as { type?: unknown }).type as string,
  );

function projectUserMessageForProvider(
  message: AgentRuntimeChatMessage,
): AgentRuntimeChatMessage {
  if (message.role !== "user" || !Array.isArray(message.content)) return message;
  let projected = false;
  const nextContent: unknown[] = [];
  for (const part of message.content) {
    if (isModelProjectedUserPart(part)) {
      nextContent.push(...projectUserPartForModel(part));
      projected = true;
    } else {
      nextContent.push(part);
    }
  }
  return projected
    ? { ...message, content: nextContent as AgentRuntimeMessageContent }
    : message;
}

/**
 * 发送视图组装的唯一管线：prefix（system）+ 投影后的历史 + suffix（本轮 user），
 * 再做毒丸 tool_call 降级。首轮 buildMessages 与轮内压缩后重建共用本函数，
 * 两处 context_reference 恢复、工具输出投影、user-part 投影与毒丸降级因此不会漂移。
 *
 * 降级必须作用于拼好的完整数组：downgradeUnparsableToolCalls 为无 id 调用派生
 * 的稳定 id 依赖数组下标，和旧实现保持同一坐标。持久化历史不被改写。
 */
export function composeProviderMessages(args: {
  prefix: AgentRuntimeChatMessage[];
  history: AgentRuntimeChatMessage[];
  suffix?: AgentRuntimeChatMessage[];
  contextReferenceResolver?: (reference: AgentRuntimeMessageContent) => boolean;
}): DowngradeResult {
  return downgradeUnparsableToolCalls([
    ...args.prefix.map(projectUserMessageForProvider),
    ...prepareHistoryForNextTurn(
      args.history,
      args.contextReferenceResolver,
    ).map(projectUserMessageForProvider),
    ...(args.suffix ?? []).map(projectUserMessageForProvider),
  ]);
}

export type BuiltMessages = {
  messages: AgentRuntimeChatMessage[];
  /**
   * 实际发出的前缀条数（0 或 1 条 system 消息）。调用方切分
   * 「前缀 / 历史 / 本轮新增」必须用它，而不是按 prompt/contextBlocks
   * 自行推算——prompt 为空但仅有 turn-scope 块时不发 system 前缀，
   * 自行推算会多切一条。
   */
  prefixCount: number;
  stableContextChars: number;
  dynamicContextChars: number;
  /** 稳定前缀内容指纹（与 contextCompiler 同一 FNV 算法），用于 token 记录的 prefix churn 观测。 */
  stablePrefixHash?: string;
  stablePrefixEstimatedTokens?: number;
  /**
   * 发送视图里被降级为文本的毒丸 tool_call 数（持久化历史不动）。
   * 兼容字段：恒等于 `poisonStats.rewrittenToolCalls`。
   */
  poisonDowngraded: number;
  /**
   * 毒丸投影的分类统计（与实际降级同源；只走 metadata，不进请求体消息）：
   * 坏参数 breakdown（truncated/malformed）与投影改写数（调用 / assistant 消息 /
   * tool 结果消息）分开计数，二者允许不相等。
   */
  poisonStats: ToolArgsProjectionStats;
};

export function buildMessages(args: {
  prompt?: string;
  contextBlocks?: string[];
  contextBlockScopes?: ContextBlockScope[];
  history: AgentRuntimeChatMessage[];
  input: AgentRuntimeMessageContent;
  contextReferenceResolver?: (reference: AgentRuntimeMessageContent) => boolean;
}): BuiltMessages {
  // When contextBlockScopes is provided, split into stable (session) + dynamic (turn).
  // The agent prompt is always part of the stable prefix.
  if (args.contextBlockScopes?.length) {
    const blocks = args.contextBlockScopes.filter((b) => b.content.trim());
    const stableParts = [args.prompt?.trim(), ...blocks.filter((b) => b.cacheScope === "session").map((b) => b.content)]
      .filter(Boolean);
    const dynamicParts = blocks
      .filter((b) => b.cacheScope === "turn")
      .map((b) => b.content)
      .map((block) => block.trim())
      .filter(Boolean);
    const stableContent = stableParts.join("\n\n");
    const dynamicContent = dynamicParts.join("\n\n");
    // 前缀缓存契约：turn-scope 动态块（当前时间等）绝不拼进 system 尾部。
    // system 每轮在动态块处逐秒变化，会把其身后全部历史消息的前缀缓存命中
    // 一起切断（RunInfra cached_tokens / Anthropic cache_control 都按 prompt
    // 前缀匹配；实测 113k 上下文 A/B：拼尾部 cached=0 vs 移到末尾命中 49%、
    // TTFT 5.4s→2.9s，见 packages/cli/__perf__/cachePrefixAbProbe.ts）。
    // 动态块并入末尾 user 消息头部：system(stable) + history(append-only)
    // 全程前缀稳定，每轮只有新增尾巴是天然 miss。
    const userContent: AgentRuntimeMessageContent = dynamicContent
      ? typeof args.input === "string"
        ? `${dynamicContent}\n\n${args.input}`
        : [
            { type: "text", text: dynamicContent },
            ...(Array.isArray(args.input) ? args.input : args.input ? [args.input] : []),
          ]
      : args.input;
    const prefix: AgentRuntimeChatMessage[] = stableContent
      ? [{
          role: "system" as const,
          content: stableContent,
          stable_prefix_chars: stableContent.length,
          ...(args.prompt?.trim() ? { [AGENT_PROMPT_IN_MESSAGES]: true as const } : {}),
        }]
      : [];
    const composed = composeProviderMessages({
      prefix,
      history: args.history,
      suffix: [{ role: "user" as const, content: userContent }],
      contextReferenceResolver: args.contextReferenceResolver,
    });
    return {
      messages: composed.messages,
      prefixCount: prefix.length,
      poisonDowngraded: composed.downgraded,
      poisonStats: composed.stats,
      stableContextChars: stableContent.length,
      dynamicContextChars: dynamicContent.length,
      ...(stableContent
        ? {
            stablePrefixHash: hashStablePrefixContent(stableContent),
            stablePrefixEstimatedTokens: estimateContextTokens(stableContent),
          }
        : {}),
    };
  }

  // Fallback: plain contextBlocks (no scope split)
  const blocks = (args.contextBlocks ?? [])
    .map((block) => block.trim())
    .filter(Boolean);
  const systemContent = [args.prompt?.trim(), ...blocks]
    .filter(Boolean)
    .join("\n\n");
  const prefix: AgentRuntimeChatMessage[] = systemContent
    ? [{
        role: "system" as const,
        content: systemContent,
        ...(args.prompt?.trim() ? { [AGENT_PROMPT_IN_MESSAGES]: true as const } : {}),
      }]
    : [];
  const composed = composeProviderMessages({
    prefix,
    history: args.history,
    suffix: [{ role: "user" as const, content: args.input }],
    contextReferenceResolver: args.contextReferenceResolver,
  });
  return {
    messages: composed.messages,
    prefixCount: prefix.length,
    poisonDowngraded: composed.downgraded,
    poisonStats: composed.stats,
    stableContextChars: (args.prompt?.trim() ?? "").length,
    dynamicContextChars: blocks.join("\n\n").length,
    ...(systemContent
      ? {
          stablePrefixHash: hashStablePrefixContent(systemContent),
          stablePrefixEstimatedTokens: estimateContextTokens(systemContent),
        }
      : {}),
  };
}


/** Estimate messages and final tools once in the same units used for calibration. */
export function estimateLocalRequestInput(
  messages: AgentRuntimeChatMessage[], toolSchemaTokens = 0,
): number {
  const safeToolSchemaTokens =
    Number.isFinite(toolSchemaTokens) && toolSchemaTokens > 0 ? toolSchemaTokens : 0;
  return messages.reduce((sum, message) => sum + getMessageTokenCount(message as any), 0)
    + safeToolSchemaTokens;
}

/** Conservative heuristic, not a tokenizer upper bound. The most recent measured
 * density applies to the entire rebuilt request, including newly appended content.
 * Without telemetry use the unscaled estimate; tool schemas/system are not counted a second time.
 */
export function evaluateLocalRequestBudget(args: {
  messages: AgentRuntimeChatMessage[];
  contextWindow: number;
  descriptor?: import("./hostAdapter").AgentRuntimeRequestBudget;
  calibrationRatio?: number;
}) {
  const estimate = estimateLocalRequestInput(args.messages, args.descriptor?.toolSchemaTokens ?? 0);
  const ratio =
    typeof args.calibrationRatio === "number" && Number.isFinite(args.calibrationRatio)
      ? Math.max(1, args.calibrationRatio)
      : 1;
  const safeContextWindow =
    Number.isFinite(args.contextWindow) && args.contextWindow > 0 ? args.contextWindow : 1;
  const output = args.descriptor?.output ?? { semantics: "unknown" as const, fallbackReserveTokens: 8192 };
  const boundedOutput = output.semantics === "unknown"
    ? { ...output, fallbackReserveTokens: Math.min(output.fallbackReserveTokens,
        Math.min(8192, Math.max(1, Math.floor(safeContextWindow / 4)))) }
    : output; // An explicit final-wire cap is never silently reduced.
  return evaluateRequestBudget({
    contextWindow: args.contextWindow,
    messageTokens: Math.ceil(estimate * ratio),
    toolSchemaTokens: 0, // already included in the calibrated full-input estimate
    protocolReserveTokens: 0,
    output: boundedOutput,
  });
}


/** Latest aligned main-call sample replaces stale density; missing telemetry retains
 * the last usable sample. Minimum 1 prevents optimistic under-reservation.
 */
export function updateLocalRequestCalibration(previous: number, actual: number, estimated: number): number {
  if (Number.isFinite(actual) && actual > 0 && Number.isFinite(estimated) && estimated > 0) {
    return Math.max(1, actual / estimated);
  }
  return Number.isFinite(previous) && previous >= 1 ? previous : 1;
}
