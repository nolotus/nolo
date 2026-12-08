import { parseDialogMessageKey } from "database/dialogKey";
import { splitDialogKeyIdentity } from "core/dialogKeyIdentity";
import { useDialogMessageById } from "chat/messages/storeMessage";
import * as stylex from "@stylexjs/stylex";
import React, { memo, useMemo, useState, useEffect, useRef, useCallback, useSyncExternalStore } from "react";
import {
  ChevronDown as LuChevronDown,
  ChevronRight as LuChevronRight,
  Copy as LuCopy,
  Code as LuCode,
  Circle as LuCircle,
  ArrowRight as LuArrowRight,
} from "lucide-react";
// 机器人身份图标复用自有品牌标记，与侧边栏类型切换（chat/web/sidebar/SidebarTypeFilter.tsx）同源
import NoloHeadMark from "render/web/ui/NoloHeadMark";
import { useTranslation } from "app-contracts/i18n/react";
import { useNavigate } from "app-contracts/routing";
import { useAppDispatch } from "app/store";
import { toast } from "app-contracts/toast";

import DocxPreviewDialog from "render/web/ui/modal/DocxPreviewDialog";
import ToolMessageContent from "./ToolMessageContent";
import ConversationInteraction from "./ConversationInteraction";
import { inferMessageDialogIdFromDbKey } from "../messageDialogIdentity";
import { getSnapshot as getGateSnapshot, subscribe as subscribeGates } from "app/utils/desktopActionGateChannel";
import { SecretInputPanelWeb, hasSecretInputAnchor } from "./SecretInputPanelWeb";
import AskChoicePanelWeb from "./AskChoicePanelWeb";
import { isSendMessageActionSubmitted, readPersistedSendMessageUserMessage, resolveSendMessageDialogKey } from "./sendMessageAction";
import { submitInteractionSend } from "../askChoiceSubmitCommand";
import Editor from "create/editor/Editor";

import copyToClipboard from "app/utils/clipboard";

import { updateToolMessage } from "../messageSlice";
import { handleSendMessage } from "chat/dialog/dialogSlice";
import { executeToolRun, useToolRunById } from "ai/tools/toolRunStore";
import { markdownToSlate } from "create/editor/transforms/markdownToSlate";
import { streamAgentChatTurn } from "ai/agent/agentSlice";
import { buildDialogUrl } from "chat/dialog/dialogUrl";
import { messagesStyles as styles } from "./messagesStyles";
import { toolMessageStyles as toolStyles, toolMessageStatusStyles } from "./toolMessageStyles";
import "./messagesStylexEscapeHatch.css";
import { buildUiInteractionPersistChanges, buildUiInteractionSendMessagePersistChanges, uiInteractionSendMessageId } from "../uiInteractionPersistence";
import type { UiCardSendMessageAction } from "ai/tools/uiCardSchema";
import {
  buildAskChoicePersistChanges,
  isAskChoiceResolved,
  type AskChoiceResolution,
} from "../askChoicePersistence";
import { safeParse, StatusIcon, withLiteralClass, formatToolDuration } from "./toolMessageShared";
import {
  buildAgentRunPresentation,
  buildRunStreamingAgentHandoffPresentation,
  normalizeToolDisplaySummary,
} from "../toolPresentation";
import { shouldShowToolMessageConfirmBanner } from "chat/toolConfirmPolicy";
import { readLocalRecord, write } from "database/dbSlice";
import { DataType } from "create/types";
import { compactWhitespace } from "core/compactWhitespace";
import { asOptionalTrimmedString } from "core/optionalString";
import { asTrimmedString } from "core/trimmedString";
import {
  createToolNameTranslator,
  extractToolCallArgs,
  formatToolRowHeaderSummary,
  normalizeToolNameKey,
} from "./toolDisplayName";
import { buildToolCallPresentation, isQuietDetailTool, isToolCallFailed, readToolCallErrorMessage, resolveToolCallStatus } from "./toolCallPresentation";
import {
  isMediaJobPendingConfirmation,
  shouldKeepToolRowExpanded,
} from "../toolPresentation";

/** Agent-run family: dedicated localized summary/detail rows instead of the
 * generic JSON-blob body (results stay expandable in the row body). */
const AGENT_RUN_TOOL_NAMES = new Set([
  "startAgentRun",
  "controlAgentRun",
  "listAgents",
]);

const normalizeParallelPreview = (value: unknown) => {
  const text = asTrimmedString(value);
  if (!text) return "";
  return compactWhitespace(text).slice(0, 160);
};

