// packages/chat/dialog/actions/parseOAuthError.ts
//
// 把 provider 发送失败 / 网络失败的错误文本结构化解析成用户可读、可操作的消息。
//
// 归因与文案原则：
// - 发送失败大多是瞬时故障（网络抖动/连接被掐/服务端瞬断），硬性禁止断言是用户网络问题。
// - 瞬时类（timeout/连接中断/5xx/无法归因的网络层错误）统一使用中性表述（如「连接中断：可能是网络波动或服务端瞬时问题，点击重试通常可恢复」）。
// - 只有明确判定为本地服务拒绝连接（ECONNREFUSED 127.0.0.1）时才提示检查本地服务。
// - 若底层 fetch 错误带 cause（Node/Bun 的 fetch failed cause），把真实原因（如 ECONNRESET）透出到 fallbackText。
// - 能判定环节时标注 stage（desktop_local_runtime | server_proxy | provider | client_fetch），判定不了不断言。
// - URL scheme 安全白名单：仅放行 http/https，过滤危险 scheme。
// - 未明确映射 HTTP 状态（如 404/408/409/413/422）仅命中 providerMatch 不误判 auth，回退 unknown 且保持可重试。

import type { SendErrorAction, SendErrorKind, SendErrorStage } from "../../messages/types";
import { scanValidationDetails } from "core/chat/validationUrl";
import {
  CONTEXT_OVERFLOW_ACTIONS,
  CONTEXT_TOO_LARGE_ACTIONS,
  isContextOverflowText,
} from "../../../ai/chat/parseApiError";
import { PLATFORM_LLM_BUSY_USER_MESSAGE } from "../../../ai/llm/kimi";

export type { SendErrorAction, SendErrorKind, SendErrorStage };

export type ParsedSendError = {
  /** 错误分类 */
  kind: SendErrorKind;
  /** 是否可手动/自动重试 */
  retryable: boolean;
  /**
   * 错误卡应渲染的结构化动作（ctx-overflow-feedback review 修复 2）。
   * 上下文超窗 / 内容过大时才非空；此前没有任何生产方设置该字段，导致
   * SendErrorCard 的 compact-and-retry / new-dialog / switch-model 三枚按钮
   * 是端到端死代码。分类与动作表都在 ai/chat/parseApiError（单一真相源）。
   */
  actions?: SendErrorAction[];
  /** 发生故障的调用环节（若能判定） */
  stage?: SendErrorStage | string;
  /** 建议用户采取的动作提示 */
  actionHint?: string;
  /** 错误摘要（HTTP 状态 + provider 可读名），无原始 JSON dump */
  summary: string;
  /** Google 风格验证链接（若有） */
  validationUrl?: string;
  /** 验证链接的展示文案（Google 提供，如 "Verify your account"） */
  validationLinkText?: string;
  /** 附加辅助链接（如 Learn more） */
  extraLinks: Array<{ text: string; url: string }>;
  /** 若无法结构化解析，回退为原文（包含 cause 链） */
  fallbackText?: string;
};

const PROVIDER_NAMES: Record<string, string> = {
  antigravity: "Antigravity (Google)",
  claude: "Claude",
  chatgpt: "ChatGPT",
  xai: "xAI Grok",
  cursor: "Cursor",
  cloudflare: "Cloudflare",
};

/** 尝试把任意值解析为对象，失败返回 null */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** 展开包含 cause 链的完整错误文本 */
export function extractFullErrorText(error: unknown): string {
  if (!error) return "Unknown error";
  if (typeof error === "string") return error;
  if (error instanceof Error) {
    let msg = error.message || error.name || String(error);
    const seen = new Set<unknown>([error]);
    let current: any = (error as any).cause;
    while (current && !seen.has(current)) {
      seen.add(current);
      let causeMsg: string;
      if (current instanceof Error) {
        causeMsg = current.message || String(current);
      } else if (typeof current === "string") {
        causeMsg = current;
      } else {
        try {
          causeMsg = JSON.stringify(current);
        } catch {
          causeMsg = String(current);
        }
      }
      if (causeMsg && !msg.includes(causeMsg)) {
        msg = `${msg}\n[cause]: ${causeMsg}`;
      }
      current = current?.cause;
    }
    return msg;
  }
  return (error as any)?.message || (error as any)?.error || String(error);
}

