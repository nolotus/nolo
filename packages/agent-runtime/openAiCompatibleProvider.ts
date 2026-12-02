import { resolveNativeToolDiscoveryProtocol, splitHostedToolDiscovery } from "./toolDiscovery";
import type { AuthorizedMcpDiscoveryTool } from "./toolDiscovery";
import { estimateTokenCount } from "../ai/context/tokenUtils";
import { resolveToolImagePolicy } from "../ai/llm/agentCapabilities";
/**
 * OpenAI 兼容协议 Provider 适配器（Inference Compatibility Seam）。
 *
 * 遵循 Agent Harness Playbook 原则：
 * 1. 【协议归一化（Inference Normalization）】：主 Agent 循环（localLoop / agentThread）
 *    面向统一的标准消息与事件流编程，不直接感知上游各家 Provider 的非标行为。
 * 2. 【显式模型怪癖矩阵（Explicit Quirks Matrix）】：将各厂商在 Wire 格式、Header 身份、
 *    历史消息校验、采样参数限制等方面的特殊需求收拢在适配层处理：
 *    - Wire 协议选择：`resolveOpenAiCompatibleWire`（`responses` vs `chat.completions`）
 *    - 严格 Gateway 历史清洗：`sanitizeForOutbound`（Ollama/vLLM 拒绝历史废弃 tool_call）
 *    - 思考链字段过滤：`shouldStripReasoningContentForOutbound`（DeepSeek/Claude 历史回传）
 *    - 采样与参数修正：`normalizeChatCompletionsBodyForProvider`（如 max_completion_tokens）
 *    - 流式 Usage 帧显式启用：`getUsageRequestOptions`（如 stream_options.include_usage）
 *
 * 演进原则：如需新增或修改某家模型的特殊兼容逻辑，优先在上述专用 helper 中以纯函数形式扩充，
 * 禁止将特定模型的分支条件（`if (model.includes(...))`）直接侵入到通用执行循环。
 */
import { getUsageRequestOptions } from "ai/llm/usageRequestOptions";
import {
  createProviderCallTimingTracker,
  finalizeProviderCallTiming,
  observeMeaningfulProviderResponse,
  withProviderCallTimingFields,
} from "ai/token/providerCallTiming";
import type {
  AgentRuntimeChatMessage,
  AgentRuntimeResult,
} from "./types";
import {
  requiresBareImageUrl,
  toBareImageUrlMessages,
} from "core/chat/bareImageUrlShape";
import { providerHttpFailure } from "core/chat/providerFailureMessage";
import {
  resolveReasoningReplayOptions,
  shouldStripReasoningContentForOutbound,
  toOpenAiCompatibleMessages,
} from "./openAiCompatibleMessages";
import { buildProviderAuthHeaders } from "./providerResolution";
import {
  collectStablePromptPrefix,
  stablePromptCacheKey,
} from "./promptCacheKey";
import { parseSseDataLineJson } from "./sseDataLine";
import { readSseFrames } from "./sseFrames";
import { extractThinkContent, createThinkParserState } from "./thinkTagParser";
import { createToolCallTextParserState } from "./toolCallTextParser";
import {
  applyChatCompletionDelta,
  flushChatCompletionStream,
  throwIfChatCompletionStreamFailed,
  type ChatCompletionStreamState,
} from "./processChatCompletionDelta";
import {
  createToolCallAccumulator,
  finalizeAccumulatedToolCalls,
} from "./toolCallAccumulator";
import { sanitizeForOutbound } from "./outboundHistorySanitize";
import type { ToolArgsProjectionStats } from "./outboundHistorySanitize";
import {
  applyShapingCounts,
  attachProjectionFacts,
  classifyOutboundErrorCategory,
  createOutboundDiagnosticCall,
  createRequestFacts,
  createRequestShapingCounts,
  resolveOutboundDiagnosticSink,
  writeThinkingFacts,
  type OutboundDiagnosticsOption,
  type OutboundRequestFacts,
  type RequestShapingCounts,
} from "./outboundRequestDiagnostics";
import { isAbortError } from "core/abortError";
import { buildResponsesRequestBody } from "../integrations/openai/responsesRequestBody";
import { projectChatUsage } from "../integrations/openai/responsesJsonToChatCompletions";
import {
  hasDeferrableResponsesTools,
  prepareResponsesToolDiscovery,
  finishResponsesToolDiscovery,
} from "../integrations/openai/responsesToolDiscovery";
import { normalizeChatCompletionsBodyForProvider } from "../integrations/openai/providerBodyCompatibility";
import {
  extractReasoningFromResponseOutput,
  extractTextFromResponseOutput,
  extractToolCallsFromResponseOutput,
} from "../integrations/openai/responsesHelpers";
import { readResponsesSseCompletion } from "./responsesSseStream";

