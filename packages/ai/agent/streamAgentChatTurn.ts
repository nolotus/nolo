import { PUBLIC_GPT_IMAGE_2_GENERATOR_AGENT_KEY } from "core/builtinAgents";
import { googleSessionServer } from "core/googleSessionScope";
import { getRuntimeServerSnapshot } from "app/settings/storeRuntimeServer";
import { resolveDesktopSafeServer } from "app/settings/runtimeServerStore";
import { getUserPreferencesStore } from "app/settings/storeUserPreferences";
import { createUserBatchExecution, snapshotUserBatchInput } from "chat/messages/userBatchExecution";
import { selectAdmittedMessages } from "chat/messages/pendingUserMessages";
// 文件路径: packages/ai/agent/streamAgentChatTurn.ts
import { isAbortError } from "core/abortError";
import { isRecord } from "core/isRecord";
import { isLoopbackUrl } from "core/localOrigins";
import { extractCustomId } from "core/prefix";
import { toErrorMessage } from "core/errorMessage";
import { asOptionalTrimmedString } from "core/optionalString";
import { asRecordOrEmpty } from "core/recordOrEmpty";
import { asTrimmedString } from "core/trimmedString";
import { resolveAgentProviderMode } from "agent-runtime/providerResolution";
import { createDialogMessageKeyAndId } from "database/keys";
import { ulid } from "database/utils/ulid";
import { DataType } from "create/types";
import { isLiveAudioOnlyAgent } from "./isLiveAudioOnlyAgent";
import { projectDesktopToolUiContent } from "./projectDesktopToolUiContent";
import {
    attachToolCallIdToSegment,
    buildMinimalToolCallsFromIds,
    type DesktopAssistantSegment,
    resolveSegmentToolCalls,
    selectPersistableFinalizedSegments,
} from "./desktopTurnSegments";

import type { RootState } from "app/store";
import type { ReferenceItem } from "app/types";
import { patch, read, readAndWait, selectById, write } from "database/dbSlice";
import { generateRequestBody } from "ai/llm/generateRequestBody";
import {
    selectCurrentDialogConfig,
    selectDialogConfigByKey,
    addActiveController,
    removeActiveController,
    selectPendingUserInputQueue,
    dequeueUserInput,
    clearPendingUserInputQueue,
    selectActiveControllers,
    updateTokens,
} from "chat/dialog/dialogSlice";
import { setDialogTurnPhase, clearDialogTurnPhase, claimDialogTurnPhase, getDialogRuntimeState, subscribe as subscribeDialogRuntime } from "chat/dialog/dialogRuntimeStore";
import { runChatQueueTurnEnd } from "chat/queue/chatQueueLifecycleActions";
import {
    finalizeTransientMessageOnError,
    removeTransientMessage,
    selectAllMsgs,
    updateToolMessage,
} from "chat/messages/messageSlice";
import { persistToolMessages } from "chat/messages/persistToolMessage";
import { deliverHtmlArtifactToolResult } from "chat/messages/web/htmlArtifactEventChannel";
import { filterAndCleanMessages, serializeAgentRunMessages } from "integrations/openai/filterAndCleanMessages";
import {
    getFullChatContextKeys,
    deduplicateContextKeys,
} from "ai/agent/getFullChatContextKeys";
import { resolveTurnToolContext } from "./turnToolContext";
import type { Agent, DialogConfig } from "app/types";
import { isResponseAPIModel } from "ai/llm/isResponseAPIModel";
import { resolveAgentContextWindow } from "../../agent-runtime/devin/devinChannelWindows";
import { resolveAgentImageInputSupport } from "ai/llm/agentCapabilities";
import { resolveBuiltinPlatformAgentRecord } from "../../agent-runtime/builtinPlatformAgentConfigs";
import { applyPlatformAgentOverrides } from "../../agent-runtime/platformAgentCatalogOverrides";
import {
    resolveAgentCallPlan,
    resolveClientWire,
} from "../../agent-runtime/agentCallPlan";
import {
    selectResponsesConversationState,
    updateResponsesConversationState,
} from "../../agent-runtime/responsesConversationState";

import { sendOpenAICompletionsRequest, buildFinalCompletionsRequestBody, buildEmptyCompletionRepairBody, type CompletionMeta } from "../chat/sendOpenAICompletionsRequest";
import { sendOpenAIResponseRequest, buildResponsesRequestBodyWithTools } from "../chat/sendOpenAIResponseRequest";
import { isContextOverflowText } from "../chat/parseApiError";

import type { AgentRuntimeOptions } from "./types";
import { buildAgentViewMessages } from "./cleanAgentMessages";
import { extractCategorizedMentions, type CategorizedMentions } from "create/editor/utils/slateUtils";
import { mergeReferences, resolveReferenceAssets, resolveToolsFromKeys } from "./referenceUtils";
import { admitWebRequest, projectSummaryHistory } from "./requestAdmission";
import { inlineImageUrlsForCustomProvider, shouldInlineImageUrlsForAgent } from "../chat/inlineImageUrlsForCustomProvider";
import { updateDialogSummaryAction } from "chat/dialog/actions/updateDialogSummaryAction";
import {
    applyImageConfigRuntimeOverride,
    buildStaticContexts,
    compressOldToolResults,
    buildDynamicContexts,
    mergeContexts,
    withRequestContextBlocks,
    hasImageInMessages,
    mergeAgentToolsWithRuntime,
    canProxyToExplicitServerBase as canProxyToExplicitServerBaseForTurn,
    resolveImageGenerationStreamingState,
    validateAccessAndBalance,
} from "./streamAgentChatTurnUtils";
import { resolveUserSkillRuntime } from "ai/skills/userSkillRuntime";
import { buildCliPrompt } from "./cliPrompt";
import { computeCliTurnDeltaInput } from "./cliTurnDeltaBridge";
import { createCliChatTurnStream } from "./cliChatClient";
import { getCliChatSession, startCliChatSession } from "./cliChatClient";
import {
    messageStreamEnd,
    messageStreaming,
    prepareAndPersistUserMessage,
    admitPendingUserMessages,
    runPendingUserBatchRequest,
} from "chat/messages/messageSlice";
import {
  selectIdentityToken,
  selectIdentityUser,
  selectIdentityUserId,
} from "identity/selectors";
import { isGptProModel, shouldBlockForGptPro } from "core/gptProTier";
import { isPlatformPaidAgentCall } from "./platformPaidCall";
import { persistMessageWithFixedId } from "./persistMessageWithFixedId";
import { updateTotalUsage } from "../chat/updateTotalUsage";
import { estimateMissingUsage } from "ai/token/missingUsageEstimate";
import { createSSEParser } from "../chat/parseMultilineSSE";
import { performServerProxyFetchWithRetry } from "../chat/serverProxyRetry";
import { buildForegroundTurnAdmissionFetchInit } from "./foregroundTurnAdmissionFetch";
import { normalizeServerOrigin } from "./serverOrigin";
import { getIsDesktopApp } from "app/utils/env";
import { DirectApiKeyResolutionError } from "../chat/resolveDirectRequestApiKey";
import { runDesktopAgentRuntimeTurnStream } from "app/utils/desktopAgentRuntimeTurnClient";
// Block 3b: desktop action gate channel — pending gates live in memory only,
// Block 2c: submit target is picked per run kind (desktop local vs server run).
import {
  pushGate,
  clearGateTurn,
  targetForRunKind,
} from "app/utils/desktopActionGateChannel";
// never in messages/transcript/persistence.
import { resolveDialogAgentMode } from "chat/dialog/dialogAgentPolicy";
import { prepareTools } from "../tools/prepareTools";
import { resolveToolBaseUrl } from "../tools/toolApiClient";
import {
    isWebMcpTurnAllowed,
    resolveWebTurnMcpInjection,
    stripMcpWebTools,
} from "../tools/mcpWebTools";

// ── extracted pure modules ──────────────────────────────────────────────
import {
    buildMessageMetadata,
    buildDesktopRuntimeToolMessagesForUi,
    toolMessageWillPersist,
    shouldUseDesktopLocalRuntime,
    resolveRemoteBoundMachineId,
    resolveWebAgentRuntimeToolSurface,
    formatMachineAgentRunError,
    patchDialogThreadMetadata,
    patchDialogActiveAgent,
    appendCliCapabilityWarnings,
    formatCliQuotaRelayMessage,
} from "./streamTurnMessageBuild";
import {
    extractImageUrlsFromMessages,
    stripImagePartsForTextOnlyAgent,
} from "./imagePreprocessing";
import {
    dedupeResourceInputs,
    extractResourceInputsFromContent,
    extractResourceInputsFromMessages,
} from "./cliResourceInputs";
import { toast } from "app/utils/toast";
import {
    consumeAgentRunStream,
    type AgentRunStreamConsumeOutcome,
} from "./streamTurnStreamConsumer";
import {
    QUICK_CHAT_AGENT_CONFIG_READ_TIMEOUT_MS,
    QUICK_CHAT_DYNAMIC_CONTEXT_TIMEOUT_MS,
    EMPTY_DYNAMIC_CONTEXTS,
    logQuickChatPerfStage,
    readAgentConfigForTurn,
    buildDynamicContextsForTurn,
    finalizeQuickChatAgentTurnFailure,
    normalizeAgentRunUserInput,
    isSimpleTextInput,
    canUseQuickChatEmptyDynamicContexts,
    shouldDisableQuickChatToolsForDirectAnswer,
    classifyQuickChatAccessError,
    isUsableAgentConfig,
    extractAgentRunUserText,
    hasAgentRunUserInputContent,
    isLastMessageMatchingUserInput,
    setLoopStopReason,
    buildStaticContextsWithToolsPrewarm,
} from "./streamTurnQuickChat";

/** result 是否包含流内已执行的 toolCall（决定最后一段 content 不从 result.content 取）。 */
function hasInlineExecutedToolCalls(result: { output?: unknown } | null | undefined): boolean {
  const output = (result as { output?: Array<{ type?: string; result?: unknown }> } | null | undefined)?.output;
  return Array.isArray(output) && output.some((b) => b?.type === "toolCall" && b?.result != null);
}

/**
 * Structured classification of a local/desktop turn stream error so the error
 * card can offer the right actions instead of a generic badge. Context overflow
 * → compact-and-retry / new-dialog / switch-model; compaction timeout → retry /
 * new-dialog (never auto-retry a paid provider request — a fresh turn id only).
 * Everything else is a plain generic failure (empty summary/hint → no card
 * enrichment). Pure + exported for unit tests. Kept text-based (not exception
 * class based) because provider/runtime errors arrive here as strings.
 */
export type LocalTurnErrorKind = "context_overflow" | "compaction_timeout" | "generic";

export interface LocalTurnErrorInfo {
  kind: LocalTurnErrorKind;
  retryable: boolean;
  /** One-line summary for the error card title/badge. */
  summary: string;
  /** Actionable hint appended to the persisted/rejected error text. */
  actionHint: string;
}

const COMPACTION_TIMEOUT_PATTERN =
  /compaction[^\n]{0,40}(timed\s*out|timeout|deadline)|(timed\s*out|timeout|deadline)[^\n]{0,40}compaction|summary[^\n]{0,30}(timed\s*out|timeout)/i;

/**
 * SSE 传输层 no-event watchdog（review 修复 4）。
 *
 * 主路径由 runtime 内部 deadline 覆盖（compaction 60s / LLM idle 10min，均在
 * agent-runtime/localLoop），但这个兜底覆盖 runtime **没有** deadline 的挂起点：
 * resolveProvider、adapter 初始化、SSE 管道本身。那些位置一旦挂住，desktop
 * 端就是无限静默——正是 ctx-overflow-feedback 要消灭的现象的残余面。
 *
 * 量级取 2×LLM idle 窗（20 分钟）：必须大于 runtime 自己的 idle 窗，否则一个
 * 健康的慢思考轮次（连续几分钟一个新 delta 都没有）会被客户端提前判死，用户
 * 拿到未分类的 "stream stalled"，而不是 runtime 的 LLM_REQUEST_TIMEOUT 可操作
 * 文案。写死字面量而不从 localLoop 引，是为了避免
 * ai/agent ↔ agent-runtime/localLoop 的循环依赖（量级一致即可）。
 */
const DESKTOP_SSE_NO_EVENT_WATCHDOG_MS = 20 * 60 * 1000;

export function classifyLocalTurnStreamError(errorText: string): LocalTurnErrorInfo {
  const text = typeof errorText === "string" ? errorText : "";
  if (COMPACTION_TIMEOUT_PATTERN.test(text)) {
    return {
      kind: "compaction_timeout",
      retryable: true,
      summary: "历史压缩超时",
      actionHint:
        "历史压缩未能在时限内完成，本回合已停止。你的消息与附件均已保留；可重试、开启新对话，或切换到更大窗口的模型。（超时后不会自动重试同一付费请求。）",
    };
  }
  // 上下文超窗判定走共享真相源（review 修复 3）：本文件不再持私有正则——
  // 两份正则必然漂移，漂移的代价是错误卡静默退化成 generic，用户失去
  // 「压缩并重试 / 开新对话 / 切换模型」三个出口。
  if (isContextOverflowText(text)) {
    return {
      kind: "context_overflow",
      retryable: true,
      summary: "上下文过长",
      actionHint:
        "当前上下文超出模型窗口。可自动压缩并重试、开启新对话，或切换到更大窗口的模型。",
    };
  }
  return { kind: "generic", retryable: true, summary: "", actionHint: "" };
}

/**
 * 共享处理器：把服务器端 /api/agent/run SSE 的工具事件
 * (assistant_tool_calls / tool_result) 投影成前端 tool message 并 dispatch。
 *
 * 用于 machine-bound 分支与远端代理分支——这两条分支消费的是服务器端 loop
 * 发出的事件（见 packages/core/agentRunStreamEvents.ts 与
 * packages/server/handlers/agentRun/loop.ts），而非桌面 local runtime 的
 * LocalAgentToolEvent。在引入本 helper 之前，两条分支只处理 text/done/error，
 * 导致 ask_user 等工具调用结果从不渲染成 tool 卡片。
 *
 * 对照桌面分支 (event.type === "tool") 的 activeToolMessages 模式：
 * - assistant_tool_calls：按 tool_calls 数组为每个 call 建一条 tool message
 *   (role:tool, content:"", isStreaming:true, toolName, toolCallId)，存入 Map
 *   并 dispatch messageStreaming；
 * - tool_result：用 toolCallId 从 Map 取出对应消息，更新 content
 *   (projectDesktopToolUiContent 投影)、isStreaming:false，再 dispatch。
 *
 * 返回一个带状态闭包的 onToolPayload 函数，供 consumeAgentRunStream 的
 * onPayload 内部调用。
 */
function createRemoteToolEventHandlers(opts: {
    dialogKey: string;
    dialogId: string;
    dispatch: (action: any) => any;
    messageMetadata: Record<string, unknown>;
}) {
    const { dialogId, dialogKey, dispatch, messageMetadata } = opts;
    const activeToolMessages = new Map<string, any>();

    const handleToolPayload = (payload: any) => {
        if (!payload || typeof payload !== "object") return;

        if (payload.type === "assistant_tool_calls") {
            const toolCalls = Array.isArray(payload.tool_calls)
                ? payload.tool_calls
                : [];
            for (const tc of toolCalls) {
                const callId = tc?.id;
                const toolName = tc?.function?.name;
                if (!callId || !toolName) continue;
                const { key: toolDbKey, messageId: toolMsgId } =
                    createDialogMessageKeyAndId(dialogId);
                const argsStr =
                    typeof tc.function?.arguments === "string"
                        ? tc.function.arguments
                        : "";
                const toolMsg = {
                    id: toolMsgId,
                    dialogId,
                    dbKey: toolDbKey,
                    role: "tool" as const,
                    content: "",
                    isStreaming: true,
                    toolName,
                    toolCallId: callId,
                    toolPayload: {
                        toolName,
                        status: "running" as const,
                        input: safeParseToolArgs(argsStr),
                        rawToolCall: tc,
                        summary: "",
                    },
                    ...messageMetadata,
                };
                activeToolMessages.set(callId, toolMsg);
                dispatch(messageStreaming(toolMsg));
            }
            return;
        }

        if (payload.type === "tool_result") {
            const callId = payload.toolCallId;
            if (!callId) return;
            const existing = activeToolMessages.get(callId);
            const toolName =
                asOptionalTrimmedString(payload.toolName) ||
                asOptionalTrimmedString(existing?.toolName) ||
                "tool";
            const mergedMeta = isRecord(payload.metadata)
                ? payload.metadata
                : undefined;
            const isToolError = !!mergedMeta?.error;
            const projectedContent = projectDesktopToolUiContent({
                toolName,
                content: payload.content,
                metadata: mergedMeta ?? undefined,
            });
            const resultStatus: "succeeded" | "failed" = isToolError ? "failed" : "succeeded";
            if (!isToolError) {
                deliverHtmlArtifactToolResult(toolName, payload.content, dialogKey);
            }
            if (existing) {
                const updatedMsg = {
                    ...existing,
                    isStreaming: false,
                    content: projectedContent,
                    toolName,
                    // F1: keep server-projected metadata (incl. executionLocation)
                    // on the message so tool rows can render the actual host.
                    ...(mergedMeta ? { metadata: mergedMeta } : {}),
                    toolPayload: {
                        ...(existing.toolPayload ?? {}),
                        toolName,
                        status: resultStatus,
                    },
                };
                activeToolMessages.set(callId, updatedMsg);
                dispatch(messageStreaming(updatedMsg));
            } else {
                // 没有 assistant_tool_calls 先到（理论上不应发生），兜底建一条
                const { key: toolDbKey, messageId: toolMsgId } =
                    createDialogMessageKeyAndId(dialogId);
                const toolMsg = {
                    id: toolMsgId,
                    dialogId,
                    dbKey: toolDbKey,
                    role: "tool" as const,
                    content: projectedContent,
                    isStreaming: false,
                    toolName,
                    toolCallId: callId,
                    // F1: surface executionLocation (and any other server metadata)
                    // even on the no-prior-call fallback path.
                    ...(mergedMeta ? { metadata: mergedMeta } : {}),
                    toolPayload: {
                        toolName,
                        status: resultStatus,
                        input: {},
                        summary: "",
                    },
                    ...messageMetadata,
                };
                activeToolMessages.set(callId, toolMsg);
                dispatch(messageStreaming(toolMsg));
            }
        }
    };

    return { handleToolPayload, activeToolMessages };
}

