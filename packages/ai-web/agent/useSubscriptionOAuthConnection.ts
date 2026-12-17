import { useCurrentServer } from "app-contracts/storeRuntimeServer";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getIsDesktopApp } from "app-contracts/env";
import { normalizeServerOrigin } from "core/serverOrigin";
import { useToken } from "identity";

export type SubscriptionOAuthConnection =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "not_connected" }
  | { kind: "connecting" }
  | { kind: "connected"; provider?: string; email?: string; accountId?: string; expiresAt?: number }
  | { kind: "error"; message: string };

type StatusBody = {
  connected?: boolean;
  email?: string;
  accountId?: string;
  expiresAt?: number;
  error?: string;
};

export function useSubscriptionOAuthConnection(provider: string | null) {
  const isDesktop = getIsDesktopApp();
  const currentServer = useCurrentServer();
  const token = useToken() ?? "";
  const serverOrigin = useMemo(() => normalizeServerOrigin(currentServer) || (typeof window !== "undefined" ? window.location.origin : ""), [currentServer]);
  const [connection, setConnection] = useState<SubscriptionOAuthConnection>({
    kind: provider ? "loading" : "idle",
  });
  const mountedRef = useRef(true);
  const requestGenRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestGenRef.current += 1;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
    };
  }, []);

  const readStatus = useCallback(async () => {
    activeAbortRef.current?.abort();
    activeAbortRef.current = null;
    const gen = ++requestGenRef.current;

    if (!provider) {
      setConnection({ kind: "idle" });
      return;
    }
    setConnection(current =>
      current.kind === "connecting" ? current : { kind: "loading" },
    );
    const path = isDesktop
      ? `/api/desktop/oauth/${encodeURIComponent(provider)}/status`
      : `${serverOrigin}/api/oauth/${encodeURIComponent(provider)}/status`;
    if (!isDesktop && (!serverOrigin || !token)) {
      setConnection({ kind: "not_connected" });
      return;
    }
    const controller = new AbortController();
    activeAbortRef.current = controller;
    try {
      const response = await fetch(path, {
        cache: "no-store",
        headers: isDesktop ? undefined : { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      const body = (await response.json().catch(() => ({}))) as StatusBody;
      if (!mountedRef.current || gen !== requestGenRef.current || controller.signal.aborted) {
        return;
      }
      if (!response.ok) {
        setConnection({ kind: "error", message: body.error || `Status ${response.status}` });
        return;
      }
      setConnection(
        body.connected
          ? {
              kind: "connected",
              provider,
              email: body.email,
              accountId: body.accountId,
              expiresAt: body.expiresAt,
            }
          : { kind: "not_connected" },
      );
    } catch {
      if (!mountedRef.current || gen !== requestGenRef.current || controller.signal.aborted) {
        return;
      }
      setConnection({ kind: "error", message: "无法查询 OAuth 登录状态" });
    } finally {
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
      }
    }
  }, [isDesktop, provider, serverOrigin, token]);

  useEffect(() => {
    void readStatus();
    return () => {
      requestGenRef.current += 1;
      activeAbortRef.current?.abort();
      activeAbortRef.current = null;
    };
  }, [readStatus]);

  const startLogin = useCallback(async () => {
    if (!provider || !isDesktop) return;
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    const gen = ++requestGenRef.current;
    setConnection({ kind: "connecting" });
    try {
      const response = await fetch(
        `/api/desktop/oauth/${encodeURIComponent(provider)}/start`,
        { method: "POST", signal: controller.signal },
      );
      const body = (await response.json().catch(() => ({}))) as StatusBody;
      if (!mountedRef.current || gen !== requestGenRef.current || controller.signal.aborted) {
        return;
      }
      if (!response.ok || !body.connected) {
        setConnection({ kind: "error", message: body.error || "OAuth 登录失败" });
        return;
      }
      setConnection({
        kind: "connected",
        provider,
        email: body.email,
        accountId: body.accountId,
        expiresAt: body.expiresAt,
      });
    } catch {
      if (!mountedRef.current || gen !== requestGenRef.current || controller.signal.aborted) {
        return;
      }
      setConnection({ kind: "error", message: "OAuth 登录失败" });
    } finally {
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
      }
    }
  }, [isDesktop, provider]);

  return { isDesktop, connection, refresh: readStatus, startLogin };
}
