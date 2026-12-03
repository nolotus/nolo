import React, { useEffect, useState } from "react";
import { GMAIL_API_PATHS } from "shared/contracts/gmailApi";
import { GMAIL_DEFAULT_RETURN_PATH, GOOGLE_CALENDAR_DEFAULT_RETURN_PATH, isAllowedGmailUrl, type GmailResult, type GmailStatusView } from "../../../agent-runtime/gmailSpecs";
import Button from "render/web/ui/Button";
import { PluginConfirmBox, PluginSectionCard } from "./PluginPanelPrimitives";
import "./GmailConnectPanel.css";

type Props = { server: string; token: string | null | undefined; entryPreset?: "gmail" | "google-calendar" };
const errors: Record<string, string> = {
  access_denied: "未完成 Google 授权。", invalid_state: "本次授权已过期、已使用或不属于当前帐号，请从此页重新授权。",
  scope_insufficient: "Google 未授予本次请求所需的只读权限，或返回了额外权限。请检查授权范围后重试。",
  oauth_not_configured: "此服务器尚未配置 Gmail OAuth。", auth_expired: "Google 授权已失效，请重新授权。",
  disabled: "连接已停用。", network_error: "暂时无法连接，请稍后重试。", rate_limited: "Google 暂时限制了请求，请稍后重试。",
  revoke_failed: "已断开 Nolo 的连接，但未能确认 Google 已撤销授权。请在 Google 帐号的第三方连接设置中移除授权。",
  unauthorized: "请先登录当前服务器。", cross_origin: "请在目标服务器的同源网页上打开此设置页，再进行 Google 授权。",
};
function errorMessage(code: string) { return Object.hasOwn(errors, code) ? errors[code]! : "操作未完成，请稍后重试。"; }

export default function GmailConnectPanel({ server, token, entryPreset = "gmail" }: Props) {
  // Remount on identity/server changes, so data and in-flight actions never cross sessions.
  return <GmailConnectSession key={JSON.stringify([server, token, entryPreset])} server={server} token={token} entryPreset={entryPreset} />;
}

