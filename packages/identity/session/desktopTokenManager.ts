// Desktop edition TokenManager (public source).
//
// Mirrors the localStorage contract of the private cloud web token manager so
// there is exactly one session-writer semantic per runtime:
// - Runtime authority: webview localStorage `tokens` list. The
//   AccountSessionService (core/accountSession) is the only writer.
// - Desktop bootstrap authority: the desktop profile token exposed by the
//   local desktop runtime as GET /api/desktop/auth/session (route table
//   registers GET only — no mutating route exists). It is imported only while
//   localStorage is empty; afterwards the webview list wins and token writes
//   never round-trip to the endpoint, keeping the import a read-only
//   bootstrap seam instead of a second session writer.
//
// Public boundary: this module must not import auth/billing/admin or any
// private server module (guarded by desktopEdition.source.test.ts). The web
// auth cookie is intentionally NOT synced here: the desktop webview origin is
// the local runtime (trust is same-origin/loopback based), and cloud calls
// would be cross-origin where this cookie would not apply.
import { asNonEmptyStringArray } from "core/stringArray";
import { parseToken } from "core/authToken";
import type { TokenManager } from "../authTypes.local";

const STORAGE_KEY = "tokens";

function isDesktopWebView(): boolean {
  return (
    typeof window !== "undefined" &&
    (window as { __NOLO_DESKTOP__?: boolean }).__NOLO_DESKTOP__ === true
  );
}

function readStoredTokens(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    return asNonEmptyStringArray(parsed);
  } catch {
    return [];
  }
}

function tokenUserId(token: string): string | null {
  const parsed = parseToken(token);
  const userId = (parsed as { userId?: unknown } | null)?.userId;
  return typeof userId === "string" && userId.trim() ? userId : null;
}

function writeStoredTokens(tokens: readonly string[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(tokens));
  } catch {
    // Non-fatal in restricted or quota-exceeded WebView storage.
  }
}

const DESKTOP_SESSION_FETCH_TIMEOUT_MS = 5_000;

async function readDesktopSessionTokens(): Promise<string[]> {
  if (!isDesktopWebView() || typeof fetch !== "function") return [];
  const controller = typeof AbortController === "function" ? new AbortController() : undefined;
  const timer = controller
    ? setTimeout(() => controller.abort(), DESKTOP_SESSION_FETCH_TIMEOUT_MS)
    : undefined;
  try {
    const response = await fetch("/api/desktop/auth/session", {
      method: "GET",
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!response.ok) return [];
    const data = (await response.json().catch(() => ({}))) as {
      tokens?: unknown;
    };
    return asNonEmptyStringArray(data?.tokens);
  } catch {
    // Anonymous, locally usable: a missing/unreachable local runtime is not
    // a session failure, it just yields an empty token set.
    return [];
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export const desktopTokenManager: TokenManager = {
  async getTokens() {
    return readStoredTokens();
  },

  async initTokens() {
    let tokens = readStoredTokens();
    if (!tokens.length) {
      const imported = await readDesktopSessionTokens();
      const current = readStoredTokens();
      if (current.length) {
        return current;
      }
      if (imported.length) {
        writeStoredTokens(imported);
        tokens = imported;
      }
    }
    return tokens;
  },

  async storeToken(newToken: string) {
    const trimmed = typeof newToken === "string" ? newToken.trim() : "";
    if (!trimmed) return;
    const tokens = readStoredTokens();
    const newUserId = tokenUserId(trimmed);
    const filtered = tokens.filter((token) => {
      if (token === trimmed) return false;
      return !newUserId || tokenUserId(token) !== newUserId;
    });
    filtered.unshift(trimmed);
    writeStoredTokens(filtered);
  },

  async removeToken(tokenToRemove: string) {
    const trimmed = typeof tokenToRemove === "string" ? tokenToRemove.trim() : "";
    if (!trimmed) return;
    const tokens = readStoredTokens();
    const filtered = tokens.filter((token) => token !== trimmed);
    if (filtered.length !== tokens.length) {
      writeStoredTokens(filtered);
    }
  },
};
