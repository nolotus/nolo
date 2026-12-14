import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine as LuArrowDownToLine,
  LoaderCircle as LuLoaderCircle,
  RefreshCw as LuRefreshCw,
  Rocket as LuRocket,
} from "lucide-react";
import { Tooltip } from "render/web/ui/Tooltip";
import { isDesktopApp } from "app-contracts/env";
import { describeDesktopUpdaterText } from "core/desktop/desktopUpdaterMessages";
import type {
  DesktopUpdaterSnapshot,
  DesktopUpdaterOperation,
} from "core/desktop/desktopUpdaterState";

const POLL_INTERVAL_MS = 30_000;
const BUSY_POLL_INTERVAL_MS = 2_000;

const fetchSnapshot = async (signal?: AbortSignal): Promise<DesktopUpdaterSnapshot | null> => {
  try {
    const res = await fetch("/api/desktop-updater", {
      method: "GET",
      cache: "no-store",
      signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as DesktopUpdaterSnapshot;
  } catch {
    return null;
  }
};

const postAction = async (action: DesktopUpdaterOperation) => {
  try {
    await fetch("/api/desktop-updater", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    });
  } catch {
    // best-effort
  }
};

const formatBytes = (v?: number) => {
  if (!v || !Number.isFinite(v)) return "";
  const u = ["B", "KB", "MB", "GB"];
  let s = v, i = 0;
  while (s >= 1024 && i < u.length - 1) { s /= 1024; i += 1; }
  return `${s.toFixed(s >= 10 || i === 0 ? 0 : 1)}${u[i]}`;
};

const phaseLabel = (phase?: string): string => {
  switch (phase) {
    case "checking": return "检查更新中…";
    case "downloading": return "正在下载更新";
    case "ready_to_install": return "更新就绪，点击重启安装";
    case "applying": return "正在安装更新";
    case "update_available": return "有新版本可下载";
    case "up_to_date": return "已是最新版本";
    case "error": return "更新失败";
    default: return "检查更新";
  }
};

/**
 * error 状态本身不带操作类型（检查 / 下载 / 安装都会落到同一个 phase），
 * 直接写「检查失败」会把下载、安装失败误报成检查失败。这里从 statusHistory
 * 里 error 之前最近的一条状态反推当前处于哪个阶段。
 */
const FAILURE_STAGE_BY_STATUS: Record<string, "check" | "download" | "install"> = {
  checking: "check",
  "download-starting": "download",
  "downloading-full-bundle": "download",
  "download-progress": "download",
  "extracting-version": "download",
  "patch-applied": "download",
  "patch-chain-complete": "download",
  decompressing: "download",
  "download-complete": "download",
  applying: "install",
  "launching-new-version": "install",
  complete: "install",
  "quit-handoff-failed": "install",
};

const FAILURE_STAGE_LABEL: Record<"check" | "download" | "install", string> = {
  check: "检查更新失败",
  download: "下载更新失败",
  install: "安装更新失败",
};

const resolveFailureStage = (
  snapshot: DesktopUpdaterSnapshot | null,
): "check" | "download" | "install" | null => {
  const history = snapshot?.statusHistory ?? [];
  const last = history[history.length - 1];
  if (last?.status === "error") {
    for (let i = history.length - 2; i >= 0; i -= 1) {
      const stage = FAILURE_STAGE_BY_STATUS[history[i].status];
      if (stage) return stage;
    }
    // 没有可识别的前置状态时，不猜测失败阶段。
    return snapshot?.updateInfo?.error ? "check" : null;
  }
  // phase=error 但历史最后一条不是 error：updateInfo.error 由检查写入。
  return snapshot?.updateInfo?.error ? "check" : null;
};

export const SidebarUpdateButton: React.FC = () => {
  const [snapshot, setSnapshot] = useState<DesktopUpdaterSnapshot | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const sleepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fetchAbortRef.current?.abort();
      fetchAbortRef.current = null;
      if (sleepTimerRef.current !== null) {
        clearTimeout(sleepTimerRef.current);
        sleepTimerRef.current = null;
      }
    };
  }, []);

  const refresh = useCallback(async () => {
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    const s = await fetchSnapshot(controller.signal);
    if (mountedRef.current && !controller.signal.aborted) setSnapshot(s);
    return s;
  }, []);

  // Initial fetch on mount only.
  useEffect(() => {
    if (!isDesktopApp) return;
    void refresh();
  }, [refresh]);

  const hasActiveOperation = Boolean(snapshot?.activeOperation);

  // Poll: fast while busy, slow when idle (skip when tab hidden)
  useEffect(() => {
    if (!isDesktopApp) return;
    const interval = hasActiveOperation ? BUSY_POLL_INTERVAL_MS : POLL_INTERVAL_MS;
    timerRef.current = setInterval(() => {
      if (submittingRef.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void refresh();
    }, interval);
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [refresh, hasActiveOperation]);

  const handleClick = useCallback(async () => {
    if (submittingRef.current) return;
    const action =
      snapshot?.summary?.primaryAction ?? snapshot?.summary?.retryAction;
    if (!action) { await refresh(); return; }
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await postAction(action);
      // Fast-poll until operation settles or component unmounts
      const deadline = Date.now() + 180_000;
      while (mountedRef.current && Date.now() < deadline) {
        await new Promise<void>((resolve) => {
          sleepTimerRef.current = setTimeout(() => {
            sleepTimerRef.current = null;
            resolve();
          }, 1000);
        });
        if (!mountedRef.current) break;
        const s = await refresh();
        if (!mountedRef.current) break;
        if (!s) continue;
        if (s.updateInfo?.updateReady || !s.activeOperation) break;
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) setSubmitting(false);
    }
  }, [snapshot, refresh]);

  if (!isDesktopApp) return null;

  const phase = snapshot?.summary?.phase;
  // 失败态也要露出按钮：否则用户看不到「检查/下载/安装失败」的区分文案。
  const showButton =
    snapshot?.summary?.showToolbarButton === true;
  if (!showButton) return null;

  const isBusy = Boolean(snapshot?.activeOperation) || submitting;
  const primaryAction = snapshot?.summary?.primaryAction ?? snapshot?.summary?.retryAction;
  const progress = snapshot?.latestStatus?.details?.progress;
  const bytesDone = snapshot?.latestStatus?.details?.bytesDownloaded;
  const bytesTotal = snapshot?.latestStatus?.details?.totalBytes;

  const icon = isBusy ? (
    <LuLoaderCircle size={16} className="spin" aria-hidden="true" />
  ) : primaryAction === "apply" ? (
    <LuRocket size={16} aria-hidden="true" />
  ) : primaryAction === "download" ? (
    <LuArrowDownToLine size={16} aria-hidden="true" />
  ) : (
    <LuRefreshCw size={16} aria-hidden="true" />
  );

  const failureStage = phase === "error" ? resolveFailureStage(snapshot) : null;
  const label = phase === "error"
    ? (failureStage ? FAILURE_STAGE_LABEL[failureStage] : "更新失败")
    : phaseLabel(phase);
  const hasUpdate = phase === "update_available" || phase === "downloading" || phase === "ready_to_install";

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
    <Tooltip
      content={
        <div style={{ maxWidth: 220 }}>
          <div>{label}</div>
          {phase === "error" && snapshot?.summary?.statusMessage && (
            <div style={{ fontSize: 12, opacity: 0.8, marginTop: 4 }}>
              {describeDesktopUpdaterText(snapshot.summary.statusMessage)}
            </div>
          )}
          {typeof progress === "number" && (
            <div style={{ fontSize: 12, opacity: 0.8, marginTop: 4 }}>
              {progress}% — {formatBytes(bytesDone)} / {formatBytes(bytesTotal)}
            </div>
          )}
          {phase === "ready_to_install" && (
            <div style={{ fontSize: 12, opacity: 0.8, marginTop: 4 }}>
              重启后自动完成安装
            </div>
          )}
        </div>
      }
      placement="top"
    >
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={isBusy || !primaryAction}
        aria-label={label}
        className={`sidebar-update-btn${hasUpdate ? " sidebar-update-btn--has-update" : ""}${isBusy ? " sidebar-update-btn--busy" : ""}`}
      >
        {icon}
        {hasUpdate && (
          <span className="sidebar-update-btn__label" aria-hidden="true">
            {phase === "ready_to_install" ? "重启" : phase === "downloading" ? "下载" : "更新"}
          </span>
        )}
        {hasUpdate && (
          <span className="sidebar-update-btn__dot" aria-hidden="true" />
        )}
        <style>{`
          .sidebar-update-btn {
            position: relative;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 32px;
            height: 32px;
            border: 0;
            border-radius: 8px;
            background: transparent;
            color: var(--muted, #8a8f98);
            cursor: pointer;
            transition: background 0.15s, color 0.15s;
          }
          .sidebar-update-btn:hover {
            background: rgba(15, 23, 42, 0.07);
            color: var(--foreground, #0f172a);
          }
          .sidebar-update-btn:disabled {
            cursor: default;
            opacity: 0.6;
          }
          .sidebar-update-btn--has-update {
            flex-direction: column;
            gap: 2px;
            width: 38px;
            height: auto;
            padding: 5px 2px;
            background: rgba(59, 156, 255, 0.14);
            border: 1px solid rgba(59, 156, 255, 0.35);
            color: #3b9cff;
          }
          .sidebar-update-btn--has-update:hover {
            background: rgba(59, 156, 255, 0.24);
            color: #60b0ff;
          }
          .sidebar-update-btn__label {
            font-size: 10px;
            line-height: 1;
            font-weight: 600;
          }
          .sidebar-update-btn__dot {
            position: absolute;
            top: 4px;
            right: 4px;
            width: 7px;
            height: 7px;
            border-radius: 50%;
            background: #3b9cff;
            border: 1.5px solid var(--background, #fff);
          }
          .sidebar-update-btn .spin {
            animation: sidebar-update-spin 1s linear infinite;
          }
          @keyframes sidebar-update-spin {
            to { transform: rotate(360deg); }
          }
        `}</style>
      </button>
    </Tooltip>
    {phase === "downloading" && typeof progress === "number" && Number.isFinite(progress) && (
      <span role="status" aria-label={`下载进度 ${progress}%`} style={{ fontSize: 11, fontVariantNumeric: "tabular-nums" }}>
        {progress}%
      </span>
    )}
    </span>
  );
};

export default SidebarUpdateButton;