/** 判定故障发生阶段（stage） */
function resolveErrorStage(errorText: string): SendErrorStage | undefined {
  if (
    /127\.0\.0\.1:3233|localhost:3233|desktop daemon|desktop agent runtime|runDesktopAgentRuntime|Local turn stream/i.test(
      errorText
    )
  ) {
    return "desktop_local_runtime";
  }
  if (
    /\/api\/ai\/chat\/proxy|server proxy|core_draining|fetchWithServerProxy/i.test(
      errorText
    )
  ) {
    return "server_proxy";
  }
  if (
    /OAuth provider failed|provider failed|antigravity|claude|chatgpt|openai|gemini|deepseek/i.test(
      errorText
    )
  ) {
    return "provider";
  }
  return undefined;
}

/**
 * 主解析入口。errorInput 支持 Error 对象（带 cause 链）或错误文本：
 *   `local Antigravity OAuth provider failed: HTTP 403 {"error":{...}}`
 *   `TypeError: fetch failed (cause: Error: connect ECONNRESET)`
 *   `The operation was aborted due to timeout`
 */
export function parseSendError(errorInput: unknown): ParsedSendError {
  const fullErrorText = extractFullErrorText(errorInput).trim();
  const firstLine = fullErrorText
    .replace(/^local\s+/, "")
    .split("\n")[0]
    .trim();

  // 提取 provider 名与 HTTP 状态
  const providerMatch = fullErrorText.match(/local\s+(\w+)\s+OAuth provider failed/i);
  const providerName = providerMatch
    ? PROVIDER_NAMES[providerMatch[1].toLowerCase()] ?? providerMatch[1]
    : undefined;
  const statusMatch =
    fullErrorText.match(/HTTP\s+(\d{3})/i) ||
    fullErrorText.match(/\bstatus(?:\s+code)?[:=]?\s*(\d{3})\b/i) ||
    fullErrorText.match(/^(?:HTTP\/[\d.]+\s+)?([45]\d{2})\b/i);
  const status = statusMatch?.[1];
  const statusCode = status ? parseInt(status, 10) : undefined;

  // 提取 JSON 部分（HTTP xxx 之后）
  const jsonStart = fullErrorText.indexOf("{");
  let payload: unknown = null;
  if (jsonStart >= 0) {
    let candidate = fullErrorText.slice(jsonStart);
    for (let depth = 0; depth < 3; depth += 1) {
      try {
        let parsed: unknown;
        try {
          parsed = JSON.parse(candidate);
        } catch {
          const lastBrace = candidate.lastIndexOf("}");
          if (lastBrace <= 0) break;
          parsed = JSON.parse(candidate.slice(0, lastBrace + 1));
        }
        payload = parsed;
        const message = asString(
          (parsed as Record<string, any>)?.error?.message ??
            (parsed as Record<string, any>)?.message
        );
        if (message && message.trim().startsWith("{")) {
          candidate = message;
          continue;
        }
        break;
      } catch {
        break;
      }
    }
  }

  const errorRec = payload ? asRecord((payload as Record<string, unknown>).error) : null;
  const innerMessage = errorRec ? asString(errorRec.message) : undefined;
  const statusFromBody = errorRec ? asString(errorRec.status) : undefined;
  const details = errorRec?.details;
  const { url, text, learnMoreUrl } = scanValidationDetails(details);

  // reason/domain 在 details[0]（google.rpc.ErrorInfo）里，而非 error 顶层
  let reason = errorRec ? asString(errorRec.reason) : undefined;
  let domain = errorRec ? asString(errorRec.domain) : undefined;
  if (!reason && Array.isArray(details)) {
    const first = asRecord(details[0]);
    reason = first ? asString(first.reason) : undefined;
    domain = first ? asString(first.domain) : undefined;
  }

  const stage = resolveErrorStage(fullErrorText);

  // 平台登录缺失与 BYO 密钥/第三方账号验证不是同一种认证失败。
  // 白名单判定：只有平台 auth 码（AUTH_*，由平台 provider 或 server 鉴权产生）
  // 或「平台 provider」自己的 HTTP 401 才引导登录。其它 provider 的 401
  // （BYO key、第三方 OAuth 过期等）一律保持原行为——它们的标签各异，
  // 黑名单列不全（复审实测 openai/gemini/antigravity 等形态都曾被误判）。
  const inputRecord = asRecord(errorInput);
  const authCode = asString(inputRecord?.authCode) ?? asString(inputRecord?.code);
  const hasPlatformAuthCode = /^AUTH_[A-Z0-9_]+$/.test(authCode ?? "") ||
    /\bAUTH_[A-Z0-9_]+\b/.test(fullErrorText);
  const isPlatformProviderFailure = /\bplatform provider failed\b/i.test(fullErrorText);
  // 只有「无状态码」（本地早退，如 AUTH_NO_TOKEN）或 401 才是登录问题。
  // 服务端在部署交接窗口返回 503 + AUTH_STORE_UNAVAILABLE（packages/auth/utils.ts），
  // 必须保持可重试，不能被 AUTH_ 前缀误导成「需要登录」。
  const isLoginStatus = statusCode === undefined || statusCode === 401;
  const requiresLogin = isLoginStatus && !url &&
    !/validation_required|api[_ -]?key/i.test(fullErrorText) &&
    (hasPlatformAuthCode || (isPlatformProviderFailure && statusCode === 401));
  if (requiresLogin) {
    return {
      kind: "auth",
      retryable: false,
      stage,
      summary: "需要登录",
      actionHint: "未检测到登录状态，请先登录",
      extraLinks: [{ text: "去登录", url: "/login" }],
    };
  }

  // 平台繁忙（provider=nolo 容量/传输故障的用户面文案）。判定必须放在链路最前：
  // detail 里常带 "nolo TimeoutError" / "nolo HTTP 503" 字样，若让 timeout /
  // network 分支先命中，用户看到的就是「请求超时」而不是平台算力紧张，重试
  // 预期也被带偏。web 前台 turn 拿到的错误往往只剩文案本体（code/detail 在
  // SSE 持久化链路上被剥掉），所以文案与 code 两者都认。
  const isPlatformBusy =
    fullErrorText.includes(PLATFORM_LLM_BUSY_USER_MESSAGE) ||
    /PLATFORM_LLM_BUSY/i.test(fullErrorText);
  // 上游根因片段（CLI/TUI 路径会带）："… (PLATFORM_LLM_BUSY): nolo HTTP 503"。
  const busyUpstreamDetail = fullErrorText.match(
    /nolo\s+(?:HTTP\s*\d{3}|[A-Za-z]+Error)/,
  )?.[0];

  // 判断错误分类 (kind) 与可重试属性 (retryable)
  let kind: SendErrorKind = "unknown";
  let retryable = true; // 默认允许重试（未知网络/普通错误给用户手动重试路径）

  const isLocalConnRefused =
    /ECONNREFUSED/i.test(fullErrorText) &&
    (/127\.0\.0\.1/i.test(fullErrorText) || /localhost/i.test(fullErrorText));

  const hasExplicitAuthKeywords =
    /unauthorized|unauthenticated|permission_denied|validation_required|invalid_api_key|api key not found|authentication error|forbidden/i.test(
      fullErrorText
    );

  // 上下文超窗 / 内容过大（review 修复 2）：这两个 kind 必须有结构化 actions
  // 才会渲染出错误卡按钮——纯文本 actionHint 在窄屏 / 分享场景下不够用。
  // 判定走共享的 isContextOverflowText（与 ai/chat/parseApiError、local turn
  // 流分类同一份真相源），fullErrorText 已包含 HTTP body，无需再解析 payload。
  const isContextOverflow = isContextOverflowText(fullErrorText);
  let contextActions: SendErrorAction[] | undefined;

  // 上下文分类放在链路最前：超窗错误常带 HTTP 400/413/500 状态码，若让状态码
  // 先行就会被判成 generic/server，用户失去三个结构化出口。
  if (isContextOverflow) {
    kind = "context_overflow";
    retryable = true;
    contextActions = [...CONTEXT_OVERFLOW_ACTIONS];
  } else if (isPlatformBusy) {
    // 平台繁忙归 server（可重试）：瞬时容量问题，不是用户网络、也不是认证。
    kind = "server";
    retryable = true;
  } else if (statusCode === 429) {
    kind = "rate_limit";
    retryable = true;
  } else if (statusCode === 413) {
    kind = "context_too_large";
    retryable = true;
    contextActions = [...CONTEXT_TOO_LARGE_ACTIONS];
  } else if (statusCode === 401 || statusCode === 403 || hasExplicitAuthKeywords) {
    kind = "auth";
    retryable = false;
  } else if (statusCode && statusCode >= 500 && statusCode < 600) {
    kind = "server";
    retryable = true;
  } else if (
    /timed out|timeout|ETIMEDOUT|deadline exceeded|upstream request timeout/i.test(
      fullErrorText
    ) ||
    /aborted due to timeout/i.test(fullErrorText)
  ) {
    kind = "timeout";
    retryable = true;
  } else if (
    /failed to fetch|network error|fetch failed|load failed|network request failed|networkerror|ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|socket hang up|socket closed|connection closed|certificate|handshake/i.test(
      fullErrorText
    )
  ) {
    kind = "network";
    retryable = true;
  } else if (
    /rate limit|too many requests|quota exceeded|resource exhausted|insufficient_quota/i.test(
      fullErrorText
    )
  ) {
    kind = "rate_limit";
    retryable = true;
  } else if (
    /internal server error|bad gateway|service unavailable|gateway timeout|core_draining/i.test(
      fullErrorText
    )
  ) {
    kind = "server";
    retryable = true;
  } else {
    // 404/408/409/413/422 等未识别状态码或纯 providerMatch 命中，回退 unknown 且保持可重试
    kind = "unknown";
    retryable = true;
  }

  // 组装可读摘要（中性表述）
  const parts: string[] = [];
  if (providerName) {
    const head = `${providerName} 连接失败`;
    parts.push(
      `${head}${status ? ` (HTTP ${status})` : ""}${
        statusFromBody ? ` ${statusFromBody}` : ""
      }`
    );
  } else {
    switch (kind) {
      case "network":
        if (isLocalConnRefused) {
          parts.push("本地服务连接失败");
        } else if (/ENOTFOUND/i.test(fullErrorText)) {
          parts.push("域名解析失败");
        } else {
          parts.push("连接中断");
        }
        break;
      case "timeout":
        parts.push("请求超时");
        break;
      case "rate_limit":
        parts.push(`请求过于频繁${status ? ` (HTTP ${status})` : ""}`);
        break;
      case "auth":
        parts.push(`认证或权限校验失败${status ? ` (HTTP ${status})` : ""}`);
        break;
      case "server":
        parts.push(
          isPlatformBusy
            ? `平台服务繁忙${busyUpstreamDetail ? `（上游 ${busyUpstreamDetail}）` : ""}`
            : `服务暂时不可用${status ? ` (HTTP ${status})` : ""}`,
        );
        break;
      case "context_overflow":
        parts.push(`上下文超出模型窗口${status ? ` (HTTP ${status})` : ""}`);
        break;
      case "context_too_large":
        parts.push(`请求内容过大${status ? ` (HTTP ${status})` : ""}`);
        break;
      default:
        parts.push(firstLine.length > 0 ? firstLine : "发送遇到异常");
        break;
    }
  }

  if (reason) {
    parts.push(`原因：${reason}`);
  }
  if (domain) {
    parts.push(`服务：${domain}`);
  }
  const humanMessage =
    innerMessage && innerMessage.trim() !== "Verify your account to continue."
      ? innerMessage
      : undefined;
  if (humanMessage) {
    parts.push(`提示：${humanMessage}`);
  }

  // 建议动作（中性、不断言用户网络）
  let actionHint: string | undefined;
  if (url) {
    actionHint = "请点击链接完成验证";
  } else {
    switch (kind) {
      case "network":
        if (isLocalConnRefused) {
          actionHint = "无法连接到本地服务，请确认桌面端后台服务正在运行后重试";
        } else if (/ENOTFOUND/i.test(fullErrorText)) {
          actionHint = "无法解析服务地址，可能是 DNS 或网络环境波动，点击重试通常可恢复";
        } else {
          actionHint = "可能是网络波动或服务端瞬时问题，点击重试通常可恢复";
        }
        break;
      case "timeout":
        actionHint = "服务响应超时，可能是网络波动或服务负载较高，点击重试通常可恢复";
        break;
      case "rate_limit":
        actionHint = "已达到调用频率或配额限制，请稍候片刻后重试";
        break;
      case "context_overflow":
        // 既有文本提示保留（actionHint 不删）；结构化 actions 由 errorMeta.actions 承载。
        actionHint =
          "上下文超出模型窗口：可压缩历史后重试、开启新对话，或切换到更大窗口的模型。";
        break;
      case "context_too_large":
        actionHint =
          "单次请求内容过大：请减少发送的消息、文件或工具结果，或开启新对话、切换模型。";
        break;
      case "auth":
        actionHint = "请检查账号登录状态或 API 密钥配置";
        break;
      case "server":
        actionHint = isPlatformBusy
          ? "平台算力暂时紧张，稍候点击重试通常可恢复"
          : "服务端发生瞬时异常，点击重试通常可恢复";
        break;
      case "unknown":
      default:
        actionHint = "遇到异常，点击重试通常可恢复";
        break;
    }
  }

  const extraLinks: Array<{ text: string; url: string }> = [];
  if (learnMoreUrl) {
    extraLinks.push({ text: "了解更多", url: learnMoreUrl });
  }

  const summary = parts.join("\n");

  if (url) {
    return {
      kind,
      retryable,
      stage,
      actionHint,
      summary,
      validationUrl: url,
      validationLinkText: text ?? "验证我的账号",
      extraLinks,
      ...(contextActions ? { actions: contextActions } : {}),
    };
  }

  // 没有验证链接：回退为包含完整 cause 链的原始文本（截断）
  const MAX_FALLBACK = 800;
  const fallbackText =
    fullErrorText.length > MAX_FALLBACK
      ? `${fullErrorText.slice(0, MAX_FALLBACK)}…`
      : fullErrorText;

  return {
    kind,
    retryable,
    stage,
    actionHint,
    summary,
    extraLinks,
    fallbackText,
    ...(contextActions ? { actions: contextActions } : {}),
  };
}

/** 生成最终写入对话消息的 markdown 文本 */
export function buildSendErrorMessageMarkdown(parsed: ParsedSendError): string {
  const lines: string[] = ["[发送失败]", "", parsed.summary];
  if (parsed.actionHint && !parsed.validationUrl) {
    lines.push("", `建议：${parsed.actionHint}`);
  }
  if (parsed.validationUrl) {
    lines.push(
      "",
      `请点击链接完成验证：`,
      `- [${parsed.validationLinkText ?? "验证我的账号"}](${parsed.validationUrl})`
    );
  }
  for (const link of parsed.extraLinks) {
    lines.push(`- [${link.text}](${link.url})`);
  }
  if (parsed.fallbackText && !parsed.validationUrl) {
    lines.push("", "```", parsed.fallbackText, "```");
  }
  return lines.join("\n");
}
