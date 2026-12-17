import { PUBLIC_GPT_IMAGE_2_GENERATOR_AGENT_KEY } from "core/builtinAgents";
import {
  addActiveController,
  removeActiveController,
  tokenUsageLiveUpdate,
} from "chat/dialog/dialogSlice";
import {
  messageStreaming,
  messageStreamEnd,
  addToolMessage,
} from "chat/messages/messageSlice";
import { handleToolCalls } from "chat/messages/toolThunks";
import type { ImageGenerationState, Message } from "chat/messages/types";
import { DataType } from "create/types";
import { write } from "database/dbSlice";
import { selectRuntimeCurrentServer } from "app/stateViews/runtime";
import { getCurrentSpaceId } from "create/space/spaceCurrentStore";
import { getApiEndpoint } from "ai/llm/providers";
import { createDialogMessageKeyAndId, dialogMessageKey } from "database/keys";
import { selectIdentityToken } from "identity/selectors";
import { isAbortError } from "core/abortError";
import { asOptionalTrimmedString } from "core/optionalString";
import { extractCustomId } from "core/prefix";
import { splitDialogKeyIdentity } from "core/dialogKeyIdentity";
import type { RootState } from "app/store";
import { performFetchRequest } from "./fetchUtils";
import { createSSEParser } from "./parseMultilineSSE";
import { parseApiError } from "./parseApiError";
import { linkAbortController, readStreamChunk } from "./streamReader";
import {
  isRetryableInitialStreamError,
  MAX_INITIAL_STREAM_RETRIES,
  waitForInitialStreamRetry,
} from "./streamRetry";
import { updateTotalUsage } from "./updateTotalUsage";
import {
  parseToolCallArguments,
  buildInvalidToolCallSelfHealResult,
  INVALID_TOOL_ARGS_REPLACEMENT,
  sanitizeOutboundResponsesInput,
} from "./toolCallArgumentGuard";
import type { CompletionMeta } from "./sendOpenAICompletionsRequest";
import { prepareTools } from "../tools/prepareTools";
import {
  extractImagePartsFromResponseOutput,
  extractTextFromResponseOutput,
  toResponsesTools,
  type AssistantToolCall,
} from "integrations/openai/responsesHelpers";
import { getModelInfo } from "ai/llm/getModelContextWindow";
import {
  getPublicImageAgentDefaultProfile,
  getPublicImageAgentMode,
} from "ai/agent/utils/publicImageAgentMode";
import { isResponsesConversationStateRejection } from "../../agent-runtime/responsesConversationState";

type Segment = { type: "text"; text: string };
const seg = (txt: string): Segment[] => [{ type: "text", text: txt ?? "" }];

const shouldEnableBuiltInImageGeneration = (agentConfig: any): boolean =>
  String(agentConfig?.provider || "").toLowerCase() === "openai" &&
  !getModelInfo(String(agentConfig?.model || ""))?.hasImageOutput &&
  !!agentConfig?.imageConfig?.enabled;

const withImageGenerationStage = (
  messageMetadata: Partial<Message> | undefined,
  stage: ImageGenerationState["stage"]
): Partial<Message> | undefined => {
  const previousState = messageMetadata?.imageGenerationState;
  if (previousState?.kind !== "image_generation") {
    return messageMetadata;
  }

  return {
    ...(messageMetadata ?? {}),
    imageGenerationState: {
      ...previousState,
      stage,
    },
  };
};

const shouldShowImageSavingState = (
  contentBuffer: Array<
    { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }
  >
) =>
  contentBuffer.some((part) => part?.type === "image_url") &&
  !contentBuffer.some(
    (part) => part?.type === "text" && typeof part.text === "string" && part.text.trim()
  );

const logQuickChatPerfStage = (
  startedAt: number | undefined,
  stage: string,
  details?: Record<string, unknown>
) => {
  if (!startedAt) return;
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  console.info("[QuickChatPerf]", {
    stage,
    elapsedMs: now - startedAt,
    ...(typeof performance !== "undefined" ? { atMs: now } : {}),
    ...(details ?? {}),
  });
};

