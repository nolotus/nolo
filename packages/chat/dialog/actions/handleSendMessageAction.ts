import { isLevelNotFoundError } from "database/levelNotFoundError";
import { selectPendingUserMessages } from "chat/messages/pendingUserMessages";
import { extractErrorDiagnostics } from "../../../ai/chat/errorDiagnostics";
// 文件路径: chat/dialog/actions/handleSendMessageAction.ts

import type { RootState } from "app/store";
import type { AgentRuntimeOptions } from "ai/agent/types";
import {
    messageStreamEnd,
    clearHistoryErrorAfterSuccessfulSend,
    prepareAndPersistUserMessage,
    admitPendingUserMessages,
    selectAllMsgs,
} from "chat/messages/messageSlice";
import type { MessageErrorMeta } from "chat/messages/types";
import { streamAgentChatTurn } from "ai/agent/agentSlice";
import {
    canRunServerOwnedWebForegroundTurn,
    runServerOwnedWebForegroundTurn,
} from "ai/agent/serverOwnedWebForegroundTurn";
import {
  parseSkillSlashReference,
  resolveSkillSlashUserPrompt,
} from "../../../agent-runtime/skillSlashReference";
import { loadSkillFunc, type LoadSkillToolArgs } from "../../../ai/tools/loadSkillTool";
import { readAndWait, selectById } from "database/dbSlice";
import type { DialogConfig, ReferenceItem } from "app-contracts/types";
import { readDialogProjectId } from "chat/web/desktopFolderProjects";
import { projectContextForDialog } from "chat/web/projectContext";
import { createDialogMessageKeyAndId, dialogMessageKey } from "database/keys";
import { extractCustomId } from "core/prefix";
import { isAbortError } from "core/abortError";
import { waitForAbortableDelay } from "core/abortableDelay";
import { resolveHandleSendMessageContext } from "./handleSendMessageResolver";
import {
    buildSendErrorMessageMarkdown,
    parseSendError,
} from "./parseOAuthError";
import {
    addActiveController,
    getActiveDialogKey,
    removeActiveController,
} from "../dialogRuntimeStore";
import {
    isCredentialMissingError,
    promptDesktopCredentialRefill,
    resetPromptedCredentialRefsOnUserSend,
} from "app/utils/desktopCredentialRefillGate";

export interface HandleSendMessageArgs {
    userInput?: string | any[];
    dialogKey?: string;
    /** Stable identity of an already-admitted card action's user message. */
    userMessageId?: string;
    runtimeOptions?: AgentRuntimeOptions;
    rnAdmission?: {
        target?: NonNullable<AgentRuntimeOptions["runtimeTarget"]>;
        requestedWorkspacePath?: string;
        onAccepted?: () => void;
    };
    /** 可选：本轮显式指定要调用的 Agent ID（来自 @mention） */
    targetAgentKey?: string;
    quickChatPerfStartedAt?: number;
    /** 是否重试失败的 agent 轮次（跳过持久化用户消息） */
    isRetry?: boolean;
    /** 重试的目标失败消息 ID（用于精确向上查找该失败轮对应的用户输入） */
    retryMessageId?: string;
}

interface HandleSendMessageThunkApi {
    dispatch: any;
    getState: () => RootState;
    rejectWithValue: (value: unknown) => unknown;
    extra?: unknown;
}

const getDialogConfig = (
    state: RootState,
    dialogKey?: string
): DialogConfig | null => {
    const resolvedDialogKey = dialogKey ?? getActiveDialogKey();
    if (!resolvedDialogKey) return null;

    const dialog = selectById(state, resolvedDialogKey) as DialogConfig | null;
    return dialog ?? null;
};

