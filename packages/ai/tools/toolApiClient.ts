import { googleSessionServer } from "core/googleSessionScope";
import { getRuntimeServerSnapshot } from "app/settings/storeRuntimeServer";
/**
 * toolApiClient.ts
 *
 * 所有 AI tool 调用后端 API 的统一工具模块。
 *
 * 解决的问题：
 * - 相对路径（如 "/api/xxx"）在 React Native 中无法解析。
 * - 多个 tool 文件中重复定义相同的 getRequestConfig / buildRequestHeaders 等辅助函数。
 *
 * 使用方式：
 *   const data = await callToolApi(thunkApi, "/api/exa-search", body);
 *   const data = await callToolApi(thunkApi, "/api/apify-actor", body, { withAuth: true });
 */

import { compactWhitespace } from "core/compactWhitespace";
import { isCoreDrainingBody } from "core/drainReason";
import { fetchWithTransientRetry } from "core/fetchWithTransientRetry";
import { splitDialogKeyIdentity } from "core/dialogKeyIdentity";
import { isRecord } from "core/isRecord";
import { asTrimmedLowercaseString } from "core/trimmedLowercaseString";
import { getActiveDialogKey } from "chat/dialog/dialogRuntimeStore";
import { selectIdentityToken } from "identity/selectors";
import { normalizeMediaConfirmExecutionRevision } from "ai/lecture/mediaToolConfirm";

// ─────────────────────────────────────────────
// 基础提取：从 Redux state 中获取服务器配置
// ─────────────────────────────────────────────

export interface RequestConfig {
  currentServer: string;
  token: string | null;
}

export interface ToolRequestContext extends RequestConfig {
  baseUrl: string;
}

const MAIN_SERVER = "https://nolo.chat";

const getIsDesktopApp = (): boolean =>
  typeof window !== "undefined" && Boolean((window as any).__NOLO_DESKTOP__);

const isLocalServerUrl = (value?: string | null): boolean => {
  if (!value) return false;
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return (
      hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1"
    );
  } catch {
    return false;
  }
};

const resolveDesktopSafeServer = (value?: string | null): string => {
  if (!getIsDesktopApp()) return value || MAIN_SERVER;
  return isLocalServerUrl(value) ? MAIN_SERVER : value || MAIN_SERVER;
};



const selectCurrentTokenFromState = (state: any): string | null => {
  const token = selectIdentityToken(state);
  return typeof token === "string" ? token : null;
};

const selectCurrentDialogKeyFromState = (_state: any): string | null =>
  getActiveDialogKey();

const CONTROL_OR_WHITESPACE_RE = /[\u0000-\u001f\u007f\s]/;

const hasSuppliedDialogValue = (value: unknown): boolean =>
  value != null && (typeof value !== "string" || value.trim().length > 0);

const normalizeToolDialogId = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  if (/[\u0000-\u001f\u007f]/.test(value)) return null;
  const trimmed = value.trim();
  if (!trimmed || CONTROL_OR_WHITESPACE_RE.test(trimmed)) return null;
  if (trimmed.includes("-msg-")) return null;
  if (trimmed.startsWith("dialog-")) {
    const identity = splitDialogKeyIdentity(trimmed);
    const parsedId = identity?.dialogId?.trim();
    if (
      !parsedId ||
      CONTROL_OR_WHITESPACE_RE.test(parsedId) ||
      parsedId.includes("-msg-")
    ) {
      return null;
    }
    return parsedId;
  }
  return trimmed;
};

/**
 * 解析本次工具请求的对话归属 id（纯 id，不带 `dialog-<userId>-` 前缀）：
 * 1. `options.dialogId`（调用时刻显式绑定）
 * 2. `options.dialogKey`
 * 3. `thunkApi` 上下文已绑定的归属（`extra.dialogId` / `extra.dialogKey` / `dialogId` / `dialogKey` / `state.dialog.currentDialogKey`）
 * 4. 回退 `getActiveDialogKey()`
 */
