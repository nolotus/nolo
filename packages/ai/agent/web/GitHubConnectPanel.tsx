import React, { useEffect, useState } from "react";
import { GITHUB_MCP_API_PATHS } from "shared/contracts/githubMcpApi";
import {
  GITHUB_MCP_DEFAULT_RETURN_PATH,
  isAllowedGitHubMcpUrl,
  type GitHubMcpAccessLevel,
  type GitHubMcpResult,
  type GitHubMcpStatusView,
} from "../../../agent-runtime/githubMcpSpecs";
import McpConnectionsPanel from "./McpConnectionsPanel";
import "./GitHubConnectPanel.css";

type Props = { server: string; token: string | null | undefined };

const errors: Record<string, string> = {
  access_denied: "未完成 GitHub 授权。",
  invalid_state: "本次授权已过期、已使用或不属于当前帐号，请从此页重新授权。",
  scope_insufficient: "GitHub 未授予所需的权限范围。请检查授权范围后重试。",
  oauth_not_configured: "此服务器尚未配置 GitHub MCP OAuth。",
  auth_expired: "GitHub 授权已失效，请重新授权。",
  disabled: "连接已停用。",
  network_error: "暂时无法连接，请稍后重试。",
  rate_limited: "GitHub 暂时限制了请求，请稍后重试。",
  revoke_failed:
    "已断开 Nolo 的连接，但未能确认 GitHub 已撤销授权。请在 GitHub 帐号的 Authorized OAuth Apps 设置中手动移除授权。",
  unauthorized: "请先登录当前服务器。",
  cross_origin: "请在目标服务器的同源 HTTPS 网页上打开此设置页，再进行 GitHub 授权。",
};

function errorMessage(code: string) {
  return Object.hasOwn(errors, code) ? errors[code]! : "操作未完成，请稍后重试。";
}

function errorCode(cause: unknown): string {
  return cause instanceof Error ? cause.message : "network_error";
}

export default function GitHubConnectPanel({ server, token }: Props) {
  // Remount on identity/server changes so status, flags, and in-flight requests never leak across sessions.
  return <GitHubConnectSession key={JSON.stringify([server, token])} server={server} token={token} />;
}

