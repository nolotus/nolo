import React, {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useExclusiveEscapeOverlay } from "app/settings/hotkeyRuntimeBridge";
import {
  dismissRunGraphAttention,
  hydrateRunGraphFromServer,
  getRunGraphSummary,
  getRunGraphVersion,
  subscribeRunGraph,
  type ClientRunGraphAttentionReason,
  type ClientRunGraphNode,
} from "chat/runGraph/runGraphClientStore";
import {
  getRunAttentionDismissalsVersion,
  isRunAttentionDismissed,
  recordRunAttentionDismissed,
  subscribeRunAttentionDismissals,
} from "./runGraphAttentionDismissals";
import { CONTROL_AGENT_RUN_ENDPOINT } from "./useAgentRuns";

export type RunGraphAttentionEntryProps = {
  userId?: string | null;
  /** Active content key from current route (`extractActiveRouteKey(location.pathname)`). */
  activeRouteKey?: string | null;
  onSelectDialog?: (dialogId: string, runId: string) => void;
};

function matchesActiveDialog(
  uid: string,
  dialogId: string,
  activeRouteKey: string,
): boolean {
  if (!dialogId || !activeRouteKey) return false;
  return (
    activeRouteKey === dialogId ||
    activeRouteKey === `dialog-${uid}-${dialogId}`
  );
}

function formatAttentionSubtitle(
  reason?: ClientRunGraphAttentionReason,
): string {
  switch (reason) {
    case "failed":
      return "执行失败";
    case "stalled":
      return "长时间无响应，请检查";
    case "done":
      return "后台任务已完成";
    case "approval_required":
    default:
      return "等待你确认";
  }
}

/**
 * G2 Attention-First global run entry (Web / Desktop):
 * - Zero running & zero unacknowledged attention => renders nothing (0 visual noise).
 * - Compact header badge (`待处理 N` / `运行中 M`) inside `.ChatSidebar__header-actions`
 *   so starting/finishing runs never shifts the conversation list vertically.
 * - Dismissals persist per `(userId, runId, updatedAt)` across reloads and `visibilitychange`
 *   re-hydrations, and terminal attention items auto-clear once the user views that dialog.
 */
