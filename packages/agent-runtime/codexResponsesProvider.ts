import { usesCodexDeveloperPrefix } from "./codexOAuthPure";
import { AGENT_PROMPT_IN_MESSAGES } from "./types";
import { resolveToolImagePolicy } from "../ai/llm/agentCapabilities";
import { createHash } from "node:crypto";
import { resolveAgentImageInputSupport } from "../ai/llm/agentCapabilities";
import { deriveStableUuid, isStableSessionIdentityEnabled } from "./sessionIdentity";
import { parseUpstreamErrorBody } from "core/chat/upstreamErrorBody";
import { renderToolResultAsText } from "./outboundHistorySanitize";
import { randomUUID } from "node:crypto";
import { asOptionalTrimmedString } from "core/optionalString";
import {
  createProviderCallTimingTracker,
  finalizeProviderCallTiming,
  observeMeaningfulProviderResponseAt,
  withProviderCallTimingFields,
} from "ai/token/providerCallTiming";
import type { AgentRuntimeAgentConfig } from "./hostAdapter";
import type { AgentRuntimeToolCall } from "./types";
import {
  convertMessagesToResponsesInput,
  toResponsesTools,
  type ResponseInputItem,
} from "../integrations/openai/responsesHelpers";
import {
  collectStablePromptPrefix,
  serializeToolsForCacheKey,
  stablePromptCacheKey,
} from "./promptCacheKey";
import { parseSseDataLineObject } from "./sseDataLine";
import { readSseFrames } from "./sseFrames";
import {
  createResponsesStreamCollector,
  codexStreamFailureStatus,
  type CodexStreamFailure,
} from "./responsesSseStream";
import {
  CODEX_OAUTH_MODEL_ALIASES,
  resolveCodexOAuthEffectiveModel,
  resolveCodexOAuthModelAlias,
  type CodexOAuthModelAlias,
} from "./codexOAuthModelAliases";

export {
  codexStreamFailureStatus,
  type CodexStreamFailure,
  CODEX_OAUTH_MODEL_ALIASES,
  resolveCodexOAuthEffectiveModel,
  resolveCodexOAuthModelAlias,
  type CodexOAuthModelAlias,
};

/**
 * ChatGPT Codex (subscription OAuth) provider.
 *
 * uses the ChatGPT backend Responses API at `/backend-api/codex/responses` with
 * the OAuth bearer token plus a `chatgpt-account-id` header. This module
 * translates an OpenAI chat.completions body into a Responses request, calls the
 * Codex endpoint, and aggregates the SSE stream back into an OpenAI
 * chat.completion-shaped body (mirroring antigravityCloudCodeProvider).
 *
 * Wire fingerprint notes (2026-08-04 live check):
 * - Current Plus account returns real `usage_limit_reached`, not Claude-style
 *   policy 429, even with honest/no-originator headers.
 * - We still send Codex-compatible SSE headers + `client_metadata` so the
 *   request shape stays closer to oh-my-pi / codex-rs than a bare bearer call.
 */

export const CODEX_RESPONSES_URL =
  "https://chatgpt.com/backend-api/codex/responses";

/**
 * Pinned Codex client version used by oh-my-pi / recent Codex CLI wire.
 *
 * Upstream gates the `/backend-api/codex/models` whitelist by this value
 * (verified live 2026-09-30): <0.155 hides gpt-6-sol/gpt-6-luna, <0.159 hides
 * gpt-6.1-sol — posting those models below the threshold fails with
 * "model is not supported when using Codex with a ChatGPT account". 0.162.1 is
 * the current stable codex-rs release (npm view, 2026-10-12), so bump this when
 * upstream ships newer models.
 */
export const CODEX_CLIENT_VERSION = "0.169.0";

/** Official Codex login/request originator (Nolo auth flow uses the same value). */
export const CODEX_ORIGINATOR = "codex_cli_rs";

export const CODEX_OPENAI_BETA = "responses=experimental";

const OPENAI_AUTH_CLAIM = "https://api.openai.com/auth";

/** Process-stable installation id for Codex client_metadata. */
const CODEX_INSTALLATION_ID = randomUUID();