const ensureDialogConfig = async (
    dispatch: any,
    getState: () => RootState,
    dialogKey?: string
): Promise<DialogConfig | null> => {
    const state = getState();
    const resolvedDialogKey = dialogKey ?? getActiveDialogKey();
    if (!resolvedDialogKey) return null;

    try {
        const existingDialog = getDialogConfig(state, resolvedDialogKey);
        if (
            existingDialog &&
            Array.isArray(existingDialog.agentKeys) &&
            existingDialog.agentKeys.length > 0
        ) {
            return existingDialog;
        }

        const persistedDialog = (await dispatch(readAndWait(resolvedDialogKey)).unwrap()) as DialogConfig;
        if (persistedDialog) return persistedDialog;

        return existingDialog;
    } catch {
        return getDialogConfig(getState(), resolvedDialogKey);
    }
};

const logQuickChatPerfStage = (
    startedAt: number | undefined,
    stage: string,
    details: Record<string, unknown> = {}
) => {
    if (!startedAt) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    console.info("[QuickChatPerf]", {
        stage,
        elapsedMs: now - startedAt,
        ...(typeof performance !== "undefined" ? { atMs: now } : {}),
        ...details,
    });
};

/**
 * 按对话意图动态拉取浏览上下文能力包，拼接成隐式前缀。
 * 仅桌面端浏览器窗口开着且消息涉及浏览内容时才附带。
 * 能力包架构：url-tracker 默认，text-extractor/video-meta 按意图挂载。
 */
const resolveBrowseContextPrefix = async (message: string): Promise<string> => {
    try {
        // 渲染进程没有 process.env；用 location 判断是否桌面内嵌服务器（127.0.0.1:3233）
        if (typeof window === "undefined" || typeof location === "undefined") return "";
        if (typeof process !== "undefined" && (process.env?.NODE_ENV === "test" || process.env?.BUN_TEST)) return "";
        const host = location.hostname;
        if (host !== "127.0.0.1" && host !== "localhost") return "";
        if (typeof fetch !== "function" || typeof AbortSignal?.timeout !== "function") return "";
        const response = await fetch("/api/desktop/browse-context", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ message }),
            signal: AbortSignal.timeout(2000),
        });
        if (!response.ok) return "";
        const payload = (await response.json()) as {
            context: { url: string; title: string; textSnippet?: string } | null;
            capabilities: string[];
        };
        if (!payload.context || !payload.context.url) return "";
        const ctx = payload.context;
        const parts = [`[当前浏览上下文]`, `URL: ${ctx.url}`, `标题: ${ctx.title}`];
        if (ctx.textSnippet) parts.push(`摘要: ${ctx.textSnippet.slice(0, 2000)}`);
        return parts.join("\n");
    } catch {
        return "";
    }
};

const finalizeQuickChatStreamStartupFailure = async (
    dispatch: any,
    dialogConfig: DialogConfig,
    agentKey: string,
) => {
    const dialogKey = dialogConfig.dbKey;
    const dialogId = dialogConfig.id ?? (dialogKey ? extractCustomId(dialogKey) : "");
    const { key: msgKey, messageId } = createDialogMessageKeyAndId(dialogId);

    await dispatch(
        messageStreamEnd({
            finalContentBuffer: [
                {
                    type: "text",
                    text: "[错误: 未能启动模型回复，请重试。]",
                },
            ],
            totalUsage: null,
            msgKey,
            agentConfig: {
                dbKey: agentKey,
            },
            dialogId,
            dialogKey: dialogKey ?? "",
            messageId,
            reasoningBuffer: "",
        })
    ).unwrap?.();
};

/**
 * 发送失败时把错误写进对话流（作为一条 assistant 错误消息），
 * 让用户可以直接在对话里看到并操作（例如点击验证链接或手动重试），
 * 同时携带结构化的 errorMeta 元数据。
 */