export const resolveToolDialogId = (
  thunkApi: any,
  options: Pick<CallToolApiOptions, "dialogId" | "dialogKey"> = {},
): string | null => {
  if (hasSuppliedDialogValue(options?.dialogId)) {
    return normalizeToolDialogId(options.dialogId);
  }

  if (hasSuppliedDialogValue(options?.dialogKey)) {
    return normalizeToolDialogId(options.dialogKey);
  }

  if (hasSuppliedDialogValue(thunkApi?.extra?.dialogId)) {
    return normalizeToolDialogId(thunkApi.extra.dialogId);
  }

  if (hasSuppliedDialogValue(thunkApi?.extra?.dialogKey)) {
    return normalizeToolDialogId(thunkApi.extra.dialogKey);
  }

  if (hasSuppliedDialogValue(thunkApi?.dialogId)) {
    return normalizeToolDialogId(thunkApi.dialogId);
  }

  if (hasSuppliedDialogValue(thunkApi?.dialogKey)) {
    return normalizeToolDialogId(thunkApi.dialogKey);
  }

  let state: any;
  try {
    state =
      typeof thunkApi?.getState === "function" ? thunkApi.getState() : undefined;
  } catch {
    state = undefined;
  }

  if (hasSuppliedDialogValue(state?.dialog?.currentDialogKey)) {
    return normalizeToolDialogId(state.dialog.currentDialogKey);
  }

  return normalizeToolDialogId(selectCurrentDialogKeyFromState(state));
};

export const resolveToolBaseUrl = (currentServer?: string | null): string => {
  const _window = (globalThis as any).window;
  if (!_window) return (currentServer || "").replace(/\/+$/, "");
  const origin = _window.location?.origin;
  if (
    !getIsDesktopApp() &&
    typeof origin === "string" &&
    /^https?:\/\//.test(origin)
  ) {
    return origin.replace(/\/+$/, "");
  }
  const fallbackLocal = typeof origin === "string" ? origin.replace(/\/+$/, "") : "";
  if (!currentServer) return fallbackLocal;
  return currentServer.replace(/\/+$/, "");
};

const DESKTOP_LOCAL_TOOL_PATHS = new Set([
  "/api/exec-shell",
  "/api/check-env",
  "/api/read-file",
  "/api/write-file",
  "/api/apply-edit",
  "/api/apply-line-edits",
  "/api/code-search",
  "/api/desktop/files/roots",
  "/api/desktop/files/roots/request",
  "/api/desktop/files/list",
  "/api/desktop/files/read",
  "/api/desktop/files/plan",
  "/api/desktop/files/approve",
  "/api/desktop/files/execute",
  "/api/desktop/files/undo",
  "/api/desktop/files/history",
]);

const getWindowOrigin = (): string | null => {
  const _window = (globalThis as any).window;
  const origin = _window?.location?.origin;
  return typeof origin === "string" && origin
    ? origin.replace(/\/+$/, "")
    : null;
};

export const resolveToolApiBaseUrl = (
  currentServer?: string | null,
  path?: string,
): string => {
  if (path && DESKTOP_LOCAL_TOOL_PATHS.has(path) && getIsDesktopApp()) {
    const localOrigin = getWindowOrigin();
    if (localOrigin) return localOrigin;
  }
  return resolveToolBaseUrl(currentServer);
};

export const getRequestConfig = (thunkApi: any): RequestConfig => {
  const state = thunkApi.getState();
  const token = selectCurrentTokenFromState(state);
  const currentServer = thunkApi.serverBase ?? (() => {
    const server = getRuntimeServerSnapshot(state).currentServer;
    return googleSessionServer(token, server) ?? resolveDesktopSafeServer(server);
  })();
  if (!currentServer) throw new Error("无法获取当前服务器地址。");
  return { currentServer, token };
};

export const getToolBaseUrl = (thunkApi: any): string => {
  const { currentServer } = getRequestConfig(thunkApi);
  const baseUrl = resolveToolBaseUrl(currentServer);
  if (!baseUrl) throw new Error("无法获取工具服务器地址。");
  return baseUrl;
};

