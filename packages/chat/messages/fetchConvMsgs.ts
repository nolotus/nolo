import { isAbortError } from "core/abortError";
import { toErrorMessage } from "core/errorMessage";
import type { Message } from "./types";
import { googleSessionRequestToken, isGoogleAuthoritySession } from "core/googleSessionScope";
/**
 * Phase-aware budgets for one getConvMsgs exchange, in ms.
 *
 * A single 5000ms deadline used to cover request start through the body being
 * fully parsed. A large history on a slow link cannot be read in 5s, so the
 * exchange was aborted mid-body and the caller got the same `[]` it uses for
 * "server has no more messages": the local merge never picked up the newest
 * replies and a reentry turn stayed stuck on "正在接回回复…" (US 063f41228).
 *
 * The deadline is therefore split by progress instead of by total duration:
 *  - connectMs: request start → response headers. This is NOT only network
 *    reachability: getConvMsgs can assemble a large history server-side before
 *    it sends any header, so a 5s budget sat inside server think-time and
 *    aborted healthy large dialogs (the same silent `[]` symptom as the total
 *    deadline it replaced). 15s keeps a dead endpoint visible while leaving
 *    room for server-side assembly. The value is not yet measured against
 *    production traffic — calibrate it from `phase=connect` watchdog logs.
 *  - stallMs: max gap between two consecutive body chunks once bytes flow.
 *    Progress buys time, so a big-but-healthy download is never mistaken for a
 *    frozen one; only a connection that stops delivering is cut. 10s is well
 *    above any healthy inter-chunk gap and still short enough that a genuinely
 *    frozen tab recovers without a reload.
 *  - totalMs: absolute ceiling so a pathological endless trickle cannot hold a
 *    caller (and the recovery UI) forever. 2 min is 12x the stall budget and
 *    leaves headroom for a multi-MB history even on a ~100KB/s link.
 */
export const FETCH_BUDGETS = {
  connectMs: 15000,
  stallMs: 10000,
  totalMs: 120000,
} as const;

type WatchdogCause = "connect-timeout" | "stall-timeout" | "total-timeout";

const now = () =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

/**
 * Reads the whole body as JSON text while reporting each chunk's size to
 * `onChunk`. `response.json()` gives no body progress, and the watchdog around
 * it needs a tick per received chunk to tell "slow" from "frozen".
 */
const readJsonBody = async (
  response: Response,
  onChunk: (byteLength: number) => void,
  signal: AbortSignal,
): Promise<unknown> => {
  const body = response.body;
  if (!body) {
    // Nothing to observe (exotic or already consumed body): fall back to the
    // platform parse; the total budget still bounds it from the outside.
    return await response.json();
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  const cancelOnAbort = () => {
    if (typeof reader.cancel === "function") {
      void Promise.resolve(reader.cancel(signal.reason)).catch(() => {});
    }
  };
  signal.addEventListener("abort", cancelOnAbort, { once: true });
  let streamDone = false;
  let text = "";
  try {
    if (signal.aborted) {
      throw Object.assign(new Error("Aborted"), { name: "AbortError" });
    }
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) {
        throw Object.assign(new Error("Aborted"), { name: "AbortError" });
      }
      if (done) {
        streamDone = true;
        break;
      }
      if (value && value.byteLength > 0) {
        text += decoder.decode(value, { stream: true });
        onChunk(value.byteLength);
      }
    }
    text += decoder.decode();
    return JSON.parse(text);
  } finally {
    signal.removeEventListener("abort", cancelOnAbort);
    if (!streamDone && typeof reader.cancel === "function") {
      try {
        await reader.cancel();
      } catch {
        // cancel failure must not block releasing the reader lock
      }
    }
    if (typeof reader.releaseLock === "function") {
      try {
        reader.releaseLock();
      } catch {
        // already released
      }
    }
  }
};

export type FetchConvMsgsFailure = {
  ok: false;
  kind: "http" | "timeout" | "network" | "invalid_response";
  status?: number;
  errorMessage: string;
};

export type FetchConvMsgsResult =
  | { ok: true; messages: Message[]; status: number }
  | FetchConvMsgsFailure;

type FetchConvMsgsParams = { dialogId: string; dialogKey?: string; limit?: number; beforeKey?: string };
type FetchConvMsgsOptions = { signal?: AbortSignal };

export function throwIfHistoryReadAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw Object.assign(new Error("Aborted"), { name: "AbortError" });
}