/** Extracts chatgpt_account_id from the access-token JWT (namespaced claim). */
export function decodeCodexAccountId(accessToken: string): string | undefined {
  const parts = accessToken.split(".");
  if (parts.length < 2) return undefined;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1], "base64").toString("utf8"),
    ) as Record<string, unknown>;
    const claim = payload[OPENAI_AUTH_CLAIM];
    const value =
      claim && typeof claim === "object"
        ? (claim as Record<string, unknown>).chatgpt_account_id
        : undefined;
    return typeof value === "string" && value ? value : undefined;
  } catch {
    return undefined;
  }
}

export type CodexResponsesCallArgs = {
  agentConfig: AgentRuntimeAgentConfig;
  accessToken: string;
  accountId?: string;
  openAiBody: Record<string, unknown>;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** 流内 503（server_is_overloaded）的总尝试次数，默认 3（首次 + 2 次重试）。 */
  maxAttempts?: number;
  /** 会话稳定键（dialogId 等）；提供时 session/thread/window/turn id 与 prompt_cache_key 会话内稳定。 */
  sessionKey?: string;
  /** 注入退避等待，便于测试。 */
  sleep?: (ms: number) => Promise<unknown>;
  /** 注入 monotonic clock，便于验证 logical invocation timing。 */
  now?: () => number;
  onTextDelta?: (chunk: string) => void;
  onReasoningDelta?: (chunk: string) => void;
};

type CodexRequestIdentity = {
  sessionId: string;
  threadId: string;
  windowId: string;
  turnId: string;
  turnMetadataJson: string;
  clientMetadata: Record<string, string>;
};

const turnStartedAtByTurn = new Map<string, number>();

export function createCodexRequestIdentity(
  installationId: string = CODEX_INSTALLATION_ID,
  stable?: { sessionKey?: string; turnToken?: string },
): CodexRequestIdentity {
  const key = stable?.sessionKey && isStableSessionIdentityEnabled() ? stable.sessionKey : undefined;
  const sessionId = key ? deriveStableUuid(key, "session") : randomUUID();
  const threadId = key ? sessionId : randomUUID();
  const windowId = key ? deriveStableUuid(key, "window") : randomUUID();
  const turnId = key ? deriveStableUuid(key, `turn:${stable?.turnToken ?? ""}`) : randomUUID();
  let turnStartedAt = Date.now();
  if (key) {
    const tk = `${key}\0${stable?.turnToken ?? ""}`;
    const prev = turnStartedAtByTurn.get(tk);
    if (prev !== undefined) turnStartedAt = prev;
    else {
      if (turnStartedAtByTurn.size >= 500) {
        turnStartedAtByTurn.delete(turnStartedAtByTurn.keys().next().value as string);
      }
      turnStartedAtByTurn.set(tk, turnStartedAt);
    }
  }
  const turnMetadata = {
    installation_id: installationId,
    session_id: sessionId,
    thread_id: threadId,
    turn_id: turnId,
    window_id: windowId,
    request_kind: "turn",
    turn_started_at_unix_ms: turnStartedAt,
  };
  const turnMetadataJson = JSON.stringify(turnMetadata);
  return {
    sessionId,
    threadId,
    windowId,
    turnId,
    turnMetadataJson,
    clientMetadata: {
      "x-codex-installation-id": installationId,
      session_id: sessionId,
      thread_id: threadId,
      "x-codex-window-id": windowId,
      turn_id: turnId,
      "x-codex-turn-metadata": turnMetadataJson,
    },
  };
}

export function buildCodexCompatibilityHeaders(
  identity: CodexRequestIdentity,
  accountId: string,
): Record<string, string> {
  return {
    Authorization: "", // filled by caller with bearer token
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "chatgpt-account-id": accountId,
    "OpenAI-Beta": CODEX_OPENAI_BETA,
    originator: CODEX_ORIGINATOR,
    version: CODEX_CLIENT_VERSION,
    session_id: identity.sessionId,
    conversation_id: identity.sessionId,
    "x-client-request-id": identity.sessionId,
    "session-id": identity.sessionId,
    "thread-id": identity.threadId,
    "x-codex-window-id": identity.windowId,
    "x-codex-turn-metadata": identity.turnMetadataJson,
  };
}

function getInstructionText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return asOptionalTrimmedString(content);
  const text = content
    .filter((part): part is { type: "text"; text: string } =>
      part?.type === "text" && typeof part.text === "string",
    )
    .map((part) => part.text)
    .join("\n");
  return asOptionalTrimmedString(text);
}

