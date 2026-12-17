/**
 * Shared transient-error retry wrapper for client fetches.
 *
 * Sunk from packages/cli/client/localRuntimeFetchRetry.ts so every client
 * surface (CLI dialog commands, packages/ai workspace read tools, TUI proxy,
 * web, background runs) inherits the same drain-window protection from ONE
 * implementation instead of each call site hand-rolling retry or maintaining
 * a consumer list in comments.
 *
 * Deliberately free of node builtins: this module is safe to import from any
 * embedding of core (browser/RN included). The Node-only loopback bypass
 * (`defaultLoopbackRequest`) stays in
 * packages/cli/client/localRuntimeFetchRetry.ts, which re-exports everything
 * here so existing CLI import paths keep working unchanged.
 */
import { waitForAbortableDelay } from "./abortableDelay";
import { toErrorMessage } from "./errorMessage";
import {
  createDrainExhaustedResponse,
  isCoreDrainingBody,
} from "./drainReason";
import { isLoopbackHostname } from "./localOrigins";
import {
  normalizeNonNegativeMs,
  parseRetryAfterHeaderMs,
} from "./retryAfterMs";

export type FetchInput = string | URL | Request;
export type FetchInit = RequestInit;

/**
 * Injectable fetch impl, structurally identical to packages/cli/cliFetch.ts's
 * `CliFetchImpl` (Bun's `fetch` type requires `preconnect`, which plain test
 * stubs and `mock()` functions never provide; runtime code only calls fetch as
 * a function). Declared here so non-CLI packages (e.g. packages/ai) can use the
 * shared retry without importing the CLI package.
 */
export type SharedFetchImpl = (
  input: FetchInput,
  init?: FetchInit,
) => Promise<Response>;

const TRANSIENT_FETCH_MAX_ATTEMPTS = 3;
const TRANSIENT_FETCH_RETRY_BASE_DELAY_MS = 250;
// 仅对结构化 `503 core_draining`（服务端明示可重试的 drain 窗口）使用长预算，
// 普通 429/503 与网络错误保持 TRANSIENT_FETCH_MAX_ATTEMPTS，避免一次容量抖动
// 或持续限流把客户端拖住近 5 分钟。
const CORE_DRAINING_MAX_ATTEMPTS = 30;

/**
 * 上游明确表示「我没受理」的状态码，与服务端 chatUpstreamRetry 的 GENTLE_RETRY_STATUSES
 * 保持同一口径：重试不会产生重复 token、不会重复计费。
 * 502/504 不在内——那两个可能意味着请求已被处理，重试有副作用风险。
 * 幂等写路径（如 evidence `customKey` 覆盖写）可经 `retryableStatuses` 显式放宽。
 */
const RETRYABLE_HTTP_STATUSES = new Set([429, 503]);

/**
 * Transient (transport-level) failure test. Exported for providerStreamRetry:
 * the same class of socket/network errors that fetchWithTransientRetry retries
 * at the fetch-exchange stage must also be retried at the provider.complete
 * stage (mid-stream deaths) and classified correctly in user-facing messages.
 */
const TRANSIENT_FETCH_ERROR_CODES = new Set([
  "ConnectionRefused",
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "EPIPE",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
]);

export function isTransientFetchError(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && TRANSIENT_FETCH_ERROR_CODES.has(code)) {
    return true;
  }
  const message = toErrorMessage(error);
  return (
    /certificate|handshake|network|socket|timed out|timeout|ECONNRESET|ECONNREFUSED|ConnectionRefused|ECONNABORTED|EPIPE|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET|other side closed|connection refused|Unable to connect\b|fetch failed/i.test(
      message,
    ) ||
    // undici（Node fetch）连接中途被断开时抛 `TypeError: terminated`，message
    // 就是裸的 "terminated"（真实 cause 是 UND_ERR_SOCKET）。只认「整条就是
    // terminated」或「前缀: terminated」这种形态，避免把 access_terminated_error
    // （配额封禁）或 "process was terminated by signal" 误判成可重试的网络抖动。
    /(?:^|:\s*)terminated$/i.test(message.trim())
  );
}

function transientFetchRetryDelayMs(attempt: number) {
  return Math.min(attempt * TRANSIENT_FETCH_RETRY_BASE_DELAY_MS, 2_000);
}

/**
 * 从一个可重试响应里读出建议等待时长。
 *
 * nolo 服务端在排空/限流时会明确给出信号，例如
 * 503 {"error":"Server draining","reason":"core_draining","retryable":true,"retryAfterMs":1500}
 * 以前客户端完全不看这些字段——`fetchWithTransientRetry` 只在**抛异常**时重试，
 * 而 503 是一次成功的 HTTP 交换，于是服务端说「可以重试、等我 1.5 秒」，
 * 客户端却直接把它当成终局失败上报给用户。
 *
 * 优先级：LithosAI 明写的契约是「Prefer the delay we advise, `retry-after-ms` first
 * and then `retry-after`」——毫秒精度的 `retry-after-ms` 优先于秒级的 `Retry-After`
 * 头（复用 core/retryAfterMs，支持秒与 HTTP-date）> 响应体 `retryAfterMs` > 既有退避。
 * 读体前先 clone，避免把调用方要用的 body 消费掉。
 */
