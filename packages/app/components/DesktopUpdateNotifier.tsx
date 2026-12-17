import React, { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "app/routing";
import { isDesktopApp } from "app/utils/env";
import { SettingRoutePaths } from "app/settings/config";
import type { DesktopUpdaterSnapshot } from "core/desktop/desktopUpdaterState";

const INITIAL_POLL_DELAY_MS = 16_000;
const FOCUS_REFRESH_THROTTLE_MS = 30 * 60 * 1000;
const PERIODIC_POLL_INTERVAL_MS = 6 * 60 * 60 * 1000;

type UpdateNoticeState = {
  key: string;
  phase: "update_available" | "ready_to_install";
  version: string;
};

const extractUpdateNotice = (
  snapshot: DesktopUpdaterSnapshot | null,
): UpdateNoticeState | null => {
  const phase = snapshot?.summary?.phase;
  if (phase !== "update_available" && phase !== "ready_to_install") {
    return null;
  }
  const version =
    snapshot?.updateInfo?.version?.trim() ||
    snapshot?.releaseArtifact?.version?.trim() ||
    "";
  const hash = snapshot?.updateInfo?.hash?.trim() || "";
  const key = `${phase}:${version || hash || "latest"}`;
  return {
    key,
    phase,
    version,
  };
};

const DesktopUpdateNotifier: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const [notice, setNotice] = useState<UpdateNoticeState | null>(null);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const lastFetchedAtRef = useRef(0);
  const inFlightRef = useRef(false);

  const pollUpdaterSnapshot = useCallback(async (force = false) => {
    if (!isDesktopApp || inFlightRef.current) return;
    const now = Date.now();
    if (!force && now - lastFetchedAtRef.current < FOCUS_REFRESH_THROTTLE_MS) {
      return;
    }
    inFlightRef.current = true;
    lastFetchedAtRef.current = now;
    try {
      const response = await fetch("/api/desktop-updater", {
        method: "GET",
        cache: "no-store",
      });
      if (!response.ok || !mountedRef.current) return;
      const data = (await response.json()) as DesktopUpdaterSnapshot;
      if (!mountedRef.current) return;
      setNotice(extractUpdateNotice(data));
    } catch {
      // Best-effort background notification; silent on transient failures.
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!isDesktopApp) return;
    mountedRef.current = true;

    const initialTimer = window.setTimeout(() => {
      void pollUpdaterSnapshot(true);
    }, INITIAL_POLL_DELAY_MS);
    const periodicTimer = window.setInterval(() => {
      void pollUpdaterSnapshot(true);
    }, PERIODIC_POLL_INTERVAL_MS);

    const handleFocus = () => {
      void pollUpdaterSnapshot(false);
    };
    window.addEventListener("focus", handleFocus);

    return () => {
      mountedRef.current = false;
      window.clearTimeout(initialTimer);
      window.clearInterval(periodicTimer);
      window.removeEventListener("focus", handleFocus);
    };
  }, [pollUpdaterSnapshot]);

  if (!isDesktopApp || !notice || dismissedKey === notice.key) {
    return null;
  }

  if (location.pathname === SettingRoutePaths.SETTING_UPDATES) {
    return null;
  }

  const isReady = notice.phase === "ready_to_install";
  const label = isReady
    ? notice.version
      ? `新版本 v${notice.version} 已就绪`
      : "新版本已下载就绪"
    : notice.version
      ? `发现新版本 v${notice.version}`
      : "发现桌面端新版本";

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        position: "fixed",
        right: "16px",
        bottom: "16px",
        zIndex: 900,
        display: "flex",
        alignItems: "center",
        gap: "10px",
        padding: "8px 12px",
        borderRadius: "10px",
        background: "var(--backgroundSecondary, #1f2328)",
        color: "var(--text, #f0f6fc)",
        border: "1px solid var(--border, rgba(128,128,128,0.28))",
        boxShadow: "0 8px 24px rgba(0, 0, 0, 0.22)",
        fontSize: "13px",
        lineHeight: 1.4,
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: "8px",
          height: "8px",
          borderRadius: "999px",
          background: isReady ? "#22c55e" : "#3b82f6",
          flexShrink: 0,
        }}
      />
      <span>{label}</span>
      <button
        type="button"
        onClick={() =>
          navigate(SettingRoutePaths.SETTING_UPDATES, {
            state: { backgroundLocation: location },
          })
        }
        style={{
          border: "none",
          borderRadius: "6px",
          padding: "4px 10px",
          fontSize: "12px",
          fontWeight: 500,
          cursor: "pointer",
          background: "var(--primary, #2563eb)",
          color: "#ffffff",
        }}
      >
        {isReady ? "立即安装" : "前往更新"}
      </button>
      <button
        type="button"
        aria-label="关闭更新提示"
        onClick={() => setDismissedKey(notice.key)}
        style={{
          border: "none",
          background: "transparent",
          color: "var(--textSecondary, #9ca3af)",
          cursor: "pointer",
          padding: "2px 4px",
          fontSize: "14px",
          lineHeight: 1,
        }}
      >
        ×
      </button>
    </div>
  );
};

export default DesktopUpdateNotifier;
