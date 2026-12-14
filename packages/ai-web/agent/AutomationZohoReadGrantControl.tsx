import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "app-contracts/routing";
import { ZOHO_MAIL_TOOL_NAMES } from "agent-runtime/zohoMailSpecs";
import { AUTOMATION_ZOHO_READ_GRANT_API_PATHS } from "shared/contracts/automationZohoReadGrantApi";

export type AutomationZohoReadGrantStatusView = {
  schemaVersion: 1;
  automationKey: string;
  serverNow: number;
  status: "active" | "stale" | "not_granted" | "expired" | "revoked" | "ineligible";
  reason: string | null;
  operations: string[];
  issuedAt: number | null;
  expiresAt: number | null;
  connection: {
    status: string;
    emailMasked?: string;
  };
  allowedOperations: string[];
  maxExpiresAt: number;
  confirmationVersion: string;
  links: { connection: string };
};

const ZOHO_TOOL_SET = new Set<string>(ZOHO_MAIL_TOOL_NAMES);

export function hasDeclaredZohoTools(requiredToolNames?: readonly string[] | null): boolean {
  return Array.isArray(requiredToolNames) && requiredToolNames.some((name) => ZOHO_TOOL_SET.has(name));
}

function statusLabel(view: AutomationZohoReadGrantStatusView): string {
  switch (view.status) {
    case "active":
      return "已授权无人值守读取";
    case "stale":
      return view.reason === "connection_changed"
        ? "Zoho 连接已变更，需重新确认"
        : "任务或执行 Agent 已变更，需重新确认";
    case "expired":
      return "授权已过期，需重新确认";
    case "revoked":
      return "授权已撤销";
    case "ineligible":
      return view.reason === "agent_ineligible"
        ? "仅私人 Agent 支持 Zoho 无人值守授权（默认 Nolo 不可用）"
        : "当前任务类型不支持 Zoho 无人值守授权";
    default:
      return "尚未授权无人值守读取";
  }
}

