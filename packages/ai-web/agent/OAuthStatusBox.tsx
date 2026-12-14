// OAuthStatusBox — extracted from AdvancedSettingsTab.tsx so it can be tested
// in isolation. Renders the four states (loading / not_connected / connected /
// error) for a single subscription-OAuth provider, with a sign-in modal that
// polls the server until the user has run `nolo auth <provider> --sync-to-server`
// on another machine.
//
// Dependencies kept minimal (React + react-i18next + the shared Button) so the
// test can mock react-i18next without bringing in the entire app shell.

import { useCallback, useEffect, useState, useRef } from "react";
import { useTranslation } from "app-contracts/i18n/react";
import { isAbortError } from "core/abortError";
import { toErrorMessage } from "core/errorMessage";
import Button from "render/web/ui/Button";
import { getIsDesktopApp } from "app-contracts/env";
import * as stylex from "@stylexjs/stylex";
import { modelSourceStyles as modelStyles } from "./modelSourceStyles";

export type OAuthConnectionState =
  | { kind: "loading" }
  | { kind: "not_connected" }
  | {
      kind: "connected";
      email?: string;
      accountId?: string;
      expiresAt?: number;
      needsReauth?: boolean;
      refreshErrorMessage?: string;
    }
  | { kind: "error"; message: string };

export type OAuthStatusBoxProps = {
  providerId: string;
  serverOrigin: string;
  authToken: string;
};

const POLL_INTERVAL_MS = 2000;
const POLL_MAX_TICKS = 15;
const STATUS_TIMEOUT_MS = 5000;
const EXPIRING_SOON_MINUTES = 5;

