import { timingSafeEqual } from "node:crypto";
import { isLoopbackHostname } from "core/localOrigins";

export const DESKTOP_HOST_IPC_URL_ENV = "NOLO_DESKTOP_HOST_IPC_URL";
export const DESKTOP_HOST_IPC_TOKEN_ENV = "NOLO_DESKTOP_HOST_IPC_TOKEN";
export const DESKTOP_HOST_IPC_TOKEN_HEADER = "x-nolo-desktop-host-token";

const DEFAULT_HOST_IPC_TIMEOUT_MS = 5_000;

export type DesktopHostIpcPayload = {
  type: string;
  action?: string;
  url?: string;
  applying?: boolean;
};

export type DesktopHostIpcClient = (
  payload: DesktopHostIpcPayload,
) => Promise<unknown>;

export type DesktopHostIpcFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export function constantTimeTokenEquals(expected: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(actual, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}

/**
 * Verifies the per-launch loopback host IPC token on server-child-only
 * management endpoints (e.g. `/api/desktop/processes/*`). Fail-closed when
 * either the configured env token or the request header is missing.
 */
export function verifyDesktopHostIpcToken(
  req: Request,
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): boolean {
  const expected = env[DESKTOP_HOST_IPC_TOKEN_ENV]?.trim();
  if (!expected) return false;
  const actual = req.headers.get(DESKTOP_HOST_IPC_TOKEN_HEADER)?.trim();
  if (!actual) return false;
  return constantTimeTokenEquals(expected, actual);
}

function resolveLoopbackHostIpcUrl(
  env: Record<string, string | undefined>,
): string | null {
  const raw = env[DESKTOP_HOST_IPC_URL_ENV]?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    if (!isLoopbackHostname(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Creates a loopback HTTP client from `serverChild` back to the desktop parent
 * process when `NOLO_DESKTOP_HOST_IPC_URL` and `NOLO_DESKTOP_HOST_IPC_TOKEN`
 * are present in the environment. Returns `undefined` when not configured.
 */
export function createLoopbackDesktopHostIpcClient(
  env: Record<string, string | undefined> = process.env,
  fetchFn: DesktopHostIpcFetch = fetch,
  timeoutMs = DEFAULT_HOST_IPC_TIMEOUT_MS,
): DesktopHostIpcClient | undefined {
  const url = resolveLoopbackHostIpcUrl(env);
  const token = env[DESKTOP_HOST_IPC_TOKEN_ENV]?.trim();
  if (!url || !token) return undefined;
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.trunc(timeoutMs)
      : DEFAULT_HOST_IPC_TIMEOUT_MS;

  return async (payload: DesktopHostIpcPayload) => {
    const response = await fetchFn(url, {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        [DESKTOP_HOST_IPC_TOKEN_HEADER]: token,
      },
      body: JSON.stringify(payload),
      ...(typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? { signal: AbortSignal.timeout(effectiveTimeoutMs) }
        : {}),
    });

    if (!response.ok) {
      let errorMessage = `Desktop host IPC failed with HTTP ${response.status}`;
      try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body?.error === "string" && body.error.trim()) {
          errorMessage = body.error.trim();
        }
      } catch {
        // Keep HTTP status fallback message.
      }
      throw new Error(errorMessage);
    }

    try {
      return await response.json();
    } catch {
      return { ok: true };
    }
  };
}
