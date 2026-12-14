import { isAbortError } from "core/abortError";
import { waitForAbortableDelay } from "core/abortableDelay";
import { normalizeNonNegativeMs } from "core/retryAfterMs";

export const MAX_INITIAL_STREAM_RETRIES = 3;
export const DEFAULT_INITIAL_STREAM_RETRY_AFTER_MS = 1_500;

export const isRetryableInitialStreamError = (error: unknown) => {
  if (!error || isAbortError(error)) return false;
  const message =
    typeof (error as any)?.message === "string"
      ? (error as any).message
      : String(error);
  return /ECONNRESET|ECONNREFUSED|EPIPE|socket hang up|network error|failed to fetch|fetch failed|load failed|connection closed|stream ended before first visible delta|response stream ended before first visible delta|模型响应流 .* 秒内没有返回新内容/i.test(
    message
  );
};

export const waitForInitialStreamRetry = async (
  retryAfterMs: number,
  signal?: AbortSignal
) => {
  await waitForAbortableDelay(
    normalizeNonNegativeMs(retryAfterMs, DEFAULT_INITIAL_STREAM_RETRY_AFTER_MS),
    signal,
  );
};