/**
 * 把 remoteToolHandlers 维护的 tool 消息持久化（best-effort），并清理空内容行。
 * 与桌面分支 streamEnded/abort/error 三条路径同构：只有非空 content 的 tool 行
 * 才写库，空行从 store 移除避免留下占位卡片。
 */
async function persistRemoteToolMessagesAndCleanup(
    dispatch: (action: any) => any,
    activeToolMessages: Map<string, any>,
) {
    const durableTools: any[] = [];
    for (const toolMsg of activeToolMessages.values()) {
        const content = (toolMsg as any)?.content;
        const hasContent =
            typeof content === "string"
                ? content.trim().length > 0
                : Array.isArray(content) && content.length > 0;
        if (!hasContent) {
            dispatch(removeTransientMessage((toolMsg as any).id));
            continue;
        }
        const stopped = { ...toolMsg, isStreaming: false };
        dispatch(messageStreaming(stopped));
        durableTools.push(stopped);
    }
    await persistToolMessages(dispatch, durableTools, {
        isStreaming: false,
        soft: true,
    });
    // 清空 Map：允许 finally 兜底重复调用成为空操作（幂等），
    // 避免异常路径下重复 dispatch/persist 已处理的 tool 行。
    activeToolMessages.clear();
}

/** 解析 tool arguments JSON 字符串，失败时返回原始字符串。 */
function safeParseToolArgs(argsStr: string): any {
    if (!argsStr) return {};
    try {
        return JSON.parse(argsStr);
    } catch {
        return { raw: argsStr };
    }
}


/**
 * 记录已向用户发出“图片被省略”提示的用户消息 ID。
 * 同一用户消息因工具续轮、重试再次预处理时不重复提示。
 */
export const notifiedOmittedImageUserMessageIds = new Set<string>();

export function notifyOmittedImagesIfPresent({
    downgraded,
    messagesBeforeStrip,
    targetUserMessageId,
}: {
    downgraded: boolean;
    messagesBeforeStrip: Array<{ id?: unknown; content: unknown }>;
    targetUserMessageId?: string;
}): void {
    if (!downgraded || !targetUserMessageId) return;
    if (notifiedOmittedImageUserMessageIds.has(targetUserMessageId)) return;

    // 在实际预处理输入中找到该用户消息
    const targetMsg = messagesBeforeStrip.find((m) => m.id === targetUserMessageId);
    if (!targetMsg) return;

    // 仅统计本轮该用户消息中被剥离的图片数量，不把历史图片数量误报为本次发送
    const currentMessageImageCount = extractImageUrlsFromMessages([targetMsg as any]).length;
    if (currentMessageImageCount <= 0) return;

    notifiedOmittedImageUserMessageIds.add(targetUserMessageId);
    if (notifiedOmittedImageUserMessageIds.size > 1000) {
        const first = notifiedOmittedImageUserMessageIds.values().next().value;
        if (first) notifiedOmittedImageUserMessageIds.delete(first);
    }

    toast.info(
        `当前模型不支持图片，本次发送的 ${currentMessageImageCount} 张图片已省略，文字仍会发送。`,
        { id: `image-omitted-${targetUserMessageId}` },
    );
}

/** streamAgentChatTurn 参数（聊天轮次专用） */
export interface StreamAgentChatTurnArgs {
    agentKey: string;
    /**
     * 本轮执行配置的直接来源。auto 档位对话由代码内置 profile 提供，传了就
     * 不再去读 `agentKey` 对应的记录——那条 `agent-pub-*` 记录按设计可以不
     * 存在（见 chat/dialog/dialogAgentPolicy 的 resolveDialogRuntimeAgentConfig）。
     */
    agentConfig?: Agent;
    userInput: string | any[];
    /** Host-bound persisted user message; never derived from model arguments. */
    userMessageId?: string;
    serverBase?: string;
    dialogKey?: string; // 可选。显式指定目标对话，不传则使用当前活跃对话。
    isStreaming?: boolean;
    parentMessageId?: string;
    runtimeOptions?: AgentRuntimeOptions;
    quickChatPerfStartedAt?: number;
    ephemeralReferences?: ReferenceItem[];
    /**
     * 请求级上下文块（项目上下文、浏览上下文等）。只进本轮 system prompt：
     * web 两条分支挂在 `Contexts.requestContextBlocks`（turn-scope 层），桌面
     * 本地 runtime 走请求体 `contextBlocks`。绝不拼进 `userInput`——拼进去就会
     * 作为用户消息落库并显示在用户气泡里（PR #209 复审 HIGH-1）。
     */
    contextBlocks?: string[];
}