function GmailConnectSession({ server, token, entryPreset = "gmail" }: Props) {
  const calendarEntry = entryPreset === "google-calendar";
  const [status, setStatus] = useState<GmailStatusView>();
  const hasCalendar = status?.grantedCapabilities?.includes("calendar_read") ?? false;
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [scope] = useState(() => ({ callback: null as { claim: string | null; error: string | null } | null, controller: null as AbortController | null }));
  const page = typeof window === "undefined" ? undefined : new URL(window.location.href);
  let base: string | undefined;
  try { base = new URL(server || page?.origin || "").origin; } catch { /* Invalid configuration. */ }
  const sameOrigin = !!base && page?.origin === base;
  const canStart = !busy && !!status?.oauthConfigured && sameOrigin && page?.protocol === "https:";
  const context = { base, token };

  async function request<T>(path: string, method: string, signal?: AbortSignal, body?: unknown): Promise<T> {
    if (!context.base || !context.token) throw new Error("unauthorized");
    const response = await fetch(`${context.base}${path}`, { method, signal, credentials: "same-origin", redirect: "error",
      headers: { Authorization: `Bearer ${context.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    if (response.status === 401) throw new Error("unauthorized");
    const result = await response.json() as GmailResult<T>;
    if (!result.ok) throw new Error(result.error.code);
    if (!response.ok) throw new Error("network_error");
    return result.value;
  }
  const errorCode = (cause: unknown) => cause instanceof Error ? cause.message : "network_error";
  useEffect(() => {
    if (!token) { setBusy(false); return; }
    const controller = new AbortController();
    scope.controller = controller;
    // Defer side effects until after StrictMode's setup/cleanup probe.
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      const url = new URL(window.location.href);
      scope.callback ??= { claim: url.searchParams.get("oauth_claim"), error: url.searchParams.get("oauth_error") };
      if (url.searchParams.has("oauth_claim") || url.searchParams.has("oauth_error")) {
        url.searchParams.delete("oauth_claim"); url.searchParams.delete("oauth_error");
        window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
      }
      const callback = scope.callback;
      if (callback.error) setError(errorMessage(callback.error));
      try {
        if (callback.claim) {
          if (!sameOrigin) throw new Error("cross_origin");
          scope.callback = { claim: null, error: null };
          const data = await request<GmailStatusView>(GMAIL_API_PATHS.oauthComplete, "POST", controller.signal, { claimToken: callback.claim });
          if (!controller.signal.aborted) { setStatus(data); setNotice(calendarEntry ? "Google Calendar 已连接。" : "Gmail 已连接。"); }
          return;
        }
        const data = await request<GmailStatusView>(GMAIL_API_PATHS.status, "GET", controller.signal);
        if (!controller.signal.aborted) setStatus(data);
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorMessage(errorCode(cause)));
      } finally { if (!controller.signal.aborted) setBusy(false); }
    });
    return () => controller.abort();
  }, [server, token]);

  async function act(action: "status" | "start" | "upgrade" | "replace" | "verify" | "toggle" | "remove") {
    if (busy || !scope.controller) return;
    const signal = scope.controller.signal;
    setBusy(true); setError(undefined); setNotice(undefined); setConfirmDisconnect(false); setConfirmReplace(false);
    try {
      if (action === "start" || action === "upgrade" || action === "replace") {
        if (!sameOrigin || page?.protocol !== "https:") throw new Error("cross_origin");
        const callbackUri = new URL(status?.redirectUriHint ?? "", base);
        if (callbackUri.origin !== base || callbackUri.pathname !== GMAIL_API_PATHS.oauthCallback) throw new Error("cross_origin");
        const { authorizationUrl } = await request<{ authorizationUrl: string }>(GMAIL_API_PATHS.oauthStart, "POST", signal,
          { returnPath: calendarEntry ? GOOGLE_CALENDAR_DEFAULT_RETURN_PATH : GMAIL_DEFAULT_RETURN_PATH,
            ...(calendarEntry || action === "upgrade" ? { capabilities: ["mail_read", "calendar_read"] } : {}),
            ...(action === "replace" ? { replaceAccount: true } : {}) });
        const url = new URL(authorizationUrl);
        if (!isAllowedGmailUrl(url) || url.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/v2/auth") throw new Error("invalid_state");
        if (!signal.aborted) window.location.assign(url.href);
        return;
      }
      const [path, method, body] = action === "status" ? [GMAIL_API_PATHS.status, "GET", undefined] :
        action === "verify" ? [GMAIL_API_PATHS.verify, "POST", undefined] :
        action === "toggle" ? [GMAIL_API_PATHS.enabled, "PATCH", { enabled: !status?.enabled }] :
        [GMAIL_API_PATHS.connection, "DELETE", undefined];
      const data = await request<GmailStatusView>(path, method, signal, body);
      if (!signal.aborted) { setStatus(data); if (action === "verify") setNotice("连接验证成功。"); if (action === "remove") setNotice("已断开并撤销授权。"); }
    } catch (cause) {
      if (!signal.aborted) {
        setError(errorMessage(errorCode(cause)));
        if (action === "remove" || action === "verify") {
          try { const data = await request<GmailStatusView>(GMAIL_API_PATHS.status, "GET", signal); if (!signal.aborted) setStatus(data); } catch { /* Keep original error. */ }
        }
      }
    } finally { if (!signal.aborted) setBusy(false); }
  }

  return <section className="gmail-connect" aria-labelledby="gmail-heading" aria-busy={busy}>
    <header className="plugin-config-page__head">
      <h1 id="gmail-heading" className="plugin-config-page__title">{calendarEntry ? "Google Calendar MCP（只读）" : "Gmail MCP"}</h1>
      {calendarEntry ? <p className="plugin-config-page__desc">复用 Gmail 的 Google OAuth 连接，查看日历列表与日程，不会创建、修改或删除日程。Gmail 与日历共享同一个帐号和连接开关。</p> : <p className="plugin-config-page__desc">通过 Google OAuth 连接 Gmail，读取标签、搜索和查看邮件。仅申请只读权限（<code>gmail.readonly</code>），不会发送、修改或删除邮件，也不会下载附件。</p>}
    </header>
    <PluginSectionCard title="连接状态" className="gmail-connect__card">
      <p role="status">{!token ? "请先登录" : status?.connected ? `${calendarEntry && !hasCalendar ? "Gmail 已连接 · 日历未授权" : status.needsReauth ? "需要重新授权" : status.enabled ? "已连接 · 已启用" : "已连接 · 已停用"}${status.emailMasked ? ` · ${status.emailMasked}` : ""}` : status ? "未连接" : busy ? "正在加载…" : "状态未知"}</p>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {status && !status.oauthConfigured && <p>此服务器尚未配置 Gmail OAuth。</p>}
      {token && !sameOrigin && <p>{errors.cross_origin}</p>}
      <div className="plugin-panel-actions gmail-connect__actions">
        {!status && token && <Button variant="secondary" size="small" disabled={busy} onClick={() => void act("status")}>刷新状态</Button>}
        {status && (!status.connected || status.needsReauth) && <Button variant="primary" size="small" disabled={!canStart} onClick={() => void act("start")}>{status.connected ? "重新授权" : "使用 Google 授权"}</Button>}
        {status?.connected && <>
          <Button variant="secondary" size="small" disabled={busy || !status.enabled || status.needsReauth} onClick={() => void act("verify")}>验证连接</Button>
          <Button variant="secondary" size="small" role="switch" aria-label="启用 Gmail 读取" aria-checked={status.enabled} disabled={busy} onClick={() => void act("toggle")}>{status.enabled ? "停用" : "启用"}</Button>
          <Button variant="secondary" size="small" disabled={!canStart} onClick={() => setConfirmReplace(true)}>更换 Gmail 帐号</Button>
          <Button variant="danger" size="small" disabled={busy} onClick={() => setConfirmDisconnect(true)}>断开连接</Button>
        </>}
        {status?.connected && !hasCalendar && <Button variant="primary" size="small" disabled={!canStart} onClick={() => void act("upgrade")}>补充授权 Google Calendar（只读）</Button>}
      </div>
      {confirmDisconnect && (
        <PluginConfirmBox
          className="gmail-connect__confirm"
          message="断开后将停止读取 Gmail 与已授权的 Google Calendar，并请求 Google 撤销授权。若 Gmail 与 Google 登录复用同一 OAuth 应用，撤销可能同时移除该应用的其他 Google 授权。"
          confirmLabel="确认断开并撤销"
          confirmVariant="danger"
          busy={busy}
          onConfirm={() => void act("remove")}
          onCancel={() => setConfirmDisconnect(false)}
        />
      )}
      {confirmReplace && (
        <PluginConfirmBox
          className="gmail-connect__confirm"
          message="完成新帐号的授权后会替换当前连接，并尝试撤销旧帐号的授权。"
          confirmLabel="继续授权"
          busy={busy}
          onConfirm={() => void act("replace")}
          onCancel={() => setConfirmReplace(false)}
        />
      )}
    </PluginSectionCard>
    {(calendarEntry || status?.connected) && <p className="plugin-config-page__desc">使用日历前，请在此 OAuth 应用对应的 Google Cloud Console 项目中启用 <code>Google Calendar API</code>。</p>}
    <p className="plugin-config-page__desc">若应用处于 Google OAuth 测试阶段，请在 Google Cloud Console 中将对应 Gmail 帐号添加为测试用户。</p>
  </section>;
}