export { readResponsesSseCompletion };

export type OpenAiCompatibleProviderConfig = {
  model: string;
  endpoint: string;
  apiKey: string;
  apiKeyHeader?: string;
  provider: string;
  hasVision?: boolean;
  requestOptions: Record<string, number | string>;
  wire?: "responses" | "chat.completions";
  enableToolDiscovery?: boolean;
  openAiSearchMode?: "client" | "hosted";
  /**
   * 实际上游 provider id（usage 白名单查询用）。平台托管分流时设置（baseten /
   * runinfra / google…）；对外 provider 语义仍是 "nolo"——计费归属与错误分类
   * 锚定平台，与 server 侧 loopUpstream 的 primaryProvider vs
   * primaryUsageProvider 是同一组概念。
   */
  usageProvider?: string;
};

type OpenAiCompatibleTool = Record<string, unknown>;

export function isOpenAiResponsesEndpoint(endpoint: string): boolean {
  return endpoint.includes("/responses");
}

export function resolveOpenAiCompatibleWire(config: {
  endpoint: string;
  wire?: "responses" | "chat.completions";
}): "responses" | "chat.completions" {
  if (config.wire) return config.wire;
  return isOpenAiResponsesEndpoint(config.endpoint) ? "responses" : "chat.completions";
}

function resolveResponsesDiscoveryProtocol(config: OpenAiCompatibleProviderConfig) {
  const protocol = resolveNativeToolDiscoveryProtocol({
    ...config, optInFlag: config.enableToolDiscovery, apiFormat: resolveOpenAiCompatibleWire(config),
  });
  return protocol === "anthropic-hosted" ? undefined : protocol;
}

export function usesNativeToolDiscovery(config: OpenAiCompatibleProviderConfig): boolean {
  return !!resolveResponsesDiscoveryProtocol(config);
}

const PROMPT_CACHE_KEY_PROVIDERS = new Set([
  "opendesign",
  "opencode",
  "opencode-go",
  "runinfra",
  "deepseek",
  "openai",
]);

function shouldInjectDirectPromptCacheKey(provider: string, endpoint?: string): boolean {
  const p = (provider || "").toLowerCase().trim();
  if (PROMPT_CACHE_KEY_PROVIDERS.has(p)) return true;
  if (typeof endpoint === "string") {
    const ep = endpoint.toLowerCase();
    if (ep.includes("open-design.ai") || ep.includes("opencode.ai") || ep.includes("deepseek.com")) {
      return true;
    }
  }
  return false;
}