export const AutomationZohoReadGrantControl: React.FC<{
  automationKey: string;
  refreshToken?: number;
}> = ({ automationKey, refreshToken = 0 }) => {
  const [view, setView] = useState<AutomationZohoReadGrantStatusView | null>(null);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const loadGenRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadGenRef.current += 1;
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
    };
  }, []);

  const loadStatus = useCallback(async (options?: { preserveError?: boolean }) => {
    loadAbortRef.current?.abort();
    loadAbortRef.current = null;
    const gen = ++loadGenRef.current;
    if (!automationKey) {
      setView(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setLoading(true);
    if (!options?.preserveError) setError(null);
    try {
      // Browser-session cookie only: intentionally omit Authorization header.
      const res = await fetch(
        `${AUTOMATION_ZOHO_READ_GRANT_API_PATHS.grant}?automationKey=${encodeURIComponent(automationKey)}`,
        {
          method: "GET",
          credentials: "include",
          signal: controller.signal,
        },
      );
      if (!mountedRef.current || gen !== loadGenRef.current || controller.signal.aborted) {
        return;
      }
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        if (!options?.preserveError) {
          setError(body?.error ?? "无法读取 Zoho 授权状态");
        }
        setView(null);
        return;
      }
      const data = (await res.json()) as AutomationZohoReadGrantStatusView;
      if (!mountedRef.current || gen !== loadGenRef.current || controller.signal.aborted) {
        return;
      }
      setView(data);
    } catch {
      if (!mountedRef.current || gen !== loadGenRef.current || controller.signal.aborted) {
        return;
      }
      if (!options?.preserveError) {
        setError("无法读取 Zoho 授权状态");
      }
      setView(null);
    } finally {
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = null;
      }
      if (mountedRef.current && gen === loadGenRef.current) {
        setLoading(false);
      }
    }
  }, [automationKey]);

  useEffect(() => {
    void loadStatus();
    return () => {
      loadGenRef.current += 1;
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
    };
  }, [loadStatus, refreshToken]);

  const handleApprove = async () => {
    if (!view) return;
    setPending(true);
    setError(null);
    try {
      const operations = view.allowedOperations.length > 0
        ? view.allowedOperations
        : [...ZOHO_MAIL_TOOL_NAMES];
      const res = await fetch(
        `${AUTOMATION_ZOHO_READ_GRANT_API_PATHS.grant}?automationKey=${encodeURIComponent(automationKey)}`,
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "x-media-user-confirmation": "1",
          },
          body: JSON.stringify({
            confirmationVersion: view.confirmationVersion,
            operations,
            expiresAt: view.maxExpiresAt,
          }),
        },
      );
      let hadMutationError = false;
      if (!res.ok) {
        hadMutationError = true;
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(
          body?.error === "grant_not_available"
            ? "配置或连接状态已变化，请刷新后重试"
            : body?.error ?? "授权确认失败",
        );
      }
      await loadStatus({ preserveError: hadMutationError });
    } catch {
      setError("授权确认失败");
    } finally {
      setPending(false);
    }
  };

  const handleRevoke = async () => {
    if (!view) return;
    setPending(true);
    setError(null);
    try {
      const res = await fetch(
        `${AUTOMATION_ZOHO_READ_GRANT_API_PATHS.grant}?automationKey=${encodeURIComponent(automationKey)}`,
        {
          method: "DELETE",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "x-media-user-confirmation": "1",
          },
          body: JSON.stringify({
            confirmationVersion: view.confirmationVersion,
          }),
        },
      );
      let hadMutationError = false;
      if (!res.ok) {
        hadMutationError = true;
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? "撤销授权失败");
      }
      await loadStatus({ preserveError: hadMutationError });
    } catch {
      setError("撤销授权失败");
    } finally {
      setPending(false);
    }
  };

  if (loading && !view) {
    return (
      <div data-hook="automation-zoho-grant" style={{ fontSize: 12, color: "var(--textSecondary)", marginTop: 6 }}>
        正在检查 Zoho Mail 无人值守授权…
      </div>
    );
  }

  if (error && !view) {
    return (
      <div data-hook="automation-zoho-grant" style={{ fontSize: 12, color: "var(--error)", marginTop: 6 }}>
        Zoho 授权：{error}
      </div>
    );
  }

  if (!view) return null;

  const canApprove =
    view.status !== "ineligible" &&
    view.connection.status === "connected" &&
    view.status !== "active";
  const canRevoke = view.status === "active" || view.status === "stale";

  return (
    <div
      data-hook="automation-zoho-grant"
      style={{
        marginTop: 8,
        padding: "8px 10px",
        borderRadius: 8,
        border: "1px solid var(--borderLight)",
        fontSize: 12,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
      }}
    >
      <span>
        <strong>Zoho Mail 无人值守授权</strong>：{statusLabel(view)}
        {view.connection.emailMasked ? ` (${view.connection.emailMasked})` : ""}
        {view.status === "active" && view.expiresAt
          ? ` · 有效期至 ${new Date(view.expiresAt).toLocaleDateString()}`
          : ""}
      </span>
      {view.connection.status !== "connected" ? (
        <Link to={view.links.connection} style={{ color: "var(--primary)", textDecoration: "underline" }}>
          前往连接 Zoho Mail
        </Link>
      ) : null}
      {canApprove ? (
        <button
          type="button"
          data-hook="automation-zoho-grant-approve"
          disabled={pending}
          onClick={() => void handleApprove()}
          style={{
            padding: "3px 8px",
            borderRadius: 6,
            border: "1px solid currentColor",
            background: "transparent",
            cursor: pending ? "not-allowed" : "pointer",
            fontSize: 12,
          }}
        >
          {view.status === "stale" || view.status === "expired" ? "重新确认授权" : "确认授权"}
        </button>
      ) : null}
      {canRevoke ? (
        <button
          type="button"
          data-hook="automation-zoho-grant-revoke"
          disabled={pending}
          onClick={() => void handleRevoke()}
          style={{
            padding: "3px 8px",
            borderRadius: 6,
            border: "1px solid var(--error)",
            color: "var(--error)",
            background: "transparent",
            cursor: pending ? "not-allowed" : "pointer",
            fontSize: 12,
          }}
        >
          撤销授权
        </button>
      ) : null}
      {error ? <span style={{ color: "var(--error)" }}>{error}</span> : null}
    </div>
  );
};

export default AutomationZohoReadGrantControl;
