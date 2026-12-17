// packages/database/sync/homeAuthorityClient.ts
//
// A2-Thin Phase 2: Cross-platform client helpers for 409 HOME_MOVED detection,
// standby server persistence, and fast A->B failover probing.

import type { SyncCursorStorage } from "./changeLogSyncClient";

export interface HomeMovedDirective {
  code: "HOME_MOVED" | "HOME_EPOCH_MISMATCH";
  authorityServer: string;
  authorityEpoch: string;
  standbyServers: string[];
}

export type FailoverProbeResult =
  | {
      ok: true;
      targetOrigin: string;
      reason: "home_moved_redirect" | "highest_standby";
      epoch?: number;
      latestSeq?: number;
      authorityEpoch?: string;
    }
  | {
      ok: false;
      tried: string[];
    };

const STANDBY_STORAGE_PREFIX = "nolo-standby-servers:v1";
export const MAX_STANDBY_SERVERS = 6;

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
}

function parseStrictOrigin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHost(url.hostname))) {
      return null;
    }
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function sanitizeStandbyOrigins(raw: unknown, excludeOrigin?: string | null): string[] {
  if (!Array.isArray(raw)) return [];
  const excluded = parseStrictOrigin(excludeOrigin);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (out.length >= MAX_STANDBY_SERVERS) break;
    const origin = parseStrictOrigin(entry);
    if (!origin || origin === excluded || seen.has(origin)) continue;
    seen.add(origin);
    out.push(origin);
  }
  return out;
}

/**
 * Parses an HTTP 409 response body for `HOME_MOVED` / `HOME_EPOCH_MISMATCH`.
 * Returns null if status !== 409 or payload does not carry a valid strict origin.
 */
export function parseHomeMovedResponse(status: number, body: unknown): HomeMovedDirective | null {
  if (status !== 409 || !body || typeof body !== "object" || Array.isArray(body)) {
    return null;
  }
  const rec = body as Record<string, unknown>;
  const code = rec.code ?? rec.error;
  if (code !== "HOME_MOVED" && code !== "HOME_EPOCH_MISMATCH") {
    return null;
  }
  const authorityServer = parseStrictOrigin(rec.authorityServer);
  const authorityEpoch =
    typeof rec.authorityEpoch === "string" && rec.authorityEpoch.trim()
      ? rec.authorityEpoch.trim()
      : "";
  if (!authorityServer || !authorityEpoch) return null;
  return {
    code,
    authorityServer,
    authorityEpoch,
    standbyServers: sanitizeStandbyOrigins(rec.standbyServers, authorityServer),
  };
}

function getDefaultStorage(): SyncCursorStorage | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Restricted storage environment
  }
  return null;
}

export function readStandbyServers(
  primaryOrigin: string,
  storage: SyncCursorStorage | null = getDefaultStorage(),
): string[] {
  const origin = parseStrictOrigin(primaryOrigin);
  if (!origin || !storage) return [];
  try {
    const raw = storage.getItem(`${STANDBY_STORAGE_PREFIX}:${origin}`);
    if (!raw) return [];
    return sanitizeStandbyOrigins(JSON.parse(raw), origin);
  } catch {
    return [];
  }
}

export function writeStandbyServers(
  primaryOrigin: string,
  standbyServers: readonly string[],
  storage: SyncCursorStorage | null = getDefaultStorage(),
): void {
  const origin = parseStrictOrigin(primaryOrigin);
  if (!origin || !storage) return;
  const cleaned = sanitizeStandbyOrigins(standbyServers, origin);
  try {
    const key = `${STANDBY_STORAGE_PREFIX}:${origin}`;
    if (cleaned.length === 0) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(cleaned));
  } catch {
    // Best-effort persistence
  }
}

/**
 * Probes candidate standby servers concurrently when the primary origin fails/crashes.
 * Prefers an explicit 409 HOME_MOVED redirect to a new authoritative origin; otherwise
 * selects the reachable standby with the highest `(epoch, latestSeq)`.
 */