export const RunGraphAttentionEntry = memo(function RunGraphAttentionEntry({
  userId,
  activeRouteKey,
  onSelectDialog,
}: RunGraphAttentionEntryProps) {
  const uid = typeof userId === "string" ? userId.trim() : "";
  const graphVersion = useSyncExternalStore(
    subscribeRunGraph,
    getRunGraphVersion,
    getRunGraphVersion,
  );
  const dismissalVersion = useSyncExternalStore(
    subscribeRunAttentionDismissals,
    getRunAttentionDismissalsVersion,
    getRunAttentionDismissalsVersion,
  );

  const [expanded, setExpanded] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const summary = useMemo(() => getRunGraphSummary(uid), [uid, graphVersion]);
  const { runningCount, runningNodes } = summary;

  const attentionNodes = useMemo(
    () =>
      uid
        ? summary.attentionNodes.filter(
            (node) => !isRunAttentionDismissed(uid, node.runId, node.updatedAt),
          )
        : [],
    [uid, summary.attentionNodes, dismissalVersion],
  );
  const attentionCount = attentionNodes.length;
  const hasEntries = attentionCount > 0 || runningCount > 0;

  useEffect(() => {
    if (!hasEntries && expanded) {
      setExpanded(false);
    }
  }, [hasEntries, expanded]);

  useExclusiveEscapeOverlay(
    "run-graph-attention-popover",
    expanded && hasEntries,
    () => setExpanded(false),
  );

  // Close popover on outside pointerdown.
  useEffect(() => {
    if (!expanded || !hasEntries || typeof document === "undefined") return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        containerRef.current &&
        event.target instanceof Node &&
        !containerRef.current.contains(event.target)
      ) {
        setExpanded(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [expanded, hasEntries]);

  // Hydrate initial graph on mount + visibility return (throttled >=5s; stops on 404).
  useEffect(() => {
    if (!uid || typeof fetch !== "function") return;
    let disposed = false;
    let unavailable = false;
    let lastAt = 0;
    let controller: AbortController | null = null;
    const hydrate = (force: boolean) => {
      if (disposed || unavailable) return;
      const now = Date.now();
      if (!force && now - lastAt < 5_000) return;
      lastAt = now;
      controller?.abort();
      const localController = new AbortController();
      controller = localController;
      void fetch(CONTROL_AGENT_RUN_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ action: "graph" }),
        signal: localController.signal,
      })
        .then(async (res) => {
          if (disposed || localController.signal.aborted) return;
          if (res.status === 404) {
            unavailable = true;
            return;
          }
          if (!res.ok) return;
          const payload = await res.json().catch(() => null);
          if (disposed || localController.signal.aborted) return;
          if (payload) {
            hydrateRunGraphFromServer(payload, uid);
          }
        })
        .catch(() => {});
    };
    hydrate(true);
    const onVis = () => {
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "visible"
      ) {
        hydrate(false);
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVis);
    }
    return () => {
      disposed = true;
      controller?.abort();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVis);
      }
    };
  }, [uid]);

  // Keep shared in-memory store aligned with persisted dismissals and auto-acknowledge
  // terminal attention items when the user is already viewing the target dialog.
  useEffect(() => {
    if (!uid) return;
    for (const node of summary.attentionNodes) {
      if (isRunAttentionDismissed(uid, node.runId, node.updatedAt)) {
        dismissRunGraphAttention(uid, node.runId);
      }
    }
    if (!activeRouteKey) return;
    const viewedTerminal = attentionNodes.filter(
      (node) =>
        node.status !== "running" &&
        matchesActiveDialog(uid, node.dialogId, activeRouteKey),
    );
    if (viewedTerminal.length > 0) {
      recordRunAttentionDismissed(
        uid,
        viewedTerminal.map((node) => ({
          runId: node.runId,
          updatedAt: node.updatedAt,
        })),
      );
      for (const node of viewedTerminal) {
        dismissRunGraphAttention(uid, node.runId);
      }
    }
  }, [uid, activeRouteKey, summary.attentionNodes, attentionNodes]);

  const dismissSingle = useCallback(
    (node: ClientRunGraphNode) => {
      if (!uid) return;
      recordRunAttentionDismissed(uid, [
        { runId: node.runId, updatedAt: node.updatedAt },
      ]);
      dismissRunGraphAttention(uid, node.runId);
      if (attentionCount <= 1 && runningCount === 0) {
        setExpanded(false);
      }
    },
    [uid, attentionCount, runningCount],
  );

  const handleOpen = useCallback(
    (node: ClientRunGraphNode) => {
      if (node.needsAttention && uid) {
        recordRunAttentionDismissed(uid, [
          { runId: node.runId, updatedAt: node.updatedAt },
        ]);
        dismissRunGraphAttention(uid, node.runId);
      }
      setExpanded(false);
      onSelectDialog?.(node.dialogId, node.runId);
    },
    [uid, onSelectDialog],
  );

  const handleDismissAll = useCallback(() => {
    if (!uid || attentionNodes.length === 0) return;
    recordRunAttentionDismissed(
      uid,
      attentionNodes.map((node) => ({
        runId: node.runId,
        updatedAt: node.updatedAt,
      })),
    );
    for (const node of attentionNodes) {
      dismissRunGraphAttention(uid, node.runId);
    }
    if (runningCount === 0) {
      setExpanded(false);
    }
  }, [uid, attentionNodes, runningCount]);

  if (attentionCount === 0 && runningCount === 0) return null;

  const badgeText =
    attentionCount > 0 && runningCount > 0
      ? `待处理 ${attentionCount} · ${runningCount}`
      : attentionCount > 0
        ? `待处理 ${attentionCount}`
        : `运行中 ${runningCount}`;

  const fullTitle =
    attentionCount > 0 && runningCount > 0
      ? `需要你处理 (${attentionCount}) · 运行中 ${runningCount}`
      : attentionCount > 0
        ? `需要你处理 (${attentionCount})`
        : `后台运行中 (${runningCount})`;

  return (
    <div
      ref={containerRef}
      data-testid="run-graph-attention-entry"
      className="ChatSidebar__attention-entry"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        aria-label={fullTitle}
        title={fullTitle}
        data-has-attention={attentionCount > 0 ? "true" : undefined}
        className="ChatSidebar__attention-badge"
      >
        <span
          aria-hidden="true"
          className="ChatSidebar__attention-dot"
          data-tone={attentionCount > 0 ? "attention" : "running"}
        />
        <span className="ChatSidebar__attention-label">{badgeText}</span>
      </button>
      {expanded && (
        <div
          role="region"
          aria-label="后台任务与待处理队列"
          className="ChatSidebar__attention-popover"
        >
          {attentionNodes.length > 0 && (
            <div className="ChatSidebar__attention-section-head">
              <span>待处理 ({attentionNodes.length})</span>
              {uid && (
                <button
                  type="button"
                  onClick={handleDismissAll}
                  className="ChatSidebar__attention-clear-all"
                >
                  全部忽略
                </button>
              )}
            </div>
          )}
          {attentionNodes.map((node) => {
            const label =
              node.title || node.agentName || node.runId.slice(0, 8);
            return (
              <div
                key={`attn-${node.runId}`}
                className="ChatSidebar__attention-item"
                data-tone="attention"
              >
                <button
                  type="button"
                  title={label}
                  onClick={() => handleOpen(node)}
                  className="ChatSidebar__attention-item-main"
                >
                  <div className="ChatSidebar__attention-item-title">
                    {label}
                  </div>
                  <div className="ChatSidebar__attention-item-sub">
                    {formatAttentionSubtitle(node.attentionReason)}
                  </div>
                </button>
                <button
                  type="button"
                  aria-label={`忽略 ${label}`}
                  title="忽略此项"
                  onClick={() => dismissSingle(node)}
                  className="ChatSidebar__attention-item-dismiss"
                >
                  ×
                </button>
              </div>
            );
          })}
          {runningNodes.length > 0 && attentionNodes.length > 0 && (
            <div className="ChatSidebar__attention-section-head">
              <span>运行中 ({runningNodes.length})</span>
            </div>
          )}
          {runningNodes.map((node) => {
            const label =
              node.title || node.agentName || node.runId.slice(0, 8);
            return (
              <div
                key={`run-${node.runId}`}
                className="ChatSidebar__attention-item"
                data-tone="running"
              >
                <button
                  type="button"
                  title={label}
                  onClick={() => handleOpen(node)}
                  className="ChatSidebar__attention-item-main"
                >
                  <div className="ChatSidebar__attention-item-title">
                    {label}
                  </div>
                  <div className="ChatSidebar__attention-item-sub">
                    {node.inFlight ? `正在执行 ${node.inFlight}` : "运行中"}
                    {node.toolCallCount !== undefined
                      ? ` · ${node.toolCallCount} tools`
                      : ""}
                  </div>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

export default RunGraphAttentionEntry;
