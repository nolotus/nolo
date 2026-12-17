import { isAbortError } from "core/abortError";

export const TRANSIENT_READ_RETRY_STATUSES = new Set([502, 503, 504]);

type RetryFetchOptions = {
  delaysMs?: number[];
  fetchImpl?: typeof fetch;
  retryStatuses?: Set<number>;
  sleep?: (ms: number) => Promise<void>;
};

const DEFAULT_RETRY_DELAYS_MS = [300, 1000];
const MAX_TIMER_DELAY_MS = 2_147_483_647;

const normalizeRetryDelayMs = (ms: number): number =>
  Number.isFinite(ms) && ms > 0 ? Math.min(MAX_TIMER_DELAY_MS, Math.floor(ms)) : 0;

const createAbortError = (signal?: AbortSignal | null): unknown => {
  if (signal?.reason !== undefined) {
    if (isAbortError(signal.reason) || signal.reason instanceof Error) {
      return signal.reason;
    }
  }
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
};

const sleepWithSignal = (ms: number, signal?: AbortSignal | null): Promise<void> => {
  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, normalizeRetryDelayMs(ms));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
};

const getRequestMethod = (input: RequestInfo | URL, init?: RequestInit): string => {
  if (init?.method) return init.method.toUpperCase();
  if (typeof Request !== "undefined" && input instanceof Request) {
    return input.method.toUpperCase();
  }
  return "GET";
};

const getRequestSignal = (
  input: RequestInfo | URL,
  init?: RequestInit
): AbortSignal | null | undefined => {
  if (init?.signal) return init.signal;
  if (typeof Request !== "undefined" && input instanceof Request) {
    return input.signal;
  }
  return undefined;
};

const isRetryableReadMethod = (method: string): boolean =>
  method === "GET" || method === "HEAD";

export const fetchWithTransientReadRetry = async (
  input: RequestInfo | URL,
  init?: RequestInit,
  options: RetryFetchOptions = {}
): Promise<Response> => {
  const method = getRequestMethod(input, init);
  const signal = getRequestSignal(input, init);
  const canRetry = isRetryableReadMethod(method);
  const delaysMs = options.delaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const retryStatuses = options.retryStatuses ?? TRANSIENT_READ_RETRY_STATUSES;
  const fetchImpl = options.fetchImpl ?? fetch;

  for (let attempt = 0; ; attempt += 1) {
    if (signal?.aborted) {
      throw createAbortError(signal);
    }

    try {
      const response = await fetchImpl(input, init);
      const shouldRetry =
        canRetry &&
        retryStatuses.has(response.status) &&
        attempt < delaysMs.length;

      if (!shouldRetry) return response;
      void response.body?.cancel?.().catch(() => {});
    } catch (error) {
      const shouldRetry =
        canRetry && !isAbortError(error) && !signal?.aborted && attempt < delaysMs.length;
      if (!shouldRetry) throw error;
    }

    const delayMs = normalizeRetryDelayMs(delaysMs[attempt] ?? 0);
    if (options.sleep) {
      await options.sleep(delayMs);
      if (signal?.aborted) {
        throw createAbortError(signal);
      }
    } else {
      await sleepWithSignal(delayMs, signal);
    }
  }
};
