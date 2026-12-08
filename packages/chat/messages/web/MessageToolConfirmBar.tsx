import * as stylex from "@stylexjs/stylex";
import React, { useMemo, useCallback, useRef, useState } from "react";
import { useTranslation } from "app-contracts/i18n/react";
import { useAppSelector, useAppDispatch } from "app/store";
import { asOptionalTrimmedString } from "core/optionalString";
import { DataType } from "create/types";
import { write } from "database/dbSlice";
import {
  useToolRunsByMessageId,
  executeToolRun,
} from "ai/tools/toolRunStore";
import { streamAgentChatTurn } from "ai/agent/agentSlice";
import { updateToolMessage } from "../messageSlice";
import { useDialogMessages } from "../storeMessage";
import { authorizeEmailOutbound } from "chat/web/emailOutbound";
import {
  buildConfirmActionGate,
  shouldShowToolMessageConfirmBanner,
  translateGateTitle,
} from "chat/toolConfirmPolicy";
import { messageToolConfirmBarStyles as styles } from "./messageToolConfirmBarStyles";
import { withLiteralClass } from "./toolMessageShared";
import "./messagesStylexEscapeHatch.css";

interface MessageToolConfirmBarProps {
  messageId?: string;
  isRobot: boolean;
  agentKey?: string;
  dialogId?: string;
  dialogKey?: string;
}

