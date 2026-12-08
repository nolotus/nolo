import React, { useEffect, useRef, useState } from "react";
import {
  ArrowRight as LuArrowRight,
  Calendar as LuCalendar,
  Check as LuCheck,
  ChevronDown as LuChevronDown,
  CircleCheck as LuCircleCheck,
  Copy as LuCopy,
  Globe as LuGlobe,
  Inbox as LuInbox,
  Lock as LuLock,
  Mail as LuMail,
  MessageSquare as LuMessageSquare,
  Pause as LuPause,
  Play as LuPlay,
  RefreshCw as LuRefreshCw,
  Search as LuSearch,
  ShieldAlert as LuShieldAlert,
  ShieldCheck as LuShieldCheck,
  Sparkles as LuSparkles,
  TriangleAlert as LuTriangleAlert,
  Unlink as LuUnlink,
} from "lucide-react";
import { Link } from "app-contracts/routing";
import {
  ZOHO_MAIL_DATACENTERS,
  ZOHO_MAIL_DEFAULT_RETURN_PATH,
  type ZohoMailDatacenter,
  type ZohoMailErrorCode,
  type ZohoMailStatusView,
} from "agent-runtime/zohoMailSpecs";
import McpConnectionsPanel from "./McpConnectionsPanel";
import "./ZohoMailConnectPanel.css";

type ApiEnvelope<T> =
  | { ok: true; value: T }
  | { ok: false; error: { code: string } };

type OAuthStartValue = {
  authorizationUrl: string;
  datacenter: ZohoMailDatacenter;
  expiresAt: number;
};

type ErrorActionKind =
  | "reauth"
  | "retry_status"
  | "retry_verify"
  | "retry_connect"
  | "retry_toggle"
  | "retry_disconnect"
  | "none";

type FriendlyError = {
  title: string;
  reassurance: string;
  reason: string;
  actionKind: ErrorActionKind;
  actionLabel?: string;
};

type CallbackBanner =
  | { kind: "success"; title: string; message: string }
  | { kind: "warning"; title: string; message: string }
  | { kind: "error"; error: FriendlyError };

const MAIL_QUICK_PROMPTS = [
  "总结我最近 5 封未读邮件",
  "找一下最近收到的验证码",
] as const;

const CALENDAR_QUICK_PROMPT = "看看我本周有哪些日程安排";

export type ZohoCapability = "mail_read" | "calendar_read";
export type ZohoEntryPreset = "zoho-mail" | "zoho-calendar";

type ZohoStatusWithCapabilities = Omit<ZohoMailStatusView, "grantedCapabilities"> & {
  grantedCapabilities?: ZohoCapability[];
};

function resolveGrantedCapabilities(status: ZohoStatusWithCapabilities | null): ZohoCapability[] {
  if (!status?.connected) return [];
  if (Array.isArray(status.grantedCapabilities)) {
    return status.grantedCapabilities.filter(
      (cap): cap is ZohoCapability => cap === "mail_read" || cap === "calendar_read",
    );
  }
  return ["mail_read"];
}

function normalizeServerBase(server: string): string {
  return server.trim().replace(/\/+$/, "");
}

function getCrossOriginOAuthTarget(server: string): string | null {
  const normalized = normalizeServerBase(server);
  if (!normalized || typeof window === "undefined") return null;

  let targetOrigin: string | null = null;
  let targetProtocol: string | null = null;
  try {
    const targetUrl = new URL(normalized);
    targetProtocol = targetUrl.protocol;
    if (targetUrl.origin && targetUrl.origin !== "null") {
      targetOrigin = targetUrl.origin;
    }
  } catch {
    return normalized;
  }

  let currentUrl: URL;
  try {
    currentUrl = new URL(window.location.href);
  } catch {
    return targetOrigin ?? normalized;
  }

  const isHttpPage = currentUrl.protocol === "http:" || currentUrl.protocol === "https:";
  const isHttpTarget = targetProtocol === "http:" || targetProtocol === "https:";
  if (
    isHttpPage &&
    isHttpTarget &&
    currentUrl.origin !== "null" &&
    targetOrigin !== null &&
    targetOrigin === currentUrl.origin
  ) {
    return null;
  }

  return targetOrigin ?? normalized;
}

function buildCrossOriginOAuthMessage(targetOrigin: string): string {
  return `为保障授权安全，请直接打开目标服务站点（${targetOrigin}）进入本页面再点击一键连接`;
}

function formatDatacenterLabel(dc?: ZohoMailDatacenter | null): string {
  const matched = ZOHO_MAIL_DATACENTERS.find((item) => item.id === dc);
  return matched ? `${matched.label} (.${matched.id})` : "国际版 (.com)";
}