export function buildOpenAiCompatibleChatCompletionRequest(args: {
  providerConfig: OpenAiCompatibleProviderConfig;
  messages: AgentRuntimeChatMessage[];
  tools?: OpenAiCompatibleTool[];
  /** Optional current host-authorized snapshot, never populated from history or requestOptions. */
  mcpDiscoveryTools?: readonly AuthorizedMcpDiscoveryTool[];
  stream?: boolean;
  /** Stable conversation id (dialogId, else agent key); sent as x-opencode-session to OpenCode Go only. */
  sessionId?: string;
  /**
   * 可选出站诊断收集：shaping 计数（本次实际注入的占位/剥离）与 request facts
   * （thinking 枚举取自最终 normalized body）。纯数字与枚举，**绝不进入 request
   * body**，也不改变任何投影行为；缺省时行为与现状逐字节相同。
   */
  shapingCounts?: RequestShapingCounts;
  requestFacts?: OutboundRequestFacts;
}): {
  url: string;
  toolDiscovery?: NonNullable<ReturnType<typeof prepareResponsesToolDiscovery>>;
  init: { method: string; headers: Record<string, string>; body: string };
} {
  const isResponses = resolveOpenAiCompatibleWire(args.providerConfig) === "responses";
  const discoveryProtocol = resolveResponsesDiscoveryProtocol(args.providerConfig);
  const retainToolDiscovery = !!discoveryProtocol &&
    hasDeferrableResponsesTools(args.tools);
  // DeepSeek Responses takes replayed thinking as reasoning items; its Chat wire rejects the string field.
  const shouldStripReasoning = !retainToolDiscovery && shouldStripReasoningContentForOutbound(
    args.providerConfig.provider,
    args.providerConfig.model,
  );
  // DeepSeek thinking models behind opencode-go enforce the opposite contract:
  // every replayed assistant tool-call turn MUST carry reasoning_content back,
  // and the channel sometimes persists a turn without it (upstream returned no
  // reasoning for that round). Inject a non-empty placeholder: whether the
  // upstream accepts an empty string is unverified, and a non-empty value
  // matches the shape already observed to be accepted on this channel, so it
  // is the conservative choice.
  // Whether to inject is decided in one place for every outbound seam —
  // resolveReasoningReplayOptions() owns the strip-vs-replay precedence
  // (a provider that rejects string reasoning_content would reject the
  // placeholder too, so stripping wins there). Do not re-assemble the check
  // here; a new seam must call the same helper.
  //
  // Sanitize cross-wire history here so this builder is the single seam — any
  // caller (internal `send` or a future direct importer) is covered without
  // remembering to sanitize separately. Downgrades tool_calls not in the
  // current `tools` array to text and pairs tool_calls with results, so strict
  // gateways (ollama) accept the replayed history instead of 400-ing.
  //
  // Ordering note: sanitize runs BEFORE conversion. A turn whose calls were
  // *partially* downgraded keeps its surviving tool_calls and is injected here
  // as before; a turn whose calls were *fully* downgraded to plain text no
  // longer keeps tool_calls, so it carries an internal non-enumerable
  // downgraded-origin marker (outboundHistorySanitize) that the placeholder
  // guard consults — hypothesis (unproven): the upstream may still validate
  // that replayed round as a tool turn, so injecting the placeholder stays a
  // defensive compatibility measure. The marker never reaches the wire (see
  // the leak assertions in openAiCompatibleProvider.test.ts /
  // openAiCompatibleMessages.test.ts).
  const sanitizedMessages = sanitizeForOutbound(args.messages, args.tools, { retainToolDiscovery });
  const toolImagePolicy = resolveToolImagePolicy({
    routeKind: isResponses ? "responses" : "openai-compatible",
    legacySupportsToolImages: isResponses ? false : undefined,
    provider: args.providerConfig.usageProvider ?? args.providerConfig.provider,
    model: args.providerConfig.model,
    customProviderUrl: args.providerConfig.endpoint,
    hasVision: args.providerConfig.hasVision,
  });
  const messages = toOpenAiCompatibleMessages(sanitizedMessages, {
    maxImagesPerRequest: toolImagePolicy.maxImagesPerRequest,
    supportsToolImages: !isResponses && toolImagePolicy.supportsToolImages,
    stripReasoningContent: shouldStripReasoning,
    ...(args.shapingCounts ? { shapingCounts: args.shapingCounts } : {}),
    ...resolveReasoningReplayOptions(
      args.providerConfig.provider,
      args.providerConfig.model,
      shouldStripReasoning,
    ),
  });
  const rawBody: Record<string, any> = {
    model: args.providerConfig.model,
    messages: requiresBareImageUrl({
      endpoint: args.providerConfig.endpoint,
      provider: args.providerConfig.provider,
      model: args.providerConfig.model,
    })
      ? toBareImageUrlMessages(messages)
      : messages,
    stream: args.stream ?? false,
    ...args.providerConfig.requestOptions,
    ...(args.tools && args.tools.length > 0 ? { tools: args.tools } : {}),
    ...(!isResponses && args.stream
      // usage 白名单必须按真实上游名查询（platformChatProvider 同理）：平台
      // 托管 remap 后 provider 仍是 "nolo"，不在白名单里，查 "nolo" 会丢
      // include_usage → 上游不回终结 usage 帧 → 本地路径同样计费漏账。
      // endpoint 供 custom provider 的端点级判定（如手配 Kimi For Coding）。
      ? getUsageRequestOptions(args.providerConfig.usageProvider ?? args.providerConfig.provider, {
          api: "chat-completions",
          endpoint: args.providerConfig.endpoint,
        })
      : {}),
    ...(!isResponses &&
    !args.providerConfig.requestOptions?.prompt_cache_key &&
    shouldInjectDirectPromptCacheKey(args.providerConfig.provider, args.providerConfig.endpoint)
      ? {
          // 直连通道缓存路由亲和：第三方聚合网关（OpenDesign、OpenCode、RunInfra 等）
          // 后端是多副本集群，前缀缓存是单节点本地的。键取跨轮稳定的部分（model + system 稳定前缀 + 工具定义），
          // 确保同任务多轮工具循环始终打到同一后端缓存节点，避免缓存漂移击穿。
          prompt_cache_key: stablePromptCacheKey(
            [
              args.providerConfig.model,
              collectStablePromptPrefix(sanitizedMessages as unknown[]),
              args.tools ?? [],
            ],
            "nolo-direct",
          ),
        }
      : {}),
  };

  // chat.completions wire 必须过共享 per-provider body quirk 判定，与 server
  // loopUpstream 主路径完全一致：平台托管 Kimi K3（provider=nolo，上游 Baseten）
  // 要求删除采样参数并把 max_tokens 改名 max_completion_tokens；本地直连不过
  // 这道判定会发出不合规 body，上游中途断流且照常扣费。responses wire 与
  // server 一致不走该判定（buildResponsesRequestBody 自成一体）。
  const body = isResponses
    ? buildResponsesRequestBody(rawBody, args.providerConfig.model, {
        ...toolImagePolicy,
        retainToolDiscovery,
      })
    : normalizeChatCompletionsBodyForProvider({
        body: rawBody,
        provider: args.providerConfig.provider,
        model: args.providerConfig.model,
        endpoint: args.providerConfig.endpoint,
      });

  const toolDiscovery = retainToolDiscovery
    ? prepareResponsesToolDiscovery(body,
        args.messages.find((message) => message.compactedToolLoading)?.compactedToolLoading,
        args.mcpDiscoveryTools, discoveryProtocol)
    : undefined;
  if (retainToolDiscovery && !toolDiscovery) {
    return buildOpenAiCompatibleChatCompletionRequest({
      ...args, providerConfig: { ...args.providerConfig, enableToolDiscovery: false },
    });
  }

  // 诊断收集：thinking / reasoning_effort 取自**最终 normalized body**（协议判定
  // 之后），shaping 计数取自本次实际发生的注入/剥离。两者都不进入 wire body。
  if (args.requestFacts) {
    applyShapingCounts(args.requestFacts, args.shapingCounts);
    writeThinkingFacts(args.requestFacts, body);
  }

  const endpoint = args.providerConfig.endpoint;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...buildProviderAuthHeaders({
      endpoint,
      apiKey: args.providerConfig.apiKey,
      apiKeyHeader: args.providerConfig.apiKeyHeader,
      sessionId: args.sessionId,
    }),
  };

  return {
    url: endpoint,
    ...(toolDiscovery ? { toolDiscovery } : {}),
    init: {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    },
  };
}