export const fetchConvMsgsResult = async (
  server: string,
  token: string,
  {
    dialogId,
    dialogKey,
    limit,
    beforeKey,
  }: FetchConvMsgsParams,
  options: FetchConvMsgsOptions = {},
): Promise<FetchConvMsgsResult> => {
  const { signal: externalSignal } = options;
  throwIfHistoryReadAborted(externalSignal);
  googleSessionRequestToken(token, server);
  let status: number | undefined;

  const controller = new AbortController();
  const startedAt = now();
  let phase: "connect" | "body" = "connect";
  let receivedBytes = 0;
  let receivedChunks = 0;
  // An external cancellation is never classified as a watchdog timeout.
  let watchdogCause: WatchdogCause | null = null;

  // Some RN response implementations do not reject an in-flight body read
  // when the signal is aborted. Bound the exchange even on those platforms.
  let rejectAborted!: (reason: Error) => void;
  const aborted = new Promise<never>((_, reject) => { rejectAborted = reject; });
  const abort = (cause?: WatchdogCause) => {
    if (controller.signal.aborted) return;
    watchdogCause = cause ?? null;
    const error = Object.assign(new Error(cause ?? "Aborted"), { name: "AbortError" });
    controller.abort();
    rejectAborted(error);
  };

  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let stallTimer: ReturnType<typeof setTimeout> | undefined;

  const clearConnectTimer = () => {
    if (connectTimer !== undefined) {
      clearTimeout(connectTimer);
      connectTimer = undefined;
    }
  };
  const clearStallTimer = () => {
    if (stallTimer !== undefined) {
      clearTimeout(stallTimer);
      stallTimer = undefined;
    }
  };
  /** Re-armed on every chunk: it measures the gap since the last byte, not the
   * total body duration. */
  const armStallTimer = () => {
    clearStallTimer();
    if (!controller.signal.aborted) {
      stallTimer = setTimeout(() => abort("stall-timeout"), FETCH_BUDGETS.stallMs);
    }
  };

  // Absolute ceiling, armed before the first await that could hang.
  const totalTimer = setTimeout(() => abort("total-timeout"), FETCH_BUDGETS.totalMs);
  // Short budget for "cannot reach the server / no response at all".
  connectTimer = setTimeout(() => abort("connect-timeout"), FETCH_BUDGETS.connectMs);

  const onExternalAbort = () => abort();
  externalSignal?.addEventListener("abort", onExternalAbort);
  // Attach before starting I/O; both phases reuse the same cancellation.
  // Swallow late rejections from an orphaned work promise after `aborted` wins.
  const bounded = <T>(work: Promise<T>) => {
    void work.catch(() => {});
    return Promise.race([work, aborted]);
  };

  try {
    const response = await bounded(fetch(`${server}/rpc/getConvMsgs`, {
      method: "POST",
      ...(isGoogleAuthoritySession(token) ? { redirect: "error" as const, credentials: "omit" as const } : {}),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        dialogId,
        ...(dialogKey && { dialogKey }),
        limit,
        ...(beforeKey && { beforeKey }),
      }),
      signal: controller.signal,
    }));

    throwIfHistoryReadAborted(externalSignal);
    if (controller.signal.aborted) throw new Error("History request aborted");
    status = response.status;
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (status === 404) {
        console.info(`fetchConvMsgs: Failed ${status} from ${server}`);
      } else {
        console.warn("[chat] message history request failed", { server, status });
      }
      return { ok: false, kind: "http", status, errorMessage: `HTTP ${status}` };
    }

    phase = "body";
    clearConnectTimer();
    armStallTimer();
    const data = await bounded(readJsonBody(response, (byteLength) => {
      receivedBytes += byteLength;
      receivedChunks += 1;
      armStallTimer();
    }, controller.signal));
    throwIfHistoryReadAborted(externalSignal);
    if (watchdogCause !== null) throw new Error(watchdogCause);
    if (!Array.isArray(data)) {
      return { ok: false, kind: "invalid_response", status, errorMessage: "Expected a JSON array" };
    }
    return { ok: true, messages: data, status };
  } catch (error) {
    if (externalSignal?.aborted && isAbortError(error)) throw error;
    throwIfHistoryReadAborted(externalSignal);
    const responseStatus = status === undefined ? {} : { status };
    if (watchdogCause !== null) {
      console.warn(
        `fetchConvMsgs: Error fetching from ${server}: ${watchdogCause} ` +
          `elapsedMs=${Math.round(now() - startedAt)} phase=${phase} ` +
          `receivedBytes=${receivedBytes} chunks=${receivedChunks} — ` +
          "internal watchdog abort (NOT evidence of an empty history)",
      );
      return { ok: false, kind: "timeout", ...responseStatus, errorMessage: watchdogCause };
    }
    console.warn(`fetchConvMsgs: Error fetching from ${server}:`, error);
    return {
      ok: false,
      kind: phase === "body" && error instanceof SyntaxError ? "invalid_response" : "network",
      ...responseStatus,
      errorMessage: toErrorMessage(error),
    };
  } finally {
    clearConnectTimer();
    clearStallTimer();
    clearTimeout(totalTimer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
};

/** Compatibility for best-effort readers; pagination/recovery must use the result API. */
export const fetchConvMsgs = async (
  server: string,
  token: string,
  params: FetchConvMsgsParams,
  options?: FetchConvMsgsOptions,
): Promise<Message[]> => {
  const result = await fetchConvMsgsResult(server, token, params, options);
  return result.ok ? result.messages : [];
};