export async function probeHealthyFailoverTarget(params: {
  failedOrigin: string;
  standbyServers: readonly string[];
  authToken?: string | null;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<FailoverProbeResult> {
  const failed = parseStrictOrigin(params.failedOrigin);
  const candidates = sanitizeStandbyOrigins(params.standbyServers, failed);
  if (candidates.length === 0 || !params.authToken) {
    return { ok: false, tried: candidates };
  }
  const doFetch = params.fetchImpl ?? fetch;
  const timeoutMs =
    typeof params.timeoutMs === "number" && Number.isFinite(params.timeoutMs)
      ? Math.min(60_000, Math.max(200, Math.floor(params.timeoutMs)))
      : 2500;

  type ProbeOutcome =
    | { kind: "redirect"; targetOrigin: string; authorityEpoch: string }
    | { kind: "ready"; targetOrigin: string; epoch: number; latestSeq: number; authorityEpoch?: string }
    | { kind: "down" };

  const outcomes = await Promise.all(
    candidates.map(async (origin): Promise<ProbeOutcome> => {
      const signal =
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(timeoutMs)
          : undefined;
      try {
        const res = await doFetch(`${origin}/api/v1/sync/changes?stream=user&headOnly=1`, {
          method: "GET",
          headers: { Authorization: `Bearer ${params.authToken}` },
          ...(signal ? { signal } : {}),
        });
        const body = await res.json().catch(() => null);
        if (res.status === 409) {
          const moved = parseHomeMovedResponse(res.status, body);
          if (moved && moved.code === "HOME_MOVED" && moved.authorityServer !== failed && moved.authorityServer !== origin) {
            // Verify redirect target with a single health hop (no loops)
            try {
              const hopSignal =
                typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
                  ? AbortSignal.timeout(timeoutMs)
                  : undefined;
              const hopRes = await doFetch(`${moved.authorityServer}/api/v1/sync/changes?stream=user&headOnly=1`, {
                method: "GET",
                headers: { Authorization: `Bearer ${params.authToken}` },
                ...(hopSignal ? { signal: hopSignal } : {}),
              });
              const hopBody = await hopRes.json().catch(() => null);
              if (hopRes.ok && hopBody && typeof hopBody === "object" && (hopBody as any).ok) {
                return {
                  kind: "redirect",
                  targetOrigin: moved.authorityServer,
                  authorityEpoch: moved.authorityEpoch,
                };
              }
            } catch {
              // Redirect target unreachable
            }
          }
          return { kind: "down" };
        }
        if (!res.ok || !body || typeof body !== "object" || !(body as any).ok) {
          return { kind: "down" };
        }
        const rec = body as Record<string, unknown>;
        const epoch =
          typeof rec.epoch === "number" && Number.isSafeInteger(rec.epoch) && rec.epoch >= 1
            ? rec.epoch
            : 1;
        const latestSeq =
          typeof rec.latestSeq === "number" && Number.isSafeInteger(rec.latestSeq) && rec.latestSeq >= 0
            ? rec.latestSeq
            : 0;
        const authorityEpoch =
          typeof rec.authorityEpoch === "string" && rec.authorityEpoch.trim()
            ? rec.authorityEpoch.trim()
            : undefined;
        return { kind: "ready", targetOrigin: origin, epoch, latestSeq, authorityEpoch };
      } catch {
        return { kind: "down" };
      }
    }),
  );

  const redirect = outcomes.find((o): o is Extract<ProbeOutcome, { kind: "redirect" }> => o.kind === "redirect");
  if (redirect) {
    return {
      ok: true,
      targetOrigin: redirect.targetOrigin,
      reason: "home_moved_redirect",
      authorityEpoch: redirect.authorityEpoch,
    };
  }

  const ready = outcomes
    .filter((o): o is Extract<ProbeOutcome, { kind: "ready" }> => o.kind === "ready")
    .sort((a, b) => b.epoch - a.epoch || b.latestSeq - a.latestSeq || a.targetOrigin.localeCompare(b.targetOrigin));

  if (ready.length > 0) {
    const winner = ready[0]!;
    return {
      ok: true,
      targetOrigin: winner.targetOrigin,
      reason: "highest_standby",
      epoch: winner.epoch,
      latestSeq: winner.latestSeq,
      authorityEpoch: winner.authorityEpoch,
    };
  }

  return { ok: false, tried: candidates };
}