type StreamState = {
  content: string;
  contentBuffer: Array<
    { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }
  >;
  reasoning: string;
  usage: any | null;
  assistantToolCalls: AssistantToolCall[];
  completedResponse: any | null;
  /** Upstream/protocol failures must never fall back to estimated billing. */
  billingFailed: boolean;
  /** A user abort before any real token/cost usage is observed is not billable. */
  skipBilling: boolean;
  responsesStateFallback?: boolean;
};

const safeCancel = async (
  reader?: ReadableStreamDefaultReader<Uint8Array>
): Promise<void> => {
  if (!reader) return;
  try {
    await reader.cancel();
  } catch {
    /* noop */
  }
};

const ensureToolCall = (
  state: StreamState,
  key: string,
  partial: Partial<AssistantToolCall>
) => {
  let toolCall = state.assistantToolCalls.find((call) => call.id === key);
  if (!toolCall) {
    toolCall = {
      id: key,
      type: "function",
      function: { name: "", arguments: "" },
    };
    state.assistantToolCalls.push(toolCall);
  }

  if (partial.id) toolCall.id = partial.id;
  if (partial.function?.name) toolCall.function.name = partial.function.name;
  if (typeof partial.function?.arguments === "string") {
    toolCall.function.arguments = partial.function.arguments;
  }

  return toolCall;
};

const extractTextFromOutputItem = (item: any): string => {
  if (item?.type !== "message" || !Array.isArray(item.content)) return "";
  return item.content
    .filter(
      (content: any) =>
        content?.type === "output_text" && typeof content.text === "string"
    )
    .map((content: any) => content.text)
    .join("");
};

const getStreamErrorMessage = (event: any): string => {
  const directMessage = asOptionalTrimmedString(event?.message);
  if (directMessage) return directMessage;

  const nestedMessage =
    asOptionalTrimmedString(event?.error?.message) ??
    asOptionalTrimmedString(event?.error?.msg);
  if (nestedMessage) return nestedMessage;

  const nestedCode =
    asOptionalTrimmedString(event?.error?.code) ??
    asOptionalTrimmedString(event?.code);
  if (nestedCode) return nestedCode;

  const nestedType = asOptionalTrimmedString(event?.error?.type);
  if (nestedType) return nestedType;
  const eventType = asOptionalTrimmedString(event?.type);
  if (eventType && eventType !== "error") return eventType;

  return "Unknown error";
};

/** A provider call id alone is metadata, not reported token/cost usage. */
const hasReportedTokenOrCostUsage = (usage: unknown): boolean => {
  if (!usage || typeof usage !== "object") return false;
  const hasTokenField = [
    "prompt_tokens",
    "completion_tokens",
    "total_tokens",
    "input_tokens",
    "output_tokens",
  ].some((field) => Object.prototype.hasOwnProperty.call(usage, field));
  const hasCost =
    Object.prototype.hasOwnProperty.call(usage, "cost") &&
    typeof (usage as { cost?: unknown }).cost === "number";
  return hasTokenField || hasCost;
};

const shouldSkipBillingForUserAbort = (error: unknown, usage: unknown): boolean => {
  return isAbortError(error) && !hasReportedTokenOrCostUsage(usage);
};