export const getToolRequestContext = (thunkApi: any): ToolRequestContext => {
  const { currentServer, token } = getRequestConfig(thunkApi);
  const baseUrl = resolveToolBaseUrl(currentServer);
  if (!baseUrl) throw new Error("无法获取工具服务器地址。");
  return {
    currentServer,
    token,
    baseUrl,
  };
};

// ─────────────────────────────────────────────
// 统一 POST 请求入口
// ─────────────────────────────────────────────

export interface CallToolApiOptions {
  /** 是否在请求头中附带 Authorization token，默认 false */
  withAuth?: boolean;
  /** 生产受控 devtool 路由需要知道是哪一个 agent 在调用。 */
  agentKey?: string | null;
  /** 调用时刻绑定的对话 id（优先于当前 UI 活跃对话，防止后台切屏串台）。 */
  dialogId?: string | null;
  /** 调用时刻绑定的完整 dialogKey（`dialog-<userId>-<dialogId>`）。 */
  dialogKey?: string | null;
  /**
   * 仅显式开启时向未携带 `dialogId` 的 POST JSON 对象请求体补齐 `dialogId`；
   * 默认 false，避免污染无状态接口或破坏既有严格 body 契约。
   */
  injectDialogId?: boolean;
  method?: "POST" | "GET" | "PATCH" | "PUT" | "DELETE";
  /**
   * 可选取消信号：原样透传给 fetch 的 init。abort 后请求真正被取消
   * （连接中止），而不是让调用方单纯放弃等待、请求继续挂到服务端结束。
   * 不传时行为与以前完全一致。
   */
  signal?: AbortSignal;
}

export class ToolApiError extends Error {
  status?: number;
  code?: string;
  details?: unknown;
  upperCredits?: number;
  /**
   * 服务端在本次 409 里下发的执行代次（扁平 error.executionRevision，旧形状兼容
   * error.details.executionRevision）。只转述服务端本次的值，绝不另行 GET 补齐。
   * 真值判据复用 normalizeMediaConfirmExecutionRevision（缺失/非法一律缺席，不造值）。
   */
  executionRevision?: number;

  constructor(
    message: string,
    options?: {
      status?: number;
      code?: string;
      details?: unknown;
      upperCredits?: number;
      executionRevision?: unknown;
    },
  ) {
    super(message);
    this.name = "ToolApiError";
    this.status = options?.status;
    this.code = options?.code;
    this.details = options?.details;
    this.upperCredits = options?.upperCredits;
    this.executionRevision = normalizeMediaConfirmExecutionRevision(
      options?.executionRevision,
    );
  }
}

