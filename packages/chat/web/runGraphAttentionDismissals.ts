/**
 * Persistent tenant-scoped dismissal ledger for Web / Desktop RunGraph attention items.
 *
 * Why this exists:
 * - Server `runGraphStore` retains terminal failed runs (`needsAttention: true`)
 *   for 7 days (`RUN_GRAPH_TERMINAL_TTL_MS`) without a server-side read/ack flag.
 * - Pure in-memory `dismissRunGraphAttention` in `runGraphClientStore` is overwritten
 *   whenever `hydrateRunGraphFromServer` runs on page reload or `visibilitychange`
 *   with the same `updatedAt` timestamp.
 *
 * Key invariant:
 * - Dismissing `(userId, runId, updatedAt)` suppresses `needsAttention` for any
 *   snapshot of `runId` with `node.updatedAt <= dismissedUpdatedAt`.
 * - If the same `runId` later emits a newer attention state (`node.updatedAt > dismissedUpdatedAt`),
 *   it surfaces again truthfully.
 */

const STORAGE_KEY_PREFIX = "nolo:run-graph:dismissed:v1:";
const MAX_ENTRIES_PER_USER = 256;
/** Slightly exceeds the 7-day server terminal TTL so dismissed runs never resurrect right before expiry. */
export const DISMISSED_ATTENTION_RETENTION_MS = 8 * 24 * 60 * 60 * 1000;

type Listener = () => void;

const cacheByUser = new Map<string, Map<string, number>>();
const listeners = new Set<Listener>();
let version = 0;
let storageListenerAttached = false;

function notify(): void {
  version += 1;
  listeners.forEach((fn) => fn());
}

function buildStorageKey(userId: string): string {
  return `${STORAGE_KEY_PREFIX}${encodeURIComponent(userId)}`;
}

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Access denied under strict privacy / sandboxed iframe settings.
  }
  return null;
}

function ensureCrossTabStorageListener(): void {
  if (storageListenerAttached) return;
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
  storageListenerAttached = true;
  window.addEventListener("storage", (event: StorageEvent) => {
    if (!event.key || !event.key.startsWith(STORAGE_KEY_PREFIX)) return;
    const encodedUser = event.key.slice(STORAGE_KEY_PREFIX.length);
    try {
      const userId = decodeURIComponent(encodedUser);
      cacheByUser.delete(userId);
    } catch {
      cacheByUser.clear();
    }
    notify();
  });
}

function pruneMap(entries: Iterable<[string, number]>, now: number): Map<string, number> {
  const minTimestamp = now - DISMISSED_ATTENTION_RETENTION_MS;
  const valid: Array<[string, number]> = [];
  for (const [runId, dismissedUpdatedAt] of entries) {
    const id = typeof runId === "string" ? runId.trim() : "";
    if (!id || typeof dismissedUpdatedAt !== "number" || !Number.isFinite(dismissedUpdatedAt)) {
      continue;
    }
    // Keep positive recent watermarks; allow 0/small synthetic timestamps when `now` is near them.
    if (dismissedUpdatedAt > 0 && now > DISMISSED_ATTENTION_RETENTION_MS && dismissedUpdatedAt < minTimestamp) {
      continue;
    }
    valid.push([id, dismissedUpdatedAt]);
  }
  if (valid.length > MAX_ENTRIES_PER_USER) {
    valid.sort((a, b) => b[1] - a[1]);
    valid.length = MAX_ENTRIES_PER_USER;
  }
  return new Map(valid);
}

function loadUserDismissals(userId: string, now = Date.now()): Map<string, number> {
  ensureCrossTabStorageListener();
  const existing = cacheByUser.get(userId);
  if (existing) return existing;

  const storage = getSafeLocalStorage();
  let parsed: Record<string, unknown> | null = null;
  if (storage) {
    try {
      const raw = storage.getItem(buildStorageKey(userId));
      if (raw) {
        const json = JSON.parse(raw);
        if (json && typeof json === "object" && !Array.isArray(json)) {
          parsed = json as Record<string, unknown>;
        }
      }
    } catch {
      parsed = null;
    }
  }

  const map = parsed
    ? pruneMap(
        Object.entries(parsed).filter((pair): pair is [string, number] => typeof pair[1] === "number"),
        now,
      )
    : new Map<string, number>();
  cacheByUser.set(userId, map);
  return map;
}

function persistUserDismissals(userId: string, map: Map<string, number>): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    const serialized: Record<string, number> = {};
    for (const [runId, ts] of map.entries()) {
      serialized[runId] = ts;
    }
    storage.setItem(buildStorageKey(userId), JSON.stringify(serialized));
  } catch {
    // Ignore storage quota errors; in-memory map still prevents same-session resurrection.
  }
}

export function isRunAttentionDismissed(
  userId: string | null | undefined,
  runId: string,
  nodeUpdatedAt: number,
  now = Date.now(),
): boolean {
  const uid = typeof userId === "string" ? userId.trim() : "";
  const rid = typeof runId === "string" ? runId.trim() : "";
  if (!uid || !rid) return false;
  const map = loadUserDismissals(uid, now);
  const watermark = map.get(rid);
  if (watermark === undefined) return false;
  const effectiveUpdatedAt = Number.isFinite(nodeUpdatedAt) ? nodeUpdatedAt : 0;
  return watermark >= effectiveUpdatedAt;
}

export function recordRunAttentionDismissed(
  userId: string | null | undefined,
  entries: ReadonlyArray<{ runId: string; updatedAt: number }>,
  now = Date.now(),
): boolean {
  const uid = typeof userId === "string" ? userId.trim() : "";
  if (!uid || entries.length === 0) return false;
  const current = loadUserDismissals(uid, now);
  let mutated = false;
  for (const entry of entries) {
    const rid = typeof entry.runId === "string" ? entry.runId.trim() : "";
    if (!rid) continue;
    const watermark = Number.isFinite(entry.updatedAt) ? entry.updatedAt : now;
    const prev = current.get(rid);
    if (prev === undefined || watermark > prev) {
      current.set(rid, watermark);
      mutated = true;
    }
  }
  if (!mutated) return false;
  const pruned = pruneMap(current.entries(), now);
  cacheByUser.set(uid, pruned);
  persistUserDismissals(uid, pruned);
  notify();
  return true;
}

export function getRunAttentionDismissalsVersion(): number {
  return version;
}

export function subscribeRunAttentionDismissals(listener: Listener): () => void {
  ensureCrossTabStorageListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function clearRunAttentionDismissalsForTests(): void {
  const storage = getSafeLocalStorage();
  if (storage) {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.startsWith(STORAGE_KEY_PREFIX)) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        storage.removeItem(key);
      }
    } catch {
      // Ignore in restricted environments.
    }
  }
  cacheByUser.clear();
  notify();
}