const MAX_RETRY_DELAY_MS = 10_000;

async function resolveRetryAfterMs(
  response: Response,
  attempt: number,
): Promise<number> {
  // `retry-after-ms` 是上游给的毫秒精度建议（LithosAI 明示优先它）。它的值本身就是
  // 毫秒数，必须按数字直接解析——不能走 parseRetryAfterHeaderMs（那会把 `1500`
  // 当 1500 秒 → 1.5e6 ms → 被 clamp 到上限）。缺省或非数字时再回落到秒级
  // `Retry-After`，最后回落到 body/指数退避。
  const rawMsHeader = response.headers.get("retry-after-ms");
  const msHeader =
    rawMsHeader !== null && rawMsHeader.trim() !== ""
      ? normalizeNonNegativeMs(rawMsHeader, -1)
      : -1;
  const headerMs = msHeader >= 0
    ? msHeader
    : parseRetryAfterHeaderMs(response.headers.get("retry-after"));
  if (headerMs !== null) {
    return Math.min(headerMs, MAX_RETRY_DELAY_MS);
  }
  try {
    const body = await response.clone().text();
    const parsed = JSON.parse(body) as { retryAfterMs?: unknown };
    const ms = normalizeNonNegativeMs(parsed?.retryAfterMs, 0);
    if (ms > 0) return Math.min(ms, MAX_RETRY_DELAY_MS);
  } catch {
    // 非 JSON 或 body 不可读：退回既有退避。
  }
  return transientFetchRetryDelayMs(attempt);
}

/**
 * 上游 `x-should-retry: false` 判定（LithosAI 明写契约：「do not retry anything
 * carrying `x-should-retry: false`」）。
 *
 * 只认显式 false（大小写不敏感、去空白）：`x-should-retry: true` 或头缺失都返回
 * false（不额外禁止），把「禁止重试」与「未表态」区分开。调用方在返回响应后自行
 * 决定如何呈现；本函数只用于**否定**本层的自动重试。
 */
export function shouldNotRetryByHeader(response: Response): boolean {
  const raw = response.headers.get("x-should-retry");
  return typeof raw === "string" && raw.trim().toLowerCase() === "false";
}

/**
 * Loopback URL check for fetch inputs (string | URL | Request).
 * Reuses core/localOrigins `isLoopbackHostname` so loopback detection stays
 * single-source. Request objects are unwrapped via `.url`.
 * (Private on purpose: core/localOrigins.isLoopbackUrl is the string-only
 * pure seam; the retry bypass needs the Request unwrap.)
 */
function isRetryLoopbackInput(input: FetchInput) {
  try {
    const target =
      typeof input === "string" || input instanceof URL
        ? new URL(String(input))
        : new URL(input.url);
    return isLoopbackHostname(target.hostname);
  } catch {
    return false;
  }
}

export type FetchWithTransientRetryOptions = {
  sleep?: (ms: number) => Promise<void>;
  loopbackRequest?: (input: FetchInput, init?: FetchInit) => Promise<Response>;
  /**
   * Bounded attempt budget. Callers that know a longer, explicitly retryable
   * maintenance window can raise this without changing every other fetch.
   *
   * Note: this budget applies to all retryable statuses (429/503) and transient
   * network errors. It does **not** gate the dedicated core-draining budget —
   * structured `503 core_draining` responses always use `coreDrainingMaxAttempts`
   * (default 30) so a deploy drain window can be waited through regardless of
   * the general budget.
   */
  maxAttempts?: number;
  /**
   * Dedicated attempt budget for structured `503 core_draining` responses.
   * Defaults to `CORE_DRAINING_MAX_ATTEMPTS` (30). Ordinary 429/503 and network
   * errors never consume this budget.
   */
  coreDrainingMaxAttempts?: number;
  /**
   * 显式重试状态码集合。默认 `RETRYABLE_HTTP_STATUSES`（{429,503}），
   * 刻意不含 502/504。幂等写路径可传入含 502 的集合以放宽重试。
   */
  retryableStatuses?: ReadonlySet<number>;
  /**
   * Optional status-response gate. It lets a caller distinguish an ingress
   * gateway response from a structured application response that happens to
   * use the same status code, without consuming the original response body.
   */
  shouldRetryResponse?: (response: Response) => boolean | Promise<boolean>;
  /**
   * Whether thrown network/transport errors may replay the request. Disable
   * this for non-idempotent POSTs unless the destination has durable request
   * idempotency; a lost response does not prove the server skipped execution.
   */
  retryNetworkErrors?: boolean;
  /**
   * 每次决定重试前回调，供 UI 层展示「自动重试 N/M · 剩余 Xs」。
   * 纯函数，不持有共享状态；TUI 通过它把进度画到 docked 活动行。
   * 参数：attempt=即将进行的第几次尝试（1-based），maxAttempts=本次预算上限，
   * delayMs=本次等待毫秒数。core_draining 长预算同样会触发。
   */
  onRetry?: (info: {
    attempt: number;
    maxAttempts: number;
    delayMs: number;
  }) => void;
};