function hasCodexAssembledPrompt(messages: readonly unknown[]): boolean {
  // The Codex translation caller owns the complete instructions when it sets this
  // JSON flag on a nonempty system message. This is a request contract, not proof
  // that the server's current configured prompt appears in the supplied text.
  return messages.some((raw) => {
    if (!raw || typeof raw !== "object") return false;
    const message = raw as Record<PropertyKey, unknown>;
    return message.role === "system" &&
      (message[AGENT_PROMPT_IN_MESSAGES] === true || message.agent_prompt_in_messages === true) &&
      getInstructionText(message.content) !== undefined;
  });
}

function collectInstructions(
  messages: unknown[],
  agentPrompt: string | undefined,
  splitPrefix: boolean,
): { instructions: string; developerPrefix: string } {
  const systemTexts: string[] = [];
  // Only text sourced from messages counts here: the config prompt is handled
  // in its existing position and may legitimately precede a marked system
  // message, while earlier message text must block the boundary (see below).
  let messageTexts = 0;
  let prefixEnd: number | undefined;
  const prompt = agentPrompt?.trim();
  if (prompt) systemTexts.push(prompt);
  for (const raw of messages) {
    if (!raw || typeof raw !== "object") continue;
    const role = String((raw as { role?: unknown }).role ?? "");
    if (role !== "system" && role !== "developer") continue;
    const { content, stable_prefix_chars: boundary } = raw as Record<string, unknown>;
    const text = getInstructionText(content);
    if (text) {
      // The assembler owns the boundary; never infer it from prompt text. A
      // boundary only proves the *first* message-sourced system text is stable,
      // so accept it only when no earlier message text was collected —
      // otherwise per-turn text would be promoted into the cached prefix.
      if (splitPrefix && prefixEnd === undefined && messageTexts === 0 &&
          typeof content === "string" &&
          typeof boundary === "number" && Number.isInteger(boundary) &&
          boundary >= 0 && boundary <= content.length) {
        const stable = content.slice(0, boundary).trim();
        if (stable) systemTexts.push(stable);
        prefixEnd = systemTexts.length;
        const dynamic = content.slice(boundary).trim();
        if (dynamic) systemTexts.push(dynamic);
      } else {
        systemTexts.push(text);
        messageTexts += 1;
      }
    }
  }
  // No assembler-supplied boundary means stable and per-turn text cannot be
  // told apart. Keep the legacy all-`instructions` layout in that case: moving
  // a possibly-changing prompt to input[0] would invalidate the cache for the
  // whole conversation prefix behind it (worse than the current no-cache state).
  const split = splitPrefix ? (prefixEnd ?? 0) : 0;
  return {
    developerPrefix: systemTexts.slice(0, split).join("\n\n"),
    instructions: systemTexts.slice(split).join("\n\n"),
  };
}


type CodexPairingMessage = Parameters<typeof convertMessagesToResponsesInput>[0][number];

/**
 * Codex 降级分支的文本投影（只在本通道用，最终文案仍由共享的
 * `renderToolResultAsText` 统一格式化）。
 *
 * 结构化工具结果只保留 `text` part；其余 part（`image_url` 等）只留计数标记——
 * 绝不把 image_url / base64 写进提示词。
 *
 * 类型边界：`AgentRuntimeMessageContent` 只定义了 `string` 与
 * `text`/`image_url` part 数组。不在型内的结构化对象（例如 `{stdout}`）没有可信的
 * 文本通道，这里只给显式省略标记，不做通用序列化（那会把任意夹带图片/base64 的字段
 * 搬进提示词，属另立策略）。
 */
function projectToolResultTextForDowngrade(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) {
    return content == null ? "" : "[structured tool result omitted]";
  }
  const texts: string[] = [];
  let omittedParts = 0;
  for (const part of content) {
    const p = part as { type?: unknown; text?: unknown };
    if (p?.type === "text" && typeof p.text === "string") texts.push(p.text);
    else omittedParts += 1;
  }
  const text = texts.join("\n");
  if (omittedParts === 0) return text;
  const marker = `[${omittedParts} non-text part(s) omitted]`;
  return text.trim() ? `${text}\n${marker}` : marker;
}