const finalizeSendFailureInDialog = async (
    dispatch: any,
    dialogConfig: DialogConfig,
    agentKey: string,
    errorInput: unknown,
) => {
    const dialogKey = dialogConfig.dbKey;
    const dialogId = dialogConfig.id ?? (dialogKey ? extractCustomId(dialogKey) : "");
    const { key: msgKey, messageId } = createDialogMessageKeyAndId(dialogId);

    const parsed = parseSendError(errorInput);
    const diagnostics = extractErrorDiagnostics(errorInput);
    const errorMeta: MessageErrorMeta = {
        ...(diagnostics ? { diagnostics } : {}),
        kind: parsed.kind,
        retryable: parsed.retryable,
        stage: parsed.stage,
        summary: parsed.summary,
        actionHint: parsed.actionHint,
        // 上下文超窗 / 内容过大时带上结构化动作（review 修复 2）：
        // 没有这个字段，SendErrorCard 的 compact-and-retry / new-dialog /
        // switch-model 三枚按钮永远不会出现，用户只剩一行文本提示。
        // 其余 kind 不设 → 卡片只渲染重试。
        ...(parsed.actions ? { actions: parsed.actions } : {}),
        validationUrl: parsed.validationUrl,
        validationLinkText: parsed.validationLinkText,
        extraLinks: parsed.extraLinks,
        fallbackText: parsed.fallbackText,
        rawError: parsed.fallbackText,
    };

    await dispatch(
        messageStreamEnd({
            finalContentBuffer: [
                {
                    type: "text",
                    text: buildSendErrorMessageMarkdown(parsed),
                },
            ],
            totalUsage: null,
            msgKey,
            agentConfig: {
                dbKey: agentKey,
            },
            dialogId,
            dialogKey: dialogKey ?? "",
            messageId,
            reasoningBuffer: "",
            messageMetadata: {
                errorMeta,
            },
        })
    ).unwrap?.();
};

/**
 * 发送用户消息（当前对话）：
 * - 支持 runtimeOptions：用于为当前轮次额外注入工具 / 编辑上下文
 * - 支持 targetAgentKey：本轮可显式指定要调用的 Agent（例如通过 @mention）
 * - 支持 isRetry：重跑失败轮次且不重复落用户消息
 * - 默认行为不变：老调用只传 userInput 仍然有效
 */
