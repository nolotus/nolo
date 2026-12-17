/**
 * Simple sliding-window rate limit for OAuth token refreshes.
 * Coalesce (in-flight dedupe) still applies; this caps distinct refresh starts.
 */

export const DEFAULT_MAX_OAUTH_RATE_LIMIT_KEYS = 4096;

export type OAuthRefreshRateLimitConfig = {
  /** Max refresh starts in the window. Default 8. */
  maxStarts?: number;
  /** Window length in ms. Default 60_000. */
  windowMs?: number;
  /** Max distinct rate-limit keys tracked in memory. Default 4096. */
  maxKeys?: number;
  now?: () => number;
};

type WindowState = {
  starts: number[];
};

const windows = new Map<string, WindowState>();

export class OAuthRefreshRateLimitedError extends Error {
  readonly code = "OAUTH_REFRESH_RATE_LIMITED";
  readonly retryAfterMs: number;

  constructor(provider: string, retryAfterMs: number) {
    const safeRetryAfterMs =
      Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : 0;
    super(
      `OAuth refresh rate limited for "${provider}". Retry in ~${Math.ceil(safeRetryAfterMs / 1000)}s.`,
    );
    this.name = "OAuthRefreshRateLimitedError";
    this.retryAfterMs = safeRetryAfterMs;
  }
}

export function resetOAuthRefreshRateLimitForTests(): void {
  windows.clear();
}

export function __getOAuthRefreshRateLimitSizeForTests(): number {
  return windows.size;
}

function pruneOrEvictWindows(cutoff: number, maxKeys: number): void {
  if (windows.size < maxKeys) return;
  for (const [trackedKey, entry] of windows) {
    const latest = entry.starts[entry.starts.length - 1];
    if (latest === undefined || latest <= cutoff) {
      windows.delete(trackedKey);
    }
  }
  while (windows.size >= maxKeys) {
    const oldestKey = windows.keys().next().value;
    if (oldestKey === undefined) break;
    windows.delete(oldestKey);
  }
}

/**
 * Record a refresh start. Throws OAuthRefreshRateLimitedError when over cap.
 */
export function assertOAuthRefreshAllowed(
  key: string,
  provider: string,
  config: OAuthRefreshRateLimitConfig = {},
): void {
  const rawMaxStarts = config.maxStarts ?? 8;
  const maxStarts =
    Number.isFinite(rawMaxStarts) && rawMaxStarts >= 1 ? Math.floor(rawMaxStarts) : 8;
  const rawWindowMs = config.windowMs ?? 60_000;
  const windowMs = Number.isFinite(rawWindowMs) && rawWindowMs > 0 ? rawWindowMs : 60_000;
  const rawMaxKeys = config.maxKeys ?? DEFAULT_MAX_OAUTH_RATE_LIMIT_KEYS;
  const maxKeys =
    Number.isFinite(rawMaxKeys) && rawMaxKeys >= 1
      ? Math.floor(rawMaxKeys)
      : DEFAULT_MAX_OAUTH_RATE_LIMIT_KEYS;
  const rawNowMs = config.now?.() ?? Date.now();
  const nowMs = Number.isFinite(rawNowMs) ? rawNowMs : Date.now();
  const existing = windows.get(key);
  const state = existing ?? { starts: [] };
  const cutoff = nowMs - windowMs;
  state.starts = state.starts.filter((t) => t > cutoff);

  if (state.starts.length >= maxStarts) {
    const oldest = state.starts[0] ?? nowMs;
    const retryAfterMs = Math.max(0, oldest + windowMs - nowMs);
    // Refresh LRU order so hot rate-limited keys are not evicted by cold keys.
    windows.delete(key);
    windows.set(key, state);
    throw new OAuthRefreshRateLimitedError(provider, retryAfterMs);
  }

  if (!existing) {
    pruneOrEvictWindows(cutoff, maxKeys);
  } else {
    windows.delete(key);
  }
  state.starts.push(nowMs);
  windows.set(key, state);
}