function GitHubConnectSession({ server, token }: Props) {
  const [status, setStatus] = useState<GitHubMcpStatusView>();
  const [accessLevel, setAccessLevel] = useState<GitHubMcpAccessLevel>("public_only");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [scope] = useState(() => ({
    callback: null as { claim: string | null; error: string | null } | null,
    controller: null as AbortController | null,
  }));

  const normalizedServer = server.trim().replace(/\/+$/, "");
  const page = typeof window === "undefined" ? undefined : new URL(window.location.href);
  let base: string | undefined;
  try {
    base = new URL(server || page?.origin || "").origin;
  } catch {
    /* Invalid configuration. */
  }
  const sameOrigin = !!base && page?.origin === base;
  const context = { base, token };

  async function request<T>(
    path: string,
    method: string,
    signal?: AbortSignal,
    body?: unknown,
  ): Promise<T> {
    if (!context.base || !context.token) throw new Error("unauthorized");
    const response = await fetch(`${context.base}${path}`, {
      method,
      signal,
      credentials: "same-origin",
      redirect: "error",
      headers: {
        Authorization: `Bearer ${context.token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 401) throw new Error("unauthorized");
    const result = (await response.json()) as GitHubMcpResult<T>;
    if (!result.ok) throw new Error(result.error.code);
    if (!response.ok) throw new Error("network_error");
    return result.value;
  }

  useEffect(() => {
    const controller = new AbortController();
    scope.controller = controller;
    if (!token) {
      setBusy(false);
      return () => controller.abort();
    }
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      const url = new URL(window.location.href);
      scope.callback ??= {
        claim: url.searchParams.get("oauth_claim"),
        error: url.searchParams.get("oauth_error"),
      };
      if (url.searchParams.has("oauth_claim") || url.searchParams.has("oauth_error")) {
        url.searchParams.delete("oauth_claim");
        url.searchParams.delete("oauth_error");
        window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
      }
      const callback = scope.callback;
      if (callback.error) setError(errorMessage(callback.error));
      try {
        if (callback.claim) {
          if (!sameOrigin) throw new Error("cross_origin");
          scope.callback = { claim: null, error: null };
          const data = await request<GitHubMcpStatusView>(
            GITHUB_MCP_API_PATHS.oauthComplete,
            "POST",
            controller.signal,
            { claimToken: callback.claim },
          );
          if (!controller.signal.aborted) {
            setStatus(data);
            if (data.accessLevel) setAccessLevel(data.accessLevel);
            setNotice("GitHub MCP 已连接。");
          }
          return;
        }
        const data = await request<GitHubMcpStatusView>(
          GITHUB_MCP_API_PATHS.status,
          "GET",
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setStatus(data);
          if (data.accessLevel) setAccessLevel(data.accessLevel);
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorMessage(errorCode(cause)));
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    });
    return () => controller.abort();
  }, [server, token]);

  async function act(action: "status" | "start" | "replace" | "verify" | "toggle" | "remove") {
    if (busy || !scope.controller) return;
    const signal = scope.controller.signal;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    setConfirmDisconnect(false);
    setConfirmReplace(false);
    try {
      if (action === "start" || action === "replace") {
        if (!sameOrigin || page?.protocol !== "https:") throw new Error("cross_origin");
        const callbackUri = new URL(status?.redirectUriHint ?? "", base);
        if (
          callbackUri.origin !== base ||
          callbackUri.pathname !== GITHUB_MCP_API_PATHS.oauthCallback
        ) {
          throw new Error("cross_origin");
        }
        const { authorizationUrl } = await request<{ authorizationUrl: string }>(
          GITHUB_MCP_API_PATHS.oauthStart,
          "POST",
          signal,
          {
            accessLevel,
            returnPath: GITHUB_MCP_DEFAULT_RETURN_PATH,
            ...(action === "replace" ? { replaceAccount: true } : {}),
          },
        );
        const url = new URL(authorizationUrl);
        if (
          !isAllowedGitHubMcpUrl(url) ||
          url.origin !== "https://github.com" ||
          url.pathname !== "/login/oauth/authorize"
        ) {
          throw new Error("invalid_state");
        }
        if (!signal.aborted) window.location.assign(url.href);
        return;
      }

      const [path, method, body] =
        action === "status"
          ? [GITHUB_MCP_API_PATHS.status, "GET", undefined]
          : action === "verify"
            ? [GITHUB_MCP_API_PATHS.verify, "POST", undefined]
            : action === "toggle"
              ? [GITHUB_MCP_API_PATHS.enabled, "PATCH", { enabled: !status?.enabled }]
              : [GITHUB_MCP_API_PATHS.connection, "DELETE", undefined];

      const data = await request<GitHubMcpStatusView>(path, method, signal, body);
      if (!signal.aborted) {
        setStatus(data);
        if (data.accessLevel) setAccessLevel(data.accessLevel);
        if (action === "verify") setNotice("连接验证成功。");
        if (action === "remove") setNotice("已断开并撤销授权。");
      }
    } catch (cause) {
      if (!signal.aborted) {
        setError(errorMessage(errorCode(cause)));
        if (action === "remove" || action === "verify") {
          try {
            const data = await request<GitHubMcpStatusView>(
              GITHUB_MCP_API_PATHS.status,
              "GET",
              signal,
            );
            if (!signal.aborted) setStatus(data);
          } catch {
            /* Keep original error. */
          }
        }
      }
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  const scopeSummary =
    status?.accessLevel === "private_repos"
      ? "含私有仓库（repo scope，服务端仅开放只读工具）"
      : "仅公开仓库（read:user）";

  return (
    <section
      className="github-connect"
      data-testid="github-connect-panel"
      aria-labelledby="github-heading"
      aria-busy={busy}
    >
      <header className="plugin-config-page__head">
        <h1 id="github-heading" className="plugin-config-page__title">
          GitHub MCP
        </h1>
        <p className="plugin-config-page__desc">
          通过 GitHub OAuth 连接仓库、Issue、Pull Request 与代码检索工具。默认仅申请{" "}
          <code>read:user</code>（只读公开仓库与个人资料）；服务端工具层仅提供 GET
          只读工具，绝不创建、修改、推送或删除仓库内容。
        </p>
      </header>

      <div className="github-connect__card">
        <h2>连接状态</h2>
        <p role="status">
          {!token
            ? "请先登录"
            : status?.connected
              ? `${
                  status.needsReauth
                    ? "需要重新授权"
                    : status.enabled
                      ? "已连接 · 已启用"
                      : "已连接 · 已停用"
                }${status.login ? ` · @${status.login}` : status.loginMasked ? ` · ${status.loginMasked}` : ""} · ${scopeSummary}`
              : status
                ? "未连接"
                : busy
                  ? "正在加载…"
                  : "状态未知"}
        </p>

        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
        {status && !status.oauthConfigured && <p>此服务器尚未配置 GitHub MCP OAuth。</p>}
        {token && !sameOrigin && <p>{errors.cross_origin}</p>}

        {status && (
          <div className="github-connect__scope">
            <label className="github-connect__scope-option">
              <input
                type="checkbox"
                checked={accessLevel === "private_repos"}
                disabled={busy}
                onChange={(event) =>
                  setAccessLevel(event.target.checked ? "private_repos" : "public_only")
                }
              />
              <span>
                包含私有仓库（申请 <code>repo</code> scope）
              </span>
            </label>
            <p className="github-connect__scope-hint">
              默认仅公开仓库（<code>read:user</code>）。因 GitHub Classic OAuth App
              无纯只读私有仓库权限，勾选后将向 GitHub 申请 <code>repo</code>
              ，但 Nolo 服务端仍仅提供只读工具（不会写入或删除任何数据）。
            </p>
          </div>
        )}

        <div className="github-connect__actions">
          {!status && token && (
            <button
              className="plugin-btn-check"
              disabled={busy}
              type="button"
              onClick={() => void act("status")}
            >
              刷新状态
            </button>
          )}
          {status && (!status.connected || status.needsReauth) && (
            <button
              className="plugin-btn-save"
              type="button"
              disabled={busy || !status.oauthConfigured || !sameOrigin}
              onClick={() => void act("start")}
            >
              {status.connected ? "重新授权" : "使用 GitHub 授权"}
            </button>
          )}
          {status?.connected && (
            <>
              <button
                className="plugin-btn-check"
                type="button"
                disabled={busy || !status.enabled || status.needsReauth}
                onClick={() => void act("verify")}
              >
                验证连接
              </button>
              <button
                className="plugin-btn-check"
                type="button"
                role="switch"
                aria-label="启用 GitHub 只读 MCP"
                aria-checked={status.enabled}
                disabled={busy}
                onClick={() => void act("toggle")}
              >
                {status.enabled ? "停用" : "启用"}
              </button>
              <button
                className="plugin-btn-check"
                type="button"
                disabled={busy || !status.oauthConfigured || !sameOrigin}
                onClick={() => setConfirmReplace(true)}
              >
                重新选择权限 / 更换帐号
              </button>
              <button
                className="plugin-btn-check"
                type="button"
                disabled={busy}
                onClick={() => setConfirmDisconnect(true)}
              >
                断开连接
              </button>
            </>
          )}
        </div>

        {confirmReplace && (
          <div className="github-connect__confirm">
            <p>
              确定按当前勾选范围（
              {accessLevel === "private_repos" ? "含私有仓库 repo" : "仅公开仓库 read:user"}
              ）重新授权或更换 GitHub 帐号？若更换帐号，原有授权将被撤销。
            </p>
            <div className="github-connect__actions">
              <button
                className="plugin-btn-save"
                type="button"
                disabled={busy}
                onClick={() => void act("replace")}
              >
                确认继续授权
              </button>
              <button
                className="plugin-btn-check"
                type="button"
                onClick={() => setConfirmReplace(false)}
              >
                取消
              </button>
            </div>
          </div>
        )}

        {confirmDisconnect && (
          <div className="github-connect__confirm">
            <p>确定断开 GitHub MCP 并撤销 OAuth 授权？</p>
            <div className="github-connect__actions">
              <button
                className="plugin-btn-save"
                type="button"
                disabled={busy}
                onClick={() => void act("remove")}
              >
                确认断开
              </button>
              <button
                className="plugin-btn-check"
                type="button"
                onClick={() => setConfirmDisconnect(false)}
              >
                取消
              </button>
            </div>
          </div>
        )}
      </div>

      <details
        className="github-connect__advanced"
        data-testid="github-advanced-mcp"
        open={advancedOpen}
      >
        <summary
          className="github-connect__advanced-summary"
          onClick={(event) => {
            event.preventDefault();
            setAdvancedOpen((prev) => !prev);
          }}
        >
          或手动配置 PAT / 自定义 HTTPS GitHub MCP
        </summary>
        {advancedOpen && (
          <div className="github-connect__advanced-body">
            <McpConnectionsPanel
              server={normalizedServer}
              token={token}
              presetId="github"
              embedded
            />
          </div>
        )}
      </details>
    </section>
  );
}