/** Button reset so `.tr-header` / toggle keep layout when used as `<button>`. */
const TR_HEADER_BUTTON_STYLE: React.CSSProperties = {
  width: "100%",
  margin: 0,
  font: "inherit",
  color: "inherit",
  textAlign: "left",
  background: "transparent",
  appearance: "none",
};

const TR_HEADER_TOGGLE_STYLE: React.CSSProperties = {
  ...TR_HEADER_BUTTON_STYLE,
  width: "auto",
  flex: 1,
  minWidth: 0,
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: 6,
  padding: 0,
  border: "none",
  cursor: "pointer",
};

// 机器人图标容器：仅做垂直对齐，不引入新样式规则
const AGENT_ICON_STYLE = { display: "inline-flex", alignItems: "center" } as const;

export const ToolMessageItem = memo(
  ({ message, readOnly = false, sourceDialogKey }: { message: any; readOnly?: boolean; sourceDialogKey?: string }) => {
    const { t, i18n } = useTranslation("chat");
    const dispatch = useAppDispatch();
    const navigate = useNavigate();

    const { content, toolName, isStreaming, toolPayload, dbKey } = message;
    useSyncExternalStore(subscribeGates, getGateSnapshot, getGateSnapshot);
    const rawData = useMemo(() => safeParse(content), [content]);

    /**
     * show_interaction 的 sendMessage 动作必须发到消息所属对话，绝不回落到
     * active dialog（用户可能已切走）。解析不出目标对话时按钮保持禁用。
     */
    const interactionDialogKey = useMemo(
      () => {
        // Production rows can use a bare dialog id in their dbKey. Only use the
        // list's owning dialog when it matches that exact storage bucket.
        const source = typeof dbKey === "string" ? parseDialogMessageKey(dbKey) : null;
        const owner = splitDialogKeyIdentity(sourceDialogKey);
        if (!message?.dialogKey && source && owner && source.dialogId === owner.dialogId) return sourceDialogKey;
        return resolveSendMessageDialogKey(message);
      },
      [dbKey, message?.dialogKey, sourceDialogKey],
    );
    const handleInteractionSendMessage = useCallback(
      (action: UiCardSendMessageAction) => {
        if (!dbKey || !interactionDialogKey || readOnly || isStreaming) {
          return Promise.resolve({ status: "skipped", reason: "invalid" } as const);
        }
        return submitInteractionSend(dbKey, action.id, async () => {
          const stored = await dispatch(readLocalRecord(dbKey)).unwrap();
          if (!stored) throw new Error("Persisted show_interaction message unavailable");
          const latest = safeParse(stored.content);
          if (isSendMessageActionSubmitted(latest, action.id)) {
            return { status: "skipped", reason: "already-submitted" };
          }
          const storedTarget = resolveSendMessageDialogKey(stored);
          const storedBucket = parseDialogMessageKey(dbKey)?.dialogId;
          const isBoundListSource = !stored.dialogKey && interactionDialogKey === sourceDialogKey &&
            storedBucket === splitDialogKeyIdentity(sourceDialogKey)?.dialogId;
          if ((storedTarget !== interactionDialogKey && !isBoundListSource) || stored.isStreaming) {
            return { status: "skipped", reason: "invalid" };
          }
          let nextRawData: Record<string, unknown>;
          let userMessage: string;
          try {
            nextRawData = buildUiInteractionSendMessagePersistChanges(latest, action.id);
            userMessage = readPersistedSendMessageUserMessage(nextRawData);
          } catch {
            return { status: "skipped", reason: "invalid" };
          }
          // Consent is for the text the user saw, not a later revision of the card.
          if (userMessage !== action.userMessage) return { status: "skipped", reason: "invalid" };
          const changes = {
            content: JSON.stringify(nextRawData),
            isStreaming: false,
            toolName: stored.toolName,
            toolPayload: { ...stored.toolPayload, toolName: stored.toolName, status: "succeeded" },
          };
          await dispatch(write({ data: { ...stored, ...changes, type: DataType.MSG }, customKey: dbKey })).unwrap();
          // Do not await the model turn or expose a retry after this commit.
          try {
            void Promise.resolve(dispatch(handleSendMessage({
              userInput: userMessage,
              dialogKey: interactionDialogKey,
              userMessageId: uiInteractionSendMessageId(dbKey, action.id),
            }))).catch((error) => console.warn("[ToolMessageItem] show_interaction sendMessage send failed:", error));
          } catch (error) {
            console.warn("[ToolMessageItem] show_interaction sendMessage dispatch failed:", error);
          }
          try {
            dispatch(updateToolMessage({ id: stored.id, changes }));
          } catch (error) {
            console.warn("[ToolMessageItem] show_interaction projection update failed:", error);
          }
          return { status: "sent" };
        });
      },
      [dbKey, dispatch, interactionDialogKey, isStreaming, readOnly, sourceDialogKey],
    );

    const isRepairableFailure =
      rawData?.code === "PREFLIGHT_FAILED" && !!rawData?.repairPlan;
    const isError =
      isToolCallFailed(message) &&
      !isRepairableFailure &&
      !isMediaJobPendingConfirmation({ toolName, rawData, toolPayload });
    const statusStr = isStreaming
      ? "running"
      : isRepairableFailure
        ? "repairing"
        : isError
          ? "failed"
          : isMediaJobPendingConfirmation({ toolName, rawData, toolPayload })
            ? "pending"
            : resolveToolCallStatus(message);
    // Astryx-style trailing duration badge; only terminal success shows it.
    const durationText = statusStr === "success" ? formatToolDuration(toolPayload) : null;
    // Failure detail for the status-dot tooltip (Astryx echoes errorMessage on the icon).
    const errorMessageText = readToolCallErrorMessage(message);

    const toolRunId = toolPayload?.toolRunId;
    const activeRun = useToolRunById(toolRunId ?? "");

    const displaySummary = useMemo(() => {
      if (isRepairableFailure) {
        const count = Array.isArray(rawData?.issues)
          ? rawData.issues.length
          : 0;
        return t(
          "tool.preflightRepairing",
          "预检发现 {{count}} 个问题，正在自动修复…",
          { count },
        );
      }
      const summarySource =
        (activeRun?.status === "running" && activeRun.outputSummary) ||
        activeRun?.outputSummary ||
        toolPayload?.summary ||
        rawData?.summary ||
        toolName ||
        "";
      const translate = createToolNameTranslator(
        (key, options) => {
          const value: unknown = t(key, options as any);
          return typeof value === "string" ? value : "";
        },
        i18n?.language,
      );
      // Agent-run family: never fall through to the raw-JSON content blob —
      // build a localized first-line summary from real payload fields only.
      if (AGENT_RUN_TOOL_NAMES.has(toolName || "")) {
        const agentRun = buildAgentRunPresentation({
          toolName,
          rawData,
          toolPayload,
          inputArgs: extractToolCallArgs(toolPayload),
          isStreaming,
          isError,
          translate,
        });
        return agentRun.titleText;
      }
      const normalized = normalizeToolNameKey(toolName);
      if (["readFile", "read_file", "readWorkspaceFile", "writeFile", "editFile", "readImage", "read_image",
        "execShell", "exec_shell", "shell", "runCommand", "launchProcess"].includes(normalized)) {
        const row = buildToolCallPresentation({ toolName, toolPayload, metadata: message.metadata }, translate);
        const target = row.target && row.context && ["readFile", "read_file", "readWorkspaceFile"].includes(normalized)
          ? `${row.target} ${row.context}`
          : row.target;
        return [row.verb, target].filter(Boolean).join(" · ");
      }
      return formatToolRowHeaderSummary({
        toolName,
        toolArgs: extractToolCallArgs(toolPayload),
        existingSummary: normalizeToolDisplaySummary(summarySource, toolName),
        translate,
      });
    }, [isRepairableFailure, rawData, activeRun, toolPayload, toolName, message.metadata, t, i18n?.language, isStreaming, isError]);

    // Localized detail rows for the agent-run family (agent / run id / count /
    // action + status). Rendered above the expandable raw output — never
    // serialized back into model messages.
    const agentRun = useMemo(() => {
      if (!AGENT_RUN_TOOL_NAMES.has(toolName || "")) return undefined;
      return buildAgentRunPresentation({
        toolName,
        rawData,
        toolPayload,
        inputArgs: extractToolCallArgs(toolPayload),
        isStreaming,
        isError,
        translate: createToolNameTranslator((key, options) =>
          String(t(key, options as any)),
        ),
      });
    }, [toolName, rawData, toolPayload, isStreaming, isError, t]);

    const renderRunProgress = () => {
      if (!activeRun || activeRun.toolName !== "appDeploy") return null;
      const steps = Array.isArray(activeRun.steps) ? activeRun.steps : [];
      const summary = activeRun.outputSummary?.trim();
      if (!summary && steps.length === 0) return null;

      return (
        <div {...withLiteralClass("tool-run-progress", toolStyles.stepProgress)}>
          {summary && <div  {...withLiteralClass("tr-progress-summary", styles.trProgressSummary)}>{summary}</div>}
          {steps.length > 0 && (
            <div  {...withLiteralClass("tr-step-list", styles.trStepList)}>
              {steps.map((step) => (
                <div key={step.id} {...withLiteralClass(`tr-step is-${step.status}`, styles.trStep)}>
                  <span  {...withLiteralClass("tr-step-dot", styles.trStepDot, step.status === "running" && styles.trStepRunning, step.status === "succeeded" && styles.trStepCompleted, step.status === "failed" && styles.trStepFailed)} />
                  <div  {...withLiteralClass("tr-step-texts", styles.trStepTexts)}>
                    <div  {...withLiteralClass("tr-step-label", styles.trStepLabel)}>{step.label}</div>
                    {step.detail && (
                      <div  {...withLiteralClass("tr-step-detail", styles.trStepDetail)}>{step.detail}</div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      );
    };

    // 找到触发该 tool 的上游 assistant 消息，用于自动续跑时确定 Agent
    const parentAssistant = useDialogMessageById(message.dialogId ?? inferMessageDialogIdFromDbKey(message.dbKey) ?? undefined, message.parentMessageId);
    const parentAgentKey: string | undefined = parentAssistant?.agentKey;

    const showConfirmBanner = shouldShowToolMessageConfirmBanner(
      toolName,
      activeRun,
    );

    const [collapsed, setCollapsed] = useState(() => {
      // 需用户操作 / 失败：展开（失败要让用户看见错误）。
      if (showConfirmBanner || isRepairableFailure || isError) return false;
      // 命令/读文件等长输出工具（TUI 对齐）：默认折叠成一行摘要，
      // 运行中也不自动摊开，想看详情再点开。
      if (isQuietDetailTool(toolName)) return true;
      // 进行中：展开，让用户看到实时进度。
      if (isStreaming) return false;
      // 报价完成、等待用户选档的交互卡默认可见（数据条件：quoted + 有效报价）。
      if (shouldKeepToolRowExpanded({ toolName, rawData, statusStr })) return false;
      // 已完成的工具行默认折叠 —— loop 里只让“当前正在跑”的那行展开，
      // 旧行收起，避免一长串摊开；想看详情再点开。
      return true;
    });
    const userCollapsedOverrideRef = useRef(false);
    const [showDebug, setShowDebug] = useState(false);
    const [preview, setPreview] = useState<{ id: string; name: string } | null>(
      null,
    );

    useEffect(() => {
      if (showConfirmBanner) setCollapsed(false);
    }, [showConfirmBanner]);

    // 只让当前活动行展开：进行中展开，一完成(success)即折叠；
    // 失败保持展开；用户手动展开/折叠后不再被自动抢回。
    // 基于 statusStr 而非 isStreaming，刷新/历史加载的已完成行也会正确折叠。
    useEffect(() => {
      if (showConfirmBanner) return;
      if (statusStr === "running" || statusStr === "repairing") {
        // 长输出工具运行中保持折叠（TUI 对齐）；失败时再展开见下。
        if (isQuietDetailTool(toolName)) return;
        userCollapsedOverrideRef.current = false;
        setCollapsed(false);
        return;
      }
      if (statusStr === "success" && !userCollapsedOverrideRef.current) {
        // 报价完成、等待选档的交互卡不折叠（否则用户看不见可选档位）；
        // 其余完成行维持既有「完成即折叠」策略。用户手动折叠过不抢回。
        setCollapsed(!shouldKeepToolRowExpanded({ toolName, rawData, statusStr }));
      }
      // 长输出工具运行时是折叠的，失败后自动展开让用户看见错误；
      // 用户手动折叠过则不抢回。
      if (
        statusStr === "failed" &&
        isQuietDetailTool(toolName) &&
        !userCollapsedOverrideRef.current
      ) {
        setCollapsed(false);
      }
    }, [statusStr, showConfirmBanner, toolName]);

    const handleCopy = (e: React.MouseEvent) => {
      e.stopPropagation();
      const txt =
        typeof rawData === "string"
          ? rawData
          : JSON.stringify(rawData, null, 2);
      copyToClipboard(txt, { onSuccess: () => toast.success("Copied") });
    };

    // 点击删除按钮 -> 打开确认弹窗

    const applyConfirmedToolResult = (result: any) => {
      const nextRawData = result?.rawData ?? {};
      const nextSummary =
        asOptionalTrimmedString(result?.displayData) ??
        (activeRun?.outputSummary || toolPayload?.summary || displaySummary);
      const nextToolPayload = {
        ...(toolPayload ?? {}),
        toolName,
        status: "succeeded",
        input: activeRun?.input ?? toolPayload?.input,
        rawToolCall: toolPayload?.rawToolCall,
        toolRunId,
        summary: nextSummary,
      };
      const changes = {
        content: JSON.stringify(nextRawData),
        isStreaming: false,
        toolName,
        toolRunId,
        toolPayload: nextToolPayload,
      };

      dispatch(updateToolMessage({ id: message.id, changes }));
      if (dbKey) {
        dispatch(
          write({
            data: {
              ...message,
              ...changes,
              type: DataType.MSG,
            },
            customKey: dbKey,
          }),
        );
      }
    };

    // Inline choices persist the full card payload before the shared panel sends.
    const secretDialogId = message.dialogId ?? inferMessageDialogIdFromDbKey(message.dbKey) ?? undefined;
    if (toolName === "secret-request" && hasSecretInputAnchor(secretDialogId, message.id)) {
      return readOnly ? null : <SecretInputPanelWeb dialogId={secretDialogId} messageId={message.id} />;
    }

    if (toolName === "show_interaction" || rawData?.type === "show_interaction") {
      const handleInteractionResolve = async (resolution: AskChoiceResolution) => {
        const nextRawData = buildUiInteractionPersistChanges(rawData, resolution);
        // Same terminal convergence shape as the ask_user branch: the row must not
        // stay in its running appearance after a successful submit. Persist first
        // (a failed write throws and keeps the panel retryable), then update memory.
        const nextToolPayload = {
          ...(toolPayload ?? {}),
          toolName,
          status: "succeeded",
        };
        const changes = {
          content: JSON.stringify(nextRawData),
          isStreaming: false,
          toolName,
          toolPayload: nextToolPayload,
        };
        if (!dbKey) throw new Error("show_interaction tool message is missing dbKey");
        await dispatch(write({ data: { ...message, ...changes, type: DataType.MSG }, customKey: dbKey })).unwrap();
        dispatch(updateToolMessage({ id: message.id, changes }));
      };
      return <ConversationInteraction rawData={rawData} interactive={!readOnly && !isStreaming && !!dbKey} onResolve={handleInteractionResolve} onSendMessage={!readOnly && interactionDialogKey ? handleInteractionSendMessage : undefined} />;
    }

    // --- ask_user ---
    if (toolName === "ask_user" || rawData?.type === "ask_user") {
      if (readOnly) return null; // 只读模式不显示交互选择框
      const isResolved = isAskChoiceResolved(rawData);
      // Stage 4 契约（事务式）：面板 await 本函数成功后才发送下一轮 user turn。
      // 先 await write(dbKey).unwrap()（失败抛出 → 面板不发送、保持可重试），
      // 成功后再 updateToolMessage（内存置为 submitted 只读态）。
      const handleAskChoiceResolve = async (resolution: AskChoiceResolution) => {
        const { nextRawData, nextToolPayload } = buildAskChoicePersistChanges(
          rawData,
          toolPayload,
          resolution,
        );
        const changes = {
          content: JSON.stringify(nextRawData),
          toolPayload: {
            toolName: message.toolPayload?.toolName ?? "ask_user",
            input: message.toolPayload?.input,
            ...nextToolPayload,
            status: "succeeded" as const,
          },
        };
        if (!dbKey) {
          throw new Error("ask_user tool message is missing dbKey");
        }
        await dispatch(
          write({
            data: {
              ...message,
              ...changes,
              type: DataType.MSG,
            },
            customKey: dbKey,
          }),
        ).unwrap();
        dispatch(updateToolMessage({ id: message.id, changes }));
      };
      return (
        <AskChoicePanelWeb
          rawData={rawData}
          toolPayload={toolPayload}
          dbKey={dbKey}
          messageId={message.id}
          interactive={!isResolved && !isStreaming}
          onResolve={handleAskChoiceResolve}
        />
      );
    }

    if (toolName === "runStreamingAgent") {
      const handoff = buildRunStreamingAgentHandoffPresentation({
        rawData,
        toolPayload,
        isStreaming,
        isError,
        translate: createToolNameTranslator((key, options) =>
          String(t(key, options as any)),
        ),
      });

      return (
        <>
          <div

            {...withLiteralClass(`tool-msg-row tool-msg-row--handoff ${statusStr} ${collapsed ? "is-collapsed" : ""}`, toolStyles.row, toolStyles.rowHandoff, collapsed && toolStyles.rowCollapsed, toolMessageStatusStyles[statusStr as keyof typeof toolMessageStatusStyles]?.row)}
          >
            <button
              type="button"
              data-hook="messages-esc-tr-header" {...withLiteralClass("tr-header", toolStyles.header, toolMessageStatusStyles[statusStr as keyof typeof toolMessageStatusStyles]?.header)}
              style={TR_HEADER_BUTTON_STYLE}
              onClick={() => {
                userCollapsedOverrideRef.current = true;
                setCollapsed((p) => !p);
              }}
              aria-expanded={!collapsed}
            >
              <div  {...withLiteralClass("tr-main", toolStyles.main)}>
                <div
                  {...withLiteralClass(`tr-icon ${statusStr}`, toolStyles.icon, toolMessageStatusStyles[statusStr as keyof typeof toolMessageStatusStyles]?.icon)}>
                  <StatusIcon status={statusStr} toolName={toolName} errorMessage={errorMessageText} />
                </div>
                <span  data-hook="messages-esc-tr-summary" {...withLiteralClass("tr-summary u-truncate", toolStyles.truncate, toolStyles.summary, toolMessageStatusStyles[statusStr as keyof typeof toolMessageStatusStyles]?.summary)}>{handoff.summary}</span>
                {!!durationText && (
                  <span data-hook="messages-esc-tr-duration" {...withLiteralClass("tr-duration", toolStyles.duration)}>
                    {durationText}
                  </span>
                )}
              </div>
              <div  aria-hidden="true" data-hook="messages-esc-tr-chevron" {...withLiteralClass("tr-chevron", toolStyles.chevron)}>
                {collapsed ? (
                  <LuChevronRight size={14} />
                ) : (
                  <LuChevronDown size={14} />
                )}
              </div>
            </button>

            {!collapsed && (
              <div  {...withLiteralClass("tr-body handoff-tool__body", toolStyles.body, toolStyles.handoffBody, toolMessageStatusStyles[statusStr as keyof typeof toolMessageStatusStyles]?.body)} data-hook="messages-esc-tr-body">
                {!handoff.inline && (
                  <div {...withLiteralClass("handoff-tool__detail-row", toolStyles.handoffDetailRow)}>
                    <span {...withLiteralClass("handoff-tool__label", toolStyles.handoffLabel)}>{t("agentRun.childDialogLabel", "子 dialog")}</span>
                    {handoff.targetDialogKey ? (
                      <button
                        type="button"
                        data-hook="messages-esc-handoff-link" {...withLiteralClass("handoff-tool__link", toolStyles.handoffLink)}
                        onClick={(event) => {
                          event.stopPropagation();
                          navigate(
                            buildDialogUrl(
                              handoff.targetDialogKey,
                              handoff.targetSpaceId,
                            ),
                          );
                        }}
                      >
                        <span>打开对话</span>
                        <LuArrowRight size={14} aria-hidden="true" />
                      </button>
                    ) : (
                      <span {...withLiteralClass("handoff-tool__value", toolStyles.handoffValue)}>{t("agentRun.noSeparateDialog", "未单独创建")}</span>
                    )}
                  </div>
                )}
                <div {...withLiteralClass("handoff-tool__detail-row", toolStyles.handoffDetailRow)}>
                  <span {...withLiteralClass("handoff-tool__label", toolStyles.handoffLabel)}>{t("agentRun.targetAgentLabel", "目标 Agent")}</span>
                  <span
                    {...withLiteralClass("handoff-tool__value", toolStyles.handoffValue)}
                    title={handoff.agentKey || undefined}
                  >
                    {handoff.targetLabel}
                  </span>
                </div>
                <div {...withLiteralClass("handoff-tool__detail-row", toolStyles.handoffDetailRow)}>
                  <span {...withLiteralClass("handoff-tool__label", toolStyles.handoffLabel)}>{t("agentRun.inputSummaryLabel", "输入摘要")}</span>
                  <span {...withLiteralClass("handoff-tool__value", toolStyles.handoffValue)}>
                    {handoff.inputSummary}
                  </span>
                </div>
                <div {...withLiteralClass("handoff-tool__detail-row", toolStyles.handoffDetailRow)}>
                  <span {...withLiteralClass("handoff-tool__label", toolStyles.handoffLabel)}>{t("agentRun.statusLabel", "状态")}</span>
                  <span {...withLiteralClass("handoff-tool__value", toolStyles.handoffValue)}>
                    {handoff.statusLabel}
                  </span>
                </div>
              </div>
            )}
          </div>
        </>
      );
    }

    // --- 普通 tool 卡片 ---
    return (
      <>
        <div
          data-hook="messages-esc-tool-row"
          {...withLiteralClass(`tool-msg-row ${statusStr} ${collapsed ? "is-collapsed" : ""} ${toolName === "appDeploy" ? "tool-msg-row--app-deploy" : ""}`, toolStyles.row, toolName === "appDeploy" && toolStyles.rowAppDeploy, collapsed && toolStyles.rowCollapsed, toolMessageStatusStyles[statusStr as keyof typeof toolMessageStatusStyles]?.row)}
        >
          {/* Header shell stays a div so nested action buttons are valid HTML;
            expand/collapse is a real <button>, not div-onClick. */}
          <div data-hook="messages-esc-tr-header" {...withLiteralClass("tr-header", toolStyles.header, toolMessageStatusStyles[statusStr as keyof typeof toolMessageStatusStyles]?.header)}>
            <button
              type="button"
              
              {...withLiteralClass("tr-header-toggle", toolStyles.headerToggle)}
              style={TR_HEADER_TOGGLE_STYLE}
              onClick={() => {
                userCollapsedOverrideRef.current = true;
                setCollapsed((p) => !p);
              }}
              aria-expanded={!collapsed}
            >
              <div  {...withLiteralClass("tr-main", toolStyles.main)}>
                <div
                  {...withLiteralClass(`tr-icon ${statusStr}`, toolStyles.icon, toolMessageStatusStyles[statusStr as keyof typeof toolMessageStatusStyles]?.icon)}>
                  <StatusIcon status={statusStr} toolName={toolName} errorMessage={errorMessageText} />
                </div>
                {(toolName === "startAgentRun" || toolName === "controlAgentRun") && (
                  // 智能体类工具的类型前缀用机器人图标标识，标题动词与 toolName 原样保留
                  <span aria-hidden="true" style={AGENT_ICON_STYLE}>
                    <NoloHeadMark size={12} />
                  </span>
                )}
                <span  data-hook="messages-esc-tr-summary" {...withLiteralClass("tr-summary u-truncate", toolStyles.truncate, toolStyles.summary, toolMessageStatusStyles[statusStr as keyof typeof toolMessageStatusStyles]?.summary)}>{displaySummary}</span>
                {!!durationText && (
                  <span data-hook="messages-esc-tr-duration" {...withLiteralClass("tr-duration", toolStyles.duration)}>
                    {durationText}
                  </span>
                )}
              </div>
              <div  aria-hidden="true" data-hook="messages-esc-tr-chevron" {...withLiteralClass("tr-chevron", toolStyles.chevron)}>
                {collapsed ? (
                  <LuChevronRight size={14} />
                ) : (
                  <LuChevronDown size={14} />
                )}
              </div>
            </button>

            {!readOnly && (
              <div  {...withLiteralClass("tr-actions", toolStyles.actions)}>
                <div data-hook="messages-esc-tr-act-bar" {...withLiteralClass("tr-act-bar", toolStyles.actionBar)}>
                  <button
                    type="button"
                    onClick={handleCopy}
                    data-hook="messages-esc-tr-act-btn"
                    {...withLiteralClass("tr-act-btn", toolStyles.actionButton)}
                    title={t("common:copy", "复制")}
                    aria-label={t("common:copy", "复制")}
                  >
                    <LuCopy size={12} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDebug(!showDebug)}

                    data-hook="messages-esc-tr-act-btn" {...withLiteralClass(`tr-act-btn ${showDebug ? "on" : ""}`, toolStyles.actionButton, showDebug && toolStyles.actionButtonOn)}
                    title={
                      showDebug
                        ? t("hideDebug", "隐藏调试")
                        : t("showDebug", "显示调试")
                    }
                    aria-label={
                      showDebug
                        ? t("hideDebug", "隐藏调试")
                        : t("showDebug", "显示调试")
                    }
                    aria-pressed={showDebug}
                  >
                    <LuCode size={12} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </div>

          {!collapsed && (
            <div data-hook="messages-esc-tr-body" {...withLiteralClass("tr-body", toolStyles.body, toolName === "appDeploy" && toolStyles.bodyAppDeploy, toolMessageStatusStyles[statusStr as keyof typeof toolMessageStatusStyles]?.body)}>
              {agentRun && (
                <div {...withLiteralClass("agent-run-detail", toolStyles.handoffBody)} data-hook="messages-esc-agent-run-detail">
                  {agentRun.agentText ? (
                    <div {...withLiteralClass("handoff-tool__detail-row", toolStyles.handoffDetailRow)}>
                      {/* 智能体类型标签改用机器人图标，类型文字留在 aria-label / title 上，屏幕阅读器与悬停信息不变 */}
                      <span
                        {...withLiteralClass("handoff-tool__label", toolStyles.handoffLabel)}
                        aria-label={agentRun.agentLabel}
                        title={agentRun.agentLabel}
                        style={AGENT_ICON_STYLE}
                      >
                        <NoloHeadMark size={12} />
                      </span>
                      <span {...withLiteralClass("handoff-tool__value", toolStyles.handoffValue)}>{agentRun.agentText}</span>
                    </div>
                  ) : null}
                  {agentRun.runText ? (
                    <div {...withLiteralClass("handoff-tool__detail-row", toolStyles.handoffDetailRow)}>
                      <span {...withLiteralClass("handoff-tool__label", toolStyles.handoffLabel)}>{agentRun.runLabel}</span>
                      <span {...withLiteralClass("handoff-tool__value", toolStyles.handoffValue)}>{agentRun.runText}</span>
                    </div>
                  ) : null}
                  {agentRun.countText ? (
                    <div {...withLiteralClass("handoff-tool__detail-row", toolStyles.handoffDetailRow)}>
                      <span {...withLiteralClass("handoff-tool__label", toolStyles.handoffLabel)}>{t("agentRun.resultLabel", "结果")}</span>
                      <span {...withLiteralClass("handoff-tool__value", toolStyles.handoffValue)}>{agentRun.countText}</span>
                    </div>
                  ) : null}
                  <div {...withLiteralClass("handoff-tool__detail-row", toolStyles.handoffDetailRow)}>
                    <span {...withLiteralClass("handoff-tool__label", toolStyles.handoffLabel)}>{t("agentRun.statusLabel", "状态")}</span>
                    <span {...withLiteralClass("handoff-tool__value", toolStyles.handoffValue)}>{agentRun.statusLabel}</span>
                  </div>
                </div>
              )}
              {showConfirmBanner && activeRun && (
                <div  {...withLiteralClass("confirm-banner", toolStyles.confirmBanner)}>
                  <div  {...withLiteralClass("cb-text", toolStyles.confirmText)}>
                    {activeRun.status === "failed" ? (
                      <span {...withLiteralClass("u-error-text", toolStyles.errorText)}>
                        {activeRun.error ||
                          t("tool.failed", "Execution failed")}
                      </span>
                    ) : (
                      <span>
                        {activeRun.status === "running"
                          ? t("tool.executing", "Executing...")
                          : t("tool.requiresApproval", "Requires Approval")}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    data-hook="messages-esc-btn-primary-sm" {...withLiteralClass("btn-primary-sm", toolStyles.primaryButton)}
                    disabled={activeRun.status === "running"}
                    aria-label={
                      activeRun.status === "running"
                        ? t("tool.executing", "Executing...")
                        : undefined
                    }
                    onClick={() => {
                      if (!activeRun) return;
                      dispatch(executeToolRun({ id: activeRun.id }))
                        .unwrap()
                        .then((result) => {
                          applyConfirmedToolResult(result);
                          // 工具真正执行完毕后，自动触发当前 Agent 继续执行
                          if (parentAgentKey) {
                            dispatch(
                              streamAgentChatTurn({
                                agentKey: parentAgentKey,
                                userInput: t("tool.resumePrompt", {
                                  defaultValue:
                                    "请基于刚才工具执行的结果继续完成你之前的计划；如果任务已经完成，请用简洁的方式总结结果。",
                                }),
                              }),
                            );
                          }
                        })
                        .catch(() => {
                          // 失败时不自动续跑
                        });
                    }}
                  >
                    {activeRun.status === "running" ? (
                      <LuCircle {...withLiteralClass("icon-primary", styles.iconPrimary)} aria-hidden="true" />
                    ) : activeRun.status === "failed" ? (
                      t("common.retry", "Retry")
                    ) : toolName === "deleteSpaces" ? (
                      "确认删除"
                    ) : (
                      t("common.run", "Run")
                    )}
                  </button>
                </div>
              )}

              {renderRunProgress()}

              <ToolMessageContent
                toolName={toolName}
                rawData={rawData}
                isError={isError}
                t={t as any}
                openPreview={(id, name) => setPreview({ id, name })}
                navigateToPage={(id) => navigate(`/${id}`)}
                toolArgs={extractToolCallArgs(toolPayload)}
                toolRunId={toolRunId}
              />
            </div>
          )}

          {showDebug && (
            <div  {...withLiteralClass("debug-box", toolStyles.debugBox)}>
              <pre>{JSON.stringify(toolPayload || rawData, null, 2)}</pre>
            </div>
          )}

          {preview && (
            <DocxPreviewDialog
              isOpen
              onClose={() => setPreview(null)}
              pageKey={preview.id}
              fileName={preview.name}
            />
          )}
        </div>
      </>
    );
  },
);

export default ToolMessageItem;