export const handleSendMessageAction = async (
    args: HandleSendMessageArgs,
    thunkApi: HandleSendMessageThunkApi
) => {
    const { dispatch, getState, rejectWithValue } = thunkApi;
    // 用户主动发起新一轮消息 = 明确的「我要再试一次」信号。清空「已弹过」
    // 记录，否则桌面端常驻进程里，用户误点一次取消后同一 ref 永久静默。
    resetPromptedCredentialRefsOnUserSend();
    // 提升到 try 外声明，catch 分支需要读取（用于把失败写进对话流）。
    let dialogConfig: DialogConfig | null = null;
    let agentKeyToUse: string | undefined;
    try {
        logQuickChatPerfStage(args.quickChatPerfStartedAt, "handle-send-message-entered", {
            dialogKey: args.dialogKey ?? null,
        });
        dialogConfig = await ensureDialogConfig(dispatch, getState, args.dialogKey);
        if (!dialogConfig) {
            throw new Error(
                "handleSendMessage: Dialog configuration is missing."
            );
        }
        logQuickChatPerfStage(args.quickChatPerfStartedAt, "handle-send-message-dialog-ready", {
            dialogKey: dialogConfig.dbKey,
            agentCount: dialogConfig.agentKeys?.length ?? 0,
        });

        if (args.userMessageId) {
            const db = (thunkApi.extra as import("app/store").AppExtra | undefined)?.db;
            if (!db) throw new Error("Cannot check the user message dedupe key without the local database");
            const dialogId = dialogConfig.id ?? extractCustomId(dialogConfig.dbKey ?? "");
            const existing = await db.get(dialogMessageKey(dialogId, args.userMessageId)).catch((error: unknown) => {
                if (!isLevelNotFoundError(error)) throw error;
                return undefined;
            });
            if (existing) return;
        }

        const clearHistoryBannerAfterSend = () => {
            const dialogId = dialogConfig?.id ?? (dialogConfig?.dbKey ? extractCustomId(dialogConfig.dbKey) : undefined);
            if (dialogId) clearHistoryErrorAfterSuccessfulSend(getState(), dialogId);
        };
        let effectiveRawUserInput = args.userInput;
        let turnUserMessageId: string | undefined;

        // 步骤 1: 准备并持久化用户的消息（重试模式下跳过持久化）
        if (args.isRetry) {
            // 重试模式：若调用方未显式传入 userInput，则在消息历史中查找对应的 user 消息
            if (!effectiveRawUserInput) {
                const dialogId = dialogConfig.id ?? (dialogConfig.dbKey ? extractCustomId(dialogConfig.dbKey) : "");
                const state = getState();
                try {
                    const messages = selectAllMsgs(state as any, dialogId) as any[];
                    if (Array.isArray(messages) && messages.length > 0) {
                        let targetIndex = messages.length - 1;
                        if (args.retryMessageId) {
                            const foundIdx = messages.findIndex((m) => m?.id === args.retryMessageId);
                            if (foundIdx >= 0) {
                                targetIndex = foundIdx;
                            }
                        }
                        // 从 targetIndex 往前（向上）查找最近一条 user 消息
                        for (let i = targetIndex; i >= 0; i--) {
                            const m = messages[i];
                            if (m?.role === "user" && m.content) {
                                effectiveRawUserInput = m.content;
                                break;
                            }
                        }
                    }
                } catch {
                    // best-effort history lookup
                }
            }

            // 若依然未找到任何可重试的用户输入，直接退出，绝不 dispatch 空文本
            if (
                !effectiveRawUserInput ||
                (typeof effectiveRawUserInput === "string" && !effectiveRawUserInput.trim()) ||
                (Array.isArray(effectiveRawUserInput) && effectiveRawUserInput.length === 0)
            ) {
                console.warn("[handleSendMessage] isRetry: No preceding user message found to retry.");
                return rejectWithValue("未找到可重试的用户输入");
            }
        }
        const persistUserMessage = async (dialogConfig: DialogConfig) => {
            // Explicit user send is also the recovery boundary after reload/stop.
            // It admits saved pending identities without preparing them again.
            const pendingHistory = selectAllMsgs(getState() as any, dialogConfig.id ?? extractCustomId(dialogConfig.dbKey ?? ""));
            if (selectPendingUserMessages(pendingHistory ?? []).length || pendingHistory?.some(message => message.metadata?.userBatchPhase === "admitted")) {
                await dispatch(admitPendingUserMessages({ dialogKey: dialogConfig.dbKey ?? args.dialogKey ?? dialogConfig.id, resumeUnrequested: true })).unwrap();
            }
            const persistedUserMessage = await dispatch(
                prepareAndPersistUserMessage({
                    userInput: (args.userInput ?? "") as string,
                    userMessageId: args.userMessageId,
                    dialogConfig,
                })
            ).unwrap();
            turnUserMessageId = persistedUserMessage?.id;
            logQuickChatPerfStage(args.quickChatPerfStartedAt, "handle-send-message-user-persisted", {
                dialogKey: dialogConfig.dbKey,
            });
        };
        if (!args.isRetry && !args.rnAdmission) await persistUserMessage(dialogConfig);

        // 步骤 2: 计算本轮要实际调用的 agentKey
        const selectedRuntimeTarget = args.rnAdmission?.target ?? dialogConfig.runtimeBinding?.target;
        const resolvedContext = resolveHandleSendMessageContext({
            dialogConfig,
            targetAgentKey: args.targetAgentKey,
            runtimeOptions: {
                ...args.runtimeOptions,
                ...(selectedRuntimeTarget && (selectedRuntimeTarget.kind === "server" || selectedRuntimeTarget.kind === "machine")
                    ? { runtimeTarget: selectedRuntimeTarget as { kind: "server" | "machine"; machineId?: string } }
                    : {}),
            },
        });
        agentKeyToUse = resolvedContext.agentKeyToUse;
        const agentConfigToUse = resolvedContext.agentConfigToUse;
        const effectiveRuntimeOptions = resolvedContext.effectiveRuntimeOptions;

        // 没有可用 Agent 时，只保存用户消息，不触发 Agent 回复
        if (!agentKeyToUse) {
            if (args.rnAdmission?.target?.kind === "machine") return rejectWithValue("无法确认原机的执行助手");
            if (args.rnAdmission && !args.isRetry) {
                await persistUserMessage(dialogConfig);
                args.rnAdmission.onAccepted?.();
            }
            return;
        }

        // 步骤 2.5: 按对话意图动态挂载浏览上下文能力包（仅桌面端浏览器窗口开着时）
        const userInputText = typeof effectiveRawUserInput === "string" ? effectiveRawUserInput : "";
        const isDesktopContext =
            typeof window !== "undefined" &&
            typeof location !== "undefined" &&
            (location.hostname === "127.0.0.1" || location.hostname === "localhost");
        const browserContext = isDesktopContext
            ? await resolveBrowseContextPrefix(userInputText)
            : "";
        // 对话还没落库时 dbKey 可能为空：没有对话键就没有项目绑定可查，
        // 也就没有项目上下文可注入。这里按真实语义判空，不用 `as string` 强转掩盖。
        const dialogKey = dialogConfig.dbKey;
        const projectId = isDesktopContext && dialogKey
            ? readDialogProjectId(window.localStorage, dialogKey)
            : null;
        if (projectId) {
            const { ensureProjectArchive } = await import("chat/web/projectArchive");
            const { DESKTOP_FOLDER_PROJECTS_KEY, readDesktopFolderProjects } = await import("chat/web/desktopFolderProjects");
            const project = readDesktopFolderProjects(window.localStorage.getItem(DESKTOP_FOLDER_PROJECTS_KEY)).find((entry) => entry.id === projectId);
            if (!project) throw new Error("项目已不存在，请重新选择项目");
            await ensureProjectArchive(project, userInputText || "首次对话包含附件，请结合对话明确目标。", { dispatch, getState });
        }
        const projectContext = isDesktopContext && dialogKey
            ? projectContextForDialog(dialogKey, projectId)
            : "";
        const browseContextPrefix = [projectContext, browserContext].filter(Boolean).join("\n\n");

        // Keep the legacy pre-persisted path for Web and client fallbacks.
        // RN server-owned turns let the server publish the user row after admission,
        // so a rejected 409 leaves neither local nor durable phantom messages.
        const serverOwnedCandidate = await canRunServerOwnedWebForegroundTurn(
            {
                agentKey: agentKeyToUse,
                agentConfig: agentConfigToUse,
                userInput: effectiveRawUserInput,
                dialogConfig,
                runtimeOptions: effectiveRuntimeOptions,
                rnAdmission: args.rnAdmission,
                contextBlocks: browseContextPrefix ? [browseContextPrefix] : undefined,
            },
            { dispatch, getState },
        );
        if (serverOwnedCandidate.eligible && serverOwnedCandidate.agentConfig) {
            const serverOwnedResult = await runServerOwnedWebForegroundTurn(
                {
                    userMessageId: turnUserMessageId,
                    agentKey: agentKeyToUse,
                    agentConfig: serverOwnedCandidate.agentConfig,
                    userInput: effectiveRawUserInput,
                    dialogConfig,
                    runtimeOptions: effectiveRuntimeOptions,
                    rnAdmission: args.rnAdmission,
                    contextBlocks: browseContextPrefix ? [browseContextPrefix] : undefined,
                },
                { dispatch, getState },
            );
            // detached means the browser lost transport after an at-most-once admission;
            // ForegroundTurnRecovery owns discovery. Never re-POST from here.
            if (serverOwnedResult.busy) return rejectWithValue(serverOwnedResult.busy);
            if (serverOwnedResult.offline) return rejectWithValue({ code: "connector_offline" });
            if (serverOwnedResult.aborted || serverOwnedResult.detached) return;
            clearHistoryBannerAfterSend();
            logQuickChatPerfStage(args.quickChatPerfStartedAt, "handle-send-message-server-owned-finished", {
                dialogKey: dialogConfig.dbKey,
                agentKey: agentKeyToUse,
            });
            return;
        }

        if (args.rnAdmission && effectiveRuntimeOptions?.runtimeTarget?.kind === "machine") {
            return rejectWithValue("所选电脑当前无法执行，未发送消息");
        }
        if (args.rnAdmission && !args.isRetry) {
            await persistUserMessage(dialogConfig);
            args.rnAdmission.onAccepted?.();
        }

        // Web 客户端回退路径（不经服务端 loop）：支持行首 /skill@ 精确引用预加载
        let strippedUserInput = effectiveRawUserInput;
        let ephemeralReferences: ReferenceItem[] | undefined;
        const parsedSlashSkill = typeof effectiveRawUserInput === "string"
            ? parseSkillSlashReference(effectiveRawUserInput)
            : null;

        if (parsedSlashSkill) {
            if (parsedSlashSkill.reference.source === "project") {
                throw new Error("loadSkill: project skill source is not supported on web client");
            }

            const loadArgs: LoadSkillToolArgs = parsedSlashSkill.reference.source === "builtin"
                ? { source: "builtin" as const, slug: parsedSlashSkill.reference.id }
                : { source: "space" as const, dbKey: parsedSlashSkill.reference.dbKey };

            const loadResult = await loadSkillFunc(loadArgs, thunkApi, {
                skipSkillReferencePersist: true,
            });

            if (!loadResult || (loadResult.rawData as any)?.success === false) {
                const failMsg = (loadResult?.rawData as any)?.disabled
                    ? loadResult.displayData
                    : (loadResult?.displayData || "Failed to load skill");
                throw new Error(failMsg);
            }

            const rawData = loadResult.rawData as { dbKey?: string; name?: string } | undefined;
            if (rawData?.dbKey) {
                ephemeralReferences = [
                    {
                        dbKey: rawData.dbKey,
                        title: rawData.name ?? "",
                        type: "instruction",
                    },
                ];
            }

            strippedUserInput = resolveSkillSlashUserPrompt(parsedSlashSkill.args);
            const reloadedDialog = getDialogConfig(getState(), dialogConfig.dbKey);
            if (reloadedDialog) {
                dialogConfig = reloadedDialog;
            }
        }

        // 项目/浏览上下文走 out-of-band（`contextBlocks`）：它只随本轮请求进入
        // 模型的 system prompt，不拼进用户消息文本。此前拼进 userInput 会让
        // `<project_context>` 落库、显示在用户气泡里，而且每轮重算的时效断言
        //（如「项目档案尚未创建」）会在历史里累积成互相矛盾的注入块。
        const effectiveContextBlocks = browseContextPrefix ? [browseContextPrefix] : undefined;
        const effectiveUserInput = strippedUserInput ?? "";

        // Legacy client-owned fallback：启动阶段对瞬态网络/超时错误自动退避重试 1 次。
        let streamResult: any;
        const maxStartupAttempts = 2;

        for (let attempt = 1; attempt <= maxStartupAttempts; attempt++) {
            try {
                streamResult = await dispatch(
                    streamAgentChatTurn({
                        agentKey: agentKeyToUse,
                        ...(agentConfigToUse ? { agentConfig: agentConfigToUse } : {}),
                        userInput: effectiveUserInput,
                        userMessageId: turnUserMessageId,
                        dialogKey: dialogConfig.dbKey,
                        parentMessageId: undefined,
                        runtimeOptions: effectiveRuntimeOptions,
                        quickChatPerfStartedAt: args.quickChatPerfStartedAt,
                        ...(effectiveContextBlocks ? { contextBlocks: effectiveContextBlocks } : {}),
                        ...(ephemeralReferences ? { ephemeralReferences } : {}),
                    })
                ).unwrap();
                // streamAgentChatTurn 返回 { aborted: true } 表示用户在流中已取消，静默退出
                if (streamResult && typeof streamResult === "object" && (streamResult as any).aborted) {
                    return;
                }
                break;
            } catch (turnErr: any) {
                if (isAbortError(turnErr)) return;
                if (
                    attempt < maxStartupAttempts &&
                    isCredentialMissingError(turnErr)
                ) {
                    const refilled = await promptDesktopCredentialRefill(turnErr);
                    if (refilled) {
                        continue;
                    }
                }
                const parsed = parseSendError(turnErr);
                if (
                    attempt < maxStartupAttempts &&
                    (parsed.kind === "network" || parsed.kind === "timeout")
                ) {
                    const delayMs = attempt * 800;
                    const retryAbortController = new AbortController();
                    const retryKey = `retry:${dialogConfig.dbKey ?? "global"}`;
                    try {
                        dispatch(
                            addActiveController({
                                messageId: retryKey,
                                controller: retryAbortController,
                                dialogKey: dialogConfig.dbKey,
                            })
                        );
                        await waitForAbortableDelay(delayMs, retryAbortController.signal);
                    } catch {
                        // 被用户 Stop/abort 唤醒
                    } finally {
                        dispatch(
                            removeActiveController({
                                messageId: retryKey,
                                dialogKey: dialogConfig.dbKey,
                            })
                        );
                    }

                    // 检查在退避窗口期间是否被用户取消
                    if (retryAbortController.signal.aborted) {
                        console.info("[handleSendMessage] Auto-retry cancelled by user stop during backoff window.");
                        return;
                    }

                    continue;
                }
                throw turnErr;
            }
        }

        // undefined = turn 静默未启动(启动失败,写错误文案);
        // { aborted: true } = 用户取消或竞态取消(streamAgentChatTurn 的 abort
        // 标记)——不是失败,不写错误文案。
        if (args.quickChatPerfStartedAt && streamResult === undefined) {
            logQuickChatPerfStage(args.quickChatPerfStartedAt, "handle-send-message-stream-empty", {
                dialogKey: dialogConfig.dbKey,
                agentKey: agentKeyToUse,
            });
            await finalizeQuickChatStreamStartupFailure(
                dispatch,
                dialogConfig,
                agentKeyToUse,
            );
            return;
        }
        if (streamResult) {
            clearHistoryBannerAfterSend();
        }
        logQuickChatPerfStage(args.quickChatPerfStartedAt, "handle-send-message-stream-finished", {
            dialogKey: dialogConfig.dbKey,
            agentKey: agentKeyToUse,
        });

        return;
    } catch (error: any) {
        if (isAbortError(error)) return;
        console.error("handleSendMessage failed:", error);
        const errorMessage = error instanceof Error
            ? error.message
            : typeof error === "string"
            ? error
            : error?.message || error?.error || String(error);
        // 把错误写进对话流，用户可以直接在对话里看到并操作（如点击验证链接/重试），
        // 而不是只弹一个瞬间消失的 toast。仅在已拿到 dialogConfig 与 agentKey
        // 时才能写（没有 agentKey 说明连发送上下文都不完整，交给上层处理）。
        try {
            if (dialogConfig && agentKeyToUse) {
                await finalizeSendFailureInDialog(
                    dispatch,
                    dialogConfig,
                    agentKeyToUse,
                    error,
                );
                return rejectWithValue({
                    __errorInDialog: true,
                    message: errorMessage,
                });
            }
        } catch (writeError) {
            console.error("handleSendMessage: failed to write error into dialog:", writeError);
        }
        return rejectWithValue(errorMessage);
    }
};
