import * as stylex from "@stylexjs/stylex";
import { messageInputStyles } from "./messageInputStyles";
import { withLiteralClass } from "./withLiteralClass";
import "./chatStylexEscapeHatch.css";
import { ArrowUp as LuArrowUp, Loader as LuLoader } from "lucide-react";
import { useActiveControllers, useRecoveredForegroundTurn } from "chat/dialog/dialogSlice";
import { useCurrentDialogConfig } from "chat/dialog/useCurrentDialogConfig";
import { useHasStreamingMessage } from "chat/messages/messageSlice";
import { useTranslation } from "app-contracts/i18n/react";
import { toast } from "app-contracts/toast";
import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { useStopCurrentForegroundTurn } from "./useStopCurrentForegroundTurn";

interface SendButtonProps {
  onClick: () => void;
  disabled: boolean;
  /**
   * Sending in flight (e.g. quick-chat 正在做意图分类/建对话)。渲染 loading
   * 形态（转圈 + aria-busy），同时禁用重复点击，给用户立即可见的反馈。
   * - `loading` 仅在 `canAbort` 为 false 时生效；停止生成态优先级更高。
   */
  loading?: boolean;
  testId?: string;
}

const SendButton: React.FC<SendButtonProps> = ({
  onClick,
  disabled,
  loading = false,
  testId,
}) => {
  const { t } = useTranslation("chat");
  const activeControllers = useActiveControllers();
  const hasStreamingMessage = useHasStreamingMessage();
  const dialogConfig = useCurrentDialogConfig();
  const recoveredForegroundTurn = useRecoveredForegroundTurn(dialogConfig?.dbKey);
  const canAbort =
    Object.keys(activeControllers).length > 0 ||
    hasStreamingMessage ||
    recoveredForegroundTurn === "running";
  const isLoading = !canAbort && loading;
  const stopCurrentForegroundTurn = useStopCurrentForegroundTurn();

  const [isAnimating, setIsAnimating] = useState(false);
  const animTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (animTimerRef.current !== null) {
        clearTimeout(animTimerRef.current);
        animTimerRef.current = null;
      }
    };
  }, []);

  const handleAbortAllMessages = useCallback(() => {
    stopCurrentForegroundTurn();
    toast.success(t("allMessagesAborted", "已停止生成"), { duration: 3000 });
  }, [stopCurrentForegroundTurn, t]);

  // 全局 Escape 键快捷打断（无模态框时生效）
  useEffect(() => {
    if (!canAbort) return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const hasModal =
        typeof document !== "undefined" &&
        Boolean(
          document.querySelector(
            ".modal--open, .c-dialog, dialog[open], [role='dialog']"
          )
        );
      if (hasModal) return;

      e.preventDefault();
      handleAbortAllMessages();
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => {
      window.removeEventListener("keydown", handleGlobalKeyDown);
    };
  }, [canAbort, handleAbortAllMessages]);

  const handleClick = useCallback(() => {
    if (canAbort) {
      handleAbortAllMessages();
      return;
    }
    // Loading 期间屏蔽重复点击，避免连发。
    if (isLoading) return;
    onClick();
    setIsAnimating(true);
    if (animTimerRef.current !== null) clearTimeout(animTimerRef.current);
    animTimerRef.current = setTimeout(() => {
      animTimerRef.current = null;
      setIsAnimating(false);
    }, 500);
  }, [canAbort, isLoading, handleAbortAllMessages, onClick]);

  const handleMouseDown = useCallback<
    React.MouseEventHandler<HTMLButtonElement>
  >((event) => {
    // Keep textarea focus on pointer send/stop clicks; keyboard activation
    // still works normally because this only affects mouse down.
    event.preventDefault();
  }, []);

  const variantClass = canAbort
    ? "stop-mode"
    : isLoading
      ? "loading"
      : "send-mode";
  const isEffectivelyDisabled = (disabled || isLoading) && !canAbort;
  const ariaLabel = canAbort
    ? t("stopAllGeneration")
    : isLoading
      ? t("sendLoading", "Sending…")
      : t("send");
  const ariaTitle = canAbort
    ? t("stopAllGeneration")
    : isLoading
      ? t("sendLoading", "Sending…")
      : t("send");

  return (
    <button
      type="button"
      data-hook="chat-esc-send-button"
      data-testid={testId}
      data-loading={isLoading ? "true" : undefined}
      aria-busy={isLoading || undefined}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      disabled={isEffectivelyDisabled}
      aria-label={ariaLabel}
      title={ariaTitle}
      {...withLiteralClass(
        `send-button ${variantClass}`,
        messageInputStyles.sendButton,
        canAbort
          ? messageInputStyles.stopMode
          : isLoading
            ? messageInputStyles.sendButtonLoading
            : messageInputStyles.sendMode,
        isEffectivelyDisabled && messageInputStyles.sendButtonDisabled
      )}
    >
      {canAbort ? (
        <div
          aria-hidden="true"
          {...withLiteralClass("stop-indicator", messageInputStyles.stopIndicator)}
        />
      ) : isLoading ? (
        <LuLoader
          size={20}
          strokeWidth={1.8}
          data-hook="chat-esc-send-loading"
          aria-hidden="true"
          {...withLiteralClass("send-loading-icon", messageInputStyles.sendLoadingIcon)}
        />
      ) : (
        <LuArrowUp
          size={20}
          strokeWidth={1.75}
          data-hook="chat-esc-send-icon"
          aria-hidden="true"
          {...withLiteralClass(
            `send-icon ${isAnimating ? "animating" : ""}`,
            messageInputStyles.sendIcon,
            isAnimating && messageInputStyles.sendIconAnimating
          )}
        />
      )}
    </button>
  );
};

export default SendButton;