/**
 * 判断响应是否为服务端明示可重试的 `503 core_draining`。
 * 复用 clone 读 body，避免消费调用方要用的响应体。
 */
async function isCoreDrainingResponse(response: Response): Promise<boolean> {
  if (response.status !== 503) return false;
  try {
    const body = await response.clone().json();
    return isCoreDrainingBody(body);
  } catch {
    return false;
  }
}

export async function fetchWithTransientRetry(
  fetchImpl: SharedFetchImpl,
  input: FetchInput,
  init?: FetchInit,
  options: FetchWithTransientRetryOptions = {},
) {
  const retryableStatuses = options.retryableStatuses ?? RETRYABLE_HTTP_STATUSES;
  const requestedMaxAttempts = Number(options.maxAttempts);
  const maxAttempts = Number.isFinite(requestedMaxAttempts)
    ? Math.min(100, Math.max(1, Math.floor(requestedMaxAttempts)))
    : TRANSIENT_FETCH_MAX_ATTEMPTS;
  const requestedCoreDrainingMaxAttempts = Number(options.coreDrainingMaxAttempts);
  const coreDrainingMaxAttempts = Number.isFinite(requestedCoreDrainingMaxAttempts)
    ? Math.min(100, Math.max(1, Math.floor(requestedCoreDrainingMaxAttempts)))
    : CORE_DRAINING_MAX_ATTEMPTS;
  // 循环上限取两者较大值，具体预算在每次响应后按类型裁决。
  const loopMaxAttempts = Math.max(maxAttempts, coreDrainingMaxAttempts);
  let lastError: unknown;
  for (let attempt = 1; attempt <= loopMaxAttempts; attempt += 1) {
    try {
      if (options.loopbackRequest && isRetryLoopbackInput(input)) {
        return await options.loopbackRequest(input, init);
      }
      const response = await fetchImpl(input, init);
      // 429/503 是一次**成功的** HTTP 交换，不会走到下面的 catch。以前这里直接
      // 把它返回给调用方，于是服务端 `retryable: true, retryAfterMs: 1500` 这类
      // 明示信号被完全无视，一次容量抖动就成了用户可见的终局失败。
      // 结构化 `503 core_draining` 使用专属长预算（默认 30 次）等待 drain 窗口；
      // 其余可重试状态码走通用预算（默认 3 次）。
      const retryableStatus =
        retryableStatuses.has(response.status) && !init?.signal?.aborted;
      // 上游显式 `x-should-retry: false` 时绝不自动重试，即使状态是 429/503：
      // 直接交给调用方（LithosAI 契约）。放在 caller 门之前，避免 caller 的
      // shouldRetryResponse 覆盖上游的明确否决。
      const upstreamForbidsRetry = shouldNotRetryByHeader(response);
      const callerAllowsRetry = retryableStatus && !upstreamForbidsRetry
        ? ((await options.shouldRetryResponse?.(response)) ?? true)
        : false;
      if (retryableStatus && callerAllowsRetry) {
        const coreDraining = await isCoreDrainingResponse(response);
        const attemptBudget = coreDraining
          ? coreDrainingMaxAttempts
          : maxAttempts;
        if (attempt < attemptBudget) {
          const delayMs = await resolveRetryAfterMs(response, attempt);
          void response.body?.cancel?.().catch(() => {});
          options.onRetry?.({
            attempt: attempt + 1,
            maxAttempts: attemptBudget,
            delayMs,
          });
          await (options.sleep ? options.sleep(delayMs) : waitForAbortableDelay(delayMs, init?.signal ?? undefined));
          continue;
        }
        // retry 预算耗尽：core_draining 换成用户可读提示，不暴露 raw JSON。
        if (coreDraining) {
          void response.body?.cancel?.().catch(() => {});
          return createDrainExhaustedResponse(response);
        }
      }
      return response;
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      if (!isTransientFetchError(error)) throw error;
      if (options.retryNetworkErrors === false) throw error;
      lastError = error;
      if (attempt >= maxAttempts) throw error;
      const delayMs = transientFetchRetryDelayMs(attempt);
      options.onRetry?.({
        attempt: attempt + 1,
        maxAttempts,
        delayMs,
      });
      await (options.sleep ? options.sleep(delayMs) : waitForAbortableDelay(delayMs, init?.signal ?? undefined));
    }
  }
  throw lastError;
}