/** Shared by pre-send admission and the transport: estimate the adapted wire, not the registry. */
export function buildResponsesRequestBodyWithTools(bodyData: any, agentConfig: any): any {
  const functionTools = getModelInfo(agentConfig.model)?.hasImageOutput
    ? []
    : prepareTools(agentConfig.tools ?? [], { provider: agentConfig.provider });

  const imageMode = getPublicImageAgentMode(agentConfig);
  const imageProfile =
    imageMode === "continuous"
      ? getPublicImageAgentDefaultProfile("continuous")
      : null;
  // 官方推荐：主模型放顶层，图片模型写进 image_generation 工具的 model 字段。
  // 不写的话上游会用它自己的默认图片模型，agent 上配的 imageModel 等于失效。
  const imageGenerationModel = asOptionalTrimmedString(
    (agentConfig as { imageModel?: string } | null)?.imageModel,
  );

  const tools = [
    ...(toResponsesTools(functionTools) ?? []),
    ...(shouldEnableBuiltInImageGeneration(agentConfig)
      ? [
          {
            type: "image_generation" as const,
            ...(imageGenerationModel ? { model: imageGenerationModel } : {}),
          },
        ]
      : []),
    ...(imageMode === "continuous"
      ? [
          {
            type: "image_generation" as const,
            action: "auto" as const,
            ...(imageGenerationModel ? { model: imageGenerationModel } : {}),
            quality: imageProfile?.quality,
            output_format: imageProfile?.outputFormat,
          },
        ]
      : []),
  ];
  // 防护 B：出站清洗。历史 input 里可能含被截断的 function_call
  // （arguments 无法 JSON.parse），provider 会拒绝并让对话永久卡死。
  // 这里清洗 input：替换坏 arguments 为 {"_invalid":true}，并为缺配对
  // function_call_output 的 function_call 补占位输出，避免孤儿调用。
  // The fixed generator delegates image understanding to its image tool. Do
  // not send reference URLs or pixels to the text coordinator, even on replay.
  const sourceBodyData = agentConfig.dbKey === PUBLIC_GPT_IMAGE_2_GENERATOR_AGENT_KEY && Array.isArray(bodyData.input)
    ? { ...bodyData, input: bodyData.input.map((item: any) => {
        if (item?.role !== "user" || !Array.isArray(item.content) ||
          !item.content.some((part: any) => part?.type === "input_image")) return item;
        return { ...item, content: [
          ...item.content.filter((part: any) => part?.type !== "input_image"),
          { type: "input_text", text: "This message includes image attachments. For the current generation request, call openAIGptImageGenerate with the prompt; the runtime supplies current-turn reference images automatically." },
        ] };
      }) }
    : bodyData;
  const sanitizedInput = Array.isArray(sourceBodyData?.input)
    ? sanitizeOutboundResponsesInput(sourceBodyData.input)
    : sourceBodyData?.input;
  const baseBodyData =
    sanitizedInput !== sourceBodyData?.input
      ? { ...sourceBodyData, input: sanitizedInput }
      : sourceBodyData;
  return {
    ...baseBodyData,
    ...(tools.length ? { tools, tool_choice: baseBodyData.tool_choice ?? "auto" } : {}),
    stream: true,
  };
}