export const OAuthStatusBox = ({
  providerId,
  serverOrigin,
  authToken,
}: OAuthStatusBoxProps) => {
  const { t } = useTranslation("ai");
  const isDesktop = getIsDesktopApp();
  const [state, setState] = useState<OAuthConnectionState>({ kind: "loading" });
  const [showModal, setShowModal] = useState(false);
  const pollAbortRef = useRef<AbortController | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  const fetchStatus = useCallback(
    async (signal?: AbortSignal) => {
      if (!isDesktop && !serverOrigin) {
        setState({ kind: "error", message: "Server origin not configured" });
        return;
      }
      if (!isDesktop && !authToken) {
        setState({ kind: "error", message: "Not signed in" });
        return;
      }
      try {
        const res = await fetch(
          isDesktop
            ? `/api/desktop/oauth/${providerId}/status`
            : `${serverOrigin}/api/oauth/${providerId}/status`,
          {
            headers: isDesktop ? undefined : { Authorization: `Bearer ${authToken}` },
            signal: signal ?? AbortSignal.timeout(STATUS_TIMEOUT_MS),
          }
        );
        if (res.status === 404) {
          setState({ kind: "not_connected" });
          return;
        }
        if (!res.ok) {
          setState({ kind: "error", message: `Status ${res.status}` });
          return;
        }
        const data = (await res.json()) as {
          connected: boolean;
          email?: string;
          accountId?: string;
          expiresAt?: number;
          needsReauth?: boolean;
          refreshError?: { message?: string } | null;
        };
        if (data.connected) {
          setState({
            kind: "connected",
            email: data.email,
            accountId: data.accountId,
            expiresAt: data.expiresAt,
            needsReauth: data.needsReauth === true,
            ...(data.refreshError?.message
              ? { refreshErrorMessage: data.refreshError.message }
              : {}),
          });
        } else {
          setState({ kind: "not_connected" });
        }
      } catch (err) {
        if (isAbortError(err)) return;
        setState({
          kind: "error",
          message: toErrorMessage(err),
        });
      }
    },
    [providerId, serverOrigin, authToken, isDesktop]
  );

  useEffect(() => {
    const ctrl = new AbortController();
    fetchStatus(ctrl.signal);
    return () => ctrl.abort();
    // fetchStatus is intentionally excluded from deps; the linter would
    // re-fire on every change otherwise.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providerId, serverOrigin, authToken]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (pollAbortRef.current) {
      pollAbortRef.current.abort();
      pollAbortRef.current = null;
    }
  }, []);

  const startPolling = useCallback(() => {
    stopPolling();
    const ctrl = new AbortController();
    pollAbortRef.current = ctrl;
    let ticks = 0;
    const tick = (): void => {
      if (ctrl.signal.aborted) return;
      fetchStatus(ctrl.signal).then(() => {
        if (ctrl.signal.aborted) return;

        if (stateRef.current.kind === "connected") {
          setShowModal(false);
          stopPolling();
          return;
        }

        ticks += 1;
        if (ticks >= POLL_MAX_TICKS) {
          stopPolling();
          setState({
            kind: "error" as const,
            message:
              "Still not connected. Make sure you ran the command and try again.",
          });
          return;
        }
        pollTimerRef.current = setTimeout(() => {
          pollTimerRef.current = null;
          tick();
        }, POLL_INTERVAL_MS);
      });
    };
    tick();
  }, [fetchStatus, stopPolling]);

  useEffect(() => {
    return () => {
      stopPolling();
    };
  }, [stopPolling]);

  const disconnect = useCallback(async () => {
    if (!isDesktop && (!serverOrigin || !authToken)) return;
    try {
      await fetch(isDesktop
        ? `/api/desktop/oauth/${providerId}`
        : `${serverOrigin}/api/oauth/${providerId}`, {
        method: "DELETE",
        headers: isDesktop ? undefined : { Authorization: `Bearer ${authToken}` },
        signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
      });
      setState({ kind: "not_connected" });
    } catch (err) {
      setState({
        kind: "error",
        message: toErrorMessage(err),
      });
    }
  }, [providerId, serverOrigin, authToken, isDesktop]);

  const startDesktopLogin = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const response = await fetch(`/api/desktop/oauth/${providerId}/start`, {
        method: "POST",
      });
      if (!response.ok) {
        setState({ kind: "error", message: `OAuth ${response.status}` });
        return;
      }
      await fetchStatus();
    } catch (err) {
      if (isAbortError(err)) return;
      setState({ kind: "error", message: toErrorMessage(err) });
    }
  }, [fetchStatus, providerId]);

  if (state.kind === "loading") {
    return (
      <div {...stylex.props(modelStyles.cliInfoBox)}>
        <p {...stylex.props(modelStyles.cliInfoBoxHint)}>Checking connection…</p>
      </div>
    );
  }

  if (state.kind === "connected") {
    const expiresIn = state.expiresAt
      ? Math.max(0, Math.round((state.expiresAt - Date.now()) / 60000))
      : undefined;
    const expiringSoon =
      expiresIn !== undefined && expiresIn <= EXPIRING_SOON_MINUTES;
    const label = state.email || state.accountId || providerId;
    // 只断言状态接口能确证的事实：是否有可用凭据、是否需要重新授权。
    // 不断言凭据"在本机"还是"已同步到云端"——那取决于运行环境，不是同步字段。
    const statusText = state.needsReauth ? "需要重新授权" : "已连接";
    const dotColor = state.needsReauth
      ? "var(--warning, #f59e0b)"
      : "var(--success, #10b981)";
    return (
      <div {...stylex.props(modelStyles.cliInfoBox)}>
        <p {...stylex.props(modelStyles.cliInfoBoxTitle)}>
          <span
            style={{
              display: "inline-block",
              width: 8,
              height: 8,
              borderRadius: "50%",
              backgroundColor: dotColor,
              marginRight: 8,
            }}
          />
          {statusText} · Signed in as {label}
        </p>
        {state.needsReauth ? (
          <p {...stylex.props(modelStyles.cliInfoBoxHint)}>
            ⚠️ {state.refreshErrorMessage || "服务端无法自动续期"}（运行 nolo auth {providerId} --sync-to-server）
          </p>
        ) : expiresIn !== undefined && (
          <p {...stylex.props(modelStyles.cliInfoBoxHint)}>
            {expiringSoon
              ? `⚠️ Token expires in ${expiresIn} min — re-authorize to refresh.`
              : `Token expires in ${expiresIn} min.`}
          </p>
        )}
        {isDesktop && !state.needsReauth ? (
          <p {...stylex.props(modelStyles.cliInfoBoxHint)}>
            如需在网页端使用，请在终端运行 nolo auth {providerId} --sync-to-server 同步到服务端。
          </p>
        ) : null}
        <p>
          <a
            href="#"
            onClick={e => {
              e.preventDefault();
              void disconnect();
            }}
            style={{ fontSize: "var(--fontSize-xs)" }}
          >
            Disconnect
          </a>
        </p>
      </div>
    );
  }

  const errorMessage = state.kind === "error" ? state.message : null;

  if (isDesktop) {
    return (
      <div {...stylex.props(modelStyles.cliInfoBox)}>
        <p {...stylex.props(modelStyles.cliInfoBoxTitle)}>
          <span
            style={{
              display: "inline-block",
              width: 8,
              height: 8,
              borderRadius: "50%",
              backgroundColor: "var(--warning, #f59e0b)",
              marginRight: 8,
            }}
          />
          本机未认证
        </p>
        {errorMessage ? <p {...stylex.props(modelStyles.cliInfoBoxHint)}>{errorMessage}</p> : null}
        <p {...stylex.props(modelStyles.cliInfoBoxHint)}>
          OAuth 将在系统浏览器中完成，凭据由 Nolo Desktop 保存在本机。
        </p>
        <Button onClick={() => void startDesktopLogin()} size="small">
          Sign in with {providerId}
        </Button>
      </div>
    );
  }

  return (
    <>
      <div {...stylex.props(modelStyles.cliInfoBox)}>
        <p {...stylex.props(modelStyles.cliInfoBoxTitle)}>
          <span
            style={{
              display: "inline-block",
              width: 8,
              height: 8,
              borderRadius: "50%",
              backgroundColor: "var(--warning, #f59e0b)",
              marginRight: 8,
            }}
          />
          云端未同步
        </p>
        {errorMessage && (
          <p
            {...stylex.props(modelStyles.cliInfoBoxHint)}
            style={{ color: "var(--error)" }}
          >
            {errorMessage}
          </p>
        )}
        <p {...stylex.props(modelStyles.cliInfoBoxHint)}>
          Run{" "}
          <code className="cli-info-box__code">
            nolo auth {providerId} --sync-to-server
          </code>{" "}
          on a machine where you've completed OAuth, then click "I've run it".
        </p>
        <p>
          <Button onClick={() => setShowModal(true)} size="small">
            Sign in on this device
          </Button>
        </p>
      </div>
      {showModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            zIndex: 9999,
          }}
        >
          <button
            type="button"
            aria-label="Close dialog"
            onClick={() => setShowModal(false)}
            style={{
              position: "absolute",
              inset: 0,
              margin: 0,
              padding: 0,
              border: "none",
              background: "rgba(0,0,0,0.5)",
              cursor: "pointer",
            }}
          />
          {/*
            Native <dialog open> for prefer-html-dialog; keep custom backdrop
            (no showModal) so JSDOM tests and existing focus flow stay stable.
          */}
          <dialog
            open
            role="dialog"
            aria-modal="true"
            aria-label={`Sign in to ${providerId}`}
            style={{
              position: "relative",
              background: "var(--backgroundElevated)",
              padding: 24,
              borderRadius: "var(--radius-sm)",
              maxWidth: 560,
              width: "90%",
              margin: 0,
              border: "none",
            }}
          >
            <h3>Sign in to {providerId}</h3>
            <p>Run this command in a terminal:</p>
            <pre
              style={{
                background: "var(--codeBackground)",
                padding: 12,
                borderRadius: "var(--radius-xs)",
                overflowX: "auto",
                userSelect: "all",
              }}
            >
              <code>nolo auth {providerId} --sync-to-server</code>
            </pre>
            <p style={{ fontSize: "var(--fontSize-xs)", color: "var(--textSecondary)" }}>
              It opens a browser, completes the OAuth flow, then uploads the
              token to this server.
            </p>
            <div style={{ display: "flex", gap: 8, marginTop: 16, justifyContent: "flex-end" }}>
              <Button onClick={() => setShowModal(false)}>Close</Button>
              <Button onClick={() => startPolling()}>I've run it</Button>
            </div>
          </dialog>
        </div>
      )}
    </>
  );

};