export function parseOpenAiCompatibleResponsesResponse(args: {
  providerConfig: OpenAiCompatibleProviderConfig;
  data: any;
  trace: AgentRuntimeChatMessage[];
  strictToolSnapshot?: boolean;
}): AgentRuntimeResult {
  const content = extractTextFromResponseOutput(args.data);
  const reasoning = extractReasoningFromResponseOutput(args.data);
  const tool_calls = extractToolCallsFromResponseOutput(args.data, { strictSnapshot: args.strictToolSnapshot });
  const u = args.data?.usage;
  const usage =
    u && typeof u === "object"
      ? {
          prompt_tokens:
            typeof u.input_tokens === "number"
              ? u.input_tokens
              : typeof u.prompt_tokens === "number"
                ? u.prompt_tokens
                : 0,
          completion_tokens:
            typeof u.output_tokens === "number"
              ? u.output_tokens
              : typeof u.completion_tokens === "number"
                ? u.completion_tokens
                : 0,
          total_tokens:
            typeof u.total_tokens === "number"
              ? u.total_tokens
              : (u.input_tokens ?? 0) + (u.output_tokens ?? 0),
        }
      : undefined;

  return {
    content,
    model: args.providerConfig.model,
    provider: args.providerConfig.provider,
    ...(tool_calls.length > 0 ? { tool_calls } : {}),
    ...(reasoning ? { reasoning_content: reasoning } : {}),
    finish_reason: tool_calls.length > 0 ? "tool_calls" : "stop",
    stream_complete: true,
    ...(usage ? { usage } : {}),
    trace: args.trace,
  };
}