function formatTimestamp(ts?: number | null): string {
  if (!ts || !Number.isFinite(ts)) return "尚未实测";
  const ms = ts < 1e12 ? ts * 1000 : ts;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "尚未实测";
  const diff = Date.now() - ms;
  if (diff >= 0 && diff < 60_000) return "刚刚";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

const OAUTH_CALLBACK_ERROR_MAP: Record<ZohoMailErrorCode, FriendlyError> = {
  access_denied: {
    title: "已取消 Zoho Mail 授权",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "你在 Zoho 授权页面取消了本次授权，Nolo 没有获取任何邮箱访问权限。",
    actionKind: "retry_connect",
    actionLabel: "重新一键连接",
  },
  invalid_state: {
    title: "本次授权页面已超时或会话不匹配",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "授权页面已超时、链接已被使用，或回调与当前浏览器会话不匹配，请重新发起授权。",
    actionKind: "retry_connect",
    actionLabel: "重新发起授权",
  },
  oauth_failed: {
    title: "向 Zoho 确认授权时失败",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "向 Zoho 换取访问凭证或校验账号时遇到失败，请核对下方数据区是否与你的 Zoho 账号一致后再重试。",
    actionKind: "retry_connect",
    actionLabel: "重新一键连接",
  },
  scope_insufficient: {
    title: "缺少必要的只读邮件权限",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "本次授权缺少读取邮件所需的只读权限，请重新授权并在 Zoho 页面保留勾选相关权限。",
    actionKind: "retry_connect",
    actionLabel: "重新发起授权",
  },
  rate_limited: {
    title: "请求较频繁，请稍等片刻重试",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "短时间内授权请求过多触发了限流，请稍等片刻后再重试。",
    actionKind: "retry_connect",
    actionLabel: "重新一键连接",
  },
  network_error: {
    title: "暂时连不上 Zoho 服务",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "当前网络或 Zoho 服务响应暂时波动，这是临时通信问题，不需要重新注册或担心账号异常，请稍后重试。",
    actionKind: "retry_connect",
    actionLabel: "重新一键连接",
  },
  oauth_not_configured: {
    title: "服务端尚未配置 Zoho OAuth 应用",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "服务端管理员还未配置 Zoho OAuth 应用凭据，暂无法完成一键授权。",
    actionKind: "none",
  },
  storage_unavailable: {
    title: "暂时无法保存 Zoho 授权信息",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "服务器当前存储或加密配置暂时不可用，未能写入本次连接，请稍后重试或联系管理员检查服务状态。",
    actionKind: "retry_connect",
    actionLabel: "重新一键连接",
  },
  invalid_input: {
    title: "授权返回参数无效",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "Zoho 回调缺少有效的授权参数或格式不完整，请重新发起一次授权完成连接。",
    actionKind: "retry_connect",
    actionLabel: "重新发起授权",
  },
  auth_expired: {
    title: "本次授权凭证已过期",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "本次授权凭证已过期或已被撤销，请重新发起一次授权即可恢复。",
    actionKind: "retry_connect",
    actionLabel: "重新发起授权",
  },
  not_connected: {
    title: "尚未建立 Zoho Mail 连接",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "当前还没有已保存的 Zoho Mail 连接，请重新发起授权完成连接。",
    actionKind: "retry_connect",
    actionLabel: "重新一键连接",
  },
  disabled: {
    title: "Zoho Mail 访问已暂停",
    reassurance: "你的 Zoho 邮箱数据和已保存授权都完好无损。",
    reason: "当前连接处于暂停状态，请刷新状态后恢复访问。",
    actionKind: "retry_status",
    actionLabel: "刷新状态",
  },
  connection_changed: {
    title: "Zoho Mail 连接状态已变更",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "当前账号下的 Zoho Mail 连接已被更新或切换，请刷新状态后重试。",
    actionKind: "retry_status",
    actionLabel: "刷新状态",
  },
};

function mapOAuthCallbackError(code: string): FriendlyError {
  const normalized =
    code === "state_expired"
      ? "invalid_state"
      : code === "token_exchange_failed" || code === "account_fetch_failed"
        ? "oauth_failed"
        : code;

  if (Object.prototype.hasOwnProperty.call(OAUTH_CALLBACK_ERROR_MAP, normalized)) {
    return OAUTH_CALLBACK_ERROR_MAP[normalized as ZohoMailErrorCode];
  }

  return {
    title: "Zoho Mail 授权未能完成",
    reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
    reason: "授权返回过程中遇到异常，请重新发起连接；如多次失败可展开下方高级接入方式。",
    actionKind: "retry_connect",
    actionLabel: "重新一键连接",
  };
}

function mapZohoApiErrorCode(
  code: ZohoMailErrorCode,
  retry: { actionKind: ErrorActionKind; actionLabel: string },
): FriendlyError {
  switch (code) {
    case "network_error":
      return {
        title: "暂时无法连接 Zoho Mail 服务",
        reassurance: "你的 Zoho 邮箱连接与已保存配置都完好无损。",
        reason: "当前网络或服务响应暂时不稳定，这是临时通信波动，不需要重新授权。",
        actionKind: retry.actionKind,
        actionLabel: retry.actionLabel,
      };
    case "rate_limited":
      return {
        title: "操作过于频繁",
        reassurance: "你的 Zoho 邮箱连接与已保存授权都完好无损。",
        reason: "短时间内请求过多触发了接口限流，请稍等片刻再试，不需要重新授权。",
        actionKind: retry.actionKind,
        actionLabel: "稍后再试",
      };
    case "auth_expired":
      return {
        title: "Zoho 授权已失效",
        reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
        reason: "原有授权已过期或已在 Zoho 账号安全设置中被撤销，需要重新点一次授权恢复。",
        actionKind: "reauth",
        actionLabel: "重新授权 Zoho Mail",
      };
    case "scope_insufficient":
      return {
        title: "缺少必要的只读邮件权限",
        reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
        reason: "当前授权未包含读取邮件所需的只读权限，请重新授权并在 Zoho 页面保留勾选相关权限。",
        actionKind: "reauth",
        actionLabel: "重新授权 Zoho Mail",
      };
    case "oauth_not_configured":
      return {
        title: "服务器尚未配置 Zoho OAuth",
        reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
        reason: "当前服务器管理员还未配置 Zoho OAuth 应用凭据，暂无法使用一键连接。",
        actionKind: "none",
      };
    case "oauth_failed":
      return {
        title: "向 Zoho 确认授权时失败",
        reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
        reason: "向 Zoho 换取或验证授权凭证失败，请核对所选数据区是否与账号一致后重试。",
        actionKind: retry.actionKind,
        actionLabel: retry.actionLabel,
      };
    case "invalid_state":
      return {
        title: "授权页面已超时或会话不匹配",
        reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
        reason: "本次授权会话已失效，请重新发起授权。",
        actionKind: "retry_connect",
        actionLabel: "重新发起授权",
      };
    case "access_denied":
      return {
        title: "Zoho 拒绝了本次授权访问",
        reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
        reason: "当前操作未获授权允许，请重新授权并确认允许只读邮件权限。",
        actionKind: "reauth",
        actionLabel: "重新授权 Zoho Mail",
      };
    case "not_connected":
      return {
        title: "未找到已连接的 Zoho Mail 记录",
        reassurance: "你的 Zoho 邮箱本身没有任何变化。",
        reason: "连接可能尚未建立或已被断开，刷新状态后即可重新一键连接。",
        actionKind: "retry_status",
        actionLabel: "刷新状态",
      };
    case "disabled":
      return {
        title: "Zoho Mail 访问已暂停",
        reassurance: "你的 Zoho 邮箱数据和已保存授权都完好无损。",
        reason: "当前连接处于暂停状态，请刷新状态后点击「恢复访问」再试。",
        actionKind: "retry_status",
        actionLabel: "刷新状态",
      };
    case "invalid_input":
      return {
        title: "提交的请求参数无效",
        reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
        reason: "所选数据区或请求参数未能通过校验，请核对后重试。",
        actionKind: retry.actionKind,
        actionLabel: retry.actionLabel,
      };
    case "storage_unavailable":
      return {
        title: "服务器存储服务暂时不可用",
        reassurance: "你的 Zoho 邮箱本身没有任何变化。",
        reason: "Nolo 服务器暂时无法读取或写入加密连接配置，请稍后重试或联系管理员检查服务状态。",
        actionKind: retry.actionKind,
        actionLabel: retry.actionLabel,
      };
    case "connection_changed":
      return {
        title: "Zoho Mail 连接已变更",
        reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
        reason: "当前连接在操作期间已发生变更或被重新授权，请刷新状态后再试。",
        actionKind: "retry_status",
        actionLabel: "刷新状态",
      };
    default: {
      const _exhaustive: never = code;
      return _exhaustive;
    }
  }
}

const ZOHO_ERROR_CODE_SET = new Set<ZohoMailErrorCode>([
  "oauth_not_configured",
  "invalid_input",
  "invalid_state",
  "access_denied",
  "oauth_failed",
  "not_connected",
  "disabled",
  "auth_expired",
  "scope_insufficient",
  "rate_limited",
  "network_error",
  "storage_unavailable",
  "connection_changed",
]);

function mapApiError(
  code: string,
  operation: "status" | "start" | "complete" | "verify" | "toggle" | "disconnect",
): FriendlyError {
  const defaultRetryAction: Record<typeof operation, { actionKind: ErrorActionKind; actionLabel: string }> = {
    status: { actionKind: "retry_status", actionLabel: "刷新状态" },
    start: { actionKind: "retry_connect", actionLabel: "重试连接" },
    complete: { actionKind: "retry_connect", actionLabel: "重新一键连接" },
    verify: { actionKind: "retry_verify", actionLabel: "再试一次" },
    toggle: { actionKind: "retry_toggle", actionLabel: "重试操作" },
    disconnect: { actionKind: "retry_disconnect", actionLabel: "重试断开" },
  };
  const retry = defaultRetryAction[operation];

  const normalized =
    code === "timeout" || code === "transport_error" || code === "upstream_unavailable"
      ? "network_error"
      : code === "token_expired" || code === "invalid_grant" || code === "unauthorized"
        ? "auth_expired"
        : code === "state_expired"
          ? "invalid_state"
          : code === "token_exchange_failed"
            ? "oauth_failed"
            : code === "not_found"
              ? "not_connected"
              : code;

  if (ZOHO_ERROR_CODE_SET.has(normalized as ZohoMailErrorCode)) {
    return mapZohoApiErrorCode(normalized as ZohoMailErrorCode, retry);
  }

  switch (normalized) {
    case "authentication_required":
      return {
        title: "Nolo 登录状态已过期",
        reassurance: "你的配置与邮箱数据都没有丢失。",
        reason: "请先重新登录 Nolo 账号，再继续操作 Zoho Mail 连接。",
        actionKind: "none",
      };
    case "forbidden":
      return {
        title: "当前账号无权执行该操作",
        reassurance: "你的配置与邮箱数据都没有丢失。",
        reason: "当前登录账号没有管理该连接的权限，请确认是否切换过登录账号。",
        actionKind: "none",
      };
    case "datacenter_mismatch":
    case "invalid_datacenter":
      return {
        title: "数据区选择与账号不匹配",
        reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
        reason: "请切换为你的 Zoho 账号实际所在的数据区（如国际版 .com 或中国区 .com.cn）后再试。",
        actionKind: "retry_connect",
        actionLabel: "重试连接",
      };
    default:
      return {
        title: "操作未能完成",
        reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
        reason: "服务暂时没有成功处理本次请求，请稍后重试。",
        actionKind: retry.actionKind,
        actionLabel: retry.actionLabel,
      };
  }
}

function mapReauthReason(raw?: string | null): string {
  if (!raw || !raw.trim()) {
    return "原有授权已过期或被撤销，重新授权后即可恢复只读查信功能。";
  }
  const trimmed = raw.trim();
  if (/^[a-z0-9_:-]+$/i.test(trimmed)) {
    return mapApiError(trimmed, "verify").reason;
  }
  return trimmed;
}

function mapOAuthClaimError(code: string): FriendlyError {
  if (code === "authentication_required" || code === "oauth_not_configured" || code === "rate_limited") {
    return mapApiError(code, "complete");
  }
  return {
    title: "本次授权未完成绑定",
    reassurance: "你的邮箱和账号完好无损。",
    reason:
      "本次授权未完成绑定（可能是切换了账号、中途断开了连接或页面已超时），你的邮箱和账号完好无损，请用当前账号重新点击一键连接",
    actionKind: "retry_connect",
    actionLabel: "重新一键连接",
  };
}

async function callZohoApi<T>(input: {
  server: string;
  token: string;
  path: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  signal: AbortSignal;
  body?: unknown;
  operation: "status" | "start" | "complete" | "verify" | "toggle" | "disconnect";
}): Promise<{ ok: true; value: T } | { ok: false; error: FriendlyError; code: string }> {
  const base = normalizeServerBase(input.server);
  try {
    const res = await fetch(`${base}${input.path}`, {
      method: input.method,
      credentials: "same-origin",
      headers: {
        Authorization: `Bearer ${input.token}`,
        ...(input.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: input.body !== undefined ? JSON.stringify(input.body) : undefined,
      signal: input.signal,
    });

    let payload: ApiEnvelope<T> | null = null;
    try {
      payload = (await res.json()) as ApiEnvelope<T>;
    } catch {
      payload = null;
    }

    if (payload && payload.ok === true) {
      return { ok: true, value: payload.value };
    }

    const code =
      payload && payload.ok === false && typeof payload.error?.code === "string"
        ? payload.error.code
        : res.status === 401
          ? "authentication_required"
          : res.status === 403
            ? "forbidden"
            : res.status === 404
              ? "not_found"
              : res.status === 429
                ? "rate_limited"
                : "server_error";

    return {
      ok: false,
      code,
      error: mapApiError(code, input.operation),
    };
  } catch (failure) {
    if (input.signal.aborted) {
      return { ok: false, code: "aborted", error: mapApiError("network_error", input.operation) };
    }
    if (failure instanceof DOMException && failure.name === "AbortError") {
      return { ok: false, code: "aborted", error: mapApiError("network_error", input.operation) };
    }
    return {
      ok: false,
      code: "network_error",
      error: mapApiError("network_error", input.operation),
    };
  }
}

export type ZohoMailConnectPanelProps = {
  server: string;
  token: string | null | undefined;
  navigate?: (url: string) => void;
  entryPreset?: ZohoEntryPreset;
};

export default function ZohoMailConnectPanel({
  server,
  token,
  navigate,
  entryPreset = "zoho-mail",
}: ZohoMailConnectPanelProps) {
  const normalizedServer = normalizeServerBase(server || "");
  const returnPath =
    entryPreset === "zoho-calendar"
      ? "/plugins/mcp-zoho-calendar"
      : ZOHO_MAIL_DEFAULT_RETURN_PATH;
  const [status, setStatus] = useState<ZohoStatusWithCapabilities | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<
    null | "connect" | "connect_calendar" | "verify" | "toggle" | "disconnect"
  >(null);
  const [selectedDatacenter, setSelectedDatacenter] = useState<ZohoMailDatacenter>("com");
  const [includeCalendar, setIncludeCalendar] = useState<boolean>(
    entryPreset === "zoho-calendar",
  );
  const [errorState, setErrorState] = useState<FriendlyError | null>(null);
  const [notice, setNotice] = useState<string>("");
  const [callbackBanner, setCallbackBanner] = useState<CallbackBanner | null>(null);
  const [pendingConnectedVerify, setPendingConnectedVerify] = useState(false);
  const [pendingClaim, setPendingClaim] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [copiedRedirectUri, setCopiedRedirectUri] = useState(false);
  const [copiedPromptIndex, setCopiedPromptIndex] = useState<number | null>(null);
  const [copyErrorTarget, setCopyErrorTarget] = useState<null | "redirect" | number>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const generationRef = useRef(0);
  const statusAbortRef = useRef<AbortController | null>(null);
  const actionAbortRef = useRef<AbortController | null>(null);
  const userChangedDcRef = useRef(false);
  const pendingConnectedVerifyRef = useRef(false);
  const pendingClaimTokenRef = useRef<string | null>(null);
  const prevEndpointRef = useRef<{
    server: string;
    token: string | null | undefined;
  }>({ server: normalizedServer, token });
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Mount-time OAuth callback detection + URL query cleanup
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const rawClaim = params.get("oauth_claim");
    const oauthClaimParam = rawClaim && rawClaim.trim() ? rawClaim.trim() : null;
    const connectedParam = params.get("connected");
    const oauthErrorParam = params.get("oauth_error");

    const hasCallbackParams =
      params.has("oauth_claim") || params.has("connected") || params.has("oauth_error");
    if (!hasCallbackParams) return;

    if (oauthClaimParam) {
      pendingClaimTokenRef.current = oauthClaimParam;
    } else if (connectedParam === "1") {
      pendingConnectedVerifyRef.current = true;
      setPendingConnectedVerify(true);
    } else if (oauthErrorParam) {
      setCallbackBanner({
        kind: "error",
        error: mapOAuthCallbackError(oauthErrorParam),
      });
    }

    try {
      const url = new URL(window.location.href);
      url.searchParams.delete("oauth_claim");
      url.searchParams.delete("connected");
      url.searchParams.delete("oauth_error");
      const nextUrl = `${url.pathname}${url.search}${url.hash}`;
      window.history.replaceState(window.history.state, "", nextUrl);
    } catch {
      // Ignore environments with locked history API
    }
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const loadStatus = async (genSnapshot: number) => {
    if (!token || !normalizedServer) return;
    if (statusAbortRef.current) {
      statusAbortRef.current.abort();
      statusAbortRef.current = null;
    }
    const controller = new AbortController();
    statusAbortRef.current = controller;
    setLoading(true);
    setErrorState(null);

    const result = await callZohoApi<ZohoStatusWithCapabilities>({
      server: normalizedServer,
      token,
      path: "/api/zoho-mail/status",
      method: "GET",
      signal: controller.signal,
      operation: "status",
    });

    if (controller.signal.aborted || generationRef.current !== genSnapshot) {
      return;
    }

    setLoading(false);
    if (result.ok) {
      setStatus(result.value);
      setErrorState(null);
      if (result.value.datacenter && !userChangedDcRef.current) {
        setSelectedDatacenter(result.value.datacenter);
      }
      if (pendingConnectedVerifyRef.current) {
        pendingConnectedVerifyRef.current = false;
        setPendingConnectedVerify(false);
        if (result.value.connected) {
          const hasCalendar = resolveGrantedCapabilities(result.value).includes("calendar_read");
          setCallbackBanner({
            kind: "success",
            title: hasCalendar ? "Zoho Mail 已成功连接（含 Zoho 日历）" : "Zoho Mail 已成功连接",
            message: hasCalendar
              ? "只读授权已加密保存，现在可以在对话里让 Nolo 帮你查邮件、总结未读，并查看近期日程了。"
              : "只读授权已加密保存，现在可以在对话里让 Nolo 帮你查邮件、总结未读了。",
          });
        } else {
          setCallbackBanner({
            kind: "warning",
            title: "尚未检测到已绑定的 Zoho Mail 连接",
            message: "授权回调已返回，但当前登录账号尚未绑定 Zoho Mail，请核对当前账号后重试",
          });
        }
      }
    } else {
      setErrorState(result.error);
      if (pendingConnectedVerifyRef.current) {
        pendingConnectedVerifyRef.current = false;
        setPendingConnectedVerify(false);
      }
    }
  };

  const claimOAuthConnection = async (claimToken: string, genSnapshot: number) => {
    if (!token || !normalizedServer) return;
    if (statusAbortRef.current) {
      statusAbortRef.current.abort();
      statusAbortRef.current = null;
    }
    const controller = new AbortController();
    statusAbortRef.current = controller;
    setLoading(true);
    setPendingClaim(true);
    setErrorState(null);

    const result = await callZohoApi<ZohoStatusWithCapabilities>({
      server: normalizedServer,
      token,
      path: "/api/zoho-mail/oauth/complete",
      method: "POST",
      body: { claimToken },
      signal: controller.signal,
      operation: "complete",
    });

    if (controller.signal.aborted || generationRef.current !== genSnapshot) {
      return;
    }

    pendingClaimTokenRef.current = null;
    setPendingClaim(false);

    if (result.ok) {
      setLoading(false);
      setStatus(result.value);
      setErrorState(null);
      if (result.value.datacenter && !userChangedDcRef.current) {
        setSelectedDatacenter(result.value.datacenter);
      }
      const hasCalendar = resolveGrantedCapabilities(result.value).includes("calendar_read");
      setCallbackBanner({
        kind: "success",
        title: hasCalendar ? "已成功连接你的 Zoho 邮箱！（已开启日历）" : "已成功连接你的 Zoho 邮箱！",
        message: hasCalendar
          ? "只读授权已加密保存，现在可以在对话里让 Nolo 帮你查邮件、总结未读，并查看近期日程了。"
          : "只读授权已加密保存，现在可以在对话里让 Nolo 帮你查邮件、总结未读了。",
      });
      return;
    }

    setCallbackBanner({
      kind: "error",
      error: mapOAuthClaimError(result.code),
    });
    await loadStatus(genSnapshot);
  };

  useEffect(() => {
    setIncludeCalendar(entryPreset === "zoho-calendar");
  }, [entryPreset]);

  // Generation guard + AbortController on server/token change
  useEffect(() => {
    generationRef.current += 1;
    const currentGen = generationRef.current;

    const endpointChanged =
      prevEndpointRef.current.server !== normalizedServer ||
      prevEndpointRef.current.token !== token;
    prevEndpointRef.current = { server: normalizedServer, token };

    if (statusAbortRef.current) {
      statusAbortRef.current.abort();
      statusAbortRef.current = null;
    }
    if (actionAbortRef.current) {
      actionAbortRef.current.abort();
      actionAbortRef.current = null;
    }

    setStatus(null);
    setLoading(false);
    setBusyAction(null);
    setErrorState(null);
    setNotice("");
    setConfirmDisconnect(false);
    setCopiedRedirectUri(false);
    setCopiedPromptIndex(null);
    setCopyErrorTarget(null);
    userChangedDcRef.current = false;

    if (endpointChanged) {
      setCallbackBanner(null);
      setPendingConnectedVerify(false);
      pendingConnectedVerifyRef.current = false;
      setPendingClaim(false);
      pendingClaimTokenRef.current = null;
      setSelectedDatacenter("com");
      setIncludeCalendar(entryPreset === "zoho-calendar");
    }

    const claimToken = pendingClaimTokenRef.current;
    if (claimToken) {
      if (!token) {
        pendingClaimTokenRef.current = null;
        setCallbackBanner({
          kind: "warning",
          title: "当前未登录，授权未完成绑定",
          message: "你当前未登录，本次授权未绑定到任何账号，请登录后再重新一键连接",
        });
        return () => {
          generationRef.current += 1;
        };
      }
      if (!normalizedServer) {
        pendingClaimTokenRef.current = null;
        setCallbackBanner({
          kind: "warning",
          title: "未配置服务器地址，授权未完成绑定",
          message: "当前未连接到可用的 Nolo 服务器，无法完成授权绑定。",
        });
        return () => {
          generationRef.current += 1;
        };
      }
      const crossTarget = getCrossOriginOAuthTarget(normalizedServer);
      if (crossTarget) {
        pendingClaimTokenRef.current = null;
        setCallbackBanner({
          kind: "warning",
          title: "请在目标服务站点完成授权绑定",
          message: buildCrossOriginOAuthMessage(crossTarget),
        });
        void loadStatus(currentGen);
        return () => {
          generationRef.current += 1;
          statusAbortRef.current?.abort();
          statusAbortRef.current = null;
          actionAbortRef.current?.abort();
          actionAbortRef.current = null;
        };
      }
      void claimOAuthConnection(claimToken, currentGen);
      return () => {
        generationRef.current += 1;
        statusAbortRef.current?.abort();
        statusAbortRef.current = null;
        actionAbortRef.current?.abort();
        actionAbortRef.current = null;
      };
    }

    if (!token || !normalizedServer) {
      return () => {
        generationRef.current += 1;
      };
    }

    void loadStatus(currentGen);

    return () => {
      generationRef.current += 1;
      statusAbortRef.current?.abort();
      statusAbortRef.current = null;
      actionAbortRef.current?.abort();
      actionAbortRef.current = null;
    };
  }, [normalizedServer, token]);

  const grantedCapabilities = resolveGrantedCapabilities(status);
  const hasMailRead = grantedCapabilities.includes("mail_read");
  const hasCalendarRead = grantedCapabilities.includes("calendar_read");

  const buildRequestedCapabilities = (): ZohoCapability[] => {
    if (status?.needsReauth) {
      const existing = resolveGrantedCapabilities(status);
      if (entryPreset === "zoho-calendar" && !existing.includes("calendar_read")) {
        return ["mail_read", "calendar_read"];
      }
      return existing.length > 0 ? existing : ["mail_read"];
    }
    return includeCalendar ? ["mail_read", "calendar_read"] : ["mail_read"];
  };

  const handleStartOAuth = async (options?: {
    capabilities?: ZohoCapability[];
    datacenter?: ZohoMailDatacenter;
    action?: "connect" | "connect_calendar";
  }) => {
    if (!token || !normalizedServer || busyAction) return;
    if (status && !status.oauthConfigured) return;

    const isCalendarUpgrade =
      options?.action === "connect_calendar" ||
      Boolean(status?.connected && !status.needsReauth);

    if (isCalendarUpgrade && status?.connected && !status.enabled && !status.needsReauth) {
      setNotice("");
      setErrorState({
        title: "Zoho 访问当前已暂停",
        reassurance: "你的 Zoho 邮箱与日历数据以及已保存授权都完好无损。",
        reason: "当前连接处于暂停状态，请先点击「恢复访问」，再开启 Zoho 日历授权。",
        actionKind: "none",
      });
      return;
    }

    const crossOriginOrigin = getCrossOriginOAuthTarget(normalizedServer);
    if (crossOriginOrigin) {
      setNotice("");
      setErrorState({
        title: "需在目标服务站点下发起授权",
        reassurance: "你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。",
        reason: buildCrossOriginOAuthMessage(crossOriginOrigin),
        actionKind: "none",
      });
      return;
    }

    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    const gen = generationRef.current;

    const targetDatacenter =
      options?.datacenter ??
      (isCalendarUpgrade ? status?.datacenter ?? selectedDatacenter : selectedDatacenter);
    const targetCapabilities =
      options?.capabilities ??
      (isCalendarUpgrade ? ["mail_read", "calendar_read"] : buildRequestedCapabilities());

    setBusyAction(options?.action ?? (isCalendarUpgrade ? "connect_calendar" : "connect"));
    setErrorState(null);
    setNotice("");
    setCallbackBanner(null);
    pendingConnectedVerifyRef.current = false;
    setPendingConnectedVerify(false);

    const result = await callZohoApi<OAuthStartValue>({
      server: normalizedServer,
      token,
      path: "/api/zoho-mail/oauth/start",
      method: "POST",
      body: {
        datacenter: targetDatacenter,
        returnPath,
        capabilities: targetCapabilities,
      },
      signal: controller.signal,
      operation: "start",
    });

    if (controller.signal.aborted || generationRef.current !== gen) {
      return;
    }

    setBusyAction(null);
    if (!result.ok) {
      setErrorState(result.error);
      return;
    }

    const { authorizationUrl } = result.value;
    if (navigate) {
      navigate(authorizationUrl);
    } else if (typeof window !== "undefined") {
      window.location.assign(authorizationUrl);
    }
  };

  const handleVerify = async () => {
    if (!token || !normalizedServer || busyAction) return;

    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    const gen = generationRef.current;

    setBusyAction("verify");
    setErrorState(null);
    setNotice("");

    const result = await callZohoApi<ZohoStatusWithCapabilities>({
      server: normalizedServer,
      token,
      path: "/api/zoho-mail/verify",
      method: "POST",
      signal: controller.signal,
      operation: "verify",
    });

    if (controller.signal.aborted || generationRef.current !== gen) {
      return;
    }

    setBusyAction(null);
    if (!result.ok) {
      setErrorState(result.error);
      return;
    }

    setStatus(result.value);
    if (result.value.needsReauth) {
      setNotice("");
    } else {
      const verifiedCalendar = resolveGrantedCapabilities(result.value).includes("calendar_read");
      setNotice(
        verifiedCalendar
          ? "连接测试通过，Zoho Mail 与 Zoho 日历当前可正常只读访问。"
          : "连接测试通过，Zoho Mail 当前可正常读取邮件。",
      );
    }
  };

  const handleToggleEnabled = async () => {
    if (!token || !normalizedServer || !status || busyAction) return;

    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    const gen = generationRef.current;

    const nextEnabled = !status.enabled;
    setBusyAction("toggle");
    setErrorState(null);
    setNotice("");

    const result = await callZohoApi<ZohoStatusWithCapabilities>({
      server: normalizedServer,
      token,
      path: "/api/zoho-mail/enabled",
      method: "PATCH",
      body: { enabled: nextEnabled },
      signal: controller.signal,
      operation: "toggle",
    });

    if (controller.signal.aborted || generationRef.current !== gen) {
      return;
    }

    setBusyAction(null);
    if (!result.ok) {
      setErrorState(result.error);
      return;
    }

    setStatus(result.value);
    setNotice(
      result.value.enabled
        ? "已恢复 Zoho Mail 访问，现在可以在对话中使用查信功能。"
        : "已暂停 Zoho Mail 访问；你的授权信息仍安全保留，随时可恢复。",
    );
  };

  const handleDisconnect = async () => {
    if (!token || !normalizedServer || busyAction) return;

    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    const gen = generationRef.current;

    setBusyAction("disconnect");
    setErrorState(null);
    setNotice("");

    const result = await callZohoApi<ZohoStatusWithCapabilities>({
      server: normalizedServer,
      token,
      path: "/api/zoho-mail/connection",
      method: "DELETE",
      signal: controller.signal,
      operation: "disconnect",
    });

    if (controller.signal.aborted || generationRef.current !== gen) {
      return;
    }

    setBusyAction(null);
    setConfirmDisconnect(false);
    if (!result.ok) {
      setErrorState(result.error);
      return;
    }

    setStatus(result.value);
    setCallbackBanner(null);
    setNotice("已断开 Zoho Mail 连接，并清除 Nolo 内保存的加密授权；你的 Zoho 邮箱数据不受任何影响。");
  };

  const handleCopyText = async (text: string, target: "redirect" | number) => {
    const gen = generationRef.current;
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }

    const writeText =
      typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function"
        ? navigator.clipboard.writeText.bind(navigator.clipboard)
        : null;

    if (!writeText) {
      setCopiedRedirectUri(false);
      setCopiedPromptIndex(null);
      setCopyErrorTarget(target);
      return;
    }

    try {
      await writeText(text);
      if (generationRef.current !== gen) return;
      setCopyErrorTarget(null);
      if (target === "redirect") {
        setCopiedRedirectUri(true);
        setCopiedPromptIndex(null);
        copyTimerRef.current = setTimeout(() => setCopiedRedirectUri(false), 2000);
      } else {
        setCopiedPromptIndex(target);
        setCopiedRedirectUri(false);
        copyTimerRef.current = setTimeout(() => setCopiedPromptIndex(null), 2000);
      }
    } catch {
      if (generationRef.current !== gen) return;
      setCopiedRedirectUri(false);
      setCopiedPromptIndex(null);
      setCopyErrorTarget(target);
    }
  };

  const handleErrorAction = (kind: ErrorActionKind) => {
    if (kind === "reauth" || kind === "retry_connect") {
      void handleStartOAuth();
    } else if (kind === "retry_verify") {
      void handleVerify();
    } else if (kind === "retry_toggle") {
      void handleToggleEnabled();
    } else if (kind === "retry_disconnect") {
      void handleDisconnect();
    } else if (kind === "retry_status") {
      void loadStatus(generationRef.current);
    }
  };

  // Derive visual status badge
  const badge = (() => {
    if (!token) {
      return { label: "未登录", tone: "neutral" as const };
    }
    if (loading && !status) {
      return { label: "检查中…", tone: "neutral" as const };
    }
    if (status?.needsReauth) {
      return { label: "需重新授权", tone: "warning" as const };
    }
    if (status?.connected) {
      return status.enabled
        ? { label: "已连接", tone: "success" as const }
        : { label: "已暂停", tone: "paused" as const };
    }
    return { label: "未连接", tone: "neutral" as const };
  })();

  const isBusy = busyAction !== null || loading || pendingConnectedVerify || pendingClaim;
  const isOAuthDisabled = Boolean(status && status.oauthConfigured === false);
  const crossOriginTarget = getCrossOriginOAuthTarget(normalizedServer);

  const renderDatacenterPicker = () => (
    <div className="zoho-mail__dc-block">
      <div className="zoho-mail__dc-head">
        <LuGlobe size={14} aria-hidden="true" />
        <span>选择你的 Zoho 账号数据区</span>
      </div>
      <div
        className="zoho-mail__dc-grid"
        role="radiogroup"
        aria-label="Zoho 账号数据区"
        data-testid="zoho-datacenter-group"
      >
        {ZOHO_MAIL_DATACENTERS.map((dc) => {
          const active = selectedDatacenter === dc.id;
          return (
            <button
              key={dc.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={`zoho-mail__dc-chip ${active ? "zoho-mail__dc-chip--active" : ""}`}
              data-testid={`zoho-dc-${dc.id}`}
              disabled={isBusy}
              onClick={() => {
                userChangedDcRef.current = true;
                setSelectedDatacenter(dc.id);
              }}
            >
              <span className="zoho-mail__dc-label">{dc.label}</span>
              <span className="zoho-mail__dc-domain">.{dc.id}</span>
            </button>
          );
        })}
      </div>
      <p className="zoho-mail__dc-hint">
        不确定选哪个？大多数账号选国际版 (.com)，中国大陆版选 .com.cn
      </p>
    </div>
  );

  const renderErrorCard = (err: FriendlyError, testId: string, onDismiss?: () => void) => (
    <div className="zoho-mail__recovery" role="alert" data-testid={testId}>
      <div className="zoho-mail__recovery-head">
        <LuTriangleAlert size={18} className="zoho-mail__recovery-icon" aria-hidden="true" />
        <strong className="zoho-mail__recovery-title">{err.title}</strong>
      </div>
      <p className="zoho-mail__recovery-reassure">{err.reassurance}</p>
      <p className="zoho-mail__recovery-reason">{err.reason}</p>
      <div className="zoho-mail__recovery-actions">
        {err.actionKind !== "none" && err.actionLabel && (
          <button
            type="button"
            className="zoho-mail__btn zoho-mail__btn--primary"
            disabled={isBusy || (isOAuthDisabled && (err.actionKind === "reauth" || err.actionKind === "retry_connect"))}
            data-testid={`${testId}-action`}
            onClick={() => handleErrorAction(err.actionKind)}
          >
            {err.actionLabel}
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            className="zoho-mail__btn zoho-mail__btn--ghost"
            onClick={onDismiss}
          >
            知道了
          </button>
        )}
      </div>
    </div>
  );

  const quickPrompts = hasCalendarRead
    ? [...MAIL_QUICK_PROMPTS, CALENDAR_QUICK_PROMPT]
    : [...MAIL_QUICK_PROMPTS];

  return (
    <div className="zoho-mail" data-testid="zoho-mail-panel">
      {/* 顶部品牌卡 */}
      <section className="zoho-mail__card zoho-mail__brand-card">
        <div className="zoho-mail__brand-top">
          <div className="zoho-mail__brand-left">
            <div className="zoho-mail__logo" aria-hidden="true">
              {entryPreset === "zoho-calendar" ? <LuCalendar size={22} /> : <LuMail size={22} />}
            </div>
            <div className="zoho-mail__brand-title-wrap">
              <h1 className="zoho-mail__title">Zoho 账号 · 邮件与日历</h1>
              <span className="zoho-mail__subtitle">
                {entryPreset === "zoho-calendar"
                  ? "同账号官方 OAuth 只读接入（日历 + 邮件）"
                  : "官方 OAuth 只读接入"}
              </span>
            </div>
          </div>
          <span
            className={`zoho-mail__badge zoho-mail__badge--${badge.tone}`}
            data-testid="zoho-mail-status-badge"
          >
            {badge.label}
          </span>
        </div>
        <p className="zoho-mail__lead">
          {entryPreset === "zoho-calendar"
            ? "一次 OAuth 授权即可同时接入 Zoho 日历与 Zoho Mail，让 Nolo 帮你查看近期日程与检索邮件。仅只读权限，不会修改或删除日程，也不会代你发信或删信。"
            : "连接后可直接让 Nolo 帮你查邮件、搜内容、总结未读，并按需开启 Zoho 日历查看近期日程。仅只读权限，不会代你发信、回复或删除邮件或日程。"}
        </p>
      </section>

      {/* OAuth 回跳提示 */}
      {callbackBanner &&
        (callbackBanner.kind === "success" ? (
          <div
            className="zoho-mail__banner zoho-mail__banner--success"
            role="status"
            data-testid="zoho-oauth-callback-banner"
          >
            <LuCircleCheck size={18} aria-hidden="true" />
            <div className="zoho-mail__banner-body">
              <strong>{callbackBanner.title}</strong>
              <span>{callbackBanner.message}</span>
            </div>
            <button
              type="button"
              className="zoho-mail__banner-close"
              onClick={() => setCallbackBanner(null)}
            >
              关闭
            </button>
          </div>
        ) : callbackBanner.kind === "warning" ? (
          <div
            className="zoho-mail__banner zoho-mail__banner--warning"
            role="status"
            data-testid="zoho-oauth-callback-banner"
          >
            <LuTriangleAlert size={18} aria-hidden="true" />
            <div className="zoho-mail__banner-body">
              <strong>{callbackBanner.title}</strong>
              <span>{callbackBanner.message}</span>
            </div>
            <button
              type="button"
              className="zoho-mail__banner-close"
              onClick={() => setCallbackBanner(null)}
            >
              关闭
            </button>
          </div>
        ) : (
          <div data-testid="zoho-oauth-callback-banner">
            {renderErrorCard(callbackBanner.error, "zoho-oauth-callback-error", () =>
              setCallbackBanner(null),
            )}
          </div>
        ))}

      {/* 即时操作提示 */}
      {notice && (
        <div className="zoho-mail__banner zoho-mail__banner--info" role="status" data-testid="zoho-mail-notice">
          <LuCircleCheck size={16} aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {/* 接口错误提示（含网络波动、鉴权过期等） */}
      {errorState && renderErrorCard(errorState, "zoho-error-card")}

      {/* 主体区域 */}
      {!token ? (
        <section className="zoho-mail__card" data-testid="zoho-mail-unauth">
          <div className="zoho-mail__empty-state">
            <LuLock size={20} aria-hidden="true" />
            <p className="zoho-mail__empty-title">请先登录 Nolo 账号</p>
            <p className="zoho-mail__empty-desc">
              登录后即可一键授权连接你的 Zoho Mail 邮箱，授权凭据仅加密保存在你的个人空间内。
            </p>
          </div>
        </section>
      ) : !normalizedServer ? (
        <section className="zoho-mail__card">
          <div className="zoho-mail__empty-state">
            <LuShieldAlert size={20} aria-hidden="true" />
            <p className="zoho-mail__empty-title">未配置服务器地址</p>
            <p className="zoho-mail__empty-desc">
              当前未连接到可用的 Nolo 服务器，暂时无法读取或建立 Zoho Mail 连接。
            </p>
          </div>
        </section>
      ) : loading && !status ? (
        <section className="zoho-mail__card" role="status" data-testid="zoho-mail-loading">
          <div className="zoho-mail__loading">
            <LuRefreshCw size={18} className="zoho-mail__spin" aria-hidden="true" />
            <span>正在检查 Zoho Mail 连接状态…</span>
          </div>
        </section>
      ) : status?.needsReauth ? (
        /* 需重新授权态 */
        <section className="zoho-mail__card zoho-mail__reauth-card" data-testid="zoho-reauth-card">
          <div className="zoho-mail__recovery-head">
            <LuTriangleAlert size={18} className="zoho-mail__recovery-icon" aria-hidden="true" />
            <h2 className="zoho-mail__section-title">需要重新授权 Zoho Mail</h2>
          </div>
          <p className="zoho-mail__recovery-reassure">
            你的 Zoho 邮箱数据和 Nolo 其他配置都完好无损。
          </p>
          <p className="zoho-mail__recovery-reason">{mapReauthReason(status.reauthReason)}</p>

          {(status.emailMasked || status.datacenter) && (
            <div className="zoho-mail__meta-row">
              {status.emailMasked && (
                <span className="zoho-mail__meta-pill">{status.emailMasked}</span>
              )}
              {status.datacenter && (
                <span className="zoho-mail__meta-pill">
                  {formatDatacenterLabel(status.datacenter)}
                </span>
              )}
            </div>
          )}

          {crossOriginTarget && (
            <div className="zoho-mail__unconfigured" data-testid="zoho-cross-origin-warning">
              <div className="zoho-mail__recovery-head">
                <LuShieldAlert size={17} className="zoho-mail__recovery-icon" aria-hidden="true" />
                <strong>当前页面与目标服务站点不同源</strong>
              </div>
              <p className="zoho-mail__unconfigured-desc">
                {buildCrossOriginOAuthMessage(crossOriginTarget)}
              </p>
            </div>
          )}

          {renderDatacenterPicker()}

          <div className="zoho-mail__actions">
            <button
              type="button"
              className="zoho-mail__cta"
              data-testid="zoho-reauth-btn"
              disabled={isBusy || isOAuthDisabled}
              onClick={() => void handleStartOAuth()}
            >
              {busyAction === "connect" ? "正在前往 Zoho 授权…" : "重新授权 Zoho Mail"}
            </button>
          </div>

          <div className="zoho-mail__secondary-bar">
            {confirmDisconnect ? (
              <div className="zoho-mail__confirm-box" data-testid="zoho-disconnect-confirm">
                <p>
                  断开后只会清除 Nolo 内保存的加密授权，不会影响或删除你 Zoho 邮箱里的任何邮件。
                </p>
                <div className="zoho-mail__confirm-actions">
                  <button
                    type="button"
                    className="zoho-mail__btn zoho-mail__btn--danger-solid"
                    data-testid="zoho-disconnect-confirm-btn"
                    disabled={isBusy}
                    onClick={() => void handleDisconnect()}
                  >
                    {busyAction === "disconnect" ? "正在断开…" : "确认断开"}
                  </button>
                  <button
                    type="button"
                    className="zoho-mail__btn zoho-mail__btn--ghost"
                    data-testid="zoho-disconnect-cancel-btn"
                    disabled={isBusy}
                    onClick={() => setConfirmDisconnect(false)}
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="zoho-mail__btn zoho-mail__btn--danger"
                data-testid="zoho-disconnect-btn"
                disabled={isBusy}
                onClick={() => setConfirmDisconnect(true)}
              >
                <LuUnlink size={14} aria-hidden="true" />
                <span>断开连接</span>
              </button>
            )}
          </div>
        </section>
      ) : status?.connected ? (
        /* 已连接态 */
        <>
          <section className="zoho-mail__card" data-testid="zoho-connected-card">
            <div className="zoho-mail__account-head">
              <div className="zoho-mail__account-info">
                <span className="zoho-mail__account-label">当前已连接邮箱</span>
                <strong className="zoho-mail__account-email" data-testid="zoho-account-email">
                  {status.emailMasked || "已授权 Zoho Mail 账号"}
                </strong>
                {status.displayName && (
                  <span className="zoho-mail__account-name">{status.displayName}</span>
                )}
              </div>
              <div className="zoho-mail__tags">
                <span className="zoho-mail__tag" data-testid="zoho-account-datacenter">
                  {formatDatacenterLabel(status.datacenter)}
                </span>
                <span className="zoho-mail__tag zoho-mail__tag--readonly">
                  <LuShieldCheck size={12} aria-hidden="true" />
                  <span>仅只读</span>
                </span>
              </div>
            </div>

            {!status.enabled && (
              <div className="zoho-mail__paused-note" data-testid="zoho-paused-note">
                已暂停访问：Nolo 暂时不会读取你的邮件；你的加密授权仍安全保留，点击下方「恢复访问」即可继续使用。
              </div>
            )}

            <dl className="zoho-mail__facts">
              <div className="zoho-mail__fact">
                <dt>最近验证</dt>
                <dd data-testid="zoho-last-verified">{formatTimestamp(status.lastVerifiedAt)}</dd>
              </div>
              {status.connectedAt && (
                <div className="zoho-mail__fact">
                  <dt>连接时间</dt>
                  <dd>{formatTimestamp(status.connectedAt)}</dd>
                </div>
              )}
            </dl>

            <div className="zoho-mail__ops">
              <button
                type="button"
                className="zoho-mail__btn zoho-mail__btn--secondary"
                data-testid="zoho-verify-btn"
                disabled={isBusy}
                onClick={() => void handleVerify()}
              >
                <LuRefreshCw
                  size={14}
                  className={busyAction === "verify" ? "zoho-mail__spin" : ""}
                  aria-hidden="true"
                />
                <span>{busyAction === "verify" ? "测试中…" : "测试连接"}</span>
              </button>

              <button
                type="button"
                className="zoho-mail__btn zoho-mail__btn--secondary"
                data-testid="zoho-toggle-enabled-btn"
                disabled={isBusy}
                onClick={() => void handleToggleEnabled()}
              >
                {status.enabled ? (
                  <>
                    <LuPause size={14} aria-hidden="true" />
                    <span>{busyAction === "toggle" ? "暂停中…" : "暂停访问"}</span>
                  </>
                ) : (
                  <>
                    <LuPlay size={14} aria-hidden="true" />
                    <span>{busyAction === "toggle" ? "恢复中…" : "恢复访问"}</span>
                  </>
                )}
              </button>

              {!confirmDisconnect && (
                <button
                  type="button"
                  className="zoho-mail__btn zoho-mail__btn--danger"
                  data-testid="zoho-disconnect-btn"
                  disabled={isBusy}
                  onClick={() => setConfirmDisconnect(true)}
                >
                  <LuUnlink size={14} aria-hidden="true" />
                  <span>断开连接</span>
                </button>
              )}
            </div>

            {confirmDisconnect && (
              <div className="zoho-mail__confirm-box" data-testid="zoho-disconnect-confirm">
                <p>
                  断开后只会清除 Nolo 内保存的加密授权，不会影响或删除你 Zoho 邮箱里的任何邮件。
                </p>
                <div className="zoho-mail__confirm-actions">
                  <button
                    type="button"
                    className="zoho-mail__btn zoho-mail__btn--danger-solid"
                    data-testid="zoho-disconnect-confirm-btn"
                    disabled={isBusy}
                    onClick={() => void handleDisconnect()}
                  >
                    {busyAction === "disconnect" ? "正在断开…" : "确认断开"}
                  </button>
                  <button
                    type="button"
                    className="zoho-mail__btn zoho-mail__btn--ghost"
                    data-testid="zoho-disconnect-cancel-btn"
                    disabled={isBusy}
                    onClick={() => setConfirmDisconnect(false)}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* 已接入的 Zoho 能力 */}
          <section
            className="zoho-mail__card zoho-mail__capabilities-card"
            data-testid="zoho-capabilities-card"
          >
            <div className="zoho-mail__cap-head">
              <h2 className="zoho-mail__section-title">已接入的 Zoho 能力</h2>
            </div>

            {!hasCalendarRead && crossOriginTarget && (
              <div className="zoho-mail__unconfigured" data-testid="zoho-cross-origin-warning">
                <div className="zoho-mail__recovery-head">
                  <LuShieldAlert size={17} className="zoho-mail__recovery-icon" aria-hidden="true" />
                  <strong>当前页面与目标服务站点不同源</strong>
                </div>
                <p className="zoho-mail__unconfigured-desc">
                  {buildCrossOriginOAuthMessage(crossOriginTarget)}
                </p>
              </div>
            )}

            <ul className="zoho-mail__cap-list">
              <li className="zoho-mail__cap-row" data-testid="zoho-cap-mail">
                <div className="zoho-mail__cap-info">
                  <div className="zoho-mail__cap-icon" aria-hidden="true">
                    <LuMail size={16} />
                  </div>
                  <div className="zoho-mail__cap-text">
                    <strong className="zoho-mail__cap-name">Zoho Mail（只读）</strong>
                    <span className="zoho-mail__cap-desc">
                      查看文件夹、检索与阅读邮件，不代发/删信
                    </span>
                  </div>
                </div>
                <div className="zoho-mail__cap-status">
                  <span
                    className={`zoho-mail__badge ${hasMailRead ? "zoho-mail__badge--success" : "zoho-mail__badge--neutral"}`}
                    data-testid="zoho-cap-mail-badge"
                  >
                    {hasMailRead ? "已开启" : "未开启"}
                  </span>
                </div>
              </li>

              <li className="zoho-mail__cap-row" data-testid="zoho-cap-calendar">
                <div className="zoho-mail__cap-info">
                  <div className="zoho-mail__cap-icon" aria-hidden="true">
                    <LuCalendar size={16} />
                  </div>
                  <div className="zoho-mail__cap-text">
                    <strong className="zoho-mail__cap-name">Zoho 日历（只读）</strong>
                    <span className="zoho-mail__cap-desc">
                      查看日历与近期日程，不修改或删除日程
                    </span>
                  </div>
                </div>
                <div className="zoho-mail__cap-status">
                  {hasCalendarRead ? (
                    <span
                      className="zoho-mail__badge zoho-mail__badge--success"
                      data-testid="zoho-cap-calendar-badge"
                    >
                      已开启
                    </span>
                  ) : (
                    <>
                      <span
                        className="zoho-mail__badge zoho-mail__badge--neutral"
                        data-testid="zoho-cap-calendar-badge"
                      >
                        未开启
                      </span>
                      <button
                        type="button"
                        className="zoho-mail__btn zoho-mail__btn--primary"
                        data-testid="zoho-enable-calendar-btn"
                        disabled={isBusy || isOAuthDisabled}
                        onClick={() =>
                          void handleStartOAuth({
                            capabilities: ["mail_read", "calendar_read"],
                            datacenter: status.datacenter ?? selectedDatacenter,
                            action: "connect_calendar",
                          })
                        }
                      >
                        {busyAction === "connect_calendar"
                          ? "正在前往 Zoho 授权…"
                          : "一键开启 Zoho 日历"}
                      </button>
                    </>
                  )}
                </div>
              </li>
            </ul>
          </section>

          {/* 在对话里试试 */}
          <section className="zoho-mail__card zoho-mail__try-card" data-testid="zoho-try-in-chat">
            <div className="zoho-mail__try-head">
              <div className="zoho-mail__try-title-wrap">
                <LuSparkles size={16} aria-hidden="true" />
                <h2 className="zoho-mail__section-title">在对话里试试</h2>
              </div>
              <Link to="/" className="zoho-mail__chat-link" data-testid="zoho-open-chat-link">
                <LuMessageSquare size={14} aria-hidden="true" />
                <span>去对话</span>
                <LuArrowRight size={13} aria-hidden="true" />
              </Link>
            </div>
            <p className="zoho-mail__try-desc">
              {hasCalendarRead
                ? "复制下面任意一句话发给 Nolo，就能立刻体验自动查信、摘要与查日程："
                : "复制下面任意一句话发给 Nolo，就能立刻体验自动查信与摘要："}
            </p>
            <ul className="zoho-mail__prompt-list">
              {quickPrompts.map((prompt, index) => (
                <li key={prompt} className="zoho-mail__prompt-item">
                  <span className="zoho-mail__prompt-text" style={{ userSelect: "text" }}>
                    “{prompt}”
                  </span>
                  <button
                    type="button"
                    className="zoho-mail__btn zoho-mail__btn--mini"
                    data-testid={`zoho-copy-prompt-${index}`}
                    onClick={() => void handleCopyText(prompt, index)}
                  >
                    {copiedPromptIndex === index ? (
                      <>
                        <LuCheck size={13} aria-hidden="true" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <LuCopy size={13} aria-hidden="true" />
                        <span>复制</span>
                      </>
                    )}
                  </button>
                </li>
              ))}
            </ul>
            {typeof copyErrorTarget === "number" && (
              <p className="zoho-mail__dc-hint" role="status" data-testid="zoho-copy-error-prompt">
                当前浏览器限制自动复制，请手动选中上方内容复制
              </p>
            )}
          </section>
        </>
      ) : (
        /* 未连接态（0 输入框，真正点一下） */
        <section className="zoho-mail__card" data-testid="zoho-unconnected-card">
          {crossOriginTarget && (
            <div className="zoho-mail__unconfigured" data-testid="zoho-cross-origin-warning">
              <div className="zoho-mail__recovery-head">
                <LuShieldAlert size={17} className="zoho-mail__recovery-icon" aria-hidden="true" />
                <strong>当前页面与目标服务站点不同源</strong>
              </div>
              <p className="zoho-mail__unconfigured-desc">
                {buildCrossOriginOAuthMessage(crossOriginTarget)}
              </p>
            </div>
          )}

          {status && !status.oauthConfigured && (
            <div className="zoho-mail__unconfigured" data-testid="zoho-oauth-not-configured">
              <div className="zoho-mail__recovery-head">
                <LuShieldAlert size={17} className="zoho-mail__recovery-icon" aria-hidden="true" />
                <strong>当前服务器尚未配置 Zoho OAuth 应用凭据</strong>
              </div>
              <p className="zoho-mail__unconfigured-desc">
                服务器管理员配置好 Zoho OAuth Client ID 与密钥后，这里即可使用一键授权连接。你也可以先展开下方「高级：改用 Zoho MCP 专属地址接入」立即连接。
              </p>
              {status.redirectUriHint && (
                <div className="zoho-mail__redirect-box">
                  <div className="zoho-mail__redirect-head">
                    <span>管理员回调地址（Redirect URI）</span>
                    <button
                      type="button"
                      className="zoho-mail__btn zoho-mail__btn--mini"
                      data-testid="zoho-copy-redirect-btn"
                      onClick={() => void handleCopyText(status.redirectUriHint!, "redirect")}
                    >
                      {copiedRedirectUri ? (
                        <>
                          <LuCheck size={13} aria-hidden="true" />
                          <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <LuCopy size={13} aria-hidden="true" />
                          <span>复制回调地址</span>
                        </>
                      )}
                    </button>
                  </div>
                  <code
                    className="zoho-mail__redirect-code"
                    data-testid="zoho-redirect-uri-hint"
                    style={{ userSelect: "text" }}
                  >
                    {status.redirectUriHint}
                  </code>
                  {copyErrorTarget === "redirect" && (
                    <p
                      className="zoho-mail__dc-hint"
                      role="status"
                      data-testid="zoho-copy-error-redirect"
                    >
                      当前浏览器限制自动复制，请手动选中上方内容复制
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="zoho-mail__cap-select-block">
            <div className="zoho-mail__cap-base">
              <LuShieldCheck size={14} aria-hidden="true" />
              <span>
                {entryPreset === "zoho-calendar"
                  ? "同 Zoho 账号授权：默认包含 Zoho Mail（只读）"
                  : "默认授权：Zoho Mail（只读）"}
              </span>
            </div>

            <label
              className={`zoho-mail__cap-option ${includeCalendar ? "zoho-mail__cap-option--checked" : ""}`}
              data-testid="zoho-calendar-opt-in-label"
            >
              <input
                type="checkbox"
                className="zoho-mail__cap-checkbox"
                data-testid="zoho-calendar-opt-in-checkbox"
                checked={includeCalendar}
                disabled={isBusy}
                onChange={(event) => setIncludeCalendar(event.target.checked)}
              />
              <span className="zoho-mail__cap-option-body">
                <span className="zoho-mail__cap-option-title">
                  {entryPreset === "zoho-calendar"
                    ? "Zoho Mail + Zoho 日历（只读）"
                    : "同时开启 Zoho 日历（只读）"}
                </span>
                <span className="zoho-mail__cap-option-desc">
                  可查看你的日历列表与近期日程，绝不修改或删除日程；授权后也可随时开启或关闭。
                </span>
              </span>
            </label>
          </div>

          <button
            type="button"
            className="zoho-mail__cta"
            data-testid="zoho-connect-btn"
            disabled={isBusy || isOAuthDisabled}
            onClick={() => void handleStartOAuth()}
          >
            {busyAction === "connect"
              ? "正在前往 Zoho 授权…"
              : includeCalendar
                ? "一键连接 Zoho 邮件与日历"
                : "一键连接 Zoho Mail"}
          </button>

          {renderDatacenterPicker()}

          {entryPreset === "zoho-calendar" ? (
            <ul className="zoho-mail__features" aria-label="权限与能力说明">
              <li className="zoho-mail__feature-item">
                <LuCalendar size={16} aria-hidden="true" />
                <span>查看近期日程：快速掌握今日、本周与指定时间段的会议安排</span>
              </li>
              <li className="zoho-mail__feature-item">
                <LuSearch size={16} aria-hidden="true" />
                <span>浏览多日历与邮件：同账号支持查阅日历列表并检索重要邮件</span>
              </li>
              <li className="zoho-mail__feature-item">
                <LuShieldCheck size={16} aria-hidden="true" />
                <span>严格只读边界：绝不修改或删除你的日程，也不会代发或删信</span>
              </li>
            </ul>
          ) : (
            <ul className="zoho-mail__features" aria-label="权限与能力说明">
              <li className="zoho-mail__feature-item">
                <LuInbox size={16} aria-hidden="true" />
                <span>看未读摘要：自动梳理近期未读邮件与重点来信</span>
              </li>
              <li className="zoho-mail__feature-item">
                <LuSearch size={16} aria-hidden="true" />
                <span>按关键词检索：快速查找指定主题、发件人或时间段邮件</span>
              </li>
              <li className="zoho-mail__feature-item">
                <LuShieldCheck size={16} aria-hidden="true" />
                <span>提取验证码与账单：仅只读权限，绝不代你发信、回复或删除邮件</span>
              </li>
            </ul>
          )}
        </section>
      )}

      {/* 底部高级 MCP 折叠区 */}
      <details
        className="zoho-mail__advanced"
        open={advancedOpen}
        data-testid="zoho-advanced-mcp"
      >
        <summary
          className="zoho-mail__advanced-summary"
          onClick={(event) => {
            event.preventDefault();
            setAdvancedOpen((prev) => !prev);
          }}
        >
          <span>高级：改用 Zoho MCP 专属地址接入</span>
          <LuChevronDown
            size={16}
            className={`zoho-mail__advanced-chevron ${advancedOpen ? "zoho-mail__advanced-chevron--open" : ""}`}
            aria-hidden="true"
          />
        </summary>
        {advancedOpen && (
          <div className="zoho-mail__advanced-body">
            <McpConnectionsPanel
              server={normalizedServer}
              token={token}
              presetId={entryPreset}
              embedded
            />
          </div>
        )}
      </details>
    </div>
  );
}