/**
 * Codex/Responses 输入契约：每个 `function_call_output` 必须对应**同一请求里更早出现**
 * 的 `function_call`。本地发送边（`composeProviderMessages`）只做毒丸参数降级
 * （`downgradeUnparsableToolCalls`），`sanitizeToolCallPairing` 只在裁剪历史的分支上跑；
 * 历史本身已经失配时（`toolCallPairing.ts` 头注释记录过的「孤儿 tool 消息」），失配的
 * 工具结果会原样变成没有对应调用的 `function_call_output`。这类请求会被上游以通用
 * 400 `{"detail":"Bad Request"}` 拒绝（无字段级 detail，重试同样命中），整轮死锁。
 *
 * 两条已知可达路径：
 * - 恢复/压缩后的历史从一次工具轮中间开始：assistant 声明已被摘要掉，只剩工具结果；
 * - 声明的函数名为空（占位投影）：`convertMessagesToResponsesInput` 不为它生成
 *   `function_call`，却照发它的 `function_call_output`。
 *
 * 修复口径与 `outboundHistorySanitize` 的孤儿分支**同一份文案**
 * （`renderToolResultAsText`）：把失配的工具结果降级为一条 assistant 文本。
 * 已配对的消息原样保留（含顺序）。无 `tool_call_id` 的 tool 消息不在此处理——转换层
 * 历来就不为它产出 `function_call_output`（`responsesHelpers` 的 `!message.tool_call_id`
 * 分支），保持原样即保持既有行为。
 */
export function ensureCodexToolPairing(messages: CodexPairingMessage[]): CodexPairingMessage[] {
  const declared = new Set<string>();
  return messages.map((message) => {
    const raw = message as {
      role?: unknown;
      content?: unknown;
      tool_calls?: Array<{ id?: unknown; function?: { name?: unknown } }>;
      tool_call_id?: unknown;
      toolName?: unknown;
    };
    if (raw?.role === "tool") {
      const callId = typeof raw.tool_call_id === "string" ? raw.tool_call_id : "";
      // 无 id 的工具消息：转换层原本就丢弃且从不生成 function_call_output，不进本修复。
      if (!callId) return message;
      if (declared.delete(callId)) return message;
      return {
        role: "assistant",
        content: renderToolResultAsText({
          role: "tool",
          content: projectToolResultTextForDowngrade(raw.content),
          toolName: typeof raw.toolName === "string" ? raw.toolName : undefined,
        }),
      } as CodexPairingMessage;
    }
    if (raw?.role === "assistant" && Array.isArray(raw.tool_calls)) {
      for (const call of raw.tool_calls) {
        const id = typeof call?.id === "string" ? call.id : "";
        const name = typeof call?.function?.name === "string" ? call.function.name : "";
        // 只有能真正序列化成 function_call 的调用才能认领它的输出：空函数名无法上线。
        if (id && name) declared.add(id);
      }
    }
    return message;
  });
}

/**
 * Codex OAuth has a private Responses wire format. Unlike the public OpenAI /
 * DeepSeek Responses APIs, historical reasoning items use `summary` blocks.
 * Keep this conversion at the Codex boundary so the canonical message model
 * and the public Responses adapter remain provider-neutral.
 */
export function convertMessagesToCodexInput(
  messages: Parameters<typeof convertMessagesToResponsesInput>[0],
  // 兼容两种调用形态：布尔（策略解析结果）与 options 对象（既有调用方/测试）
  supportsToolImages: boolean | { supportsToolImages?: boolean; maxImagesPerRequest?: number } = false,
): ResponseInputItem[] {
  const normalizedToolImages =
    typeof supportsToolImages === "boolean"
      ? supportsToolImages
      : supportsToolImages.supportsToolImages === true;
  return convertMessagesToResponsesInput(messages, { supportsToolImages: normalizedToolImages, maxImagesPerRequest: typeof supportsToolImages === "boolean" ? undefined : supportsToolImages.maxImagesPerRequest }).map((item) => {
    if (item.type !== "reasoning") return item;
    if (!("content" in item)) return item;
    return {
      type: "reasoning",
      summary: item.content.map((part) => ({
        type: "summary_text",
        text: part.text,
      })),
    } as unknown as ResponseInputItem;
  });
}