export const MessageToolConfirmBar: React.FC<MessageToolConfirmBarProps> = ({
  messageId,
  isRobot,
  agentKey,
  dialogId,
  dialogKey,
}) => {
  const dispatch = useAppDispatch();
  const { t } = useTranslation("chat");
  const EMPTY_TOOL_RUNS = useMemo(() => [], []);

  const liveToolRuns = useToolRunsByMessageId(messageId ?? "");
  const toolRuns = messageId ? liveToolRuns : EMPTY_TOOL_RUNS;

  const confirmRun = useMemo(
    () =>
      toolRuns.find(
        (run) => shouldShowToolMessageConfirmBanner(run.toolName, run)
      ),
    [toolRuns]
  );

  const effectiveDialogId = useAppSelector(
    (state) => dialogId ?? (state as any)?.dialog?.currentDialogId,
  );
  const effectiveDialogKey = useAppSelector(
    (state) =>
      asOptionalTrimmedString(dialogKey) ??
      asOptionalTrimmedString((state as any)?.dialog?.currentDialogKey),
  );
  const dialogMessages = useDialogMessages(effectiveDialogId);

  /** Synchronous re-entrancy lock to prevent fast double-clicks before React re-renders. */
  const inFlightRunIdRef = useRef<string | null>(null);

  const resolvedAgentKey = useMemo(() => {
    const direct = asOptionalTrimmedString(agentKey);
    if (direct) return direct;
    if (!messageId) return undefined;
    const parentMsg = dialogMessages.find((m: any) => m?.id === messageId);
    return asOptionalTrimmedString(parentMsg?.agentKey);
  }, [agentKey, messageId, dialogMessages]);

  const targetToolMessage = useMemo(() => {
    if (!confirmRun?.id) return undefined;
    return dialogMessages.find(
      (m: any) =>
        m?.role === "tool" &&
        (m?.toolRunId === confirmRun.id ||
          m?.toolPayload?.toolRunId === confirmRun.id),
    );
  }, [confirmRun?.id, dialogMessages]);

  const runAndResumeAfterConfirm = useCallback(
    async (
      run: NonNullable<typeof confirmRun>,
      inputOverride?: Record<string, unknown>,
    ) => {
      const dispatched = dispatch(
        executeToolRun(
          inputOverride
            ? { id: run.id, inputOverride }
            : { id: run.id },
        ),
      ) as any;
      const promise =
        typeof dispatched?.unwrap === "function"
          ? dispatched.unwrap()
          : dispatched instanceof Promise
            ? dispatched
            : null;
      if (!promise) return;

      try {
        const result = await promise;
        if (targetToolMessage) {
          const nextRawData = result?.rawData ?? {};
          const nextSummary =
            asOptionalTrimmedString(result?.displayData) ??
            (run.outputSummary || targetToolMessage.toolPayload?.summary);
          const nextToolPayload = {
            ...(targetToolMessage.toolPayload ?? {}),
            toolName: targetToolMessage.toolName || run.toolName,
            status: "succeeded" as const,
            // Never persist inputOverride (which carries one-time confirmationToken for email_send).
            input: run.input ?? targetToolMessage.toolPayload?.input,
            rawToolCall: targetToolMessage.toolPayload?.rawToolCall,
            toolRunId: run.id,
            ...(nextSummary ? { summary: nextSummary } : {}),
          };
          const changes = {
            content: JSON.stringify(nextRawData),
            isStreaming: false,
            toolName: targetToolMessage.toolName || run.toolName,
            toolRunId: run.id,
            toolPayload: nextToolPayload,
          };
          dispatch(updateToolMessage({ id: targetToolMessage.id, changes }));
          if (targetToolMessage.dbKey) {
            dispatch(
              write({
                data: {
                  ...targetToolMessage,
                  ...changes,
                  type: DataType.MSG,
                },
                customKey: targetToolMessage.dbKey,
              }),
            );
          }
        }
        if (resolvedAgentKey) {
          dispatch(
            streamAgentChatTurn({
              agentKey: resolvedAgentKey,
              ...(effectiveDialogKey ? { dialogKey: effectiveDialogKey } : {}),
              userInput: t("tool.resumePrompt", {
                defaultValue:
                  "请基于刚才工具执行的结果继续完成你之前的计划；如果任务已经完成，请用简洁的方式总结结果。",
              }),
            }),
          );
        }
      } catch {
        // 失败时不自动续跑，保留失败状态供用户重试
      }
    },
    [dispatch, targetToolMessage, resolvedAgentKey, effectiveDialogKey, t],
  );

  /** email_send 的签发中态：签发期间禁用按钮，避免重复签发/重复发送。 */
  const [authorizingEmail, setAuthorizingEmail] = useState(false);
  /** 签发失败按 run id 记录，换 run 后不残留旧错误。 */
  const [emailAuthError, setEmailAuthError] = useState<{
    id: string;
    message: string;
  } | null>(null);

  const handleConfirmExecute = useCallback(async () => {
    if (!confirmRun) return;
    // 避免重复点击（同步锁拦截同帧双击；已完成或执行中直接忽略）
    if (
      confirmRun.status === "running" ||
      confirmRun.status === "succeeded" ||
      authorizingEmail ||
      inFlightRunIdRef.current === confirmRun.id
    ) {
      return;
    }

    inFlightRunIdRef.current = confirmRun.id;
    try {
      if (confirmRun.toolName !== "email_send") {
        await runAndResumeAfterConfirm(confirmRun);
        return;
      }

      // 外发邮件：先让 owner 当次确认换取一次性凭证，拿不到凭证就绝不执行。
      setEmailAuthError(null);
      setAuthorizingEmail(true);
      try {
        const confirmationToken = await authorizeEmailOutbound(confirmRun.input ?? {});
        await runAndResumeAfterConfirm(confirmRun, {
          ...confirmRun.input,
          confirmationToken,
        });
      } catch (err: any) {
        setEmailAuthError({
          id: confirmRun.id,
          message: err?.message || t("toolConfirm.unknownError"),
        });
      } finally {
        setAuthorizingEmail(false);
      }
    } finally {
      if (inFlightRunIdRef.current === confirmRun.id) {
        inFlightRunIdRef.current = null;
      }
    }
  }, [confirmRun, authorizingEmail, runAndResumeAfterConfirm, t]);

  if (!isRobot || !confirmRun) return null;

  const { status, toolName, error, input } = confirmRun;
  const actionGate = buildConfirmActionGate(toolName, confirmRun);

  // 按状态决定按钮文案和禁用态
  let buttonLabel = "";
  let buttonDisabled = false;

  if (status === "running" || authorizingEmail) {
    buttonLabel = t("toolConfirm.executing");
    buttonDisabled = true;
  } else if (status === "succeeded") {
    if (toolName === "applyDiff") {
      buttonLabel = t("toolConfirm.patchApplied");
    } else {
      buttonLabel = t("toolConfirm.executed", { name: toolName });
    }
    buttonDisabled = true;
  } else if (status === "failed") {
    if (toolName === "applyDiff") {
      buttonLabel = t("toolConfirm.retryApplyPatch");
    } else {
      buttonLabel = t("toolConfirm.retryExec", { name: toolName });
    }
  } else {
    // pending / 预览后还未真正执行
    if (toolName === "deleteSpaces") {
      buttonLabel = t("toolConfirm.confirmDeleteSpaces");
    } else if (toolName === "applyDiff") {
      buttonLabel = t("toolConfirm.applyPatchDanger");
    } else if (actionGate) {
      buttonLabel = translateGateTitle(t, actionGate);
    } else {
      buttonLabel = t("toolConfirm.confirmExec", { name: toolName });
    }
  }

  // 成功/失败状态行文案
  let statusText: string | null = null;
  let statusClass: "success" | "failed" | null = null;

  if (status === "succeeded") {
    if (toolName === "applyDiff") {
      const filePath = input?.filePath || "";
      statusText = filePath
        ? t("toolConfirm.successPatch", { path: filePath })
        : t("toolConfirm.successExec", { name: "applyDiff" });
    } else {
      statusText = t("toolConfirm.successExec", { name: toolName });
    }
    statusClass = "success";
  } else if (status === "failed") {
    statusText = t("toolConfirm.failure", {
      error: error || t("toolConfirm.unknownError"),
    });
    statusClass = "failed";
  } else if (emailAuthError && emailAuthError.id === confirmRun.id) {
    // 签发失败：不执行发送，只把原因显示给 owner
    statusText = t("toolConfirm.failure", { error: emailAuthError.message });
    statusClass = "failed";
  }

  return (
    <>
      <div
      data-testid="tool-confirm-row"
      {...withLiteralClass("tool-confirm-row", styles.row)}
    >
        <button
          type="button"
          data-hook="messages-esc-tool-confirm-button"
          {...withLiteralClass(
            "tool-confirm-button",
            styles.button,
            buttonDisabled && styles.buttonDisabled
          )}
          onClick={handleConfirmExecute}
          disabled={buttonDisabled}
        >
          {buttonLabel}
        </button>
        {statusText && (
          <div
            {...withLiteralClass(
              `tool-confirm-status ${statusClass === "success" ? "success" : "failed"}`,
              styles.status,
              statusClass === "success"
                ? styles.statusSuccess
                : styles.statusFailed
            )}
          >
            {statusText}
          </div>
        )}
      </div>
    </>
  );
};