export const buildToolRequestHeaders = (
  thunkApi: any,
  options: CallToolApiOptions = {},
): Record<string, string> => {
  const { withAuth = false, agentKey } = options;
  const { token } = getRequestConfig(thunkApi);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (withAuth && token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  if (agentKey && typeof agentKey === "string" && agentKey.trim()) {
    headers["X-Nolo-Agent-Key"] = agentKey.trim();
  }
  const dialogId = resolveToolDialogId(thunkApi, options);
  if (dialogId) {
    headers["X-Nolo-Dialog-Id"] = dialogId;
  }
  if (typeof window !== "undefined" && (window as any).__NOLO_DESKTOP__) {
    headers["X-Nolo-Desktop-Tool"] = "1";
  }
  return headers;
};

const buildToolRequestBody = (
  thunkApi: any,
  body: object,
  options: CallToolApiOptions,
): object => {
  if (!options.injectDialogId) return body;
  if (!isRecord(body)) return body;
  if ("dialogId" in body) return body;
  const dialogId = resolveToolDialogId(thunkApi, options);
  if (!dialogId) return body;
  return {
    ...body,
    dialogId,
  };
};

const buildResponsePreview = (text: string): string =>
  compactWhitespace(text).slice(0, 240);

const looksLikeHtmlResponse = (
  text: string,
  contentType: string | null,
): boolean => {
  if (contentType?.toLowerCase().includes("text/html")) return true;
  const trimmed = asTrimmedLowercaseString(text);
  return trimmed.startsWith("<!doctype html") || trimmed.startsWith("<html");
};

/**
 * 向本项目后端发起 POST 请求的统一封装。
 * - 优先使用 Run 启动时捕获的 serverBase，构建完整 URL（兼容 Web & RN）。
 * - 自动处理错误响应，抛出包含状态码和错误信息的 Error。
 *
 * @param thunkApi  Redux Thunk API
 * @param path      API 路径，如 "/api/exa-search"
 * @param body      请求体对象
 * @param options   选项：{ withAuth } 是否附带 token，{ signal } 取消信号（透传 fetch）
 * @returns         解析后的 JSON 数据
 */
export async function callToolApi<T = any>(
  thunkApi: any,
  path: string,
  body: object,
  options: CallToolApiOptions = {},
): Promise<T> {
  const { currentServer } = getRequestConfig(thunkApi);

  const baseUrl = resolveToolApiBaseUrl(currentServer, path);
  if (!baseUrl) throw new Error("无法获取工具服务器地址。");
  const url = `${baseUrl}${path}`;
  const headers = buildToolRequestHeaders(thunkApi, options);

  const method = options.method ?? "POST";
  const requestInit: RequestInit = {
    method,
    headers,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(method === "GET" || (method === "DELETE" && Object.keys(body ?? {}).length === 0)
      ? {}
      : { body: JSON.stringify(buildToolRequestBody(thunkApi, body, options)) }),
  };

  // 仅对服务端明确拒收的 `503 core_draining`（部署/滚动重启排水窗口）透明等待重试：
  // 请求未进入 handler、无副作用也无重复计费，避免把瞬时 503 抛给 LLM 引发多轮误重试雪崩。
  const response = await fetchWithTransientRetry(
    (input, init) => fetch(input, init),
    url,
    requestInit,
    {
      retryableStatuses: new Set([503]),
      retryNetworkErrors: false,
      shouldRetryResponse: async (res) => {
        if (res.status !== 503 || typeof res.clone !== "function") return false;
        try {
          return isCoreDrainingBody(await res.clone().json());
        } catch {
          return false;
        }
      },
    },
  );

  const contentType = response.headers.get("content-type");
  const responseText = await response.text();

  if (!response.ok) {
    let errorMessage = `API 请求失败，状态码: ${response.status}`;
    let errorCode: string | undefined;
    let errorDetails: unknown;
    let upperCredits: number | undefined;
    let errorExecutionRevision: unknown;
    try {
      const errorData = JSON.parse(responseText) as Record<string, any>;
      const err = errorData?.error;
      if (err) {
        errorMessage += `: ${err.message ?? JSON.stringify(err)}`;
        errorCode = typeof err.code === "string" ? err.code : undefined;
        errorDetails = err.details;
        if (typeof err.upperCredits === "number") {
          upperCredits = err.upperCredits;
        }
        // 扁平字段优先，兼容旧服务端把代次放在 details 里的形状；归一化（真值判据）
        // 统一在 ToolApiError 构造里做，这里不复制判据。
        errorExecutionRevision =
          err.executionRevision ?? (err.details as any)?.executionRevision;
      }
    } catch {
      errorCode = looksLikeHtmlResponse(responseText, contentType)
        ? "HTML_ERROR_RESPONSE"
        : "NON_JSON_ERROR_RESPONSE";
      errorDetails = {
        contentType,
        responsePreview: buildResponsePreview(responseText),
      };
      if (
        typeof (errorDetails as any).responsePreview === "string" &&
        (errorDetails as any).responsePreview
      ) {
        errorMessage += `: ${(errorDetails as any).responsePreview}`;
      }
    }
    throw new ToolApiError(errorMessage, {
      status: response.status,
      code: errorCode,
      details: errorDetails,
      upperCredits,
      executionRevision: errorExecutionRevision,
    });
  }

  try {
    return JSON.parse(responseText) as T;
  } catch {
    throw new ToolApiError("服务端返回了无法解析的非 JSON 响应", {
      status: response.status,
      code: looksLikeHtmlResponse(responseText, contentType)
        ? "HTML_RESPONSE"
        : "INVALID_JSON_RESPONSE",
      details: {
        contentType,
        responsePreview: buildResponsePreview(responseText),
      },
    });
  }
}
