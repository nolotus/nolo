// packages/ai-web/agent/quotaRefreshClient.ts
//
// Client-side TTL cache & guard for POST /api/agents/quota/refresh.
// Prevents unauthenticated/blank-origin probes and redundant upstream quota
// probes on remounts when a fresh snapshot was already observed within TTL.
import type { AgentQuota } from "ai/agent/quotaSnapshot";

export const QUOTA_REFRESH_MIN_INTERVAL_MS = 30_000;
const QUOTA_REFRESH_CACHE_MAX_ENTRIES = 64;

const quotaRefreshCache = new Map<string, { quota: AgentQuota; fetchedAt: number }>();

const makeQuotaCacheKey = (origin: string, token: string, agentKey: string) =>
  `${origin}\0${token}\0${agentKey}`;

export function shouldSkipQuotaRefresh(
  initialQuota: AgentQuota | undefined,
  now = Date.now(),
): boolean {
  const observedAt = initialQuota?.observedAt;
  if (typeof observedAt !== "number" || !Number.isFinite(observedAt)) return false;
  const age = now - observedAt;
  return age >= 0 && age < QUOTA_REFRESH_MIN_INTERVAL_MS;
}

export function clearQuotaRefreshCacheForTests(): void {
  quotaRefreshCache.clear();
}

export type FetchAgentQuotaRefreshArgs = {
  agentKey: string;
  serverOrigin: string;
  authToken: string;
  initialQuota?: AgentQuota;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  now?: number;
};

export type FetchAgentQuotaRefreshResult =
  | { status: "skipped" }
  | { status: "cached"; quota: AgentQuota; fetchedAt: number }
  | { status: "fetched"; quota: AgentQuota; fetchedAt: number }
  | { status: "failed" };

export async function fetchAgentQuotaRefresh(
  args: FetchAgentQuotaRefreshArgs,
): Promise<FetchAgentQuotaRefreshResult> {
  const origin =
    typeof args.serverOrigin === "string"
      ? args.serverOrigin.trim().replace(/\/+$/, "")
      : "";
  const token = typeof args.authToken === "string" ? args.authToken.trim() : "";
  const key = typeof args.agentKey === "string" ? args.agentKey.trim() : "";
  if (!origin || !token || !key) return { status: "skipped" };

  const nowMs =
    typeof args.now === "number" && Number.isFinite(args.now) ? args.now : Date.now();
  const cacheKey = makeQuotaCacheKey(origin, token, key);
  const safeObservedAt = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) ? value : 0;
  const cached = quotaRefreshCache.get(cacheKey);
  const cachedAge = cached ? nowMs - cached.fetchedAt : -1;
  if (cached && cachedAge >= 0 && cachedAge < QUOTA_REFRESH_MIN_INTERVAL_MS) {
    const initialObserved = safeObservedAt(args.initialQuota?.observedAt);
    if (safeObservedAt(cached.quota.observedAt) >= initialObserved) {
      return { status: "cached", quota: cached.quota, fetchedAt: nowMs };
    }
    return { status: "skipped" };
  }

  if (shouldSkipQuotaRefresh(args.initialQuota, nowMs)) {
    return { status: "skipped" };
  }

  if (args.signal?.aborted) return { status: "skipped" };

  const fetchImpl = args.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(`${origin}/api/agents/quota/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ agentKeys: [key] }),
      signal: args.signal,
    });
    if (!res.ok || args.signal?.aborted) return { status: "failed" };
    const data = (await res.json()) as { quotas?: Record<string, AgentQuota> };
    if (args.signal?.aborted) return { status: "failed" };
    const quotas = data?.quotas;
    if (!quotas || typeof quotas !== "object" || !Object.hasOwn(quotas, key)) {
      return { status: "failed" };
    }
    const next = quotas[key];
    if (!next || typeof next !== "object") return { status: "failed" };

    const fetchedAt =
      typeof args.now === "number" && Number.isFinite(args.now) ? args.now : Date.now();
    if (quotaRefreshCache.has(cacheKey)) {
      quotaRefreshCache.delete(cacheKey);
    } else if (quotaRefreshCache.size >= QUOTA_REFRESH_CACHE_MAX_ENTRIES) {
      const oldestKey = quotaRefreshCache.keys().next().value;
      if (oldestKey !== undefined) quotaRefreshCache.delete(oldestKey);
    }
    quotaRefreshCache.set(cacheKey, { quota: next, fetchedAt });
    return { status: "fetched", quota: next, fetchedAt };
  } catch {
    return { status: "failed" };
  }
}
