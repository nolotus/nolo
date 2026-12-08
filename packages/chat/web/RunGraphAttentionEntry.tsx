import React, { memo, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  dismissRunGraphAttention,
  hydrateRunGraphFromServer,
  getRunGraphSummary,
  getRunGraphVersion,
  subscribeRunGraph,
  type ClientRunGraphNode,
} from "chat/runGraph/runGraphClientStore";
import { CONTROL_AGENT_RUN_ENDPOINT } from "./useAgentRuns";

export type RunGraphAttentionEntryProps = {
  userId?: string | null;
  onSelectDialog?: (dialogId: string, runId: string) => void;
};

/**
 * G2 Attention-First global run entry (Web / Desktop):
 * - Zero running & zero attention => renders nothing (0 visual noise).
 * - Default state is a single compact pill (`需要你处理 (N)` / `运行中 M`).
 * - Clicking expands attention items first, then active running tasks,
 *   letting the user jump directly to the target dialog with 0ms reconnect.
 */
export const RunGraphAttentionEntry = memo(function RunGraphAttentionEntry({
  userId,
  onSelectDialog,
}: RunGraphAttentionEntryProps) {
  const getSnapshot = useCallback(() => getRunGraphVersion(), []);
  useSyncExternalStore(subscribeRunGraph, getSnapshot, getSnapshot);
  const [expanded, setExpanded] = useState(false);

  // Hydrate initial graph on mount + visibility return (throttled >=5s; stops on 404).
  useEffect(() => {
    const uid = typeof userId === "string" ? userId.trim() : "";
    if (!uid || typeof fetch !== "function") return;
    let disposed = false;
    let unavailable = false;
    let lastAt = 0;
    const hydrate = (force: boolean) => {
      if (disposed || unavailable) return;
      const now = Date.now();
      if (!force && now - lastAt < 5_000) return;
      lastAt = now;
      void fetch(CONTROL_AGENT_RUN_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ action: "graph" }),
      })
        .then(async (res) => {
          if (disposed) return;
          if (res.status === 404) {
            unavailable = true;
            return;
          }
          if (!res.ok) return;
          const payload = await res.json().catch(() => null);
          if (!disposed && payload) hydrateRunGraphFromServer(payload, uid);
        })
        .catch(() => {});
    };
    hydrate(true);
    const onVis = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        hydrate(false);
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVis);
    }
    return () => {
      disposed = true;
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVis);
      }
    };
  }, [userId]);

  const summary = useMemo(() => getRunGraphSummary(userId), [userId, getRunGraphVersion()]);
  const { attentionCount, runningCount, attentionNodes, runningNodes } = summary;

  if (attentionCount === 0 && runningCount === 0) return null;

  const pillLabel =
    attentionCount > 0 && runningCount > 0
      ? `需要你处理 (${attentionCount}) · 运行中 ${runningCount}`
      : attentionCount > 0
        ? `需要你处理 (${attentionCount})`
        : `运行中 ${runningCount}`;

  const handleOpen = (node: ClientRunGraphNode) => {
    if (node.needsAttention && userId) {
      dismissRunGraphAttention(userId, node.runId);
    }
    setExpanded(false);
    onSelectDialog?.(node.dialogId, node.runId);
  };

  return (
    <div data-testid="run-graph-attention-entry" style={{ position: "relative", display: "inline-block" }}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          padding: "4px 10px",
          borderRadius: 999,
          border: "1px solid currentColor",
          background: "transparent",
          fontSize: 12,
          cursor: "pointer",
        }}
      >
        <span aria-hidden="true">{attentionCount > 0 ? "●" : "⚙"}</span>
        <span>{pillLabel}</span>
      </button>
      {expanded && (
        <div
          role="region"
          aria-label="后台任务与待处理队列"
          style={{
            position: "absolute",
            right: 0,
            top: "100%",
            marginTop: 6,
            minWidth: 260,
            maxWidth: 360,
            padding: 8,
            borderRadius: 10,
            border: "1px solid rgba(128,128,128,0.25)",
            background: "var(--background, #fff)",
            boxShadow: "0 6px 20px rgba(0,0,0,0.12)",
            zIndex: 50,
            display: "flex",
            flexDirection: "column",
            gap: 6,
          }}
        >
          {attentionNodes.map((node) => (
            <button
              key={`attn-${node.runId}`}
              type="button"
              onClick={() => handleOpen(node)}
              style={{
                textAlign: "left",
                padding: "6px 8px",
                borderRadius: 6,
                border: "none",
                background: "rgba(220,38,38,0.08)",
                cursor: "pointer",
                fontSize: 12,
              }}
            >
              <div>⚠ {node.title || node.agentName || node.runId.slice(0, 8)}</div>
              <div style={{ opacity: 0.72 }}>
                {node.attentionReason === "failed" ? "执行失败，需处理" : "需要你确认"}
              </div>
            </button>
          ))}
          {runningNodes.map((node) => (
            <button
              key={`run-${node.runId}`}
              type="button"
              onClick={() => handleOpen(node)}
              style={{
                textAlign: "left",
                padding: "6px 8px",
                borderRadius: 6,
                border: "none",
                background: "rgba(128,128,128,0.08)",
                cursor: "pointer",
                fontSize: 12,
              }}
            >
              <div>⚙ {node.title || node.agentName || node.runId.slice(0, 8)}</div>
              <div style={{ opacity: 0.72 }}>
                {node.inFlight ? `正在执行 ${node.inFlight}` : "运行中"}
                {node.toolCallCount !== undefined ? ` · ${node.toolCallCount} tools` : ""}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
});

export default RunGraphAttentionEntry;
