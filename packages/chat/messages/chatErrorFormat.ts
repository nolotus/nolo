type ChatError = { status?: unknown; kind?: unknown; code?: unknown; name?: unknown; message?: unknown };

export class ChatRequestTimeoutError extends Error {
  readonly kind = "timeout" as const;

  constructor(message = "Request timed out") {
    super(message);
    this.name = "TimeoutError";
  }
}

export type ChatRequestTimeoutOptions = {
  signal?: AbortSignal;
};

function toAbortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error && reason.name === "AbortError") return reason;
  const message = reason instanceof Error ? reason.message : typeof reason === "string" && reason ? reason : "Aborted";
  return Object.assign(new Error(message), { name: "AbortError", ...(reason !== undefined ? { cause: reason } : {}) });
}

export function chatErrorStatus(error: unknown): number | undefined {
  const details = error as ChatError | null;
  if (typeof details?.status === "number") return details.status;
  const message = typeof error === "string" ? error : details?.message;
  const status = typeof message === "string" && message.match(/\b(?:HTTP(?: status)?|status)[ :]+([45]\d{2})\b/i);
  return status ? Number(status[1]) : undefined;
}

export function isChatAuthError(error: unknown): boolean {
  const status = chatErrorStatus(error);
  return status === 401 || status === 403;
}

export function formatChatError(error: unknown, fallback = "操作失败，请重试"): string {
  const details = error as ChatError | null;
  const raw = typeof error === "string" ? error : details?.message;
  const message = typeof raw === "string" ? raw : "";
  const status = chatErrorStatus(error);
  if (isChatAuthError(error)) return "登录已失效，请重新登录";
  if (status === 404) return "没有找到所请求的内容，请刷新后重试";
  if (status === 429) return "请求太频繁，请稍后重试";
  if (status === 408 || status === 504 || details?.kind === "timeout" || details?.name === "TimeoutError" ||
      details?.code === "TIMEOUT" || /\b(?:timeout|timed out)\b|超时/i.test(message)) return "请求超时，请重试";
  if (status !== undefined && status >= 500) return "服务暂时不可用，请稍后重试";
  if (details?.kind === "network" || /failed to fetch|network(?: request)? (?:error|failed)|networkerror|load failed|offline|断网/i.test(message)) {
    return "无法连接，请检查网络后重试";
  }
  return fallback;
}

/** Bound both the transport and body read, even when a native fetch ignores abort. */
export async function withChatRequestTimeout<T>(
  work: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 10_000,
  options?: ChatRequestTimeoutOptions,
): Promise<T> {
  const externalSignal = options?.signal;
  if (externalSignal?.aborted) {
    throw toAbortError(externalSignal);
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onExternalAbort: (() => void) | undefined;

  try {
    const guard = new Promise<never>((_, reject) => {
      onExternalAbort = () => {
        clearTimeout(timer);
        reject(toAbortError(externalSignal));
        controller.abort(externalSignal?.reason);
      };
      externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
      timer = setTimeout(() => {
        const timeoutError = new ChatRequestTimeoutError();
        reject(timeoutError);
        controller.abort(timeoutError);
      }, timeoutMs);
    });
    return await Promise.race([guard, Promise.resolve().then(() => work(controller.signal))]);
  } finally {
    clearTimeout(timer);
    if (externalSignal && onExternalAbort) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}
