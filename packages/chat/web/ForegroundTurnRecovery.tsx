import { useDialogMessages } from "chat/messages/storeMessage";
import { useCurrentServer } from "app-contracts/storeRuntimeServer";
import React, { useEffect, useState } from "react";
import { useTranslation } from "app-contracts/i18n/react";

import {
  clearForegroundExecutionClientState,
  observeForegroundExecutionPayload,
} from "ai/agent/foregroundExecutionClientState";
import { deriveIncompleteBrowserTurn } from "./incompleteBrowserTurn";
import { useAppDispatch } from "app/store";
import {
  setRecoveredForegroundTurn,
  useActiveControllers,
  useRecoveredForegroundTurn,
} from "chat/dialog/dialogSlice";
import { useCurrentDialogConfig } from "chat/dialog/useCurrentDialogConfig";
import { initMsgs } from "chat/messages/messageSlice";
import { useToken } from "identity";
import {
  deriveRecoveryDisplayPhase,
  FOREGROUND_ATTACH_HINT_DELAY_MS,
  type RecoveryDisplayPhase,
} from "./foregroundTurnRecoveryDisplay";
import { observeForegroundTurnRecoveryWithRetry, shouldStartForegroundTurnRecovery } from "./foregroundTurnRecoveryObserver";
import { useHasActiveBackgroundRun } from "./useAgentRuns";

const RECOVERY_DISPLAY_DEFAULTS: Record<RecoveryDisplayPhase, string> = {
  attaching: "正在同步回复…",
  running: "正在后台继续生成…",
  interrupted: "连接暂时中断，可点击刷新查看回复",
};

/**
 * Recovery observer for a server-owned current-dialog turn.
 *
 * Normal online typing still uses the original foreground response stream.
 * This observer stays dormant while this tab owns a local controller. After
 * refresh/tab reopen that controller is gone, so we attach to the durable
 * dialog event channel instead.
 *
 * P0/P1 recovery contract:
 * - never re-POST the user turn;
 * - show that the detached turn is still alive;
 * - retain the server executionId so Stop targets this exact turn;
 * - when it reaches a terminal event, reload persisted dialog messages;
 * - idle dialogs do not keep a permanent recovery SSE connection open;
 * - a transport drop is not an execution failure and must not be rendered as
 *   one; the reply-area hint distinguishes attaching / running / interrupted;
 * - starts only while the last persisted row is still the user's and no local
 *   controller owns the turn; a no-evidence attach is retried a bounded number
 *   of times (re-reading persisted history between attempts), then the turn
 *   state is left unknown instead of staying silently stale forever.
 */