export function parseOpenAiCompatibleChatCompletionResponse(args: {
  providerConfig: OpenAiCompatibleProviderConfig;
  data: any;
  trace: AgentRuntimeChatMessage[];
}): AgentRuntimeResult {
  const choiceMessage = args.data?.choices?.[0]?.message ?? {};
  const rawContent = String(choiceMessage?.content ?? "");
  const { content, reasoning } = extractThinkContent(rawContent);
  const rawFinishReason = args.data?.choices?.[0]?.finish_reason;
  return {
    content,
    model: args.providerConfig.model,
    provider: args.providerConfig.provider,
    ...(Array.isArray(choiceMessage?.tool_calls) ? { tool_calls: choiceMessage.tool_calls } : {}),
    ...(reasoning ? { reasoning_content: reasoning } : {}),
    ...(typeof choiceMessage?.reasoning_content === "string" && choiceMessage.reasoning_content
      ? { reasoning_content: choiceMessage.reasoning_content }
      : {}),
    ...(typeof rawFinishReason === "string" && rawFinishReason.length > 0
      ? { finish_reason: rawFinishReason }
      : {}),
    // 非流式：拿到完整的 200 JSON body 本身就证明这次调用走完了，
    // 不必等 finish_reason（有从不发它的上游，见 AgentRuntimeResult）。
    stream_complete: true,
    usage: args.data?.usage,
    trace: args.trace,
  };
}

function processOpenAiCompatibleSseEvent(
  event: string,
  state: ChatCompletionStreamState & { sawDone: boolean },
) {
  for (const line of event.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("data:") && trimmed.slice(5).trim() === "[DONE]") {
      // Some compatible endpoints terminate successfully with [DONE] but omit
      // both usage and finish_reason. Preserve the explicit protocol marker.
      state.sawDone = true;
      continue;
    }
    const parsed = parseSseDataLineJson(line) as any;
    if (parsed == null) continue;
    applyChatCompletionDelta(parsed, state);
  }
}

