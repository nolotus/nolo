/** The host persists and sends; this component obtains consent for the exact text. */
import * as stylex from "@stylexjs/stylex";
import React, { useCallback, useRef, useState } from "react";
import { ArrowRight as LuArrowRight, Check as LuCheck } from "lucide-react";
import type { UiCardSendMessageAction } from "ai/tools/uiCardSchema";
import type { AskChoiceSubmitOutcome } from "../askChoiceSubmitCommand";
import { sendMessageActionStyles as styles } from "./sendMessageActionStyles";

export interface SendMessageActionButtonProps {
  action: UiCardSendMessageAction;
  /** 宿主判定当前可操作（非只读、非流式、目标对话已解析）。 */
  interactive: boolean;
  /** core 落库的 `phase: "submitted"`；已提交只读。 */
  submitted: boolean;
  /** 宿主执行「先持久化、后发送」，返回共享闸门的 outcome。 */
  onSend: (action: UiCardSendMessageAction) => Promise<AskChoiceSubmitOutcome>;
}

export function SendMessageActionButton({
  action,
  interactive,
  submitted,
  onSend,
}: SendMessageActionButtonProps) {
  const [preview, setPreview] = useState<UiCardSendMessageAction | null>(null);
  const needsConfirmation = action.userMessage.trim() !== action.label.trim();
  const [pending, setPending] = useState(false);
  const [persistFailed, setPersistFailed] = useState(false);
  const [settledLocally, setSettledLocally] = useState(false);
  // 同步闸门：state 更新是异步的，连点必须由 ref 立刻拦住。
  const inFlightRef = useRef(false);

  const settled = submitted || settledLocally;
  const disabled = !interactive || pending || settled;

  const previewOpen = interactive && !settled && needsConfirmation && preview?.id === action.id &&
    preview.label === action.label && preview.userMessage === action.userMessage;

  const submit = useCallback(() => {
    if (inFlightRef.current || !interactive || settled) return;
    inFlightRef.current = true;
    setPending(true);
    setPersistFailed(false);
    void onSend(action)
      .then((outcome) => {
        if (outcome.status === "persist-failed") {
          // 什么都没发出去：保持可点，错误可见。
          setPersistFailed(true);
          return;
        }
        // sent / skipped 都是终态（skipped 含「已提交 / 目标无效」，没有可重试的动作）。
        setSettledLocally(true);
      })
      .catch((error) => {
        // 未知阶段的失败：可能已经发出，冻结而不是允许重复发送；聊天侧自行呈现错误。
        console.warn("[SendMessageActionButton] sendMessage submit failed:", error);
        setSettledLocally(true);
      })
      .finally(() => {
        inFlightRef.current = false;
        setPending(false);
      });
  }, [action, interactive, onSend, settled]);

  const label = pending ? "发送中…" : action.label;

  return (
    <div {...stylex.props(styles.wrap)} data-hook="interaction-send-message">
      <button
        type="button"
        onClick={needsConfirmation ? () => setPreview(action) : submit}
        aria-expanded={needsConfirmation ? previewOpen : undefined}
        disabled={disabled}
        aria-busy={pending}
        data-action-id={action.id}
        {...stylex.props(
          styles.button,
          !disabled && styles.buttonInteractive,
          disabled && !settled && styles.buttonDisabled,
          settled && styles.buttonSettled,
        )}
      >
        <span {...stylex.props(styles.label)}>{label}</span>
        {settled ? (
          <LuCheck
            size={13}
            aria-hidden="true"
            {...stylex.props(styles.icon, styles.iconSettled)}
          />
        ) : (
          <LuArrowRight
            size={13}
            aria-hidden="true"
            {...stylex.props(styles.icon, !disabled && styles.iconInteractive)}
          />
        )}
      </button>
      {previewOpen && (
        <div {...stylex.props(styles.preview)} data-hook="send-message-preview">
          <div>将发送以下消息：</div>
          <div {...stylex.props(styles.previewText)}>{action.userMessage}</div>
          <div {...stylex.props(styles.previewActions)}>
            <button type="button" disabled={pending} onClick={submit} {...stylex.props(styles.button, !pending && styles.buttonInteractive)}>
              确认发送
            </button>
            <button type="button" disabled={pending} onClick={() => setPreview(null)} {...stylex.props(styles.button, !pending && styles.buttonInteractive)}>
              取消
            </button>
          </div>
        </div>
      )}
      {persistFailed && !settled && (
        <div role="alert" {...stylex.props(styles.error)}>
          保存失败，请重试
        </div>
      )}
    </div>
  );
}

export default React.memo(SendMessageActionButton);