export const ForegroundTurnRecovery: React.FC<{ dialogId: string }> = ({
  dialogId,
}) => {
  const { t } = useTranslation("chat");
  const dispatch = useAppDispatch();
  const token = useToken();
  const server = useCurrentServer();
  const dialogConfig = useCurrentDialogConfig();
  const runtimeDialogKey = dialogConfig?.dbKey ?? null;
  const activeControllers = useActiveControllers(runtimeDialogKey);
  const recoveredForegroundTurn = useRecoveredForegroundTurn(runtimeDialogKey);
  const hasActiveBackgroundRun = useHasActiveBackgroundRun(dialogId);
  const hasLocalForegroundOwner = Object.keys(activeControllers).length > 0 || hasActiveBackgroundRun;
  const messages = useDialogMessages(dialogId);

  // Display-only local state for the reply-area hint. The durable store keeps
  // its single `recoveredForegroundTurn` fact; everything here is derived
  // per-attempt and cleared by cleanup / terminal / window exhaustion.
  const [attachHintElapsed, setAttachHintElapsed] = useState(false);
  const [sawForegroundLifecycle, setSawForegroundLifecycle] = useState(false);
  const [streamDropped, setStreamDropped] = useState(false);
  const [attachSettled, setAttachSettled] = useState(false);
  const replyMaybePending = Boolean(deriveIncompleteBrowserTurn({
    messages,
    isLoadingInitial: false,
    hasLocalOwner: hasLocalForegroundOwner,
    recoveredForegroundTurn: null,
    forRecovery: true,
  }));

  useEffect(() => {
    setAttachHintElapsed(false);
    setSawForegroundLifecycle(false);
    setStreamDropped(false);
    setAttachSettled(false);

    // The predicate is the single semantic gate; the plain checks after it
    // only narrow dialogId/token/server for the typed session call below.
    if (
      !shouldStartForegroundTurnRecovery({
        dialogId,
        token,
        server,
        hasLocalForegroundOwner,
        replyMaybePending,
      }) ||
      !dialogId ||
      !token ||
      !server
    ) {
      setRecoveredForegroundTurn({
        dialogKey: runtimeDialogKey,
        status: null,
      });
      return;
    }

    const controller = new AbortController();
    let refreshSettled = false;
    const attachHintTimer = setTimeout(
      () => setAttachHintElapsed(true),
      FOREGROUND_ATTACH_HINT_DELAY_MS,
    );

    const refreshPersistedMessages = async () => {
      if (refreshSettled) return;
      refreshSettled = true;
      setAttachSettled(true);
      setRecoveredForegroundTurn({
        dialogKey: runtimeDialogKey,
        status: null,
      });
      try {
        // 手上已有该对话的完整 key（dialogConfig.dbKey）：带上它，服务端走
        // O(1) 规范 key 路径，而不是 keyless 的 `dialog-*` 全命名空间扫描。
        await dispatch(
          initMsgs({ dialogId, dialogKey: runtimeDialogKey ?? undefined })
        ).unwrap();
      } catch {
        // The normal dialog bootstrap/error surface remains authoritative.
      }
    };

    // Between bounded re-attaches, re-read persisted history: a reply that was
    // persisted while the durable channel gave us no frame must still land in
    // the store instead of leaving the page on the stale user row.
    const rereadPersistedMessages = () => {
      void dispatch(
        initMsgs({ dialogId, dialogKey: runtimeDialogKey ?? undefined })
      )
        .unwrap()
        .catch(() => {});
    };

    void observeForegroundTurnRecoveryWithRetry({
      controller,
      origin: String(server),
      dialogId,
      token,
      retryAfterLifecycleDrop: true,
      callbacks: {
        onForegroundEvent: (event) => observeForegroundExecutionPayload(event),
        onLifecycle: () => setSawForegroundLifecycle(true),
        onRunning: () =>
          setRecoveredForegroundTurn({
            dialogKey: runtimeDialogKey,
            status: "running",
          }),
        onTerminal: refreshPersistedMessages,
        onAttemptStart: () => {
          // Per-attempt facts: a previous attempt's silence/drop must not leak
          // into the new attempt's display state.
          setStreamDropped(false);
          setSawForegroundLifecycle(false);
        },
        onRetryScheduled: () => {
          setStreamDropped(false);
          setSawForegroundLifecycle(false);
          rereadPersistedMessages();
        },
        onDropped: () => setStreamDropped(true),
        onExhausted: () => {
          // Final persisted check to catch replies that landed near the end of the retry window.
          rereadPersistedMessages();
          // Bounded window ended with zero lifecycle evidence: the turn state
          // is unknown. Stop quietly — never claim a failure that was not seen.
          setAttachSettled(true);
          setRecoveredForegroundTurn({
            dialogKey: runtimeDialogKey,
            status: null,
          });
          clearForegroundExecutionClientState(dialogId);
        },
      },
    });

    return () => {
      clearTimeout(attachHintTimer);
      controller.abort();
      setRecoveredForegroundTurn({
        dialogKey: runtimeDialogKey,
        status: null,
      });
      setAttachHintElapsed(false);
      setSawForegroundLifecycle(false);
      setStreamDropped(false);
      setAttachSettled(false);
      // Do NOT clear the execution-id cache here. This cleanup also runs when a
      // recovered observer hands ownership back to a local live controller;
      // clearing here could erase the live stream's freshly observed identity.
      // Terminal events and exhausted windows own cache cleanup instead.
    };
  }, [
    dialogId,
    dispatch,
    hasLocalForegroundOwner,
    replyMaybePending,
    runtimeDialogKey,
    server,
    token,
  ]);

  const displayPhase = deriveRecoveryDisplayPhase({
    hasLocalForegroundOwner,
    recoveredForegroundTurn,
    sawForegroundLifecycle,
    streamDropped,
    attachSettled,
    attachHintElapsed,
    replyMaybePending,
  });

  if (!displayPhase) return null;

  const isInterrupted = displayPhase === "interrupted";
  const handleManualRefresh = () => {
    void dispatch(
      initMsgs({ dialogId, dialogKey: runtimeDialogKey ?? undefined }),
    )
      .unwrap()
      .catch(() => {});
  };

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="foreground-turn-recovery"
      data-phase={displayPhase}
      style={{
        display: "flex",
        justifyContent: "center",
        padding: "8px 12px",
      }}
    >
      <div
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          padding: "5px 12px",
          borderRadius: 999,
          fontSize: 12,
          lineHeight: "18px",
          color: "var(--text-secondary, #64748b)",
          background: "var(--bg-secondary, rgba(148, 163, 184, 0.12))",
          border: "1px solid var(--border, rgba(148, 163, 184, 0.24))",
        }}
      >
        <span
          aria-hidden="true"
          style={{
            width: 7,
            height: 7,
            borderRadius: "50%",
            background: isInterrupted
              ? "var(--warning, #d97706)"
              : "var(--primary, #3b82f6)",
            flexShrink: 0,
            opacity: 0.9,
          }}
        />
        <span>
          {t(`foregroundTurnRecovery.${displayPhase}`, {
            defaultValue: RECOVERY_DISPLAY_DEFAULTS[displayPhase],
          })}
        </span>
        {isInterrupted && (
          <button
            type="button"
            onClick={handleManualRefresh}
            style={{
              marginLeft: 2,
              padding: "1px 8px",
              borderRadius: 999,
              border: "1px solid var(--border, rgba(148, 163, 184, 0.35))",
              background: "var(--bg-primary, transparent)",
              color: "var(--text-primary, inherit)",
              fontSize: 11,
              cursor: "pointer",
            }}
          >
            {t("foregroundTurnRecovery.refresh", { defaultValue: "刷新" })}
          </button>
        )}
      </div>
    </div>
  );
};

export default ForegroundTurnRecovery;