export function buildCodexRequestBody(
  args: CodexResponsesCallArgs,
  identity: CodexRequestIdentity = createCodexRequestIdentity(),
  sessionKey?: string,
): Record<string, unknown> {
  const rawMessages = Array.isArray(args.openAiBody.messages)
    ? (args.openAiBody.messages as unknown[])
    : [];
  // Render system/developer separately, preserving their existing relative order.
  const nonSystem = rawMessages.filter((m) => {
    const role = m && typeof m === "object" ? String((m as { role?: unknown }).role) : "";
    return role !== "system" && role !== "developer";
  });
  const rawModel =
    asOptionalTrimmedString(args.openAiBody.model) ??
    asOptionalTrimmedString(args.agentConfig.model) ??
    "gpt-5.5";
  const model = resolveCodexOAuthEffectiveModel(rawModel) ?? rawModel;
  // 配对修复放在转换之前：失配的工具结果必须先降级成文本，否则它们会变成没有对应
  // function_call 的 function_call_output（上游通用 400，见 ensureCodexToolPairing）。
  const input = convertMessagesToCodexInput(ensureCodexToolPairing(nonSystem as any) as any, resolveToolImagePolicy({
    ...args.agentConfig,
    model,
    routeKind: "codex/responses",
    legacySupportsToolImages: false,
  }));
  const fallbackPrompt = hasCodexAssembledPrompt(rawMessages) ? undefined : args.agentConfig.prompt;
  const splitPrefix = usesCodexDeveloperPrefix(args.agentConfig, model);
  const { instructions, developerPrefix } = collectInstructions(rawMessages, fallbackPrompt, splitPrefix);
  // Codex always replays the full input (no previous_response_id). Keep the
  // stable prefix first and resend the dynamic instructions on every request.
  if (developerPrefix) {
    input.unshift({
      type: "message", role: "developer",
      content: [{ type: "input_text", text: developerPrefix }],
    });
  }
  // Layout and routing key are decided separately: the key must keep its old
  // meaning (full prompt when the assembler marked no boundary), otherwise
  // distinct unmarked prompts would collapse onto one cache routing key.
  const stableInstructions = collectStablePromptPrefix(rawMessages, fallbackPrompt);
  const tools = toResponsesTools(
    Array.isArray(args.openAiBody.tools) ? (args.openAiBody.tools as any[]) : undefined,
  );

  const body: Record<string, unknown> = {
    model,
    input,
    stream: true,
    store: false,
    // Keep routing stable across turns and request UUIDs. Growing input/history
    // is intentionally excluded; only stable request-prefix material belongs.
    // 真实 Codex CLI 用 session_id 作 prompt_cache_key（codex-rs/core/src/client.rs
    // prompt_cache_key()）；OpenAI 文档：同 key 超过 ~15 req/min 会溢出到其他机器。
    // 有会话键时按会话分片，无则回退到前缀派生键。
    prompt_cache_key:
      sessionKey && isStableSessionIdentityEnabled()
        ? identity.sessionId
        : stablePromptCacheKey([model, stableInstructions, serializeToolsForCacheKey(tools)], "nolo-codex"),
    client_metadata: identity.clientMetadata,
  };
  const reasoningEffort = args.openAiBody.reasoning_effort;
  if (reasoningEffort === "low") body.reasoning = { effort: reasoningEffort };
  if (instructions) body.instructions = instructions;
  if (tools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = "auto";
    body.parallel_tool_calls = true;
  }
  return body;
}

/** 只有容量抖动值得重试；鉴权/配额/参数错误重试只会浪费一轮。 */
const RETRYABLE_CODEX_STREAM_STATUSES = new Set([503]);

/** 与 localRuntimeFetchRetry 的通用预算一致：首次 + 2 次重试。 */
const CODEX_STREAM_MAX_ATTEMPTS = 3;

const CODEX_STREAM_RETRY_BASE_DELAY_MS = 500;

async function readCodexResponsesStream(
  response: Response,
  args: CodexResponsesCallArgs,
  onMeaningfulEvent: () => void,
  signal?: AbortSignal,
) {
  const collector = createResponsesStreamCollector({
    onTextDelta: args.onTextDelta,
    onReasoningDelta: args.onReasoningDelta,
    onMeaningfulDelta: onMeaningfulEvent,
    fallbackPrefix: "Codex",
  });
  for await (const frame of readSseFrames(response)) {
    throwIfAborted(signal);
    for (const line of frame.split("\n")) {
      const event = parseSseDataLineObject(line);
      if (event && !Array.isArray(event)) collector.processEvent(event);
    }
  }
  throwIfAborted(signal);
  return collector.finalize();
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason;
}