export const sendOpenAIResponseRequest = async ({
  bodyData,
  agentConfig,
  thunkApi,
  dialogKey,
  parentMessageId,
  messageMetadata,
  quickChatPerfStartedAt,
  fallbackBodyData,
  userMessageId,
  currentReferenceImageUrls,
}: {
  userMessageId?: string;
  currentReferenceImageUrls?: string[];
  bodyData: any;
  agentConfig: any;
  thunkApi: any;
  dialogKey: string;
  parentMessageId?: string;
  messageMetadata?: Partial<Message>;
  quickChatPerfStartedAt?: number;
  /** Full-input stateless body used once when a previous response is stale. */
  fallbackBodyData?: any;
}): Promise<CompletionMeta> => {
  const { dispatch, getState, signal: thunkSignal } = thunkApi;
  // 与 `sendOpenAICompletionsRequest` 同一身份口径：core 的 `splitDialogKeyIdentity`
  // 从 dialogKey 取 bare dialogId（UUID 形态的 id 含 '-'，旧的「最后一个 '-'」切法会截断，
  // 使 msg 键与工具错误上报的 dialogId 都错）。解析不出身份时保留旧切法，不新增抛错。
  const dialogId =
    splitDialogKeyIdentity(dialogKey)?.dialogId ?? extractCustomId(dialogKey);
  const { controller, dispose: disposeAbortLink } = linkAbortController(thunkSignal);
  const signal = controller.signal;
  const streamSpaceId = getCurrentSpaceId() || undefined;

  let messageId: string;
  let msgKey: string;
  if (parentMessageId) {
    messageId = parentMessageId;
    msgKey = `msg:${dialogId}:${messageId}`;
  } else {
    const newIds = createDialogMessageKeyAndId(dialogId);
    messageId = newIds.messageId;
    msgKey = newIds.key;
  }

  dispatch(addActiveController({ messageId, controller, dialogKey }));

  const state: StreamState = {
    content: "",
    contentBuffer: [],
    reasoning: "",
    usage: null,
    assistantToolCalls: [],
    completedResponse: null,
    billingFailed: false,
    skipBilling: false,
  };
  let activeMessageMetadata = messageMetadata;

  const buildMeta = (
    hasPendingInteraction = false,
    hasHandedOff = false,
    finishReason: string | null = null
  ): CompletionMeta => ({
    hasToolCalls: state.assistantToolCalls.length > 0,
    hasPendingInteraction,
    hasHandedOff,
    finishReason,
    messageId,
    usage: state.usage ?? undefined,
    billingFailed: state.billingFailed,
    responseId:
      typeof state.completedResponse?.id === "string"
        ? state.completedResponse.id
        : undefined,
    ...(state.responsesStateFallback ? { responsesStateFallback: true } : {}),
  });
  const resetStateForRetry = () => {
    state.content = "";
    state.contentBuffer = [];
    state.reasoning = "";
    state.usage = null;
    state.assistantToolCalls = [];
    state.completedResponse = null;
    activeMessageMetadata = messageMetadata;
  };
  const canRetryInitialResponseAttempt = (
    attempt: number,
    loggedFirstVisibleDelta: boolean,
    finishReason: string | null
  ) =>
    attempt < MAX_INITIAL_STREAM_RETRIES &&
    !loggedFirstVisibleDelta &&
    !state.assistantToolCalls.length &&
    !finishReason &&
    !state.completedResponse;

  const flush = () =>
    dispatch(
      messageStreaming({
        id: messageId,
        dialogId,
      dbKey: msgKey,
      content: state.contentBuffer as any,
      thinkContent: state.reasoning,
      role: "assistant",
      agentKey: agentConfig.dbKey,
      ...(asOptionalTrimmedString(agentConfig?.name)
        ? { agentName: asOptionalTrimmedString(agentConfig?.name) }
        : {}),
      ...(activeMessageMetadata ?? {}),
    })
  );

  const finalize = async () => {
    if (!state.content) {
      const completedText = extractTextFromResponseOutput(state.completedResponse);
      if (completedText) {
        state.content = completedText;
      }
    }

    const completedImages = extractImagePartsFromResponseOutput(state.completedResponse);
    if (state.contentBuffer.length === 0) {
      state.contentBuffer = [
        ...(state.content ? seg(state.content) : []),
        ...completedImages,
      ];
    } else if (
      completedImages.length > 0 &&
      !state.contentBuffer.some((part) => part.type === "image_url")
    ) {
      state.contentBuffer = [...state.contentBuffer, ...completedImages];
    }

    if (state.contentBuffer.length === 0 && state.content) {
      state.contentBuffer = seg(state.content);
    }

    const hasVisibleOutput = state.contentBuffer.some(
      (part) =>
        part.type === "image_url" ||
        (part.type === "text" && typeof part.text === "string" && part.text.trim())
    );
    if (
      !hasVisibleOutput &&
      state.assistantToolCalls.length === 0 &&
      !hasReportedTokenOrCostUsage(state.usage)
    ) {
      // A clean HTTP 200 EOF with no visible output, tool call, or usage is an
      // upstream empty result, not a completed response that may be estimated.
      state.billingFailed = true;
    }

    activeMessageMetadata = withImageGenerationStage(
      activeMessageMetadata,
      "saving"
    );
    if (
      activeMessageMetadata?.imageGenerationState &&
      shouldShowImageSavingState(state.contentBuffer)
    ) {
      dispatch(
        messageStreaming({
          id: messageId,
          dialogId,
          dbKey: msgKey,
          content: "",
          thinkContent: state.reasoning,
          role: "assistant",
          agentKey: agentConfig.dbKey,
          ...(asOptionalTrimmedString(agentConfig?.name)
            ? { agentName: asOptionalTrimmedString(agentConfig?.name) }
            : {}),
          ...(activeMessageMetadata ?? {}),
        })
      );
    } else {
      flush();
    }
    await dispatch(
      messageStreamEnd({
        finalContentBuffer: state.contentBuffer,
        totalUsage: state.usage,
        msgKey,
        agentConfig,
        dialogId,
        dialogKey,
        messageId,
        reasoningBuffer: state.reasoning,
        messageMetadata: activeMessageMetadata,
        toolCalls: state.assistantToolCalls,
        spaceId: streamSpaceId,
        billingFailed: state.billingFailed,
        skipBilling: state.skipBilling,
      })
    );
  };

  const processToolCalls = async () => {
    if (!state.assistantToolCalls.length) {
      await finalize();
      return buildMeta(false, false, null);
    }

    // 防护 A：流结束校验 arguments，分离合法 / 非法 call。
    const validCalls: AssistantToolCall[] = [];
    const invalidCalls: AssistantToolCall[] = [];
    for (const call of state.assistantToolCalls) {
      if (!call) continue;
      if (parseToolCallArguments(call?.function?.arguments).valid) {
        validCalls.push(call);
      } else {
        invalidCalls.push({
          ...call,
          type: "function",
          function: {
            name: call?.function?.name ?? "",
            arguments: INVALID_TOOL_ARGS_REPLACEMENT,
          },
        });
      }
    }

    // 用替换后的（合法 JSON）arguments 覆盖 assistantToolCalls，
    // 使后续 finalize() 持久化的 assistant 消息 tool_calls 全部合法。
    if (invalidCalls.length > 0) {
      const invalidById = new Map<string, AssistantToolCall>();
      for (const call of invalidCalls) {
        if (call?.id) invalidById.set(call.id, call);
      }
      state.assistantToolCalls = state.assistantToolCalls.map((call) => {
        const invalid = call?.id ? invalidById.get(call.id) : undefined;
        if (!invalid) return call;
        return {
          ...call,
          type: "function",
          function: {
            name: invalid.function?.name ?? call.function?.name ?? "",
            arguments: INVALID_TOOL_ARGS_REPLACEMENT,
          },
        };
      });

      // 为非法 call 持久化自愈 tool 结果消息（不执行工具本身）。
      // startIndex 从合法 call 数量之后开始，避免与 handleToolCalls 的
      // `${messageId}-t00x` 消息 id 冲突。
      for (let i = 0; i < invalidCalls.length; i++) {
        const call = invalidCalls[i];
        const callId =
          call?.id || `call_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const toolIndex = validCalls.length + i;
        const runningToolMessageId = `${messageId}-t${String(toolIndex).padStart(3, "0")}`;
        const runningToolDbKey = dialogMessageKey(dialogId, runningToolMessageId);
        const toolName = call?.function?.name || "unknown";
        const selfHealContent = buildInvalidToolCallSelfHealResult(callId, toolName);
        const toolMessage: Message = {
          id: runningToolMessageId,
          dbKey: runningToolDbKey,
          dialogId,
          role: "tool",
          content: selfHealContent,
          toolCallId: callId,
          thinkContent: "",
          agentKey: agentConfig.dbKey,
          isStreaming: false,
          toolName,
          parentMessageId: messageId,
          toolPayload: {
            toolName,
            status: "failed",
            input: {},
            rawToolCall: call,
            error: {
              type: "InvalidToolCallArguments",
              message:
                "工具参数 JSON 被截断或非法，已跳过执行并替换为占位 arguments。",
              retryable: true,
            },
            summary: `❌ ${toolName} 参数被截断，已跳过`,
          },
        } as any;
        dispatch(addToolMessage(toolMessage as any));
        const { controller: _c, ...messageToWrite } = toolMessage as any;
        await dispatch(
          write({
            data: { ...messageToWrite, type: DataType.MSG },
            customKey: runningToolDbKey,
          })
        );
      }
    }

    if (!validCalls.length) {
      await finalize();
      return buildMeta(false, false, null);
    }

    if (state.usage) {
      dispatch(
        tokenUsageLiveUpdate({
          input_tokens: state.usage.prompt_tokens ?? state.usage.input_tokens,
          output_tokens:
            state.usage.completion_tokens ?? state.usage.output_tokens,
          cost: state.usage.cost,
          dialogKey,
        })
      );
    }

    const result = await dispatch(
      handleToolCalls({
        accumulatedCalls: validCalls,
        currentContentBuffer: state.contentBuffer,
        agentConfig,
        messageId,
        dialogId,
        dialogKey,
        userMessageId,
        currentReferenceImageUrls,
        serverBase: thunkApi.serverBase,
        runtimeServers: thunkApi.runtimeServers,
      })
    ).unwrap();

    state.content = Array.isArray(result.finalContentBuffer)
      ? result.finalContentBuffer
        .filter((part: any) => part?.type === "text")
        .map((part: any) => part.text ?? "")
        .join("")
      : state.content;
    state.contentBuffer = Array.isArray(result.finalContentBuffer)
      ? result.finalContentBuffer
      : state.contentBuffer;

    await finalize();
    return buildMeta(result.hasPendingInteraction, result.hasHandedOff, null);
  };

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let responsesStateFallbackUsed = false;

  try {
    if (!parentMessageId) {
      dispatch(
        messageStreaming({
          id: messageId,
          dialogId,
          dbKey: msgKey,
          content: "",
          role: "assistant",
          agentKey: agentConfig.dbKey,
          ...(asOptionalTrimmedString(agentConfig?.name)
            ? { agentName: asOptionalTrimmedString(agentConfig?.name) }
            : {}),
          ...(activeMessageMetadata ?? {}),
          isStreaming: true,
        })
      );
    }

    const buildRequestBody = (body: any) => buildResponsesRequestBodyWithTools(body, agentConfig);

    let requestBody = buildRequestBody(bodyData);
    const fallbackRequestBody = fallbackBodyData
      ? buildRequestBody(fallbackBodyData)
      : null;

    const api = getApiEndpoint(agentConfig);
    const token = selectIdentityToken(getState() as RootState);
    logQuickChatPerfStage(quickChatPerfStartedAt, "openai-response-fetch-starting", {
      api,
      dialogKey,
    });
    const currentServer = thunkApi.serverBase ?? selectRuntimeCurrentServer(getState() as RootState);
    attemptLoop:
    for (let attempt = 0; attempt <= MAX_INITIAL_STREAM_RETRIES; attempt += 1) {
      const response = await performFetchRequest({
        agentConfig,
        api,
        bodyData: requestBody,
        currentServer,
        signal,
        token: token ?? "",
        dialogId,
        onRetry: (info: {
          attempt: number;
          maxAttempts: number;
          delayMs: number;
        }) => {
          // 把重试进度写进 streaming 消息，UI 据此展示「自动重试 N/M · Xs」。
          dispatch(
            messageStreaming({
              id: messageId,
              dialogId,
              dbKey: msgKey,
              content: "",
              role: "assistant",
              agentKey: agentConfig.dbKey,
              ...(activeMessageMetadata ?? {}),
              isStreaming: true,
              retryProgress: info,
            })
          );
        },
      } as any);
      logQuickChatPerfStage(quickChatPerfStartedAt, "openai-response-fetch-response", {
        ok: response.ok,
        status: response.status,
        dialogKey,
      });
      activeMessageMetadata = withImageGenerationStage(
        activeMessageMetadata,
        "generating"
      );
      if (!parentMessageId && activeMessageMetadata?.imageGenerationState) {
        dispatch(
          messageStreaming({
            id: messageId,
            dialogId,
            dbKey: msgKey,
            content: "",
            role: "assistant",
            agentKey: agentConfig.dbKey,
            ...(asOptionalTrimmedString(agentConfig?.name)
              ? { agentName: asOptionalTrimmedString(agentConfig?.name) }
              : {}),
            ...(activeMessageMetadata ?? {}),
            isStreaming: true,
          })
        );
      }

      if (!response.ok) {
        const rejectedStoredState =
          !!requestBody.previous_response_id &&
          !!fallbackRequestBody &&
          isResponsesConversationStateRejection(
            response.status,
            await response.clone().text().catch(() => ""),
          );
        if (
          !responsesStateFallbackUsed &&
          rejectedStoredState
        ) {
          responsesStateFallbackUsed = true;
          state.responsesStateFallback = true;
          requestBody = fallbackRequestBody;
          resetStateForRetry();
          continue attemptLoop;
        }
        const errorMessage = await parseApiError(response);
        state.content = `[错误: ${errorMessage}]`;
        state.billingFailed = true;
        await finalize();
        return buildMeta();
      }

      reader = response.body?.getReader();
      if (!reader) {
        if (canRetryInitialResponseAttempt(attempt, false, null)) {
          resetStateForRetry();
          await waitForInitialStreamRetry(1_500, signal);
          continue;
        }
        state.billingFailed = true;
        await finalize();
        return buildMeta();
      }

      const parseSSE = createSSEParser();
      const decoder = new TextDecoder();
      let finishReason: string | null = null;
      let streamExhausted = false;
      let loggedFirstStreamChunk = false;
      let loggedFirstParsedEvent = false;
      let loggedFirstVisibleDelta = false;

      try {
        while (true) {
          let events: any[] | null = null;
          let done = streamExhausted;
          let value: Uint8Array | undefined;
          if (!streamExhausted) {
            ({ done, value } = await readStreamChunk(reader, { signal }));
            if (done) {
              streamExhausted = true;
              const tail = decoder.decode();
              const flushed = [
                ...(tail ? parseSSE(tail) : []),
                ...parseSSE.flush(),
              ];
              if (flushed.length > 0) {
                events = flushed;
                done = false;
              }
            }
          }
          if (done) {
            if (canRetryInitialResponseAttempt(attempt, loggedFirstVisibleDelta, finishReason)) {
              await safeCancel(reader);
              reader = undefined;
              resetStateForRetry();
              await waitForInitialStreamRetry(1_500, signal);
              continue attemptLoop;
            }
            const meta = await processToolCalls();
            return {
              ...meta,
              finishReason: meta.finishReason ?? finishReason,
            };
          }

          if (value && !loggedFirstStreamChunk) {
            loggedFirstStreamChunk = true;
            logQuickChatPerfStage(
              quickChatPerfStartedAt,
              "openai-response-first-stream-chunk",
              { dialogKey, byteLength: value.byteLength }
            );
          }

          if (!events) {
            const chunk = decoder.decode(value, { stream: true });
            events = parseSSE(chunk);
          }
          if (events.length > 0 && !loggedFirstParsedEvent) {
            loggedFirstParsedEvent = true;
            logQuickChatPerfStage(
              quickChatPerfStartedAt,
              "openai-response-first-sse-event",
              { dialogKey, eventCount: events.length }
            );
          }
          const eventList = Array.isArray(events) ? events : [events];

          for (const event of eventList) {
            if (event?.usage) {
              state.usage = updateTotalUsage(state.usage, event.usage);
            }

            if (event?.type === "error" || event?.error) {
              const streamError = new Error(getStreamErrorMessage(event));
              if (
                canRetryInitialResponseAttempt(attempt, loggedFirstVisibleDelta, finishReason) &&
                isRetryableInitialStreamError(streamError)
              ) {
                await safeCancel(reader);
                reader = undefined;
                resetStateForRetry();
                await waitForInitialStreamRetry(1_500, signal);
                continue attemptLoop;
              }
              state.content += `\n[Error: ${getStreamErrorMessage(event)}]`;
              state.billingFailed = true;
              await finalize();
              return buildMeta();
            }

            switch (event?.type) {
              case "response.output_text.delta":
                if (event.delta) {
                  state.content += event.delta;
                  state.contentBuffer = seg(state.content);
                  if (!loggedFirstVisibleDelta) {
                    loggedFirstVisibleDelta = true;
                    logQuickChatPerfStage(
                      quickChatPerfStartedAt,
                      "openai-response-first-visible-delta",
                      { dialogKey }
                    );
                  }
                  flush();
                }
                break;
              case "response.reasoning.delta":
                if (event.delta?.text) {
                  state.reasoning += event.delta.text;
                  flush();
                }
                break;
              case "response.reasoning_text.delta":
                if (typeof event.delta === "string" && event.delta) {
                  state.reasoning += event.delta;
                  flush();
                }
                break;
              case "response.reasoning.done":
                if (event.text) {
                  state.reasoning += event.text;
                  flush();
                }
                break;
              case "response.output_item.added":
              case "response.output_item.done": {
                const item = event.item;
                if (!state.content) {
                  const itemText = extractTextFromOutputItem(item);
                  if (itemText) {
                    state.content = itemText;
                    state.contentBuffer = seg(state.content);
                    if (!loggedFirstVisibleDelta) {
                      loggedFirstVisibleDelta = true;
                      logQuickChatPerfStage(
                        quickChatPerfStartedAt,
                        "openai-response-first-visible-delta",
                        { dialogKey }
                      );
                    }
                    flush();
                  }
                }
                if (item?.type === "function_call") {
                  ensureToolCall(state, item.call_id || item.id, {
                    id: item.call_id || item.id,
                    function: {
                      name: item.name || "",
                      arguments:
                        typeof item.arguments === "string" ? item.arguments : "",
                    },
                  });
                }
                break;
              }
              case "response.function_call_arguments.delta": {
                const key = event.call_id || event.item_id || `${event.output_index ?? 0}`;
                const toolCall = ensureToolCall(state, key, {
                  id: event.call_id || key,
                  function: { name: event.name || "", arguments: "" },
                });
                toolCall.function.arguments += event.delta ?? "";
                break;
              }
              case "response.function_call_arguments.done": {
                const key = event.call_id || event.item_id || `${event.output_index ?? 0}`;
                ensureToolCall(state, key, {
                  id: event.call_id || key,
                  function: {
                    name: event.name || "",
                    arguments:
                      typeof event.arguments === "string"
                        ? event.arguments
                        : typeof event.output?.arguments === "string"
                          ? event.output.arguments
                          : "",
                  },
                });
                break;
              }
              case "response.completed":
                state.completedResponse = event.response ?? null;
                if (responsesStateFallbackUsed) {
                  state.responsesStateFallback = true;
                }
                finishReason =
                  event.response?.status === "completed"
                    ? "stop"
                    : event.response?.status ?? null;
                if (event.response?.usage) {
                  state.usage = updateTotalUsage(state.usage, event.response.usage);
                }
                if (
                  event.response?.status === "failed" ||
                  event.response?.status === "incomplete"
                ) {
                  state.billingFailed = true;
                }
                break;
              case "response.failed":
                state.content += `\n[API Failed: ${event.response?.error?.message || "unknown"}]`;
                if (event.response?.usage) {
                  state.usage = updateTotalUsage(state.usage, event.response.usage);
                }
                state.billingFailed = true;
                finishReason = "error";
                await finalize();
                return buildMeta(false, false, finishReason);
              case "response.incomplete":
                state.content += `\n[Incomplete: ${event.response?.incomplete_details?.reason || "unknown"}]`;
                if (event.response?.usage) {
                  state.usage = updateTotalUsage(state.usage, event.response.usage);
                }
                state.billingFailed = true;
                finishReason = "incomplete";
                await finalize();
                return buildMeta(false, false, finishReason);
              default:
                break;
            }
          }
        }
      } catch (error: any) {
        if (
          canRetryInitialResponseAttempt(attempt, loggedFirstVisibleDelta, finishReason) &&
          isRetryableInitialStreamError(
            error ?? new Error("response stream ended before first visible delta")
          )
        ) {
          await safeCancel(reader);
          reader = undefined;
          resetStateForRetry();
          await waitForInitialStreamRetry(1_500, signal);
          continue;
        }
        throw error;
      }
    }
    return buildMeta(false, false, null);
  } catch (error: any) {
    const isAbort = isAbortError(error);
    state.content +=
      isAbort
        ? "[用户中断]"
        : `[异常: ${error?.message || "unknown"}]`;
    state.billingFailed = isAbort ? state.billingFailed : true;
    state.skipBilling = state.skipBilling || shouldSkipBillingForUserAbort(error, state.usage);
    await finalize();
    return buildMeta(false, false, "error");
  } finally {
    logQuickChatPerfStage(quickChatPerfStartedAt, "openai-response-stream-finished", {
      dialogKey,
    });
    disposeAbortLink();
    dispatch(removeActiveController({ messageId, dialogKey }));
    await safeCancel(reader);
  }
};