export async function readOpenAiCompatibleSseCompletion(args: {
  response: Response;
  onTextDelta?: (chunk: string) => void;
  onReasoningDelta?: (chunk: string) => void;
  /** Observed-speed timing：首个有效 delta 到达时触发一次。 */
  onMeaningfulDelta?: () => void;
}) {
  const state: ChatCompletionStreamState & { sawDone: boolean } = {
    content: "",
    reasoning: "",
    usage: undefined,
    accumulatedToolCalls: createToolCallAccumulator(),
    thinkState: createThinkParserState(),
    toolCallTextState: createToolCallTextParserState(),
    onTextDelta: args.onTextDelta,
    onReasoningDelta: args.onReasoningDelta,
    ...(args.onMeaningfulDelta ? { onMeaningfulDelta: args.onMeaningfulDelta } : {}),
    sawDone: false,
  };

  for await (const frame of readSseFrames(args.response)) {
    processOpenAiCompatibleSseEvent(frame, state);
    if (state.sawDone) {
      // 关键提速（Gemini 4 副作用审查修复）：收到 OpenAI SSE 协议终结标记 [DONE] 后，
      // 说明上游数据已完整传毕。立即 break 退出读取循环，消除等待上游超时发送 TCP EOF 的无谓尾部悬停延时；
      // 不强行调用 locked stream 的 cancel()，避免破坏 HTTP Keep-Alive 连接池复用。
      break;
    }
  }

  flushChatCompletionStream(state);
  // 200 OK 的流体里带错误帧时必须抛，否则故障会伪装成空回答。
  throwIfChatCompletionStreamFailed(state);

  const tool_calls = finalizeAccumulatedToolCalls(state.accumulatedToolCalls);
  const streamComplete = state.sawDone || !!state.usage || !!state.finishReason;
  return {
    content: state.content,
    ...(state.reasoning ? { reasoning_content: state.reasoning } : {}),
    ...(tool_calls.length > 0 ? { tool_calls } : {}),
    ...(state.usage ? { usage: state.usage } : {}),
    ...(streamComplete ? { stream_complete: true } : {}),
    ...(state.finishReason ? { finish_reason: state.finishReason } : {}),
  };
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export async function executeOpenAiCompatibleChatCompletion(args: {
  providerConfig: OpenAiCompatibleProviderConfig;
  messages: AgentRuntimeChatMessage[];
  tools?: OpenAiCompatibleTool[];
  /** Optional current host-authorized snapshot, never populated from history or requestOptions. */
  mcpDiscoveryTools?: readonly AuthorizedMcpDiscoveryTool[];
  fetchImpl: FetchLike;
  stream?: boolean;
  onTextDelta?: (chunk: string) => void;
  onReasoningDelta?: (chunk: string) => void;
  signal?: AbortSignal;
  noRetries?: true;
  /** Stable conversation id (dialogId, else agent key) for endpoints requiring a session header. */
  sessionId?: string;
  /**
   * 每次请求前解析 bearer。OAuth provider 的 access token 可能短于
   * 一次工具循环的时长，不能复用 provider 创建时捕获的 token。
   * `force` 表示即便本地认为仍新鲜也重新换一次（401 重试路径）。
   * 返回 null 时回落到 providerConfig.apiKey。
   */
  resolveApiKey?: (opts: { force: boolean }) => Promise<string | null>;
  /**
   * 每次请求的最终 HTTP 结果回执（重试后的那次）。调用方用它把 429 的
   * 复位时刻落盘成 agent 冷却，把 2xx 当成恢复信号；不落盘就会出现
   * 「限流 agent 仍被 listAgents 列出、被选中、再撞 429」的循环。
   * `body` 仅在非 2xx 时提供（已解析的 JSON，失败时为原始文本）。
   */
  onHttpResult?: (result: { status: number; body?: unknown }) => Promise<void> | void;
  /**
   * 出站关联诊断（可选、默认关闭）。显式给 sink 或 `enabled: true` 开启；
   * 缺省时回落 `NOLO_OUTBOUND_DIAGNOSTICS=1`（server / CLI）。浏览器侧只走
   * 显式 options，不读 Node 环境变量。诊断 fail-open，绝不影响请求结果。
   */
  outboundDiagnostics?: OutboundDiagnosticsOption;
  /** 毒丸投影降级统计（有观测时透传；缺省记 `observed: false`）。 */
  projectionStats?: ToolArgsProjectionStats;
}): Promise<AgentRuntimeResult> {
  const isResponses = resolveOpenAiCompatibleWire(args.providerConfig) === "responses";
  const strictResponses = usesNativeToolDiscovery(args.providerConfig);

  // Observed provider-call timing：从请求发出（含 401 刷新重试）到完整收尾。
  const timingTracker = createProviderCallTimingTracker();
  const observeMeaningful = () => observeMeaningfulProviderResponse(timingTracker);

  // 出站诊断：每个真实 attempt 各自 dispatch / http-result / terminal。
  const diagnosticSink = resolveOutboundDiagnosticSink(args.outboundDiagnostics);
  const diagnosticCall = diagnosticSink
    ? createOutboundDiagnosticCall({
        sink: diagnosticSink,
        seam: "local-runtime",
        host: args.outboundDiagnostics?.host ?? "client",
        wire: isResponses ? "responses" : "chat.completions",
        provider: args.providerConfig.provider,
        model: args.providerConfig.model,
        callId: args.outboundDiagnostics?.callId,
      })
    : undefined;
  let diagnosticAttempt = 0;
  let toolDiscovery: ReturnType<typeof prepareResponsesToolDiscovery>;
  const terminalIfEnabled = (
    outcome: Parameters<NonNullable<typeof diagnosticCall>["terminal"]>[1],
  ) => diagnosticCall?.terminal(diagnosticAttempt, outcome);

  const send = async (apiKey: string) => {
    diagnosticAttempt += 1;
    // shaping facts 与本次 body 一一对应（每次 send 重新构造请求体）。
    const requestFacts = diagnosticCall ? createRequestFacts() : undefined;
    if (requestFacts) attachProjectionFacts(requestFacts, args.projectionStats);
    const request = buildOpenAiCompatibleChatCompletionRequest({
      providerConfig:
        apiKey === args.providerConfig.apiKey
          ? args.providerConfig
          : { ...args.providerConfig, apiKey },
      messages: args.messages,
      tools: args.tools,
      mcpDiscoveryTools: args.mcpDiscoveryTools,
      stream: args.stream,
      sessionId: args.sessionId,
      ...(requestFacts ? { requestFacts } : {}),
      ...(requestFacts ? { shapingCounts: createRequestShapingCounts() } : {}),
    });
    toolDiscovery = request.toolDiscovery;
    if (requestFacts) diagnosticCall?.dispatch(diagnosticAttempt, requestFacts);
    return args.fetchImpl(request.url, {
      ...request.init,
      ...(args.signal ? { signal: args.signal } : {}),
    });
  };

  let apiKey = args.providerConfig.apiKey;
  if (args.resolveApiKey) {
    apiKey = (await args.resolveApiKey({ force: false })) ?? apiKey;
  }
  let res: Response;
  try {
    res = await send(apiKey);
  } catch (error) {
    terminalIfEnabled(isAbortError(error) ? "aborted" : "network-error");
    throw error;
  }

  // token 可能在服务端被提前失效，或在本轮请求发出前刚好过期。强刷一次重试一次。
  if (res.status === 401 && args.resolveApiKey && !args.noRetries) {
    const refreshed = await args.resolveApiKey({ force: true });
    if (refreshed && refreshed !== apiKey) {
      // 被刷新的那次 attempt 独立留痕：401 不能被最终 200 覆盖。
      diagnosticCall?.httpResult(diagnosticAttempt, {
        status: res.status,
        headers: res.headers,
        errorCategory: "authentication",
      });
      terminalIfEnabled("http-error");
      await res.body?.cancel().catch(() => {});
      try {
        res = await send(refreshed);
      } catch (error) {
        terminalIfEnabled(isAbortError(error) ? "aborted" : "network-error");
        throw error;
      }
    }
  }

  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // keep raw text
    }
    // 错误类别只用**已读取**的错误文本在内存中分类，输出枚举；不回读响应。
    diagnosticCall?.httpResult(diagnosticAttempt, {
      status: res.status,
      headers: res.headers,
      errorCategory: classifyOutboundErrorCategory(res.status, raw),
    });
    terminalIfEnabled("http-error");
    await args.onHttpResult?.({ status: res.status, body: parsed });
    throw providerHttpFailure({
      label: "local provider",
      status: res.status,
      raw,
      messages: args.messages,
    });
  }

  diagnosticCall?.httpResult(diagnosticAttempt, {
    status: res.status,
    headers: res.headers,
  });
  await args.onHttpResult?.({ status: res.status });

  const contentType = res.headers.get("content-type") ?? "";
  const isEventStream = contentType.includes("text/event-stream");

  // timing 只在返回组装时收尾一次；usage 缺席就没有载体（不硬造记录）。
  const withTiming = <T extends { usage?: Record<string, any> }>(result: T): T => {
    const usage = withProviderCallTimingFields(
      result.usage,
      finalizeProviderCallTiming(timingTracker),
    );
    // 2xx 且流/响应体消费到底才算 completed。
    terminalIfEnabled("completed");
    return { ...result, ...(usage ? { usage } : {}) };
  };
  const finishDiscovery = (calls: NonNullable<AgentRuntimeResult["tool_calls"]>, usage: unknown, output?: unknown): ReturnType<typeof splitHostedToolDiscovery> => {
    try {
      const discovery = finishResponsesToolDiscovery(calls, toolDiscovery, output);
      return toolDiscovery?.protocol === "openai-hosted"
        ? splitHostedToolDiscovery(discovery.calls, discovery.results)
        : discovery;
    } catch (error) {
      if (error instanceof Error && usage) Object.assign(error, { usage });
      throw error;
    }
  };

  try {
      if (isEventStream) {
        if (isResponses) {
          const streamed = await readResponsesSseCompletion({
          response: res,
          signal: args.signal,
          ...(args.onTextDelta ? { onTextDelta: args.onTextDelta } : {}),
          ...(args.onReasoningDelta ? { onReasoningDelta: args.onReasoningDelta } : {}),
          onMeaningfulDelta: observeMeaningful,
          ...(strictResponses ? { requireResponseCompleted: true, authoritativeCompletedTools: true } : {}),
        });
        args.signal?.throwIfAborted();
        if (strictResponses && (!streamed.stream_complete ||
          streamed.completed_response?.status !== "completed" ||
          !Array.isArray(streamed.completed_response.output))) {
          throw Object.assign(new Error("Responses tool discovery stream ended without response.completed."), {
            usage: streamed.usage,
          });
        }
        const discovery = finishDiscovery(streamed.tool_calls ?? [], streamed.usage, streamed.completed_response?.output);
        return withTiming({
          content: streamed.content,
          model: args.providerConfig.model,
          provider: args.providerConfig.provider,
          ...(discovery.calls.length ? { tool_calls: discovery.calls, finish_reason: "tool_calls" } : {}),
          ...(discovery.results.length ? { toolDiscoveryResults: discovery.results } : {}),
          ...(discovery.completed?.length ? { completedToolDiscovery: discovery.completed } : {}),
          ...(streamed.reasoning_content ? { reasoning_content: streamed.reasoning_content } : {}),
          ...(streamed.usage ? { usage: streamed.usage } : {}),
          ...(streamed.stream_complete ? { stream_complete: true } : {}),
          ...(!discovery.calls.length && streamed.finish_reason ? { finish_reason: streamed.finish_reason } : {}),
          ...(streamed.leaked_protocol_intercepted ? { leaked_protocol_intercepted: true } : {}),
          trace: args.messages,
        });
      }
  
      const streamed = await readOpenAiCompatibleSseCompletion({
        response: res,
        ...(args.onTextDelta ? { onTextDelta: args.onTextDelta } : {}),
        ...(args.onReasoningDelta ? { onReasoningDelta: args.onReasoningDelta } : {}),
        onMeaningfulDelta: observeMeaningful,
      });
      return withTiming({
        content: streamed.content,
        model: args.providerConfig.model,
        provider: args.providerConfig.provider,
        ...(streamed.tool_calls ? { tool_calls: streamed.tool_calls } : {}),
        ...(streamed.reasoning_content ? { reasoning_content: streamed.reasoning_content } : {}),
        ...(streamed.usage ? { usage: streamed.usage } : {}),
        ...(streamed.stream_complete ? { stream_complete: true } : {}),
        ...(streamed.finish_reason ? { finish_reason: streamed.finish_reason } : {}),
        trace: args.messages,
      });
    }
  
    const raw = await res.text().catch(() => "");
    let data: any = {};
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      data = {};
    }
  
    if (isResponses) {
      const usage = strictResponses ? projectChatUsage(data?.usage) : undefined;
      if (strictResponses && (data?.status !== "completed" || data.error || !Array.isArray(data.output))) {
        throw Object.assign(new Error("Responses did not complete the tool discovery round."), { usage });
      }
      let result: AgentRuntimeResult;
      try {
        result = parseOpenAiCompatibleResponsesResponse({
          providerConfig: args.providerConfig,
          data,
          trace: args.messages,
          strictToolSnapshot: strictResponses,
        });
      } catch (error) {
        if (error instanceof Error && usage) Object.assign(error, { usage });
        throw error;
      }
      const discovery = finishDiscovery(result.tool_calls ?? [], usage, data.output);
      return withTiming({
        ...result,
        ...(usage ? { usage } : {}),
        ...(discovery.calls.length ? { tool_calls: discovery.calls, finish_reason: "tool_calls" } : {}),
        ...(discovery.results.length ? { toolDiscoveryResults: discovery.results } : {}),
        ...(discovery.completed?.length ? { completedToolDiscovery: discovery.completed } : {}),
      });
    }
  
    return withTiming(parseOpenAiCompatibleChatCompletionResponse({
      providerConfig: args.providerConfig,
      data,
      trace: args.messages,
    }));
  } catch (error) {
    // 2xx 不等于流成功：流体中途失败记 stream-error，绝不记 completed。
    terminalIfEnabled(
      args.signal?.aborted || isAbortError(error) ? "aborted" : "stream-error",
    );
    throw error;
  }
}


/** Budget facts from the same final builder used for dispatch, never model metadata. */
export function describeOpenAiCompatibleRequestBudget(args: {
  providerConfig: OpenAiCompatibleProviderConfig;
  tools?: OpenAiCompatibleTool[];
}): import("./hostAdapter").AgentRuntimeRequestBudget {
  // The admission estimator counts compact discovery references in history. Reserve the
  // full schema budget until it can account for actual definitions appended during replay.
  const request = buildOpenAiCompatibleChatCompletionRequest({
    ...args,
    providerConfig: { ...args.providerConfig, enableToolDiscovery: false },
    messages: [],
  });
  const body = JSON.parse(request.init.body);
  const cap = body.max_completion_tokens ?? body.max_output_tokens ?? body.max_tokens;
  return {
    toolSchemaTokens: estimateTokenCount(JSON.stringify(body.tools ?? [])),
    // Explicit wire allowance is conservatively reserved. Omitted provider defaults are unknown.
    output: typeof cap === "number" && Number.isFinite(cap) && cap > 0
      ? { semantics: "shared-window", finalWireCapTokens: cap }
      : { semantics: "unknown", fallbackReserveTokens: 8192 },
  };
}