/**
 * 退避等待，可被 signal 中断：abort 时立即以 signal.reason 拒绝并清理定时器，
 * 不等满退避时长。注入的 sleep（测试用）迟到的 resolve/reject 会被吞掉，不产生未处理拒绝。
 */
function waitBackoff(
  ms: number,
  signal: AbortSignal | undefined,
  injectedSleep?: (ms: number) => Promise<unknown>,
): Promise<void> {
  throwIfAborted(signal);
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      signal?.removeEventListener("abort", onAbort);
      if (timer !== undefined) clearTimeout(timer);
    };
    const onAbort = () => {
      cleanup();
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (injectedSleep) {
      injectedSleep(ms).then(
        () => {
          cleanup();
          resolve();
        },
        (error) => {
          cleanup();
          reject(error);
        },
      );
    } else {
      timer = setTimeout(() => {
        cleanup();
        resolve();
      }, ms);
    }
  });
}

/** 单次 Codex 请求：不含重试，失败以 { status, body.error } 形式返回。 */
async function callCodexResponsesOnce(
  args: CodexResponsesCallArgs,
  accountId: string,
  timingTracker: ReturnType<typeof createProviderCallTimingTracker>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const fetchImpl = args.fetchImpl ?? fetch;
  const msgs = Array.isArray(args.openAiBody.messages) ? (args.openAiBody.messages as any[]) : [];
  // 已知取舍：连续两回合 user 内容完全相同时 turnId 复用（仅影响 turn 级元数据，不影响缓存键）。
  // 回合标识 = 本回合起始（最后一条 user）消息内容哈希：同回合多次调用稳定，不受历史压缩影响。
  const lastUser = [...msgs].reverse().find((m) => m && m.role === "user");
  const turnToken = createHash("sha256")
    .update(JSON.stringify(lastUser?.content ?? ""))
    .digest("hex")
    .slice(0, 24);
  const identity = createCodexRequestIdentity(
    undefined,
    args.sessionKey ? { sessionKey: args.sessionKey, turnToken } : undefined,
  );
  const body = buildCodexRequestBody(args, identity, args.sessionKey);
  const headers = buildCodexCompatibilityHeaders(identity, accountId);
  headers.Authorization = `Bearer ${args.accessToken}`;
  const response = await fetchImpl(CODEX_RESPONSES_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: args.signal,
  });

  if (!response.ok) {
    const errorText = await response.text();
    return {
      status: response.status,
      body: parseUpstreamErrorBody(errorText, response.statusText),
    };
  }

  let firstAcceptedOutputAt: number | undefined;
  const streamed = await readCodexResponsesStream(response, args, () => {
    firstAcceptedOutputAt ??= timingTracker.now();
  }, args.signal);
  const text = streamed.content;
  const toolCalls = streamed.tool_calls ?? [];
  const usage = streamed.usage;
  const failure = streamed.failure;

  // Only commit a first-output timestamp after this attempt is accepted. A
  // failed attempt may have emitted partial output, but that output is not
  // exposed to the caller and must not become the logical invocation's first
  // output observation.
  if (!failure && firstAcceptedOutputAt !== undefined) {
    observeMeaningfulProviderResponseAt(timingTracker, firstAcceptedOutputAt);
  }
  const timingFields = finalizeProviderCallTiming(timingTracker);
  const usageWithTiming = withProviderCallTimingFields(usage, timingFields);

  // 流内失败一律当失败上报，即使已经收到部分 text：半条被上游掐断的回复不该
  // 被当成完整回合喂回循环。调用方拿到的是真实状态码 + 上游原文。
  if (failure) {
    return {
      status: codexStreamFailureStatus(failure),
      body: {
        error: {
          message: failure.message,
          ...(failure.code ? { code: failure.code } : {}),
          ...(failure.type ? { type: failure.type } : {}),
        },
      },
    };
  }

  const message: Record<string, unknown> = {
    role: "assistant",
    content: text || null,
  };
  if (toolCalls.length > 0) message.tool_calls = toolCalls;
  if (streamed.reasoning_content) message.reasoning_content = streamed.reasoning_content;

  return {
    status: 200,
    body: {
      choices: [
        {
          index: 0,
          message,
          finish_reason: toolCalls.length > 0 ? "tool_calls" : "stop",
        },
      ],
      ...(streamed.leaked_protocol_intercepted ? { leaked_protocol_intercepted: true } : {}),
      ...(usageWithTiming ? { usage: usageWithTiming } : {}),
    },
  };
}