export const streamAgentChatTurnHandler = async (
    args: StreamAgentChatTurnArgs,
    thunkApi: any,
) => {
    const {
        agentKey,
        agentConfig: providedAgentConfig,
        userInput,
        dialogKey: explicitDialogKey,
        parentMessageId,
        runtimeOptions: requestedRuntimeOptions,
        quickChatPerfStartedAt,
        ephemeralReferences,
        contextBlocks,
    } = args;
    const { getState, dispatch, rejectWithValue } = thunkApi;
    const state = getState() as RootState;
    // One immutable snapshot for this turn, including tools invoked after model requests.
    const accountPolicy = getUserPreferencesStore(getState).getSnapshot();
    const runtimeServers = getRuntimeServerSnapshot(state);
    const currentServer = googleSessionServer(selectIdentityToken(state), runtimeServers.currentServer) ??
        resolveDesktopSafeServer(runtimeServers.currentServer);
    const serverBase = currentServer; // Explicit proxy targets have separate credential checks below.
    const runtimeOptions = requestedRuntimeOptions && Object.freeze({ ...requestedRuntimeOptions });
    const turnThunkApi = { ...thunkApi, accountPolicy, serverBase, runtimeServers };

    // 🚀 额外引入一个 Loop 控制器，用于中止整个 Agent 循环
    const loopController = new AbortController();
    // Compose shared AbortError name detection with loop/thunk cancellation.
    const isTurnAborted = (error?: unknown) =>
        isAbortError(error) || loopController.signal.aborted || thunkApi.signal.aborted;
    const onAbort = () => loopController.abort();
    thunkApi.signal.addEventListener("abort", onAbort);
    let loopKey: string | null = null;
    let runtimeDialogKey: string | null = explicitDialogKey ?? null;
    // Turn-scoped owner token for the pre-delta turn phase (review 修复 5).
    // Minted in the desktop-runtime branch; carried into `finally` so cleanup is
    // turn-scoped too. `null` for paths that never project a turn phase.
    let turnPhaseTurnId: string | null = null;
    // Host-generated correlation; neither the model nor the SSE schema chooses it.
    const secretGateTurnId = createDialogMessageKeyAndId("secret-gate").messageId;
    const secretGateAnchors = new Set<string>();
    const receiveActionGate = (gate: Parameters<typeof pushGate>[0], target: Parameters<typeof pushGate>[1], dialogId: string) => {
        const secret = gate.kind === "input" && (gate.payload as any)?.action === "secret_request";
        if (!secret || target?.kind === "local") { pushGate(gate, target); return; }
        const { messageId, key } = createDialogMessageKeyAndId(dialogId);
        // Safe transient anchor, available immediately, before tool_result. No gate/value persisted.
        secretGateAnchors.add(messageId);
        pushGate(gate, target, { dialogId, turnId: secretGateTurnId, messageId });
        dispatch(messageStreaming({ id: messageId, dbKey: key, dialogId, role: "tool",
            toolName: "secret-request", content: "", isStreaming: true }));
    };

    const batchExecution = createUserBatchExecution(loopController.signal, () =>
        !thunkApi.signal.aborted && (!turnPhaseTurnId || !runtimeDialogKey ||
        getDialogRuntimeState(runtimeDialogKey).turnPhaseTurnId === turnPhaseTurnId));
    // Work-memory provenance is separate from the tail ID used for images and
    // batch requests. Resolve at start(), after admission (including initial
    // batches), so a multi-message receipt can never masquerade as its tail.
    const workMemoryUserMessageId = (dialogId: string, activeId?: string): string | undefined => {
        if (!activeId) return undefined;
        const users = selectAllMsgs(getState() as RootState, dialogId).filter(message => message.role === "user");
        const bound = users.find(message => message.id === activeId);
        if (!bound || bound.metadata?.queueState === "pending") return undefined;
        const receipt = bound.metadata?.userBatchReceipt as { messageIds?: unknown } | undefined;
        if (receipt) {
            const ids = receipt.messageIds;
            return Array.isArray(ids) && ids.length === 1 && ids[0] === activeId ? activeId : undefined;
        }
        const batchId = bound.metadata?.acceptedUserBatchId;
        if (batchId) {
            const batch = users.filter(message => message.metadata?.acceptedUserBatchId === batchId);
            return batch.length === 1 && batch[0]?.id === activeId ? activeId : undefined;
        }
        return activeId;
    };
    let remoteTransientMessageId: string | null = null;
    let remoteTransientMessageFinalized = false;
    let modelRequestStarted = false;
    // Carries the abort outcome across the try/catch boundary into finally so
    // the queue-drain decision can distinguish "user stopped" (clear queue)
    // from "turn ended normally" (let the queue adapter drain follow-ups).
    let turnAborted = false;

    // 防止同一 dialog 的并发 streamAgentChatTurn：检查是否已有活跃 loop
    if (explicitDialogKey) {
        const dialogId = extractCustomId(explicitDialogKey);
        const existingLoopKey = `loop:${dialogId}`;
        const activeControllers = selectActiveControllers(
            getState() as RootState,
            explicitDialogKey,
        );
        if (activeControllers[existingLoopKey]) {
            console.warn(
                "[streamAgentChatTurn] Rejected concurrent turn for dialog",
                { dialogId, agentKey },
            );
            return rejectWithValue("Agent is already responding for this dialog");
        }
    }

    try {
        let totalTurnUsage: any = null;
        const agentRunUserInput = normalizeAgentRunUserInput(userInput);
        logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-entered", {
            agentKey,
            dialogKey: explicitDialogKey ?? null,
        });
        // 1. 解析 Agent 配置。优先级：调用方直接给的执行配置（auto 档位来自
        // 代码内置 profile，无需任何记录） > redux 缓存 > 读库。读库拿不到或
        // 拿到残缺记录时，回落到内置平台配置——四个档位 key 的 agent-pub-*
        // 记录按设计可以不存在，不能因此让整轮失败。
        const cachedAgentConfig = selectById(
            getState() as RootState,
            agentKey,
        );
        let rawAgentConfig: Agent | null = null;
        let agentConfigSource: string;

        if (isUsableAgentConfig(providedAgentConfig)) {
            rawAgentConfig = providedAgentConfig;
            agentConfigSource = "provided";
        } else if (isUsableAgentConfig(cachedAgentConfig)) {
            rawAgentConfig = applyPlatformAgentOverrides(cachedAgentConfig, agentKey);
            agentConfigSource = "cache";
        } else {
            const builtinFallback = resolveBuiltinPlatformAgentRecord(
                agentKey,
            ) as Agent | null;
            try {
                const readConfig = await readAgentConfigForTurn(
                    dispatch,
                    agentKey,
                    quickChatPerfStartedAt,
                );
                if (isUsableAgentConfig(readConfig)) {
                    rawAgentConfig = applyPlatformAgentOverrides(readConfig, agentKey);
                    agentConfigSource = "read";
                } else {
                    // 记录存在但缺 provider/model（历史残缺副本）：内置配置更可信。
                    rawAgentConfig = builtinFallback ?? (readConfig ? applyPlatformAgentOverrides(readConfig, agentKey) : null);
                    agentConfigSource = builtinFallback
                        ? "builtin-unusable-record"
                        : "read";
                }
            } catch (error) {
                if (isTurnAborted(error) || !builtinFallback) throw error;
                console.warn(
                    "[streamAgentChatTurn] Agent record unavailable; using builtin platform config",
                    { agentKey, error: toErrorMessage(error) },
                );
                rawAgentConfig = builtinFallback;
                agentConfigSource = "builtin-read-failed";
            }
        }
        if (!rawAgentConfig) {
            return rejectWithValue(
                `Agent config not found for ID: ${agentKey}`,
            );
        }

        // ── Live-audio-only guard ────────────────────────────────────────────
        if (isLiveAudioOnlyAgent(rawAgentConfig)) {
            return rejectWithValue(
                "此 Agent 仅支持实时语音模式，请使用语音面板进行对话。",
            );
        }

        const agentConfig = resolveWebAgentRuntimeToolSurface(
            rawAgentConfig,
            getState() as RootState,
        );
        logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-config-read", {
            agentKey,
            model: agentConfig.model,
            provider: agentConfig.provider,
            apiSource: agentConfig.apiSource,
            source: agentConfigSource,
        });

        // Ultra 旗舰档位门槛的「谁出钱」判据与服务端同源（见 ai/agent/platformPaidCall）：
        // 记录自声明的 isOwned / isOAuth / billingSource 不构成通道归属证明。
        const identityState = getState() as RootState;
        const identityUser = selectIdentityUser(identityState) as any;
        const gptProCheck = shouldBlockForGptPro({
            premium: isGptProModel(agentConfig.provider, agentConfig.model),
            platformPaid: isPlatformPaidAgentCall({
                agentConfig,
                callerUserId: selectIdentityUserId(identityState),
            }),
            gptProStatus: identityUser?.gptProAccess?.status,
            gptProExpiresAt: identityUser?.gptProAccess?.expiresAt,
            ultraExpiresAt: identityUser?.ultraExpiresAt,
            subscriptionTier: identityUser?.subscription?.tier ?? identityUser?.subscriptionTier,
            subscriptionStatus: identityUser?.subscription?.status ?? identityUser?.subscriptionStatus,
            subscriptionExpiresAt: identityUser?.subscription?.expiresAt ?? identityUser?.subscriptionExpiresAt,
            isAdmin: Boolean(identityUser?.adminPermissions?.all),
        });
        if (gptProCheck.blocked) {
            return rejectWithValue(gptProCheck.message);
        }

        const configuredBoundMachineId = asTrimmedString(
            (agentConfig as any).runtimeBinding?.machineId,
        );
        const currentDialog =
            selectDialogConfigByKey(state, explicitDialogKey) ??
            selectCurrentDialogConfig(state);
        const explicitTarget =
            runtimeOptions?.runtimeTarget ??
            ((currentDialog as any)?.runtimeBinding?.target?.kind === "server" ||
             (currentDialog as any)?.runtimeBinding?.target?.kind === "machine"
                ? (currentDialog as any).runtimeBinding.target
                : undefined);
        const boundMachineId = explicitTarget
            ? explicitTarget.kind === "machine" ? asTrimmedString(explicitTarget.machineId) : null
            : resolveRemoteBoundMachineId(configuredBoundMachineId);

        // An explicit machine selection is user intent, not a legacy agent binding.
        // Reject malformed selections before any local runtime/CLI fallback.
        const hasExplicitMachineTarget = explicitTarget?.kind === "machine";
        if (hasExplicitMachineTarget && !boundMachineId) {
            return rejectWithValue("显式选择的电脑目标缺少 machineId，请重新选择执行电脑。");
        }

        // ── Remote runtime route ─────────────────────────────────────────────
        // Explicit machine targets route on every client, including desktop and
        // the current machine. Keep the desktop stale-binding exclusion for
        // legacy agent machineId defaults; never reinterpret them as user intent.
        const isCliAgent = resolveAgentProviderMode(agentConfig) === "cli";
        if (hasExplicitMachineTarget || (isCliAgent && !explicitTarget) || (boundMachineId && !getIsDesktopApp())) {
            console.info("[streamAgentChatTurn] Triggered CLI/machine route. apiSource:", agentConfig.apiSource, "cliProvider:", agentConfig.cliProvider, "boundMachineId:", boundMachineId, "agentKey:", agentKey);
            const currentState = getState() as RootState;
            const w =
                typeof globalThis !== "undefined" && (globalThis as any).window
                    ? (globalThis as any).window
                    : null;
            if (w) w.__LOOP_STOP_REASON__ = null;

            const userText = extractAgentRunUserText(userInput);

            // 生成消息 key
            const dialogConfig =
                selectDialogConfigByKey(currentState, explicitDialogKey) ??
                selectCurrentDialogConfig(currentState);
            if (!dialogConfig) {
                return rejectWithValue("Dialog config not found");
            }

            const dialogKey = explicitDialogKey || dialogConfig.dbKey;
            if (!dialogKey) {
                return rejectWithValue("当前对话不存在，无法发送消息。");
            }
            runtimeDialogKey = dialogKey;
            const dialogId = extractCustomId(dialogKey);
            loopKey = `loop:${dialogId}`;
            dispatch(addActiveController({ messageId: loopKey, controller: loopController, dialogKey }));

            const { key: msgKey, messageId } = createDialogMessageKeyAndId(dialogId);
            const cliMessageMetadata = buildMessageMetadata(agentConfig);
            const isRemoteUnboundCliTurn =
                isCliAgent &&
                !explicitTarget &&
                !boundMachineId &&
                !getIsDesktopApp() &&
                Boolean(currentServer.trim()) &&
                !isLoopbackUrl(currentServer);
            if (boundMachineId || isRemoteUnboundCliTurn) {
                const token = selectIdentityToken(currentState);
                const authHeader = token ? `Bearer ${token}` : "";
                const rawMessages = selectAdmittedMessages(selectAllMsgs(currentState, dialogId));
                const visibleMessages = buildAgentViewMessages(
                    rawMessages as any,
                    agentConfig.dbKey,
                );
                const cleanedMessages = filterAndCleanMessages(visibleMessages);
                remoteTransientMessageId = messageId;
                let accumulated = "";
                let totalTurnUsage: any = undefined;
                const buildMachineAssistantMessage = () => ({
                    dialogId,
                    id: messageId,
                    dbKey: msgKey,
                    role: "assistant" as const,
                    content: accumulated,
                    ...cliMessageMetadata,
                    userId: selectIdentityUserId(getState() as RootState),
                });

                // 服务器端 SSE 工具事件 → 前端 tool 卡片（与桌面 local runtime 分支同构）
                const remoteToolHandlers = createRemoteToolEventHandlers({
                    dialogKey,
                    dialogId,
                    dispatch,
                    messageMetadata: cliMessageMetadata,
                });

                dispatch(messageStreaming({
                    id: messageId,
                    dialogId,
                    dbKey: msgKey,
                    content: "",
                    role: "assistant",
                    ...cliMessageMetadata,
                }));

                const rejectMachineStream = async (message: string) => {
                    if (accumulated.length > 0) {
                        await persistMessageWithFixedId(dispatch, buildMachineAssistantMessage());
                    } else {
                        dispatch(removeTransientMessage(messageId));
                    }
                    // best-effort 清理 tool 行：保留已完成的，移除空占位，避免僵尸 streaming 状态
                    await persistRemoteToolMessagesAndCleanup(
                        dispatch,
                        remoteToolHandlers.activeToolMessages,
                    ).catch(() => {});
                    setLoopStopReason("error");
                    remoteTransientMessageFinalized = true;
                    return rejectWithValue(message);
                };

                const machineResponse = await fetch(`${currentServer.replace(/\/+$/, "")}/api/agent/run`, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        Accept: "text/event-stream",
                        ...(authHeader ? { Authorization: authHeader } : {}),
                    },
                    body: JSON.stringify({
                        agentKey,
                        userInput: agentRunUserInput,
                        ...(Array.isArray(contextBlocks) && contextBlocks.length > 0
                            ? { contextBlocks }
                            : {}),
                        messages: serializeAgentRunMessages(cleanedMessages),
                        stream: true,
                        persistDialog: true,
                        continueDialogId: dialogId,
                        ...(explicitTarget ? { runtimeTarget: explicitTarget } : {}),
                        runtimeContext: {
                            surface: "web",
                            host: "browser",
                            runtime: "react",
                            entrypoint: "chat-dialog",
                            capabilities: ["streaming", "dialog-ui", "machine-bound-cli", "durable-user-batch", "client-user-prepersisted"],
                            ...(args.userMessageId ? { userMessageId: args.userMessageId } : {}),
                        },
                        ...((dialogConfig as any)?.spaceId ? { spaceId: (dialogConfig as any).spaceId } : {}),
                    }),
                    signal: loopController.signal,
                });

                if (!machineResponse.ok) {
                    return await rejectMachineStream(
                        await formatMachineAgentRunError(machineResponse),
                    );
                }

                const refreshAutoLockedDialogRecord = async () => {
                    if (!isRemoteUnboundCliTurn) return;
                    try {
                        const refreshResult = dispatch(
                            readAndWait({
                                dbKey: dialogKey,
                                preferredServerOrigin: currentServer,
                            }),
                        ) as any;
                        if (typeof refreshResult?.unwrap === "function") {
                            await refreshResult.unwrap();
                        } else {
                            await refreshResult;
                        }
                    } catch {
                        // Best-effort client cache hydration for DialogRuntimeTargetBadge.
                    }
                };
                const earlyDialogRefresh = isRemoteUnboundCliTurn
                    ? refreshAutoLockedDialogRecord()
                    : null;

                const reader = machineResponse.body?.getReader();
                if (!reader) {
                    return await rejectMachineStream("无法读取电脑端 Agent 流式响应");
                }

                const decoder = new TextDecoder();
                const parseSSE = createSSEParser();
                const abortMachineStream = async () => {
                    if (w) w.__LOOP_STOP_REASON__ = "aborted";
                    if (accumulated.length <= 0) {
                        // 没有文本也要清理可能已建的 tool 行
                        await persistRemoteToolMessagesAndCleanup(
                            dispatch,
                            remoteToolHandlers.activeToolMessages,
                        ).catch(() => {});
                        return;
                    }
                    await persistMessageWithFixedId(dispatch, buildMachineAssistantMessage());
                    await persistRemoteToolMessagesAndCleanup(
                        dispatch,
                        remoteToolHandlers.activeToolMessages,
                    ).catch(() => {});
                };

                try {
                    const result = await consumeAgentRunStream({
                        reader,
                        decoder,
                        parseChunk: (raw) => parseSSE(raw),
                        isAborted: () =>
                            loopController.signal.aborted || thunkApi.signal.aborted,
                        signal: loopController.signal,
                        onAbort: abortMachineStream,
                        isDoneEvent: (payload) => payload?.type === "done",
                        onPayload: (payload) => {
                            if (payload.type === "error") {
                                return { reject: payload.message || "电脑端 Agent 执行失败" };
                            }
                            if (payload.type === "action_gate" && payload.gate) {
                                // Block 2c: 服务端 run 的 gate → web 提交目标
                                //（带 Bearer token）；无 token 时通道按终态失败处理。
                                receiveActionGate(
                                    payload.gate,
                                    targetForRunKind("server-run", {
                                        server: currentServer,
                                        token,
                                    }),
                                    dialogId,
                                );
                            }
                            // 工具事件投影成 tool 卡片（assistant_tool_calls / tool_result）
                            remoteToolHandlers.handleToolPayload(payload);
                            if ((payload.type === "text" || payload.type === "text_replace") && typeof payload.content === "string") {
                                accumulated = payload.type === "text_replace" ? payload.content : accumulated + payload.content;
                                dispatch(messageStreaming({
                                    id: messageId,
                                    dialogId,
                                    dbKey: msgKey,
                                    content: accumulated,
                                    role: "assistant",
                                    ...cliMessageMetadata,
                                }));
                            }
                            if (payload.type === "done") {
                                totalTurnUsage = payload.usage;
                            }
                        },
                    });

                    if (result.outcome === "rejected") {
                        return await rejectMachineStream(result.message);
                    }
                    if (result.outcome === "aborted") {
                        // onAbort 已完成清理/持久化;返回 abort 标记而非 undefined,
                        // quick-chat 才能把「取消」和「启动失败」区分开(见外层 catch)。
                        return { aborted: true };
                    }
                    if (result.outcome === "streamEnded") {
                        if (!result.sawDone) {
                            // 连接被静默中断:没有收到完成信号,视为异常终止,
                            // 保留已累积内容并标记错误,而不是当成完整回复落库。
                            dispatch(finalizeTransientMessageOnError({
                                id: messageId,
                                error: "电脑端 Agent 流式响应被中断,未收到完成信号",
                            }));
                            await persistRemoteToolMessagesAndCleanup(
                                dispatch,
                                remoteToolHandlers.activeToolMessages,
                            ).catch(() => {});
                            remoteTransientMessageFinalized = true;
                            setLoopStopReason("error");
                            return rejectWithValue(
                                "电脑端 Agent 流式响应被中断,未收到完成信号",
                            );
                        }
                        await persistMessageWithFixedId(dispatch, buildMachineAssistantMessage());
                        await persistRemoteToolMessagesAndCleanup(
                            dispatch,
                            remoteToolHandlers.activeToolMessages,
                        );
                        remoteTransientMessageFinalized = true;
                        if (earlyDialogRefresh) {
                            await earlyDialogRefresh;
                        }
                        if (
                            isRemoteUnboundCliTurn &&
                            !(selectDialogConfigByKey(getState() as RootState, dialogKey) as any)
                                ?.runtimeBinding?.target
                        ) {
                            await refreshAutoLockedDialogRecord();
                        }
                    }
                } finally {
                    try {
                        await reader.cancel();
                    } catch {
                        // ignore
                    }
                    // 兜底：consumeAgentRunStream 抛非 abort/reject 异常时，确保
                    // 已 dispatch 的 tool 卡片不留下僵尸 isStreaming:true 状态。
                    // 正常路径已 clear，此处幂等空操作。
                    if (remoteToolHandlers.activeToolMessages.size > 0) {
                        await persistRemoteToolMessagesAndCleanup(
                            dispatch,
                            remoteToolHandlers.activeToolMessages,
                        ).catch(() => {});
                    }
                }

                return {
                    usage: totalTurnUsage ?? undefined,
                };
            }

            type CliSessionByAgentEntry = {
                sessionId: string;
                cliProvider: string;
                syncedNonSystemCount?: number;
            };
            const cliProvider = agentConfig.cliProvider || "copilot";
            const existingCliSessionsByAgent = isRecord((dialogConfig as any)?.cliSessionsByAgent)
                ? ((dialogConfig as any).cliSessionsByAgent as Record<string, CliSessionByAgentEntry>)
                : undefined;
            const existingAgentSessionEntry = agentKey
                ? existingCliSessionsByAgent?.[agentKey]
                : undefined;
            const legacyCliSessionAgentKey = asOptionalTrimmedString((dialogConfig as any)?.cliSessionAgentKey);

            let cliSessionId: string | null = null;
            let savedSyncedCount: number | undefined = undefined;
            if (
                existingAgentSessionEntry?.sessionId &&
                (!existingAgentSessionEntry.cliProvider || existingAgentSessionEntry.cliProvider === cliProvider)
            ) {
                cliSessionId = existingAgentSessionEntry.sessionId;
                savedSyncedCount = existingAgentSessionEntry.syncedNonSystemCount;
            } else if (
                !existingCliSessionsByAgent &&
                dialogConfig.cliSessionId &&
                (!legacyCliSessionAgentKey || legacyCliSessionAgentKey === agentKey)
            ) {
                cliSessionId = dialogConfig.cliSessionId;
            }
            let reusedExistingCliSession = false;

            const rawCliMessages = selectAdmittedMessages(selectAllMsgs(currentState, dialogId) ?? []);
            const visibleCliMessages = buildAgentViewMessages(
                rawCliMessages as any,
                agentConfig.dbKey,
            );
            const cleanedCliMessages = filterAndCleanMessages(visibleCliMessages);
            const directInputImageUrls = Array.isArray(userInput)
                ? extractImageUrlsFromMessages([{ role: "user", content: userInput }] as Parameters<typeof extractImageUrlsFromMessages>[0])
                : [];
            const targetCliUserMsg = args.userMessageId
                ? cleanedCliMessages.find((m: any) => m.id === args.userMessageId)
                : undefined;
            const messageImageUrls = targetCliUserMsg
                ? extractImageUrlsFromMessages([targetCliUserMsg as any])
                : extractImageUrlsFromMessages(cleanedCliMessages);
            const cliImageUrls = Array.from(new Set([...directInputImageUrls, ...messageImageUrls]));
            const cliImageInputs = cliImageUrls.length > 0
                ? cliImageUrls.map((source) => ({ source }))
                : undefined;
            const directInputResources = Array.isArray(userInput)
                ? extractResourceInputsFromContent(userInput)
                : [];
            const messageResources = targetCliUserMsg
                ? extractResourceInputsFromMessages([targetCliUserMsg as any])
                : extractResourceInputsFromMessages(cleanedCliMessages);
            const cliResourceInputs = dedupeResourceInputs([
                ...directInputResources,
                ...messageResources,
            ]);

            const extractTextFromMessageContent = (content: unknown): string => {
                if (typeof content === "string") return content.trim();
                if (Array.isArray(content)) {
                    return content
                        .map((part) => {
                            if (typeof part === "string") return part;
                            if (part && typeof part === "object" && "text" in part && typeof (part as any).text === "string") {
                                return (part as any).text;
                            }
                            return "";
                        })
                        .join("\n")
                        .trim();
                }
                return "";
            };

            const effectiveNonSystem: Array<{ role: string; content: string }> = [];
            let appendedTargetUserMsg = false;
            for (const m of cleanedCliMessages) {
                if (m.role !== "user" && m.role !== "assistant") continue;
                const text = extractTextFromMessageContent(m.content);
                if (text) {
                    effectiveNonSystem.push({ role: String(m.role), content: text });
                    if (targetCliUserMsg && (m as any).id === (targetCliUserMsg as any).id && text.length > 0) {
                        appendedTargetUserMsg = true;
                    }
                }
            }
            const lastEffective = effectiveNonSystem[effectiveNonSystem.length - 1];
            const trimmedUserText = userText.trim();
            const effectiveCurrentUserText =
                trimmedUserText ||
                (cliImageInputs?.length || cliResourceInputs.length ? "[附加图片或资源消息]" : "");
            const hasCurrentUserAtEnd =
                appendedTargetUserMsg ||
                (trimmedUserText.length > 0 &&
                    lastEffective?.role === "user" &&
                    lastEffective.content.trim() === trimmedUserText);
            if (!hasCurrentUserAtEnd && effectiveCurrentUserText.length > 0) {
                effectiveNonSystem.push({ role: "user", content: effectiveCurrentUserText });
            }

            const deltaPlan = computeCliTurnDeltaInput(effectiveNonSystem, {
                hasExistingHistory: true,
                syncedNonSystemCount: savedSyncedCount,
            });
            const coldHistoryInput =
                effectiveNonSystem.length > 1
                    ? computeCliTurnDeltaInput(effectiveNonSystem, { hasExistingHistory: false }).input
                    : userText;

            const explicitYolo =
                typeof (agentConfig as any).yolo === "boolean" ? (agentConfig as any).yolo : undefined;
            const cliInteractiveApproval =
                (agentConfig as any).interactiveApproval === true || explicitYolo === false;
            const cliAgentConfigRecord = agentConfig as unknown as Record<string, unknown>;
            const cliContextJoined = (contextBlocks ?? [])
                .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
                .join("\n\n");
            const firstTurnPrompt = cliContextJoined
                ? buildCliPrompt(cliContextJoined, userText)
                : userText;
            const coldTurnPrompt =
                effectiveNonSystem.length > 1
                    ? (cliContextJoined ? buildCliPrompt(cliContextJoined, coldHistoryInput) : coldHistoryInput)
                    : firstTurnPrompt;
            const warmTurnPrompt = deltaPlan.bridgedCount > 0 ? deltaPlan.input : userText;

            const persistCliDialogSessionState = async (
                activeSessionId: string,
                nextSyncedCount: number | undefined,
            ) => {
                const latestDialogConfig =
                    (dialogKey ? selectDialogConfigByKey(getState() as RootState, dialogKey) : undefined) ??
                    dialogConfig;
                const prevByAgent = isRecord((latestDialogConfig as any)?.cliSessionsByAgent)
                    ? ((latestDialogConfig as any).cliSessionsByAgent as Record<string, CliSessionByAgentEntry>)
                    : {};
                const nextByAgent: Record<string, CliSessionByAgentEntry> = {
                    ...prevByAgent,
                    ...(agentKey
                        ? {
                              [agentKey]: {
                                  sessionId: activeSessionId,
                                  cliProvider,
                                  ...(typeof nextSyncedCount === "number"
                                      ? { syncedNonSystemCount: nextSyncedCount }
                                      : {}),
                              },
                          }
                        : {}),
                };
                const patchResult = dispatch(
                    patch({
                        dbKey: dialogKey,
                        changes: {
                            cliSessionId: activeSessionId,
                            ...(agentKey ? { cliSessionAgentKey: agentKey } : {}),
                            cliSessionsByAgent: nextByAgent,
                        },
                    }),
                ) as any;
                try {
                    if (typeof patchResult?.unwrap === "function") {
                        await patchResult.unwrap();
                    } else {
                        await patchResult;
                    }
                } catch {
                    // Best effort only. Session still exists server-side even if dialog persistence fails.
                }
            };

            const cliToolHandlers = createRemoteToolEventHandlers({
                dialogKey,
                dialogId,
                dispatch,
                messageMetadata: cliMessageMetadata,
            });

            // 先创建一条空的流式消息（让用户立刻看到 loading 状态）
            dispatch(messageStreaming({
                id: messageId,
                dialogId,
                dbKey: msgKey,
                content: "",
                role: "assistant",
                ...cliMessageMetadata,
            }));
            remoteTransientMessageId = messageId;

            const ensureCliSession = async () => {
                if (cliSessionId) {
                    const existing = await getCliChatSession(
                        { getState },
                        { sessionId: cliSessionId },
                    ).catch(() => null);
                    if (existing?.ok && existing?.session?.sessionId) {
                        reusedExistingCliSession = true;
                        return cliSessionId;
                    }
                }
                reusedExistingCliSession = false;

                const started = await startCliChatSession(
                    { getState },
                    {
                        cliProvider,
                        model: agentConfig.model || undefined,
                        systemPrompt: agentConfig.prompt || undefined,
                        reasoningEffort:
                          agentConfig.reasoning_effort || agentConfig.reasoningEffort || undefined,
                        temperature: agentConfig.temperature,
                        topP: agentConfig.top_p,
                        frequencyPenalty: agentConfig.frequency_penalty,
                        presencePenalty: agentConfig.presence_penalty,
                        maxTokens: agentConfig.max_tokens,
                        enableThinking: agentConfig.enableThinking,
                        thinkingBudget: agentConfig.thinkingBudget,
                        dialogId,
                        agentKey,
                        agentConfig: cliAgentConfigRecord,
                        ...(explicitYolo !== undefined ? { yolo: explicitYolo } : {}),
                        ...(cliInteractiveApproval ? { interactiveApproval: true } : {}),
                    },
                );

                const newSessionId =
                    typeof started?.sessionId === "string" ? started.sessionId : null;
                if (!newSessionId) {
                    throw new Error("无法创建 CLI session。");
                }

                cliSessionId = newSessionId;
                await persistCliDialogSessionState(newSessionId, savedSyncedCount);
                return newSessionId;
            };

            const buildCliTurnArgs = (targetSessionId: string, turnPrompt: string) => ({
                sessionId: targetSessionId,
                prompt: turnPrompt,
                model: agentConfig.model || undefined,
                cliProvider,
                ...(agentConfig.prompt ? { systemPrompt: agentConfig.prompt } : {}),
                dialogId,
                agentKey,
                agentConfig: cliAgentConfigRecord,
                ...(explicitYolo !== undefined ? { yolo: explicitYolo } : {}),
                ...(cliInteractiveApproval ? { interactiveApproval: true } : {}),
                ...(cliImageInputs ? { imageInputs: cliImageInputs } : {}),
                ...(cliResourceInputs.length > 0 ? { resourceInputs: cliResourceInputs } : {}),
            });

            const initialSessionId = await ensureCliSession();
            console.info("[streamAgentChatTurn] Calling CLI turn stream. Session ID:", initialSessionId);
            let resp = await createCliChatTurnStream(
                {
                    getState,
                },
                buildCliTurnArgs(
                    initialSessionId,
                    reusedExistingCliSession ? warmTurnPrompt : coldTurnPrompt,
                ),
                loopController.signal,
            );

            if (!resp.ok && resp.status === 404) {
                console.warn("[streamAgentChatTurn] CLI Session 404. Re-creating session...");
                cliSessionId = null;
                const renewedSessionId = await ensureCliSession();
                console.info("[streamAgentChatTurn] Retrying CLI turn stream. Session ID:", renewedSessionId);
                resp = await createCliChatTurnStream(
                    {
                        getState,
                    },
                    buildCliTurnArgs(renewedSessionId, coldTurnPrompt),
                    loopController.signal,
                );
            }

            if (!resp.ok) {
                const err = await resp.json().catch(() => ({ error: resp.statusText }));
                console.error("[streamAgentChatTurn] Local CLI fetch failed. Status:", resp.status, "Error details:", err);
                dispatch(removeTransientMessage(messageId));
                setLoopStopReason("error");
                remoteTransientMessageFinalized = true;
                return rejectWithValue(formatCliQuotaRelayMessage(cliProvider, err.error || "CLI 执行失败"));
            }

            // 读取 SSE 流并逐步更新消息内容
            const reader = resp.body?.getReader();
            if (!reader) {
                dispatch(removeTransientMessage(messageId));
                setLoopStopReason("error");
                remoteTransientMessageFinalized = true;
                return rejectWithValue("无法读取流式响应");
            }

            let accumulated = "";
            let accumulatedThought = "";
            let cliCapabilityWarnings: string[] = [];
            let cliTurnUsage: any = null;
            const decoder = new TextDecoder();
            const buildCliAssistantMessage = () => ({
                dialogId,
                id: messageId,
                dbKey: msgKey,
                content: accumulated,
                ...(accumulatedThought ? { thinkContent: accumulatedThought } : {}),
                role: "assistant" as const,
                ...cliMessageMetadata,
                userId: selectIdentityUserId(getState() as RootState),
            });
            const rejectCliStream = async (message: string) => {
                if (accumulated.length > 0) {
                    await persistMessageWithFixedId(dispatch, buildCliAssistantMessage());
                } else {
                    dispatch(removeTransientMessage(messageId));
                }
                await persistRemoteToolMessagesAndCleanup(
                    dispatch,
                    cliToolHandlers.activeToolMessages,
                ).catch(() => {});
                setLoopStopReason("error");
                remoteTransientMessageFinalized = true;
                return rejectWithValue(message);
            };
            const abortCliStream = async () => {
                if (w) w.__LOOP_STOP_REASON__ = "aborted";
                if (accumulated.length <= 0) {
                    await persistRemoteToolMessagesAndCleanup(
                        dispatch,
                        cliToolHandlers.activeToolMessages,
                    ).catch(() => {});
                    return;
                }
                await persistMessageWithFixedId(dispatch, buildCliAssistantMessage());
                await persistRemoteToolMessagesAndCleanup(
                    dispatch,
                    cliToolHandlers.activeToolMessages,
                ).catch(() => {});
            };

            try {
                const result = await consumeAgentRunStream({
                    reader,
                    decoder,
                    parseChunk: (raw) => {
                        // 解析 SSE 格式 "data: {...}\n\n";逐行尝试解析,失败行忽略。
                        const parsed: any[] = [];
                        for (const line of raw.split("\n")) {
                            if (!line.startsWith("data: ")) continue;
                            try {
                                parsed.push(JSON.parse(line.slice(6)));
                            } catch {
                                // 忽略解析失败的行
                            }
                        }
                        return parsed;
                    },
                    isAborted: () =>
                        loopController.signal.aborted || thunkApi.signal.aborted,
                    signal: loopController.signal,
                    onAbort: abortCliStream,
                    isDoneEvent: (payload) => payload?.done === true,
                    onPayload: (payload) => {
                        if (payload.error) {
                            return {
                                reject: formatCliQuotaRelayMessage(
                                    cliProvider,
                                    typeof payload.error === "string"
                                        ? payload.error
                                        : String(payload.error),
                                ),
                            };
                        }
                        if (payload.actionGate && typeof payload.actionGate === "object") {
                            receiveActionGate(
                                payload.actionGate,
                                targetForRunKind("desktop-local"),
                                dialogId,
                            );
                        }
                        if (payload.toolEvent && typeof payload.toolEvent === "object") {
                            const toolEvent = payload.toolEvent as any;
                            if (toolEvent.type === "tool-call" && toolEvent.toolCallId && toolEvent.toolName) {
                                cliToolHandlers.handleToolPayload({
                                    type: "assistant_tool_calls",
                                    tool_calls: [{
                                        id: toolEvent.toolCallId,
                                        type: "function",
                                        function: {
                                            name: toolEvent.toolName,
                                            arguments:
                                                typeof toolEvent.rawInput === "string"
                                                    ? toolEvent.rawInput
                                                    : toolEvent.rawInput
                                                      ? JSON.stringify(toolEvent.rawInput)
                                                      : "{}",
                                        },
                                    }],
                                });
                            } else if ((toolEvent.type === "tool-result" || toolEvent.type === "tool-error") && toolEvent.toolCallId) {
                                const baseMeta = isRecord(toolEvent.metadata) ? toolEvent.metadata : undefined;
                                const mergedMeta =
                                    toolEvent.type === "tool-error"
                                        ? { ...(baseMeta ?? {}), error: true }
                                        : baseMeta;
                                cliToolHandlers.handleToolPayload({
                                    type: "tool_result",
                                    toolCallId: toolEvent.toolCallId,
                                    toolName: toolEvent.toolName,
                                    content:
                                        toolEvent.rawOutput ||
                                        toolEvent.message ||
                                        toolEvent.summary ||
                                        (toolEvent.type === "tool-error" ? "Tool execution failed" : "Done"),
                                    ...(mergedMeta ? { metadata: mergedMeta } : {}),
                                });
                            }
                        }
                        if (typeof payload.thought === "string" && payload.thought.length > 0) {
                            accumulatedThought += payload.thought;
                            dispatch(messageStreaming({
                                id: messageId,
                                dialogId,
                                dbKey: msgKey,
                                content: accumulated,
                                thinkContent: accumulatedThought,
                                role: "assistant",
                                ...cliMessageMetadata,
                            }));
                        }
                        if (payload.chunk) {
                            accumulated += payload.chunk;
                            dispatch(messageStreaming({
                                id: messageId,
                                dialogId,
                                dbKey: msgKey,
                                content: accumulated,
                                ...(accumulatedThought ? { thinkContent: accumulatedThought } : {}),
                                role: "assistant",
                                ...cliMessageMetadata,
                            }));
                        }
                        if (payload.done && Array.isArray(payload.warnings)) {
                            cliCapabilityWarnings = payload.warnings.filter(
                                (warning: unknown): warning is string =>
                                    typeof warning === "string" && warning.trim().length > 0
                            );
                        }
                        // CLI provider 子进程通常不返回 usage；少数 provider 未来可能报告。
                        // 读取并累计，streamEnded 后若无值则走字符估算。
                        if (payload.done && payload.usage) {
                            cliTurnUsage = updateTotalUsage(cliTurnUsage, payload.usage);
                        }
                    },
                });

                if (result.outcome === "rejected") {
                    return await rejectCliStream(result.message);
                }
                if (result.outcome === "aborted") {
                    // onAbort 已完成清理/持久化;返回 abort 标记而非 undefined,
                    // quick-chat 才能把「取消」和「启动失败」区分开(见外层 catch)。
                    return { aborted: true };
                }
                if (result.outcome === "streamEnded") {
                    if (!result.sawDone) {
                        // 连接被静默中断:未收到完成信号,视为异常终止,
                        // 保留已累积内容并标记错误,而不是当成完整回复落库。
                        dispatch(finalizeTransientMessageOnError({
                            id: messageId,
                            error: "CLI 流式响应被中断,未收到完成信号",
                        }));
                        await persistRemoteToolMessagesAndCleanup(
                            dispatch,
                            cliToolHandlers.activeToolMessages,
                        ).catch(() => {});
                        remoteTransientMessageFinalized = true;
                        setLoopStopReason("error");
                        return rejectWithValue("CLI 流式响应被中断,未收到完成信号");
                    }

                    if (cliCapabilityWarnings.length > 0) {
                        accumulated = appendCliCapabilityWarnings(accumulated, cliCapabilityWarnings);
                        dispatch(messageStreaming({
                            id: messageId,
                            dialogId,
                            dbKey: msgKey,
                            content: accumulated,
                            role: "assistant",
                            ...cliMessageMetadata,
                        }));
                    }

                    // 持久化最终消息：用已有 ID，避免 prepareAndPersistMessage 重新生成 ID 导致重复
                    await persistMessageWithFixedId(dispatch, buildCliAssistantMessage());
                    await persistRemoteToolMessagesAndCleanup(
                        dispatch,
                        cliToolHandlers.activeToolMessages,
                    );
                    await persistCliDialogSessionState(
                        cliSessionId || initialSessionId,
                        deltaPlan.nextSyncedNonSystemCount,
                    );
                    remoteTransientMessageFinalized = true;

                    // 补 token 统计：CLI 子进程通常不返回 usage，走字符估算。
                    // 只有估算时才强制 apiSource="cli" → resolveBillable early-return false，
                    // 只写统计不扣费（含远程绑定机器的平台 agent 估算场景）。
                    // 如果 CLI 子进程返回了真实 usage（有非零 token），保留原 apiSource，
                    // 让平台 agent 的真实 usage 正常计费。
                    // 空/零 usage（如 {} 或全零）视为"没拿到真实 usage"，走估算。
                    // dialogKey 缺失时跳过（无归属对话）。
                    const cliUsageRaw = cliTurnUsage as any;
                    const hasRealUsage = !!cliUsageRaw &&
                        ((cliUsageRaw.prompt_tokens ?? cliUsageRaw.input_tokens ?? 0) +
                         (cliUsageRaw.completion_tokens ?? cliUsageRaw.output_tokens ?? 0) +
                         (cliUsageRaw.cache_creation_input_tokens ?? 0) +
                         (cliUsageRaw.cache_read_input_tokens ?? 0)) > 0;
                    const isCliEstimated = !hasRealUsage;
                    const cliUsage = hasRealUsage ? cliUsageRaw : estimateMissingUsage({ content: accumulated });
                    if (dialogKey) {
                        try {
                            await dispatch((updateTokens as any)({
                                dialogId,
                                dialogKey,
                                usage: cliUsage,
                                contextUsageAuthoritative: !isCliEstimated,
                                agentConfig: isCliEstimated
                                    ? { ...agentConfig, apiSource: "cli" }
                                    : agentConfig,
                            })).unwrap();
                        } catch (err) {
                            console.warn("[streamAgentChatTurn] CLI token stats dispatch failed", err);
                        }
                    }
                }
            } finally {
                try {
                    await reader.cancel();
                } catch {
                    // ignore
                }
                if (cliToolHandlers.activeToolMessages.size > 0) {
                    await persistRemoteToolMessagesAndCleanup(
                        dispatch,
                        cliToolHandlers.activeToolMessages,
                    ).catch(() => {});
                }
            }

            return;
        }
        // ─────────────────────────────────────────────────────────────────────

        const activeDialogKey = currentDialog?.dbKey;
        const dialogKey = explicitDialogKey || activeDialogKey;

        if (!dialogKey) {
            return rejectWithValue("当前对话不存在，无法发送消息。");
        }
        runtimeDialogKey = dialogKey;
        const dialogId = extractCustomId(dialogKey);
        logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-dialog-resolved", {
            dialogKey,
            dialogId,
        });

        // All client loops share the same execution ownership fence; a new
        // turn replaces it even when an older controller has not aborted yet.
        turnPhaseTurnId = `turn-phase:${dialogId}:${ulid()}`;
        claimDialogTurnPhase({ dialogKey, turnId: turnPhaseTurnId });

        if (shouldUseDesktopLocalRuntime(agentConfig, explicitTarget)) {
            const desktopMessageMetadata = buildMessageMetadata(agentConfig);
            const w =
                typeof globalThis !== "undefined" && (globalThis as any).window
                    ? (globalThis as any).window
                    : null;
            loopKey = `loop:${dialogId}`;
            dispatch(addActiveController({ messageId: loopKey, controller: loopController, dialogKey }));

            const ownsDesktopTurn = () =>
                !loopController.signal.aborted && !thunkApi.signal.aborted &&
                getDialogRuntimeState(dialogKey).turnPhaseTurnId === turnPhaseTurnId;
            const admitDesktopBatch = async () => {
                const admission = new AbortController();
                const checkOwner = () => { if (!ownsDesktopTurn()) admission.abort(); };
                const unsubscribe = subscribeDialogRuntime(checkOwner);
                loopController.signal.addEventListener("abort", checkOwner);
                thunkApi.signal.addEventListener("abort", checkOwner);
                checkOwner();
                try {
                    return await dispatch(admitPendingUserMessages({ dialogKey, signal: admission.signal })).unwrap();
                } finally {
                    unsubscribe();
                    loopController.signal.removeEventListener("abort", checkOwner);
                    thunkApi.signal.removeEventListener("abort", checkOwner);
                }
            };
            const sameInput = (content: unknown) => JSON.stringify(content) === JSON.stringify(userInput);
            const initialMessages = selectAllMsgs(getState() as RootState, dialogId);
            const initialUser = initialMessages.filter(message => message.role === "user" && sameInput(message.content)).at(-1);
            // Internal completion wakes have no matching durable user row. They
            // must not consume the user's pending queue.
            const isUserTurn = !!initialUser && sameInput(initialUser.content);
            let desktopBatch = isUserTurn && initialUser.metadata?.queueState === "pending"
                ? await admitDesktopBatch()
                : isUserTurn ? [...initialMessages.filter(message => message.role === "user"
                    && message.id !== initialUser.id && message.metadata?.userBatchPhase === "admitted"), initialUser] : [];
            if (!ownsDesktopTurn()) return { aborted: true };
            while (ownsDesktopTurn()) {
                const desktopRequestUserInput = snapshotUserBatchInput(desktopBatch.length ? desktopBatch : selectAllMsgs(getState() as RootState, dialogId));
                const desktopInput = desktopBatch.length ? desktopBatch[desktopBatch.length - 1].content : userInput;
                let currentContent = "";
                // List of all assistant text messages created during this turn.
                // Each entry records the segment's finalized content + ids. The last
                // entry is the currently-streaming segment; when a tool call
                // interrupts the stream we finalize it (stop appending deltas) and
                // start a fresh segment so the new text lands *after* the tool card
                // in message-record order. ULID ids are monotonically increasing,
                // and the entity adapter sorts by `id` (`localeCompare`), so a
                // newly created assistant message id is always greater than the
                // preceding tool message id — preserving the true timeline.
                const assistantSegments: DesktopAssistantSegment[] = [];
                let assistantMessageKeys: { key: string; messageId: string } | null = null;
                let streamResult: any = null;
                let streamError: string | null = null;
                // 累计桌面 SSE 的 thinking 事件内容（reasoning_content），供
                // messageStreamEnd 持久化为 thinkContent（见 messageSlice）。
                // 兜底用 streamResult.reasoning_content（provider 在 SSE 流内累计）。
                let reasoningBuffer = "";
                const activeToolMessages = new Map<string, any>();
                // F2: 桌面本地 runtime 本机实际执行位置（handler 在 turn 开始时
                // 投一条 execution_location 帧）。只进 tool 卡片 metadata，渲染层
                // toolCallPresentation 已按「实际位置」展示；dialog 级
                // runtimeBinding.target 是「意图」，两者必须区分。
                let desktopToolExecutionLocation: unknown = undefined;
                const ensureAssistantMessageKeys = () => {
                    if (!assistantMessageKeys) {
                        assistantMessageKeys = createDialogMessageKeyAndId(dialogId);
                        assistantSegments.push({
                            key: assistantMessageKeys.key,
                            messageId: assistantMessageKeys.messageId,
                            content: "",
                            finalized: false,
                            toolCallIds: [],
                        });
                        remoteTransientMessageId = assistantMessageKeys.messageId;
                    }
                    return assistantMessageKeys;
                };
                const streamDesktopAssistantUpsert = () => {
                    const { key: msgKey, messageId } = ensureAssistantMessageKeys();
                    const segment = assistantSegments[assistantSegments.length - 1];
                    segment.content = currentContent;
                    dispatch(messageStreaming({
                        id: messageId,
                        dialogId,
                        dbKey: msgKey,
                        content: currentContent,
                        role: "assistant",
                        isStreaming: true,
                        thinkContent: reasoningBuffer,
                        ...desktopMessageMetadata,
                    }));
                };
                const streamDesktopAssistantText = (text: string) => {
                    currentContent += text;
                    streamDesktopAssistantUpsert();
                };
                // When a tool call arrives, finalize the current assistant segment so the
                // tool card renders in its true position: the running segment stops accepting deltas,
                // and the next delta starts a brand-new assistant message (new id) whose
                // record-order position follows the tool message.
                const finalizeCurrentAssistantSegmentForTool = () => {
                    const segment = assistantSegments[assistantSegments.length - 1];
                    if (segment) {
                        segment.content = currentContent;
                        segment.finalized = true;
                    }
                    // Mark the just-streamed segment as no longer streaming so the UI
                    // stops showing the spinner on it; drop the reference so the next
                    // delta mints a new id. currentContent is reset for the next segment.
                    // Only dispatch the finalize message when there is streamed text —
                    // a tool-first turn produces an empty pre-tool segment that still
                    // needs to exist (to carry tool_calls at persist time) but must not
                    // be pushed to the store as a contentless bubble (isAssistantToolStub
                    // can't filter it without tool_calls).
                    if (
                        assistantMessageKeys &&
                        (currentContent.length > 0 || reasoningBuffer.length > 0)
                    ) {
                        dispatch(updateToolMessage({
                            id: assistantMessageKeys.messageId,
                            dialogId,
                            changes: {
                                content: currentContent,
                                thinkContent: reasoningBuffer,
                                isStreaming: false,
                            },
                        }));
                    }
                    assistantMessageKeys = null;
                    currentContent = "";
                };

                try {
                    const desktopAgentRef = agentConfig.dbKey || agentKey;
                    // 桌面 turn 接口只从请求头 `Authorization`（或 nolo_auth_token
                    // cookie）读身份，而 webview 从不写那个 cookie —— 不在这里显式传，
                    // 宿主 env 就没有 AUTH_TOKEN，平台模型一律 AUTH_NO_TOKEN。
                    const desktopTurnAuthToken = selectIdentityToken(getState() as RootState);
                    // Request-scoped authoritative snapshot: webview IndexedDB is the
                    // truth for logged-out local agents; host LevelDB must not be a
                    // second copy. Credential material stays as credentialRef only.
                    const eventStream = await dispatch(runPendingUserBatchRequest({
                        dialogKey, signal: loopController.signal, execution: batchExecution, requestUserInput: desktopRequestUserInput, owns: ownsDesktopTurn,
                        start: () => {
                        const iterator = runDesktopAgentRuntimeTurnStream({
                        agentRef: desktopAgentRef,
                        input: desktopInput,
                        ...(desktopBatch.length ? {
                            userMessages: desktopBatch.map((message: any) => ({
                                role: "user" as const, content: message.content, cliMessageId: message.id,
                            })),
                            runtimeContext: { userMessageId: desktopBatch[desktopBatch.length - 1].id },
                        } : {}),
                        ...(Array.isArray(contextBlocks) && contextBlocks.length > 0
                            ? { contextBlocks }
                            : {}),
                        continueDialogId: dialogId,
                        dialogKey,
                        cwd: runtimeOptions?.cwd,
                        restrictShellToWorkspace: runtimeOptions?.restrictShellToWorkspace === true,
                        workspaceToolsHint: runtimeOptions?.workspaceToolsHint === true,
                        agentConfigSnapshot: agentConfig as Record<string, unknown>,
                        dialogMessages: selectAdmittedMessages(selectAllMsgs(getState() as RootState, dialogId)),
                        signal: loopController.signal,
                        // SSE 传输层兜底（review 修复 4）：此前本调用方从不传
                        // noEventWatchdogMs，watchdog 永远关闭——「已有安全网」只是
                        // 错觉，挂起点若在 provider.complete 之外（resolveProvider /
                        // adapter 内部，runtime 没有任何 deadline）就会无限静默。
                        // 量级必须大于 runtime 自己的 idle 窗（默认 10 分钟无新输出
                        // 才放弃，见 localLoop.DEFAULT_LLM_REQUEST_TIMEOUT_MS），
                        // 否则一个健康的慢思考轮次会被客户端提前判死，用户拿到的是
                        // 未分类的 "stream stalled" 而不是 runtime 的
                        // LLM_REQUEST_TIMEOUT 可操作文案。取 2× = 20 分钟：
                        // 只兜「runtime 完全没 deadline」的真悬挂。
                        noEventWatchdogMs: DESKTOP_SSE_NO_EVENT_WATCHDOG_MS,
                        ...(desktopTurnAuthToken ? { authToken: desktopTurnAuthToken } : {}),
                    });
                        // Async generators are lazy: begin the first next() in
                        // the guarded closure, not after returning to the caller.
                        const first = iterator.next();
                        return (async function* () {
                            const event = await first;
                            if (!event.done) yield event.value;
                            yield* iterator;
                        })();
                    },
                    })).unwrap();
                    if (!eventStream || !ownsDesktopTurn()) break;

                    for await (const event of eventStream) {
                        if (loopController.signal.aborted || thunkApi.signal.aborted) {
                            if (w) w.__LOOP_STOP_REASON__ = "aborted";
                            break;
                        }
                        if (event.type === "delta") {
                            streamDesktopAssistantText(event.text);
                        } else if (event.type === "thinking") {
                            // B1 已在 localLoop/service/handler 链路打通 onReasoningDelta
                            // → SSE {type:"thinking",content}。这里累计进 reasoningBuffer，
                            // 在 messageStreamEnd 时传给 messageSlice 落成 thinkContent。
                            if (typeof event.content === "string") {
                                reasoningBuffer += event.content;
                                // Mint the assistant row on the first reasoning delta so
                                // ThinkingSection is visible before answer text arrives.
                                streamDesktopAssistantUpsert();
                            }
                        } else if (event.type === "tool") {
                            const toolEvent = event.event;
                            const callId = toolEvent.toolCallId;
                            if (!callId) continue;

                            if (toolEvent.type === "tool-call") {
                                attachToolCallIdToSegment(assistantSegments, callId);
                                finalizeCurrentAssistantSegmentForTool();
                                const { key: dbKey, messageId: toolMsgId } = createDialogMessageKeyAndId(dialogId);
                                const toolMsg = {
                                    id: toolMsgId,
                                    dialogId,
                                    dbKey,
                                    role: "tool" as const,
                                    content: "",
                                    isStreaming: true,
                                    toolName: toolEvent.toolName,
                                    toolCallId: callId,
                                    // F2: 实际执行位置（服务端/runtime 投影）挂到 tool
                                    // 卡片 metadata。优先事件自带 metadata（runtime
                                    // 投影层直接注入的同名字段），兜底用 turn 级
                                    // execution_location 帧。缺失/不合法时渲染层
                                    // projectToolExecutionLocation 收敛为 unknown。
                                    metadata: {
                                        ...(isRecord(toolEvent.metadata) ? toolEvent.metadata : {}),
                                        ...(desktopToolExecutionLocation !== undefined &&
                                            !(isRecord(toolEvent.metadata) &&
                                              toolEvent.metadata.executionLocation !== undefined)
                                            ? { executionLocation: desktopToolExecutionLocation }
                                            : {}),
                                        ...(toolEvent.argumentsPreview
                                            ? { argumentsPreview: toolEvent.argumentsPreview }
                                            : {}),
                                    },
                                    ...(toolEvent.argumentsPreview
                                        ? {
                                            toolPayload: {
                                                toolName: toolEvent.toolName,
                                                status: "running" as const,
                                                input: {
                                                    command: toolEvent.argumentsPreview,
                                                    cmd: toolEvent.argumentsPreview,
                                                },
                                            },
                                        }
                                        : {}),
                                };
                                activeToolMessages.set(callId, toolMsg);
                                dispatch(messageStreaming(toolMsg));
                            } else if (toolEvent.type === "tool-result" || toolEvent.type === "tool-error") {
                                const existing = activeToolMessages.get(callId);
                                if (existing) {
                                    const isError = toolEvent.type === "tool-error";
                                    const existingMeta = asRecordOrEmpty(existing.metadata);
                                    const existingInput = isRecord(existing.toolPayload?.input)
                                        ? existing.toolPayload.input
                                        : {};
                                    const mergedMeta: Record<string, unknown> = {
                                        ...existingMeta,
                                        ...toolEvent.metadata,
                                        ...(isError ? { error: true, message: toolEvent.message } : {}),
                                        // 服务端/runtime 已在事件 metadata 带
                                        // executionLocation 时尊重之；tool-call 阶段
                                        // 已写入的值由 existingMeta 保留；仅当两边都
                                        // 没有且 turn 级 execution_location 帧存在时
                                        // 兜底补上，绝不覆盖已有值。
                                        ...(existingMeta.executionLocation === undefined &&
                                            (!isRecord(toolEvent.metadata) ||
                                             toolEvent.metadata.executionLocation === undefined) &&
                                            desktopToolExecutionLocation !== undefined
                                            ? { executionLocation: desktopToolExecutionLocation }
                                            : {}),
                                    };
                                    const toolResultMsg = {
                                        ...existing,
                                        isStreaming: false,
                                        content: projectDesktopToolUiContent({
                                            toolName: toolEvent.toolName || existing.toolName,
                                            content: toolEvent.content,
                                            summary: toolEvent.summary,
                                            message: toolEvent.message,
                                            metadata: mergedMeta,
                                            argumentsPreview:
                                                asOptionalTrimmedString(mergedMeta.argumentsPreview) ||
                                                asOptionalTrimmedString(existingInput.command) ||
                                                asOptionalTrimmedString(existingInput.cmd) ||
                                                undefined,
                                        }),
                                        metadata: mergedMeta,
                                    };
                                    activeToolMessages.set(callId, toolResultMsg);
                                    dispatch(messageStreaming(toolResultMsg));
                                    const resultToolName = toolEvent.toolName || existing.toolName;
                                    if (!isError) {
                                        deliverHtmlArtifactToolResult(resultToolName, toolEvent.content, dialogKey);
                                    }
                                }
                            }
                        } else if (event.type === "status") {
                            // Desktop SSE pre-delta turn phase → dialog-scoped turn
                            // state so the message list can show validating /
                            // compacting / waiting-provider before the first delta
                            // (the silent-no-feedback window). Runtime phase
                            // "validating-context" maps to render phase "validating".
                            const phase =
                                event.phase === "validating-context" ? "validating" : event.phase;
                            setDialogTurnPhase({ phase, dialogKey, turnId: turnPhaseTurnId ?? undefined });
                        } else if (event.type === "execution_location") {
                            // F2: 本机实际执行位置（runtime 已收敛）。存下后在每个
                            // tool 卡片 metadata.executionLocation 上落地；渲染层
                            // projectToolExecutionLocation 再校验一次，非法形状
                            // （字段不全/相对路径）一律显示「执行位置未知」。
                            desktopToolExecutionLocation = event.location;
                        } else if (event.type === "action_gate") {
                            // Block 3b: route pending gates to the in-memory channel
                            // for the DesktopActionGateDialog. Deliberately NOT a tool
                            // message: the gate (and any resolved value) must never
                            // enter the transcript.
                            // Block 2c: desktop local runtime run → desktop submit target.
                            receiveActionGate(
                                event.gate,
                                targetForRunKind("desktop-local"),
                                dialogId,
                            );
                        } else if (event.type === "done") {
                            streamResult = event.result;
                        } else if (event.type === "error") {
                            streamError = event.error;
                        }
                    }
                } catch (err: any) {
                    if (isAbortError(err) || loopController.signal.aborted || thunkApi.signal.aborted) {
                        if (w) w.__LOOP_STOP_REASON__ = "aborted";
                    } else {
                        streamError = err?.message || "Local turn read stream error";
                    }
                }

                // User stop: keep partial assistant/tool rows without treating abort as a hard error.
                if (
                    loopController.signal.aborted ||
                    thunkApi.signal.aborted ||
                    (typeof streamError === "string" &&
                        /operation was aborted/i.test(streamError))
                ) {
                    if (w) w.__LOOP_STOP_REASON__ = "aborted";
                    // Keep the currently streaming segment content in the list for persist.
                    // Snapshot with explicit annotation: assistantMessageKeys is reassigned
                    // inside nested closures, which defeats TS control-flow narrowing here.
                    const stopKeys = assistantMessageKeys as
                        | { key: string; messageId: string }
                        | null;
                    if (stopKeys) {
                        const last = assistantSegments[assistantSegments.length - 1];
                        if (last && last.messageId === stopKeys.messageId) {
                            last.content = currentContent;
                        }
                    }
                    // Stop path: persist segments declaring tool_calls too, not
                    // just text. `desktopTurnMessages` is unavailable here (the
                    // stream broke before `done`, so `streamResult` is unset),
                    // so we cannot reuse `resolveSegmentToolCalls`. Build minimal
                    // tool_call objects from the known callIds + toolName (from
                    // activeToolMessages) instead. content-empty but toolCallIds-
                    // non-empty segments must NOT be removed — they own the
                    // tool_call declarations, deleting them would orphan the
                    // already-persisted tool rows and trigger empty replies next
                    // turn. We also cannot reuse `selectPersistableFinalizedSegments`
                    // because the last streaming segment is not yet `finalized`
                    // here; mirror its `content || toolCallIds` semantics inline.
                    // Only declare callIds whose tool row survives below (the
                    // durableTools loop drops content-empty rows via
                    // removeTransientMessage). Declaring a dropped row's id would
                    // leave a dangling tool_call — the mirror of the orphan bug.
                    const stopToolNameById = new Map<string, string>();
                    for (const [callId, toolMsg] of activeToolMessages) {
                        if (!toolMessageWillPersist(toolMsg)) continue;
                        const toolName = (toolMsg as any)?.toolName;
                        stopToolNameById.set(
                            callId,
                            typeof toolName === "string" && toolName ? toolName : "tool",
                        );
                    }
                    for (const segment of assistantSegments) {
                        const hasContent = segment.content.trim().length > 0;
                        const hasToolCalls =
                            segment.toolCallIds && segment.toolCallIds.length > 0;
                        if (hasContent || hasToolCalls) {
                            const stopToolCalls = buildMinimalToolCallsFromIds(
                                segment.toolCallIds,
                                stopToolNameById
                            );
                            await persistMessageWithFixedId(dispatch, {
                                dialogId,
                                id: segment.messageId,
                                dbKey: segment.key,
                                role: "assistant",
                                content: segment.content,
                                ...(stopToolCalls.length > 0
                                    ? { tool_calls: stopToolCalls }
                                    : {}),
                                ...desktopMessageMetadata,
                                userId: selectIdentityUserId(getState() as RootState),
                            });
                        } else {
                            dispatch(removeTransientMessage(segment.messageId));
                        }
                    }
                    const durableTools: any[] = [];
                    for (const toolMsg of activeToolMessages.values()) {
                        const content = (toolMsg as any)?.content;
                        const hasContent =
                            typeof content === "string"
                                ? content.trim().length > 0
                                : Array.isArray(content) && content.length > 0;
                        if (!hasContent) {
                            dispatch(removeTransientMessage((toolMsg as any).id));
                            continue;
                        }
                        const stopped = { ...toolMsg, isStreaming: false };
                        dispatch(messageStreaming(stopped));
                        durableTools.push(stopped);
                    }
                    await persistToolMessages(dispatch, durableTools, {
                        isStreaming: false,
                        soft: true,
                    });
                    remoteTransientMessageFinalized = true;
                    // 用户取消:返回 abort 标记而非 undefined,quick-chat 才能把
                    // 「取消」和「启动失败」区分开(见外层 catch)。
                    return { aborted: true };
                }

                // On error, keep what the user already watched happen: finalize
                // non-empty transients (assistant text + executed tool messages)
                // with an error marker instead of wiping the whole trace down to a
                // single error badge. Empty transients are still removed.
                // Note: every assistant text segment created this turn must be
                // finalized — earlier segments were already detached from the
                // stream when their following tool call arrived, so they are still
                // flagged isStreaming unless we finalize them here.
                // Tool rows are also written to DB best-effort so a refresh still
                // shows the partial trajectory (not only assistant narrations).
                const finalizeDesktopTurnOnError = async (errorText: string) => {
                    // Error path: persist segments declaring tool_calls too, not
                    // just text. `desktopTurnMessages` is unavailable here (the
                    // stream errored before `done`, so `streamResult` is unset),
                    // so we cannot reuse `resolveSegmentToolCalls`. Build minimal
                    // tool_call objects from the known callIds + toolName (from
                    // activeToolMessages) instead. content-empty but toolCallIds-
                    // non-empty segments must NOT go through
                    // `finalizeTransientMessageOnError` alone — its reducer maps
                    // empty content to `kind:"remove"`, deleting the owning
                    // assistant and orphaning the already-persisted tool rows,
                    // which triggers empty replies next turn. Mirror
                    // `selectPersistableFinalizedSegments` `content || toolCallIds`
                    // semantics inline (the last streaming segment is not yet
                    // `finalized`, so we cannot call that helper directly).
                    // Same durability filter as the stop path: a tool row that the
                    // durableTools loop drops must not stay declared on the assistant.
                    const errorToolNameById = new Map<string, string>();
                    for (const [callId, toolMsg] of activeToolMessages) {
                        if (!toolMessageWillPersist(toolMsg)) continue;
                        const toolName = (toolMsg as any)?.toolName;
                        errorToolNameById.set(
                            callId,
                            typeof toolName === "string" && toolName ? toolName : "tool",
                        );
                    }
                    for (const segment of assistantSegments) {
                        const hasContent = segment.content.trim().length > 0;
                        const hasToolCalls =
                            segment.toolCallIds && segment.toolCallIds.length > 0;
                        if (hasContent || hasToolCalls) {
                            // Persist with fixed id + tool_calls so the owning
                            // assistant survives the error turn. Non-empty content
                            // also still gets the error marker via the reducer
                            // below for UI parity, but the DB row is authoritative.
                            const errorToolCalls = buildMinimalToolCallsFromIds(
                                segment.toolCallIds,
                                errorToolNameById
                            );
                            await persistMessageWithFixedId(dispatch, {
                                dialogId,
                                id: segment.messageId,
                                dbKey: segment.key,
                                role: "assistant",
                                content: segment.content,
                                ...(errorToolCalls.length > 0
                                    ? { tool_calls: errorToolCalls }
                                    : {}),
                                ...desktopMessageMetadata,
                                userId: selectIdentityUserId(getState() as RootState),
                            });
                            if (hasContent) {
                                dispatch(finalizeTransientMessageOnError({
                                    id: segment.messageId,
                                    error: errorText,
                                }));
                            }
                        } else {
                            dispatch(finalizeTransientMessageOnError({
                                id: segment.messageId,
                                error: errorText,
                            }));
                        }
                    }
                    // Tools that already ran successfully must NOT get error stamps —
                    // only stop streaming so the trajectory stays truthful on refresh.
                    const durableTools: any[] = [];
                    for (const toolMsg of activeToolMessages.values()) {
                        const content = (toolMsg as any)?.content;
                        const hasContent = typeof content === "string"
                            ? content.trim().length > 0
                            : Array.isArray(content) && content.length > 0;
                        if (!hasContent) {
                            dispatch(removeTransientMessage((toolMsg as any).id));
                            continue;
                        }
                        const stopped = { ...toolMsg, isStreaming: false };
                        dispatch(messageStreaming(stopped));
                        durableTools.push(stopped);
                    }
                    // soft: turn already failed — write best-effort so a refresh
                    // still shows tool trajectory without rejecting the outer path.
                    await persistToolMessages(dispatch, durableTools, {
                        isStreaming: false,
                        soft: true,
                    });
                    remoteTransientMessageFinalized = true;
                    setLoopStopReason("error");
                };

                if (streamError) {
                    // Structured metadata: context overflow / compaction timeout get
                    // an actionable hint so the error card isn't a generic badge.
                    // Generic errors pass through unchanged (no enrichment).
                    const info = classifyLocalTurnStreamError(streamError);
                    const finalError = info.actionHint ? `${streamError}\n\n${info.actionHint}` : streamError;
                    await finalizeDesktopTurnOnError(finalError);
                    return rejectWithValue(finalError);
                }

                if (!streamResult) {
                    const message = "Local turn stream closed unexpectedly without result";
                    await finalizeDesktopTurnOnError(message);
                    return rejectWithValue(message);
                }

                const desktopTurnMessages = (streamResult as any).turnMessages || [];
                // Done-only path: no tool events fired during the stream, so no segment
                // recorded any callId. tool messages are projected below from
                // turnMessages, but without a preceding assistant declaring those
                // tool_call_ids the persisted history holds orphan tool rows — the next
                // provider round sees tool messages with no owning assistant and replies
                // with empty messages. Fix: mint the assistant segment (its ULID must be
                // earlier than the tool messages projected right after) and attach the
                // tool_call ids from turnMessages, then finalize so the final "Done."
                // text starts a fresh segment. Mirrors the tool-event path's
                // [assistant(tool_calls) → tool×N → assistant(text)] ordering.
                const hasSegmentWithCallIds = assistantSegments.some(
                    (s) => s.toolCallIds.length > 0,
                );
                if (!hasSegmentWithCallIds) {
                    const doneOnlyAssistantCalls = desktopTurnMessages
                        .filter(
                            (m: any) =>
                                m?.role === "assistant" &&
                                Array.isArray(m.tool_calls) &&
                                m.tool_calls.length > 0,
                        )
                        .flatMap((m: any) => m.tool_calls.map((tc: any) => tc?.id))
                        .filter((id: any): id is string => typeof id === "string");
                    if (doneOnlyAssistantCalls.length > 0) {
                        ensureAssistantMessageKeys();
                        for (const callId of doneOnlyAssistantCalls) {
                            attachToolCallIdToSegment(assistantSegments, callId);
                        }
                        // Conditional finalize to avoid duplicate/empty bubbles in mixed
                        // streams (delta text already streamed but no tool event fired).
                        // - currentContent.length === 0 (pure done-only, no streamed text):
                        //   finalize so the trailing "Done." text starts a fresh segment.
                        // - currentContent.length > 0 (mixed stream): do NOT finalize. The
                        //   call ids are already attached to the current streaming segment;
                        //   it is persisted later by messageStreamEnd together with
                        //   lastSegmentToolCalls. Finalizing here would clear
                        //   assistantMessageKeys/currentContent, causing
                        //   ensureAssistantMessageKeys() to mint a second segment S2 whose
                        //   content comes from streamResult.content (full content) → S1 and
                        //   S2 duplicate, or an empty trailing bubble when that is empty.
                        if (currentContent.length === 0) {
                            finalizeCurrentAssistantSegmentForTool();
                        }
                    }
                }
                if (activeToolMessages.size === 0) {
                    for (const toolMessage of buildDesktopRuntimeToolMessagesForUi({
                        dialogId,
                        turnMessages: desktopTurnMessages,
                    })) {
                        dispatch(messageStreaming(toolMessage));
                        activeToolMessages.set(
                            asTrimmedString(toolMessage.toolCallId) || toolMessage.id,
                            toolMessage,
                        );
                    }
                }

                // Shared web+desktop durable write path (same as toolThunks).
                // Without this, desktop only messageStreaming → refresh drops tools.
                // soft: tools already executed; a write failure (or a single row
                // missing dbKey) must not reject the whole successful turn.
                await persistToolMessages(
                    dispatch,
                    activeToolMessages.values(),
                    { isStreaming: false, soft: true },
                );

                // Persist earlier assistant text segments that were finalized when
                // their following tool call interrupted the stream. These are no
                // longer streaming (marked isStreaming:false above) but were never
                // written to the database, so persist them now with fixed ids so
                // history reload preserves the [A, tool, B] ordering. The final
                // segment is persisted below via messageStreamEnd.
                const earlierFinalizedSegments = selectPersistableFinalizedSegments(assistantSegments);
                for (const segment of earlierFinalizedSegments) {
                    const segmentToolCalls = resolveSegmentToolCalls(
                        segment.toolCallIds,
                        desktopTurnMessages,
                    );
                    dispatch(write({
                        data: {
                            id: segment.messageId,
                            dbKey: segment.key,
                            dialogId,
                            content: segment.content,
                            role: "assistant",
                            isStreaming: false,
                            type: DataType.MSG,
                            ...(segmentToolCalls.length > 0 ? { tool_calls: segmentToolCalls } : {}),
                            ...desktopMessageMetadata,
                        },
                        customKey: segment.key,
                    }));
                }

                const { key: msgKey, messageId } = ensureAssistantMessageKeys();
                // 流内已执行工具的 provider（如 Cursor）：streaming 已通过 onTextDelta
                // 分段渲染了所有文本，每个工具到达时 finalize 了前一段。done 事件不需要
                // 用 result.content 覆盖——用 currentContent（最后一段的增量累积，可能
                // 为空如果最后是工具调用）。常规 provider 用 result.content。
                const lastSegmentContent = hasInlineExecutedToolCalls(streamResult)
                    ? (currentContent || "")
                    : (streamResult.content || currentContent || "");
                const segment = assistantSegments[assistantSegments.length - 1];
                segment.content = lastSegmentContent;
                dispatch(messageStreaming({
                    id: messageId,
                    dialogId,
                    dbKey: msgKey,
                    content: lastSegmentContent,
                    role: "assistant",
                    isStreaming: false,
                    ...desktopMessageMetadata,
                }));

                const lastSegmentToolCalls = segment
                    ? resolveSegmentToolCalls(segment.toolCallIds, desktopTurnMessages)
                    : [];

                await dispatch(messageStreamEnd({
                    finalContentBuffer: [
                        {
                            type: "text",
                            text: lastSegmentContent,
                        },
                    ],
                    totalUsage: streamResult.usage ?? undefined,
                    billingUsageRecords: streamResult.usageRecords,
                    messageId,
                    msgKey,
                    agentConfig,
                    dialogId,
                    dialogKey,
                    // 优先用本 turn 累计的 thinking SSE；为空时兜底 streamResult.reasoning_content
                    // （provider 在 SSE 流内累计返回的 reasoning_content）。
                    reasoningBuffer: reasoningBuffer || (typeof streamResult?.reasoning_content === "string" ? streamResult.reasoning_content : ""),
                    toolCalls: lastSegmentToolCalls,
                    // 把 provider 报告的 finish_reason 透传给 messageStreamEnd，
                    // 由 assembleFinalAssistantMessage 决定是否写进最终 Message。
                    finishReason: streamResult.finish_reason ?? undefined,
                    messageMetadata: desktopMessageMetadata,
                })).unwrap();
                remoteTransientMessageFinalized = true;
                if (!isUserTurn || !ownsDesktopTurn() || streamResult.finish_reason !== "stop" ||
                    (streamResult.stopReason && streamResult.stopReason !== "done") ||
                    streamResult.pendingInteraction || streamResult.hasPendingInteraction || streamResult.error ||
                    streamResult.emptyAssistantFallbackReason) {
                    return { usage: streamResult.usage ?? undefined };
                }
                desktopBatch = await admitDesktopBatch();
                if (!ownsDesktopTurn()) return { aborted: true };
                if (!desktopBatch.length) return { usage: streamResult.usage ?? undefined };
            }
            return { aborted: true };
        }

        const userInputText = extractAgentRunUserText(userInput);

        const explicitServerBase =
            asOptionalTrimmedString(args.serverBase) ?? null;
        const normalizedRequestedServerBase =
            explicitServerBase && normalizeServerOrigin(explicitServerBase);
        const normalizedCurrentServer = normalizeServerOrigin(
            currentServer,
        );
        // 对话已持久化的引用（loadSkill / 内置专职技能挂载）：异源裸代理读不到它们，
        // 会静默丢掉工具面与技能提示词，因此必须留在客户端循环执行。
        const turnDialogConfig =
            selectDialogConfigByKey(state, explicitDialogKey) ??
            selectCurrentDialogConfig(state);
        const turnDialogExtraReferences = Array.isArray(
            (turnDialogConfig as { extraReferences?: unknown } | null | undefined)
                ?.extraReferences,
        )
            ? (turnDialogConfig as { extraReferences: ReferenceItem[] }).extraReferences
            : [];
        const canProxyToExplicitServerBase = canProxyToExplicitServerBaseForTurn({
            userInput,
            runtimeOptions,
            dialogExtraReferences: turnDialogExtraReferences,
        });
        if (explicitServerBase && canProxyToExplicitServerBase) {
            if (
                normalizedRequestedServerBase &&
                normalizedCurrentServer &&
                normalizedRequestedServerBase === normalizedCurrentServer
            ) {
                // Same server as the current workspace; keep the UI-managed
                // chat/tool loop and let /api/chat hydrate redacted provider
                // credentials server-side when needed.
            } else {
                const token = selectIdentityToken(state);
                const authHeader = token ? `Bearer ${token}` : "";
                const rawMessages = selectAdmittedMessages(selectAllMsgs(state, dialogId));
                const visibleMessages = buildAgentViewMessages(
                    rawMessages as any,
                    agentConfig.dbKey,
                );
                const cleanedMessages = filterAndCleanMessages(visibleMessages);
                const { key: msgKey, messageId } = createDialogMessageKeyAndId(dialogId);
                remoteTransientMessageId = messageId;
                const remoteMessageMetadata = buildMessageMetadata(agentConfig);
                let accumulated = "";
                let totalTurnUsage: any = undefined;
                const buildRemoteAssistantMessage = () => ({
                    dialogId,
                    id: messageId,
                    dbKey: msgKey,
                    role: "assistant" as const,
                    content: accumulated,
                    ...remoteMessageMetadata,
                    userId: selectIdentityUserId(getState() as RootState),
                });

                // 服务器端 SSE 工具事件 → 前端 tool 卡片（与桌面 local runtime 分支同构）
                const remoteToolHandlers = createRemoteToolEventHandlers({
                    dialogKey,
                    dialogId,
                    dispatch,
                    messageMetadata: remoteMessageMetadata,
                });

                loopKey = `loop:${dialogId}`;
                dispatch(addActiveController({ messageId: loopKey, controller: loopController, dialogKey }));
                dispatch(messageStreaming({
                    id: messageId,
                    dialogId,
                    dbKey: msgKey,
                    content: "",
                    role: "assistant",
                    ...remoteMessageMetadata,
                }));

                const rejectRemoteStream = async (message: string) => {
                    if (accumulated.length > 0) {
                        await persistMessageWithFixedId(dispatch, buildRemoteAssistantMessage());
                    } else {
                        dispatch(removeTransientMessage(messageId));
                    }
                    // best-effort 清理 tool 行：保留已完成的，移除空占位，避免僵尸 streaming 状态
                    await persistRemoteToolMessagesAndCleanup(
                        dispatch,
                        remoteToolHandlers.activeToolMessages,
                    ).catch(() => {});
                    setLoopStopReason("error");
                    remoteTransientMessageFinalized = true;
                    return rejectWithValue(message);
                };

                const remoteRequestBody = JSON.stringify({
                    agentKey,
                    userInput: agentRunUserInput,
                    ...(Array.isArray(contextBlocks) && contextBlocks.length > 0
                        ? { contextBlocks }
                        : {}),
                    messages: serializeAgentRunMessages(cleanedMessages),
                    stream: true,
                    persistDialog: false,
                    clientDialogId: dialogId,
                    ...(explicitTarget ? { runtimeTarget: explicitTarget } : {}),
                    runtimeContext: {
                        surface: "web",
                        host: "browser",
                        runtime: "react",
                        entrypoint: "chat-dialog",
                        capabilities: ["streaming", "dialog-ui", "tool-cards"],
                    },
                    ...(runtimeOptions?.quickChatReasoningEffort
                        ? {
                              runtimeOptions: {
                                  quickChatReasoningEffort:
                                      runtimeOptions.quickChatReasoningEffort,
                              },
                          }
                        : {}),
                    ...(currentDialog?.spaceId ? { spaceId: currentDialog.spaceId } : {}),
                });
                const remoteRunUrl = `${explicitServerBase.replace(/\/+$/, "")}/api/agent/run`;
                const remoteRunInit = buildForegroundTurnAdmissionFetchInit({
                    body: remoteRequestBody,
                    headers: {
                        "Content-Type": "application/json",
                        Accept: "text/event-stream",
                        ...(authHeader ? { Authorization: authHeader } : {}),
                    },
                    signal: loopController.signal,
                });
                const remoteResponse = await performServerProxyFetchWithRetry({
                    execute: () => fetch(remoteRunUrl, remoteRunInit),
                    signal: loopController.signal,
                    // A keepalive POST may already have reached the server when
                    // the connection error surfaces; /api/agent/run stream turns
                    // are not idempotent, so never silently re-submit it.
                    retryNetworkErrors: remoteRunInit.keepalive !== true,
                    logPrefix: "[streamAgentChatTurn.remoteRun]",
                });

                if (!remoteResponse.ok) {
                    const errorText = await remoteResponse.text();
                    return await rejectRemoteStream(
                        errorText || `Remote agent run failed (${remoteResponse.status})`,
                    );
                }

                const reader = remoteResponse.body?.getReader();
                if (!reader) {
                    return await rejectRemoteStream("无法读取远端流式响应");
                }

                const decoder = new TextDecoder();
                const parseSSE = createSSEParser();
                const abortRemoteStream = async () => {
                    if (accumulated.length <= 0) {
                        await persistRemoteToolMessagesAndCleanup(
                            dispatch,
                            remoteToolHandlers.activeToolMessages,
                        ).catch(() => {});
                        return;
                    }
                    await persistMessageWithFixedId(dispatch, buildRemoteAssistantMessage());
                    await persistRemoteToolMessagesAndCleanup(
                        dispatch,
                        remoteToolHandlers.activeToolMessages,
                    ).catch(() => {});
                };

                try {
                    const result = await consumeAgentRunStream({
                        reader,
                        decoder,
                        parseChunk: (raw) => parseSSE(raw),
                        isAborted: () =>
                            loopController.signal.aborted || thunkApi.signal.aborted,
                        signal: loopController.signal,
                        onAbort: abortRemoteStream,
                        isDoneEvent: (payload) => payload?.type === "done",
                        onPayload: async (payload) => {
                            if (payload.type === "error") {
                                return { reject: payload.message || "远端 Agent 执行失败" };
                            }
                            if (payload.type === "action_gate" && payload.gate) {
                                // Block 2c: 服务端 run 的 gate → web 提交目标
                                //（带 Bearer token）；无 token 时通道按终态失败处理。
                                receiveActionGate(
                                    payload.gate,
                                    targetForRunKind("server-run", {
                                        server: explicitServerBase,
                                        token,
                                    }),
                                    dialogId,
                                );
                            }
                            if (payload.type === "agent_handoff") {
                                await patchDialogThreadMetadata(
                                    dispatch,
                                    dialogKey,
                                    payload.threadMetadata,
                                );
                                await patchDialogActiveAgent(
                                    dispatch,
                                    dialogKey,
                                    payload.agentKey,
                                );
                            }
                            // 工具事件投影成 tool 卡片（assistant_tool_calls / tool_result）
                            remoteToolHandlers.handleToolPayload(payload);
                            if ((payload.type === "text" || payload.type === "text_replace") && typeof payload.content === "string") {
                                accumulated = payload.type === "text_replace" ? payload.content : accumulated + payload.content;
                                dispatch(messageStreaming({
                                    id: messageId,
                                    dialogId,
                                    dbKey: msgKey,
                                    content: accumulated,
                                    role: "assistant",
                                    ...remoteMessageMetadata,
                                }));
                            }
                            if (payload.type === "done") {
                                totalTurnUsage = payload.usage;
                            }
                        },
                    });

                    if (result.outcome === "rejected") {
                        return await rejectRemoteStream(result.message);
                    }
                    if (result.outcome === "aborted") {
                        // onAbort 已完成清理/持久化;返回 abort 标记而非 undefined,
                        // quick-chat 才能把「取消」和「启动失败」区分开(见外层 catch)。
                        return { aborted: true };
                    }
                    if (result.outcome === "streamEnded") {
                        if (!result.sawDone) {
                            // 连接被静默中断:没有收到完成信号,视为异常终止,
                            // 保留已累积内容并标记错误,而不是当成完整回复落库。
                            dispatch(finalizeTransientMessageOnError({
                                id: messageId,
                                error: "远端 Agent 流式响应被中断,未收到完成信号",
                            }));
                            await persistRemoteToolMessagesAndCleanup(
                                dispatch,
                                remoteToolHandlers.activeToolMessages,
                            ).catch(() => {});
                            remoteTransientMessageFinalized = true;
                            setLoopStopReason("error");
                            return rejectWithValue(
                                "远端 Agent 流式响应被中断,未收到完成信号",
                            );
                        }
                        await persistMessageWithFixedId(dispatch, buildRemoteAssistantMessage());
                        await persistRemoteToolMessagesAndCleanup(
                            dispatch,
                            remoteToolHandlers.activeToolMessages,
                        );
                        remoteTransientMessageFinalized = true;
                    }
                } finally {
                    try {
                        await reader.cancel();
                    } catch {
                        // ignore
                    }
                    // 兜底：consumeAgentRunStream 抛非 abort/reject 异常时，确保
                    // 已 dispatch 的 tool 卡片不留下僵尸 isStreaming:true 状态。
                    // 正常路径已 clear，此处幂等空操作。
                    if (remoteToolHandlers.activeToolMessages.size > 0) {
                        await persistRemoteToolMessagesAndCleanup(
                            dispatch,
                            remoteToolHandlers.activeToolMessages,
                        ).catch(() => {});
                    }
                }

                return {
                    usage: totalTurnUsage ?? undefined,
                };
            }
        }

        // Shared turn tool context resolver: Single Source of Truth for mentions,
        // references and context pages across both server-owned admission and legacy client paths.
        const activeDialogConfig =
            selectDialogConfigByKey(getState(), dialogKey) ??
            selectDialogConfigByKey(getState(), explicitDialogKey) ??
            selectCurrentDialogConfig(getState()) ??
            currentDialog;

        const turnToolContext = await resolveTurnToolContext({
            agentConfig,
            dialogConfig: activeDialogConfig,
            userInput,
            state,
            dispatch,
            runtimeOptions,
            ephemeralReferences,
        });

        const mentionedTools = turnToolContext.mentionedToolNames;
        const normalizedReferences = turnToolContext.resolvedReferences ?? [];
        const referenceTools = turnToolContext.referencedTools ?? [];
        const contextTools = turnToolContext.contextTools ?? [];
        // 附件推导的工具子集（当前输入 + 已加载历史附件的 kind → 工具）。pendingFiles 只覆盖
        // 「本轮待发」，消息落库后就被清空；附件工具必须从消息 content 现推，这样后续轮次
        // （例如用户回「第二档」）照样看得见原子媒体工具。
        // inline-artifact agent 的短路在 mergeAgentToolsWithRuntime 内部（不是本调用点），
        // 所以这里加附件工具不会绕过该策略。
        const attachmentTools = turnToolContext.attachmentToolNames ?? [];
        const mergedContentCache = turnToolContext.mergedContentCache ?? new Map();

        logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-references-resolved", {
            referenceCount: normalizedReferences.length,
            referencedToolCount: referenceTools.length,
        });

        const agentConfigWithReferences: import("./buildSystemPrompt").AgentRuntimeConfig = {
            ...agentConfig,
            references: normalizedReferences,
            referencedTools: referenceTools,
            recommendedSkillTools: turnToolContext.recommendedSkillTools,
            recommendedSkillHints: turnToolContext.recommendedSkillHints,
            skillPromptPatches: turnToolContext.skillPromptPatches,
            skillPromptContributions: turnToolContext.skillPromptContributions,
        };

        // --- [新增] 提取本次 Handler 启动前的稳定历史消息 ID 集合 ---
        const initialRawMsgs = selectAdmittedMessages(selectAllMsgs(state, dialogId));
        const initialHistoryIds = new Set(initialRawMsgs.map((m: any) => m.id));

        // 4. 合并工具 (Base + Default + Context + Mentioned + Runtime) + 图片配置
        // Resolve account contributions from this turn's captured preference snapshot.
        const accountSkillRuntime = agentConfigWithReferences.runtimePromptAlreadyInMessages
            ? null
            : await resolveUserSkillRuntime(agentConfigWithReferences, accountPolicy);
        const agentConfigWithTools = resolveWebAgentRuntimeToolSurface(
            mergeAgentToolsWithRuntime(
                agentConfigWithReferences,
                [...contextTools, ...attachmentTools],
                mentionedTools,
                runtimeOptions,
                state,
                accountSkillRuntime,
                accountPolicy.systemBuiltinSkills,
            ),
            state,
        );
        let effectiveContextBlocks = contextBlocks;
        let agentConfigForCall = applyImageConfigRuntimeOverride(
            agentConfigWithTools,
            runtimeOptions,
        );
        const currentUserId = selectIdentityUserId(state);
        const dialogAgentMode = activeDialogConfig
            ? resolveDialogAgentMode(activeDialogConfig)
            : undefined;
        if (
            !isWebMcpTurnAllowed({
                currentUserId,
                agentConfig: agentConfigForCall as any,
                agentKey,
                dialogAgentMode,
            })
        ) {
            if (Array.isArray(agentConfigForCall.tools)) {
                agentConfigForCall = {
                    ...agentConfigForCall,
                    tools: stripMcpWebTools(agentConfigForCall.tools),
                };
            }
        } else {
            const mcpInjection = await resolveWebTurnMcpInjection({
                userId: currentUserId,
                token: selectIdentityToken(state),
                baseUrl: resolveToolBaseUrl(currentServer),
                agentKey,
                agentConfig: agentConfigForCall as any,
                dialogAgentMode,
                signal: loopController.signal,
            });
            if (mcpInjection.tools) {
                agentConfigForCall = {
                    ...agentConfigForCall,
                    tools: mcpInjection.tools,
                };
            }
            if (mcpInjection.directoryPrompt) {
                effectiveContextBlocks = [
                    ...(effectiveContextBlocks ?? []),
                    mcpInjection.directoryPrompt,
                ];
            }
        }

        const effectiveAgentConfig = agentConfigForCall;
        const initialImageGenerationState = resolveImageGenerationStreamingState(
            effectiveAgentConfig,
        );
        const streamingMessageMetadata = {
            ...buildMessageMetadata(agentConfigForCall),
            ...(initialImageGenerationState
                ? { imageGenerationState: initialImageGenerationState }
                : {}),
        };

        const isRespModel =
            resolveClientWire(
                resolveAgentCallPlan(agentConfigForCall as any, {}),
            ) === "responses";

        // 🔹 Response-style 模型：与 completions 一样走完整 Agent Loop
        if (isRespModel) {
            const maxExecutionTime = accountPolicy.maxExecutionTime;
            const MAX_TIME_MS = maxExecutionTime > 0 ? maxExecutionTime : 240_000;
            const startTime = Date.now();

            const staticContexts = await buildStaticContextsWithToolsPrewarm(
                state,
                dispatch,
                agentConfigForCall,
                currentDialog ?? undefined,
                mergedContentCache,
            );
            logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-static-context-ready", {
                model: agentConfigForCall.model,
                responseApi: true,
            });
            logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-post-static-entered", {
                responseApi: true,
            });

            let appendTempUserInput = true;
            let activeTurnUserMessageId: string | undefined = args.userMessageId;
            let currentParentMessageId = parentMessageId ?? undefined;
            const storedResponsesState = currentDialog?.responsesState;
            let responsesState = selectResponsesConversationState(
                storedResponsesState,
                agentConfigForCall,
            );
            if (storedResponsesState != null && !responsesState) {
                dispatch(
                    patch({
                        dbKey: dialogKey,
                        changes: { responsesState: null },
                    }),
                );
            }

            const w = typeof globalThis !== "undefined" && (globalThis as any).window ? (globalThis as any).window : null;
            if (w) w.__LOOP_STOP_REASON__ = null;

            loopKey = `loop:${dialogId}`;
            logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-active-controller-adding", {
                responseApi: true,
            });
            dispatch(addActiveController({ messageId: loopKey, controller: loopController, dialogKey }));
            logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-active-controller-added", {
                responseApi: true,
            });

            for (;;) {
                logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-loop-entered", {
                    responseApi: true,
                });
                const requestParentMessageId = currentParentMessageId;
                if (loopController.signal.aborted || thunkApi.signal.aborted) {
                    logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-loop-aborted-before-context", {
                        loopControllerAborted: loopController.signal.aborted,
                        thunkSignalAborted: thunkApi.signal.aborted,
                        responseApi: true,
                    });
                    if (w) w.__LOOP_STOP_REASON__ = "aborted";
                    return { aborted: true };
                }

                const loopState = getState() as RootState;
                const now = Date.now();
                if (now - startTime > MAX_TIME_MS) {
                    logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-loop-timeout-before-context", {
                        maxTimeMs: MAX_TIME_MS,
                        elapsedMs: now - startTime,
                        responseApi: true,
                    });
                    if (w) w.__LOOP_STOP_REASON__ = "timeout";
                    break;
                }

                const accessError = validateAccessAndBalance(
                    agentConfigForCall,
                    loopState,
                );
                if (accessError) {
                    const accessErrorReason = classifyQuickChatAccessError(accessError);
                    logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-access-error-before-context", {
                        hasAccessError: true,
                        reason: accessErrorReason,
                        responseApi: true,
                    });
                    if (quickChatPerfStartedAt && runtimeDialogKey && !modelRequestStarted) {
                        logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-access-error-finalized", {
                            reason: accessErrorReason,
                            responseApi: true,
                        });
                        await finalizeQuickChatAgentTurnFailure(
                            dispatch,
                            runtimeDialogKey,
                            agentKey,
                            new Error(accessError),
                        );
                    }
                    setLoopStopReason("error");
                    return rejectWithValue(accessError);
                }

                const willSkipDynamicContext = canUseQuickChatEmptyDynamicContexts(
                    quickChatPerfStartedAt,
                    userInput,
                    runtimeOptions,
                    currentDialog,
                    agentConfigForCall,
                );
                logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-dynamic-context-decision", {
                    hasRuntimeOptions: !!requestedRuntimeOptions,
                    isSimpleTextInput: isSimpleTextInput(userInput),
                    referenceKeyCount: currentDialog?.referenceKeys?.length ?? 0,
                    willSkipDynamicContext,
                    responseApi: true,
                });

                const dynamicContexts = willSkipDynamicContext
                    ? (logQuickChatPerfStage(
                        quickChatPerfStartedAt,
                        "stream-agent-dynamic-context-skipped",
                        {
                            reason: "simple-quick-chat-first-turn",
                            responseApi: true,
                        },
                    ), EMPTY_DYNAMIC_CONTEXTS)
                    : await buildDynamicContextsForTurn(
                        loopState,
                        dispatch,
                        agentConfigForCall,
                        userInput,
                        runtimeOptions,
                        mergedContentCache,
                        dialogKey,
                        quickChatPerfStartedAt,
                        serverBase,
                    );
                logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-dynamic-context-ready", {
                    responseApi: true,
                });
                const contexts = withRequestContextBlocks(
                    mergeContexts(staticContexts, dynamicContexts),
                    effectiveContextBlocks,
                );

                const rawMessages = selectAdmittedMessages(selectAllMsgs(loopState, dialogId));
                let visibleMessages = buildAgentViewMessages(
                    rawMessages as any,
                    agentConfigForCall.dbKey,
                );

                if (
                    appendTempUserInput &&
                    hasAgentRunUserInputContent(agentRunUserInput)
                ) {
                    if (!isLastMessageMatchingUserInput(visibleMessages, agentRunUserInput)) {
                        const tempId = `__tmp_user_${Date.now()}`;
                        visibleMessages = [
                            ...visibleMessages,
                            {
                                id: tempId,
                                dbKey: "",
                                role: "user",
                                content: agentRunUserInput,
                                thinkContent: "",
                                agentKey: agentConfigForCall.dbKey,
                                isStreaming: false,
                            } as any,
                        ];
                    }
                }

                const requestUserInput = snapshotUserBatchInput(selectAllMsgs(loopState, dialogId));
                const cleanedMessages = filterAndCleanMessages(visibleMessages);
                const ctxWindow =
                    resolveAgentContextWindow(agentConfigForCall);
                const messagesBeforeStrip = compressOldToolResults(cleanedMessages) as any[];
                const preprocessedResult = await stripImagePartsForTextOnlyAgent(
                    messagesBeforeStrip,
                    agentConfigForCall as any,
                );
                notifyOmittedImagesIfPresent({
                    downgraded: preprocessedResult.downgraded,
                    messagesBeforeStrip,
                    targetUserMessageId: activeTurnUserMessageId,
                });
                const { bodyData, fallbackBodyData, dynamicMessages, stableMessages } = await admitWebRequest({
                    contextWindow: ctxWindow,
                    signal: loopController.signal,
                    rescue: (availableHistoryTokens) => updateDialogSummaryAction({
                        dialogKey, force: true, reason: "budget_rescue", availableHistoryTokens,
                        contextWindow: ctxWindow, preserveLatestUserByProjection: true,
                    }, { ...turnThunkApi, signal: loopController.signal }),
                    build: async () => {
                        const summaryConfig = selectById(getState() as RootState, dialogKey) as DialogConfig | undefined;
                        const refreshedContexts = { ...contexts, dialogSummary: summaryConfig?.summary || null };
                        const processedMessages = projectSummaryHistory(preprocessedResult.messages as any[], summaryConfig?.summary, summaryConfig?.summarizedBeforeId);
                        let firstDynamicIdx = processedMessages.findIndex(
                            (m) => m.id && !initialHistoryIds.has(m.id),
                        );
                        if (firstDynamicIdx === -1) firstDynamicIdx = processedMessages.length;
                        let stableMessages = processedMessages.slice(0, firstDynamicIdx);
                        let dynamicMessages = processedMessages.slice(firstDynamicIdx);

                        const bodyData = generateRequestBody({
                            agentConfig: effectiveAgentConfig,
                            messages: dynamicMessages as any,
                            stableMessages: stableMessages as any,
                            userInput: userInputText,
                            contexts: refreshedContexts,
                            responsesState,
                        });
                        const fallbackBodyData = responsesState
                            ? generateRequestBody({
                                agentConfig: effectiveAgentConfig,
                                messages: dynamicMessages as any,
                                stableMessages: stableMessages as any,
                                userInput: userInputText,
                                contexts: refreshedContexts,
                                responsesState: null,
                            })
                            : undefined;
                        return { value: { bodyData, fallbackBodyData, dynamicMessages, stableMessages }, wireBodies: [buildResponsesRequestBodyWithTools(bodyData, agentConfigForCall), ...(fallbackBodyData ? [buildResponsesRequestBodyWithTools(fallbackBodyData, agentConfigForCall)] : [])] };
                    },
                });
                logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-model-request-starting", {
                    responseApi: true,
                    dynamicMessageCount: dynamicMessages.length,
                    stableMessageCount: stableMessages.length,
                });

                const meta: CompletionMeta = await dispatch(runPendingUserBatchRequest({
                    dialogKey, signal: loopController.signal, execution: batchExecution, requestUserInput, start: () => {
                    modelRequestStarted = true;
                    return sendOpenAIResponseRequest({
                    bodyData,
                    agentConfig: agentConfigForCall,
                    thunkApi: turnThunkApi,
                    dialogKey,
                    parentMessageId: currentParentMessageId,
                    messageMetadata: streamingMessageMetadata,
                    quickChatPerfStartedAt,
                    fallbackBodyData,
                    ...(agentConfigForCall.dbKey === PUBLIC_GPT_IMAGE_2_GENERATOR_AGENT_KEY ? {
                        currentReferenceImageUrls: extractImageUrlsFromMessages([{
                            role: "user",
                            content: activeTurnUserMessageId
                                ? rawMessages.find(message => message.role === "user" && message.id === activeTurnUserMessageId)?.content
                                : appendTempUserInput ? agentRunUserInput : undefined,
                        }] as Parameters<typeof extractImageUrlsFromMessages>[0]),
                    } : {}),
                    userMessageId: workMemoryUserMessageId(dialogId, activeTurnUserMessageId),
                }); }, })).unwrap();
                if (isTurnAborted()) return { aborted: true };
                if (!meta) throw new Error("Model request returned no result; reply did not complete");
                logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-model-request-finished", {
                    responseApi: true,
                    hasToolCalls: meta.hasToolCalls,
                    hasHandedOff: meta.hasHandedOff,
                    hasPendingInteraction: meta.hasPendingInteraction,
                });

                appendTempUserInput = false;
                currentParentMessageId = undefined;
                if (meta.responseId) {
                    responsesState = updateResponsesConversationState(
                        agentConfigForCall,
                        meta.responseId,
                    );
                    if (responsesState) {
                        dispatch(
                            patch({
                                dbKey: dialogKey,
                                changes: { responsesState },
                            }),
                        );
                    } else if (meta.responsesStateFallback) {
                        dispatch(
                            patch({
                                dbKey: dialogKey,
                                changes: { responsesState: null },
                            }),
                        );
                    }
                } else if (meta.responsesStateFallback) {
                    responsesState = null;
                    dispatch(
                        patch({
                            dbKey: dialogKey,
                            changes: { responsesState: null },
                        }),
                    );
                }
                totalTurnUsage = updateTotalUsage(totalTurnUsage, meta.usage);

                if (meta.hasHandedOff) {
                    if (!requestParentMessageId && meta.messageId) {
                        dispatch(removeTransientMessage(meta.messageId));
                    }
                    if (w) w.__LOOP_STOP_REASON__ = "handoff";
                    break;
                }

                if (meta.hasPendingInteraction) {
                    if (w) w.__LOOP_STOP_REASON__ = "pending";
                    break;
                }

                if (!loopController.signal.aborted && !thunkApi.signal.aborted) {
                    const admitted = await dispatch(admitPendingUserMessages({
                        dialogKey, signal: loopController.signal,
                    })).unwrap();
                    if (loopController.signal.aborted || thunkApi.signal.aborted) break;
                    if (admitted.length) {
                        activeTurnUserMessageId = admitted[admitted.length - 1].id;
                        continue;
                    }
                }

                const afterTurnState = getState() as RootState;
                const queuedMessages = selectPendingUserInputQueue(afterTurnState, dialogKey);
                if (queuedMessages.length > 0) {
                    const queuedText = queuedMessages[0];

                    const currentDialogConfig =
                        selectDialogConfigByKey(afterTurnState, dialogKey) ??
                        selectCurrentDialogConfig(afterTurnState);
                    if (!currentDialogConfig) {
                        dispatch(clearPendingUserInputQueue({ dialogKey }));
                        break;
                    }
                    const persisted = await dispatch(
                        prepareAndPersistUserMessage({
                            userInput: queuedText,
                            dialogConfig: currentDialogConfig,
                        })
                    ).unwrap();
                    dispatch(dequeueUserInput({ dialogKey }));
                    activeTurnUserMessageId = (persisted as any)?.id;
                    continue;
                }

                if (!meta.hasToolCalls) {
                    if (w) w.__LOOP_STOP_REASON__ = "done";
                    break;
                }
            }

            return {
                usage: totalTurnUsage ?? undefined,
            };
        }

        // 🔹 Completions-style 模型：Agent Loop
        const maxExecutionTime = accountPolicy.maxExecutionTime;

        const MAX_TIME_MS = maxExecutionTime > 0 ? maxExecutionTime : 240_000;
        const startTime = Date.now();

        // 🚀 优化：在 Loop 外构建静态上下文（只执行一次）
        // 静态上下文包含：botInstructions、botKnowledge、spaceContext、userGlobalPrompt
        // 这些内容在 Loop 期间是稳定的，不需要每轮重新构建
        // 同时预热 prepareTools 缓存，避免首 token 前再付 schema 翻译/克隆成本
        const staticContexts = await buildStaticContextsWithToolsPrewarm(
            state,
            dispatch,
            agentConfigForCall,
            currentDialog ?? undefined,
            mergedContentCache,
        );
        logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-static-context-ready", {
            model: agentConfigForCall.model,
            responseApi: false,
        });
        logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-post-static-entered", {
            responseApi: false,
        });

        let appendTempUserInput = true;
        let activeTurnUserMessageId: string | undefined = args.userMessageId;
        let currentParentMessageId = parentMessageId ?? undefined;

        const w = typeof globalThis !== "undefined" && (globalThis as any).window ? (globalThis as any).window : null;
        if (w) w.__LOOP_STOP_REASON__ = null;

        if (!isRespModel) {
            loopKey = `loop:${dialogId}`;
            logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-active-controller-adding", {
                responseApi: false,
            });
            dispatch(addActiveController({ messageId: loopKey, controller: loopController, dialogKey }));
            logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-active-controller-added", {
                responseApi: false,
            });
        }

        for (;;) {
            logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-loop-entered", {
                responseApi: false,
            });
            const requestParentMessageId = currentParentMessageId;
            // 每轮开始前检查是否已中止
            if (loopController.signal.aborted || thunkApi.signal.aborted) {
                logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-loop-aborted-before-context", {
                    loopControllerAborted: loopController.signal.aborted,
                    thunkSignalAborted: thunkApi.signal.aborted,
                    responseApi: false,
                });
                if (w) w.__LOOP_STOP_REASON__ = "aborted";
                return { aborted: true };
            }

            const loopState = getState() as RootState;
            const now = Date.now();
            if (now - startTime > MAX_TIME_MS) {
                logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-loop-timeout-before-context", {
                    maxTimeMs: MAX_TIME_MS,
                    elapsedMs: now - startTime,
                    responseApi: false,
                });
                if (w) w.__LOOP_STOP_REASON__ = "timeout";
                break;
            }

            // 每轮检查权限 & 余额
            const accessError = validateAccessAndBalance(
                agentConfigForCall,
                loopState,
            );
            if (accessError) {
                const accessErrorReason = classifyQuickChatAccessError(accessError);
                logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-access-error-before-context", {
                    hasAccessError: true,
                    reason: accessErrorReason,
                    responseApi: false,
                });
                if (quickChatPerfStartedAt && runtimeDialogKey && !modelRequestStarted) {
                    logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-access-error-finalized", {
                        reason: accessErrorReason,
                        responseApi: false,
                    });
                    await finalizeQuickChatAgentTurnFailure(
                        dispatch,
                        runtimeDialogKey,
                        agentKey,
                        new Error(accessError),
                    );
                }
                setLoopStopReason("error");
                return rejectWithValue(accessError);
            }

            const willSkipDynamicContext = canUseQuickChatEmptyDynamicContexts(
                quickChatPerfStartedAt,
                userInput,
                runtimeOptions,
                currentDialog,
                agentConfigForCall,
            );
            logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-dynamic-context-decision", {
                hasRuntimeOptions: !!requestedRuntimeOptions,
                isSimpleTextInput: isSimpleTextInput(userInput),
                referenceKeyCount: currentDialog?.referenceKeys?.length ?? 0,
                willSkipDynamicContext,
                responseApi: false,
            });

            // 🚀 优化：每轮只构建动态上下文（currentInput、history、editingContext、dialogSummary）
            const dynamicContexts = willSkipDynamicContext
                ? (logQuickChatPerfStage(
                    quickChatPerfStartedAt,
                    "stream-agent-dynamic-context-skipped",
                    {
                        reason: "simple-quick-chat-first-turn",
                        responseApi: false,
                    },
                ), EMPTY_DYNAMIC_CONTEXTS)
                : await buildDynamicContextsForTurn(
                    loopState,
                    dispatch,
                    agentConfigForCall,
                    userInput,
                    runtimeOptions,
                    mergedContentCache,
                    dialogKey,
                    quickChatPerfStartedAt,
                    serverBase,
                );
            logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-dynamic-context-ready", {
                responseApi: false,
            });

            // 合并静态和动态上下文
            const contexts = withRequestContextBlocks(
                mergeContexts(staticContexts, dynamicContexts),
                effectiveContextBlocks,
            );

            const rawMessages = selectAdmittedMessages(selectAllMsgs(loopState, dialogId));
            let visibleMessages = buildAgentViewMessages(
                rawMessages as any,
                agentConfigForCall.dbKey,
            );

            if (
                appendTempUserInput &&
                hasAgentRunUserInputContent(agentRunUserInput)
            ) {
                if (!isLastMessageMatchingUserInput(visibleMessages, agentRunUserInput)) {
                    const tempId = `__tmp_user_${Date.now()}`;
                    visibleMessages = [
                        ...visibleMessages,
                        {
                            id: tempId,
                            dbKey: "",
                            role: "user",
                            content: agentRunUserInput,
                            thinkContent: "",
                            agentKey: agentConfigForCall.dbKey,
                            isStreaming: false,
                        } as any,
                    ];
                }
            }

            const requestUserInput = snapshotUserBatchInput(selectAllMsgs(loopState, dialogId));
            const cleanedMessages = filterAndCleanMessages(visibleMessages);
            const ctxWindow =
                resolveAgentContextWindow(agentConfigForCall);

            const messagesBeforeStrip = compressOldToolResults(cleanedMessages) as any[];
            const preprocessedResult = await stripImagePartsForTextOnlyAgent(
                messagesBeforeStrip,
                agentConfigForCall as any,
            );
            notifyOmittedImagesIfPresent({
                downgraded: preprocessedResult.downgraded,
                messagesBeforeStrip,
                targetUserMessageId: activeTurnUserMessageId,
            });
            const { bodyData, dynamicMessages, stableMessages } = await admitWebRequest({
                contextWindow: ctxWindow,
                signal: loopController.signal,
                rescue: (availableHistoryTokens) => updateDialogSummaryAction({
                    dialogKey, force: true, reason: "budget_rescue", availableHistoryTokens,
                    contextWindow: ctxWindow, preserveLatestUserByProjection: true,
                }, { ...turnThunkApi, signal: loopController.signal }),
                build: async () => {
                    const summaryConfig = selectById(getState() as RootState, dialogKey) as DialogConfig | undefined;
                    const refreshedContexts = { ...contexts, dialogSummary: summaryConfig?.summary || null };
                    const processedMessages = projectSummaryHistory(preprocessedResult.messages as any[], summaryConfig?.summary, summaryConfig?.summarizedBeforeId);
                    let firstDynamicIdx = processedMessages.findIndex(
                        (m) => m.id && !initialHistoryIds.has(m.id),
                    );
                    if (firstDynamicIdx === -1) firstDynamicIdx = processedMessages.length;
                    let stableMessages = processedMessages.slice(0, firstDynamicIdx);
                    let dynamicMessages = processedMessages.slice(firstDynamicIdx);

                    const bodyData = generateRequestBody({
                        agentConfig: effectiveAgentConfig,
                        messages: dynamicMessages as any,
                        stableMessages: stableMessages as any,
                        userInput: userInputText,
                        contexts: refreshedContexts,
                    });
                    // Inline custom-provider images before estimating; the transport's
                    // identical pass is then a no-op for the resulting data URIs.
                    const finalBody = await inlineImageUrlsForCustomProvider(
                        buildFinalCompletionsRequestBody(bodyData, agentConfigForCall,
                            shouldDisableQuickChatToolsForDirectAnswer(quickChatPerfStartedAt, userInput, runtimeOptions, currentDialog)),
                        { shouldInline: shouldInlineImageUrlsForAgent(agentConfigForCall),
                            serverUrl: currentServer, signal: loopController.signal },
                    );
                    return { value: { bodyData: finalBody, dynamicMessages, stableMessages }, wireBodies: [buildEmptyCompletionRepairBody(finalBody)] };
                },
            });
            logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-model-request-starting", {
                responseApi: false,
                dynamicMessageCount: dynamicMessages.length,
                stableMessageCount: stableMessages.length,
            });

            const disableToolsForThisRequest =
                shouldDisableQuickChatToolsForDirectAnswer(
                    quickChatPerfStartedAt,
                    userInput,
                    runtimeOptions,
                    currentDialog,
                );
            if (disableToolsForThisRequest) {
                logQuickChatPerfStage(
                    quickChatPerfStartedAt,
                    "stream-agent-tools-disabled-for-direct-answer",
                    {
                        responseApi: false,
                        toolCount: Array.isArray(agentConfigForCall.tools)
                            ? agentConfigForCall.tools.length
                            : 0,
                    },
                );
            }

            const meta: CompletionMeta = await dispatch(runPendingUserBatchRequest({
                    dialogKey, signal: loopController.signal, execution: batchExecution, requestUserInput, start: () => {
                    modelRequestStarted = true;
                    return sendOpenAICompletionsRequest({
                bodyData,
                agentConfig: agentConfigForCall,
                thunkApi: turnThunkApi,
                dialogKey,
                parentMessageId: currentParentMessageId,
                messageMetadata: streamingMessageMetadata,
                disableToolsForThisRequest,
                quickChatPerfStartedAt,
                userMessageId: workMemoryUserMessageId(dialogId, activeTurnUserMessageId),
                }); }, })).unwrap();
                if (isTurnAborted()) return { aborted: true };
                if (!meta) throw new Error("Model request returned no result; reply did not complete");
            logQuickChatPerfStage(quickChatPerfStartedAt, "stream-agent-model-request-finished", {
                responseApi: false,
                hasToolCalls: meta.hasToolCalls,
                hasHandedOff: meta.hasHandedOff,
                hasPendingInteraction: meta.hasPendingInteraction,
            });

            appendTempUserInput = false;
            currentParentMessageId = undefined;
            totalTurnUsage = updateTotalUsage(totalTurnUsage, meta.usage);

            // handoff（例如 runStreamingAgent）：当前 Agent 停止，后续由子 Agent 自动续跑
            if (meta.hasHandedOff) {
                if (!requestParentMessageId && meta.messageId) {
                    dispatch(removeTransientMessage(meta.messageId));
                }
                if (w) w.__LOOP_STOP_REASON__ = "handoff";
                break;
            }

            if (meta.hasPendingInteraction) {
                if (w) w.__LOOP_STOP_REASON__ = "pending";
                break;
            }

            // 检查是否有用户在 loop 期间发送的排队消息
            if (!loopController.signal.aborted && !thunkApi.signal.aborted) {
                const admitted = await dispatch(admitPendingUserMessages({
                    dialogKey, signal: loopController.signal,
                })).unwrap();
                if (loopController.signal.aborted || thunkApi.signal.aborted) break;
                if (admitted.length) {
                    activeTurnUserMessageId = admitted[admitted.length - 1].id;
                    continue;
                }
            }

            const afterTurnState = getState() as RootState;
            const queuedMessages = selectPendingUserInputQueue(afterTurnState, dialogKey);
            if (queuedMessages.length > 0) {
                const queuedText = queuedMessages[0];

                const currentDialogConfig =
                    selectDialogConfigByKey(afterTurnState, dialogKey) ??
                    selectCurrentDialogConfig(afterTurnState);
                if (!currentDialogConfig) {
                    // 对话已切换/销毁，无法持久化；清空队列并终止 loop，避免死循环重试
                    dispatch(clearPendingUserInputQueue({ dialogKey }));
                    break;
                }
                const persisted = await dispatch(
                    prepareAndPersistUserMessage({
                        userInput: queuedText,
                        dialogConfig: currentDialogConfig,
                    })
                ).unwrap();
                // 持久化成功后再出队，避免 persist 失败时丢消息
                dispatch(dequeueUserInput({ dialogKey }));
                activeTurnUserMessageId = (persisted as any)?.id;
                // 用户消息已持久化到 DB，下一轮 selectAllMsgs 会自动包含它
                // 不设置 appendTempUserInput，直接继续下一轮
                continue;
            }

            if (!meta.hasToolCalls) {
                if (w) w.__LOOP_STOP_REASON__ = "done";
                break;
            }

            // 否则：存在 tool_calls 且没有 handoff / pending，基于新的 history 继续下一轮
        }

        if (isTurnAborted()) return { aborted: true };
        if (!modelRequestStarted) throw new Error("Model request did not start; reply did not complete");
        return {
            usage: totalTurnUsage ?? undefined,
        };
    } catch (error: any) {
        if (isTurnAborted(error)) {
            turnAborted = true;
            if (remoteTransientMessageId && !remoteTransientMessageFinalized) {
                dispatch(removeTransientMessage(remoteTransientMessageId));
                remoteTransientMessageFinalized = true;
            }
            const w =
                typeof globalThis !== "undefined" && (globalThis as any).window
                    ? (globalThis as any).window
                    : null;
            if (w) w.__LOOP_STOP_REASON__ = "aborted";
            // 返回 abort 标记而不是 undefined:quick-chat 的 handleSendMessageAction
            // 把 undefined 当「启动失败」写错误文案,abort(含竞态取消)不是失败,
            // 必须能被区分(见 handleSendMessageAction 的 startup-failure 分支)。
            return { aborted: true };
        }
        console.error(
            `Error in streamAgentChatTurn for [${agentKey}]:`,
            error,
        );
        if (remoteTransientMessageId && !remoteTransientMessageFinalized) {
            // Keep partial streamed content visible with an error marker;
            // only empty transients get removed.
            dispatch(finalizeTransientMessageOnError({
                id: remoteTransientMessageId,
                error: toErrorMessage(error),
            }));
            remoteTransientMessageFinalized = true;
            setLoopStopReason("error");
        }
        if (
            quickChatPerfStartedAt &&
            runtimeDialogKey &&
            !modelRequestStarted &&
            !remoteTransientMessageId
        ) {
            await finalizeQuickChatAgentTurnFailure(
                dispatch,
                runtimeDialogKey,
                agentKey,
                error,
            );
        } else if (!isTurnAborted(error)) {
            setLoopStopReason("error");
        }

        if (
            error instanceof DirectApiKeyResolutionError ||
            error?.kind === "credential_missing"
        ) {
            return rejectWithValue({
                kind: "credential_missing",
                credentialRef: error.credentialRef,
                message: error.message,
            });
        }

        return rejectWithValue(
            error?.message ||
            "An unexpected error occurred in streamAgentChatTurn.",
        );
    } finally {
        batchExecution.dispose();
        clearGateTurn(secretGateTurnId);
        for (const id of secretGateAnchors) dispatch(removeTransientMessage(id));
        clearDialogTurnPhase({ dialogKey: runtimeDialogKey ?? undefined, turnId: turnPhaseTurnId ?? undefined });
        if (loopKey && runtimeDialogKey) {
            dispatch(removeActiveController({ messageId: loopKey, dialogKey: runtimeDialogKey }));
        } else if (loopKey) {
            dispatch(removeActiveController(loopKey));
        }
        // Queue lifecycle on turn end:
        //   - aborted: the user stopped the turn → abandon queued follow-ups.
        //   - otherwise: do NOT clear the queue here. The chat queue adapter
        //     (chatQueueReduxAdapter) is responsible for draining queued
        //     follow-ups after a clean turn end, or preserving them on
        //     failure. Clearing here used to drop every message the user
        //     queued while the agent was replying the moment the reply
        //     finished — which defeated the whole "queue while busy" feature.
        if (turnAborted) {
            dispatch(clearPendingUserInputQueue(runtimeDialogKey ? { dialogKey: runtimeDialogKey } : undefined));
        }
        // Run-overlay turn-end broadcast removed: the live run dock + background
        // run-completion wake channel already surface run progress; agents can
        // still query the full run set on demand via controlAgentRun(list).
        // Notify the cross-platform queue core that this turn ended. The
        // adapter (if registered in the store's thunk extra) will emit a
        // drain-ready event when the queue is non-empty and the turn ended
        // cleanly, and dispatch a continuation send. Stores without an adapter
        // (e.g. tests) simply ignore this no-op thunk.
        if (runtimeDialogKey) {
            dispatch(runChatQueueTurnEnd({
                dialogKey: runtimeDialogKey,
                ok: !turnAborted,
                aborted: turnAborted,
            }) as any);
        }
        thunkApi.signal.removeEventListener("abort", onAbort);
    }
};