/**
 * Call the Codex Responses endpoint and return an OpenAI chat.completion body.
 *
 * 容量抖动（`server_is_overloaded`）在这里就地重试：它藏在 HTTP 200 的 SSE 帧里，
 * 传输层的 fetchWithTransientRetry 看不见，只能由本函数负责。
 */
export async function fetchCodexResponsesCompletion(
  args: CodexResponsesCallArgs,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const accountId = args.accountId?.trim() || decodeCodexAccountId(args.accessToken);
  if (!accountId) {
    return {
      status: 401,
      body: {
        error: {
          message:
            "ChatGPT Codex credential is missing chatgpt_account_id. Re-run `nolo auth chatgpt`.",
        },
      },
    };
  }

  const requestedMaxAttempts = Number(args.maxAttempts);
  const maxAttempts = Number.isFinite(requestedMaxAttempts)
    ? Math.min(10, Math.max(1, Math.floor(requestedMaxAttempts)))
    : CODEX_STREAM_MAX_ATTEMPTS;

  const timingTracker = createProviderCallTimingTracker(args.now);
  let visibleOutputEmitted = false;
  const callArgs: CodexResponsesCallArgs = {
    ...args,
    ...(args.onTextDelta
      ? { onTextDelta: (chunk: string) => { if (chunk.length > 0) visibleOutputEmitted = true; args.onTextDelta?.(chunk); } }
      : {}),
    ...(args.onReasoningDelta
      ? { onReasoningDelta: (chunk: string) => { visibleOutputEmitted = true; args.onReasoningDelta?.(chunk); } }
      : {}),
  };
  let result = await callCodexResponsesOnce(callArgs, accountId, timingTracker);
  for (let attempt = 1; attempt < maxAttempts; attempt += 1) {
    if (!RETRYABLE_CODEX_STREAM_STATUSES.has(result.status)) break;
    if (visibleOutputEmitted) break;
    // 取消不再当作 503 结果返回：抛出 signal.reason（与原生 fetch 取消语义一致），
    // 调用方据此区分取消与真实上游失败，且取消后不再发起下一次 fetch。
    throwIfAborted(args.signal);
    await waitBackoff(
      CODEX_STREAM_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1),
      args.signal,
      args.sleep,
    );
    throwIfAborted(args.signal);
    result = await callCodexResponsesOnce(callArgs, accountId, timingTracker);
  }
  return result;
}

/**
 * Detects a ChatGPT Codex OAuth agent (apiKeyRef "chatgpt").
 *
 * 判据本体已抽到纯模块 codexOAuthPure.ts（不 import node:crypto，浏览器图可引用：
 * devin/devinChannelWindows.ts 的 resolveAgentContextWindow 需要它）。这里 re-export
 * 保持公开 API 不变，调用方不需要改 import 路径。
 */
export { isCodexOAuthAgent } from "./codexOAuthPure";

/** 发起 ChatGPT Codex Responses 上游原生请求，直接返回原始 Response（用于客户端原生直通）。 */
export async function sendCodexResponsesRequest(args: {
  accessToken: string;
  accountId: string;
  body: Record<string, unknown>;
  sessionKey?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<Response> {
  const fetchImpl = args.fetchImpl ?? fetch;
  const identity = createCodexRequestIdentity(
    undefined,
    args.sessionKey ? { sessionKey: args.sessionKey } : undefined,
  );
  const headers = buildCodexCompatibilityHeaders(identity, args.accountId);
  headers.Authorization = `Bearer ${args.accessToken}`;
  const sanitizedBody = { ...args.body };
  delete (sanitizedBody as any).wire;
  return fetchImpl(CODEX_RESPONSES_URL, {
    method: "POST",
    headers,
    body: JSON.stringify(sanitizedBody),
    signal: args.signal,
  });
}

