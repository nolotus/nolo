// Persistent cross-platform client write outbox for A2-Thin A->B failover durability.
// Buffers unacked mutations locally and replays them cleanly onto the active home server
// (automatically following 409 HOME_MOVED / HOME_EPOCH_MISMATCH via homeAuthorityClient).

import {
  parseHomeMovedResponse,
  sanitizeStandbyOrigins,
} from "./homeAuthorityClient";

const MAX_OUTBOX_ENTRIES = 500;
export const DEFAULT_OUTBOX_STORAGE_KEY = "nolo:sync:outbox:v1";

export type OutboxOperation = "put" | "delete";

export interface OutboxAuthorityState {
  homeOrigin: string;
  authorityEpoch?: string;
  standbyServers?: string[];
}

export interface ClientOutboxEntry {
  id: string;
  userId: string;
  key: string;
  op: OutboxOperation;
  value?: unknown;
  updatedAt: number;
  createdAt: number;
  attempts: number;
  lastError?: string;
}

export interface OutboxStorageAdapter {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem?(key: string): void | Promise<void>;
}

export interface FlushOutboxOptions {
  storage: OutboxStorageAdapter;
  storageKey?: string;
  userId: string;
  token: string;
  deviceId?: string;
  authorityState: OutboxAuthorityState;
  onAuthorityChanged?: (next: OutboxAuthorityState) => void | Promise<void>;
  onDeviceRevoked?: (payload: { deviceId?: string; wipeLocalCache: boolean }) => void | Promise<void>;
  onEntryRejected?: (entry: ClientOutboxEntry, status: number, error: string) => void;
  fetchImpl?: typeof fetch;
}

export interface FlushOutboxResult {
  flushed: number;
  rejected: number;
  remaining: number;
  deviceRevoked: boolean;
  authorityState: OutboxAuthorityState;
  stoppedReason?: "network_error" | "device_revoked" | "server_error";
}

// Per-storageKey async serialization queues to prevent concurrent RMW clobbering
const storageLocks = new Map<string, Promise<void>>();
const flushLocks = new Map<string, Promise<void>>();

async function withLock<T>(map: Map<string, Promise<void>>, lockKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = map.get(lockKey) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate);
  map.set(lockKey, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (map.get(lockKey) === tail) {
      map.delete(lockKey);
    }
  }
}

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/+$/, "");
}

function deriveRecordIdForDelete(key: string, userId: string): string {
  const autoPrefix = `agent-automation-${userId}-`;
  if (key.startsWith(autoPrefix) && key.length > autoPrefix.length) {
    return key.slice(autoPrefix.length);
  }
  return key;
}

function isValidOutboxEntry(raw: unknown): raw is ClientOutboxEntry {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    r.id.length > 0 &&
    typeof r.userId === "string" &&
    r.userId.length > 0 &&
    typeof r.key === "string" &&
    r.key.length > 0 &&
    (r.op === "put" || r.op === "delete") &&
    typeof r.updatedAt === "number" &&
    Number.isFinite(r.updatedAt) &&
    typeof r.createdAt === "number" &&
    Number.isFinite(r.createdAt) &&
    typeof r.attempts === "number" &&
    Number.isInteger(r.attempts) &&
    r.attempts >= 0
  );
}

export async function loadClientOutbox(
  storage: OutboxStorageAdapter,
  storageKey: string = DEFAULT_OUTBOX_STORAGE_KEY,
): Promise<ClientOutboxEntry[]> {
  try {
    const raw = await storage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidOutboxEntry);
  } catch {
    return [];
  }
}

async function saveClientOutbox(
  storage: OutboxStorageAdapter,
  entries: ClientOutboxEntry[],
  storageKey: string = DEFAULT_OUTBOX_STORAGE_KEY,
): Promise<void> {
  if (entries.length === 0 && storage.removeItem) {
    await storage.removeItem(storageKey);
    return;
  }
  await storage.setItem(storageKey, JSON.stringify(entries));
}

export async function enqueueClientMutation(
  storage: OutboxStorageAdapter,
  mutation: {
    userId: string;
    key: string;
    op: OutboxOperation;
    value?: unknown;
    updatedAt?: number;
  },
  options: { storageKey?: string; now?: () => number; maxEntries?: number } = {},
): Promise<ClientOutboxEntry> {
  const storageKey = options.storageKey ?? DEFAULT_OUTBOX_STORAGE_KEY;
  return withLock(storageLocks, storageKey, async () => {
    const nowFn = options.now ?? Date.now;
    const maxEntries =
      typeof options.maxEntries === "number" && Number.isFinite(options.maxEntries)
        ? Math.max(1, Math.floor(options.maxEntries))
        : MAX_OUTBOX_ENTRIES;
    const ts = nowFn();

    const entries = await loadClientOutbox(storage, storageKey);
    const existingIdx = entries.findIndex(
      (e) => e.userId === mutation.userId && e.key === mutation.key,
    );

    const entry: ClientOutboxEntry = {
      id: `${ts}-${Math.random().toString(36).slice(2, 10)}`,
      userId: mutation.userId,
      key: mutation.key,
      op: mutation.op,
      ...(mutation.op === "put" ? { value: mutation.value } : {}),
      updatedAt:
        typeof mutation.updatedAt === "number" && Number.isFinite(mutation.updatedAt)
          ? mutation.updatedAt
          : ts,
      createdAt: existingIdx >= 0 ? entries[existingIdx]!.createdAt : ts,
      attempts: 0,
    };

    if (existingIdx >= 0) {
      entries.splice(existingIdx, 1);
    }
    if (entries.length >= maxEntries) {
      throw new Error(`Client outbox capacity exceeded (${maxEntries} entries).`);
    }
    entries.push(entry);
    await saveClientOutbox(storage, entries, storageKey);
    return entry;
  });
}

export async function clearUserOutbox(
  storage: OutboxStorageAdapter,
  userId: string,
  storageKey: string = DEFAULT_OUTBOX_STORAGE_KEY,
): Promise<number> {
  return withLock(storageLocks, storageKey, async () => {
    const entries = await loadClientOutbox(storage, storageKey);
    const kept = entries.filter((e) => e.userId !== userId);
    const removed = entries.length - kept.length;
    if (removed > 0) {
      await saveClientOutbox(storage, kept, storageKey);
    }
    return removed;
  });
}

function buildSnapshotPostRequest(
  origin: string,
  token: string,
  deviceId: string | undefined,
  authorityEpoch: string | undefined,
  key: string,
  recordValue: unknown,
): { url: string; init: RequestInit } {
  const normalized = normalizeOrigin(origin);
  return {
    url: `${normalized}/api/v1/sync/snapshot`,
    init: {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...(deviceId ? { "X-Nolo-Device-Id": deviceId } : {}),
        ...(typeof authorityEpoch === "string" && authorityEpoch.trim()
          ? { "X-Nolo-Authority-Epoch": authorityEpoch.trim() }
          : {}),
      },
      body: JSON.stringify({
        records: [{ key, value: recordValue }],
      }),
    },
  };
}

/**
 * Replays queued outbox entries for `userId` in FIFO order against `/api/v1/sync/snapshot`
 * with automatic 1-hop 409 HOME_MOVED / HOME_EPOCH_MISMATCH failover.
 * Serialized per storageKey; reconciles by entry.id on commit so mutations enqueued while
 * network I/O is in flight are NEVER lost.
 */
export async function flushClientOutbox(
  options: FlushOutboxOptions,
): Promise<FlushOutboxResult> {
  const storageKey = options.storageKey ?? DEFAULT_OUTBOX_STORAGE_KEY;
  return withLock(flushLocks, storageKey, async () => {
    const fetchFn = options.fetchImpl ?? fetch;
    const snapshot = await withLock(storageLocks, storageKey, () =>
      loadClientOutbox(options.storage, storageKey),
    );
    const userEntries = snapshot.filter((e) => e.userId === options.userId);

    let currentAuthority: OutboxAuthorityState = {
      ...options.authorityState,
      homeOrigin: normalizeOrigin(options.authorityState.homeOrigin),
    };
    let flushed = 0;
    let rejected = 0;
    let deviceRevoked = false;
    let stoppedReason: FlushOutboxResult["stoppedReason"];

    const resolvedIds = new Set<string>();
    const failedMeta = new Map<string, { attempts: number; lastError: string }>();

    for (let i = 0; i < userEntries.length; i++) {
      const entry = userEntries[i]!;
      const recordValue =
        entry.op === "delete"
          ? {
              id: deriveRecordIdForDelete(entry.key, entry.userId),
              deleted: true,
              deletedAt: entry.updatedAt,
              updatedAt: entry.updatedAt,
            }
          : entry.value && typeof entry.value === "object" && !Array.isArray(entry.value)
            ? { ...(entry.value as Record<string, unknown>), updatedAt: entry.updatedAt }
            : entry.value;

      try {
        let reqSpec = buildSnapshotPostRequest(
          currentAuthority.homeOrigin,
          options.token,
          options.deviceId,
          currentAuthority.authorityEpoch,
          entry.key,
          recordValue,
        );
        let res = await fetchFn(reqSpec.url, reqSpec.init);
        let parsedErrBody: any = undefined;

        // 1-hop failover on 409 HOME_MOVED / HOME_EPOCH_MISMATCH
        if (res.status === 409) {
          try {
            parsedErrBody = await res.json();
          } catch {
            parsedErrBody = null;
          }
          const directive = parseHomeMovedResponse(res.status, parsedErrBody);
          if (directive) {
            const safeOrigins = directive.authorityServer
              ? sanitizeStandbyOrigins([directive.authorityServer])
              : [];
            const nextOrigin = safeOrigins[0]
              ? normalizeOrigin(safeOrigins[0])
              : currentAuthority.homeOrigin;
            const nextEpoch = directive.authorityEpoch || currentAuthority.authorityEpoch;
            const nextStandbys =
              directive.standbyServers && directive.standbyServers.length > 0
                ? directive.standbyServers
                : currentAuthority.standbyServers;

            const changed =
              nextOrigin !== currentAuthority.homeOrigin ||
              nextEpoch !== currentAuthority.authorityEpoch;
            if (changed) {
              currentAuthority = {
                homeOrigin: nextOrigin,
                authorityEpoch: nextEpoch,
                standbyServers: nextStandbys,
              };
              await options.onAuthorityChanged?.(currentAuthority);
              reqSpec = buildSnapshotPostRequest(
                currentAuthority.homeOrigin,
                options.token,
                options.deviceId,
                currentAuthority.authorityEpoch,
                entry.key,
                recordValue,
              );
              res = await fetchFn(reqSpec.url, reqSpec.init);
              parsedErrBody = undefined;
            }
          }
        }

        if (res.ok) {
          let parsedOkBody: unknown = null;
          try {
            parsedOkBody = await res.json();
          } catch {
            parsedOkBody = null;
          }
          if (
            parsedOkBody &&
            typeof parsedOkBody === "object" &&
            !Array.isArray(parsedOkBody) &&
            (parsedOkBody as Record<string, unknown>).ok === true
          ) {
            flushed += 1;
            resolvedIds.add(entry.id);
            continue;
          }
          const okErr =
            parsedOkBody &&
            typeof parsedOkBody === "object" &&
            !Array.isArray(parsedOkBody) &&
            typeof (parsedOkBody as Record<string, unknown>).error === "string"
              ? String((parsedOkBody as Record<string, unknown>).error)
              : `Invalid sync response (HTTP ${res.status})`;
          stoppedReason = "server_error";
          failedMeta.set(entry.id, {
            attempts: entry.attempts + 1,
            lastError: okErr,
          });
          break;
        }

        if (parsedErrBody === undefined) {
          try {
            parsedErrBody = await res.json();
          } catch {
            parsedErrBody = null;
          }
        }

        if (res.status === 401 && parsedErrBody?.code === "DEVICE_REVOKED") {
          deviceRevoked = true;
          stoppedReason = "device_revoked";
          await options.onDeviceRevoked?.({
            deviceId:
              typeof parsedErrBody?.deviceId === "string"
                ? parsedErrBody.deviceId
                : options.deviceId,
            wipeLocalCache: parsedErrBody?.wipeLocalCache !== false,
          });
          break;
        }

        if (res.status === 400 || res.status === 403 || res.status === 413) {
          rejected += 1;
          resolvedIds.add(entry.id);
          options.onEntryRejected?.(
            entry,
            res.status,
            typeof parsedErrBody?.error === "string"
              ? parsedErrBody.error
              : `HTTP ${res.status}`,
          );
          continue;
        }

        stoppedReason = "server_error";
        failedMeta.set(entry.id, {
          attempts: entry.attempts + 1,
          lastError: `HTTP ${res.status}`,
        });
        break;
      } catch (err) {
        stoppedReason = "network_error";
        failedMeta.set(entry.id, {
          attempts: entry.attempts + 1,
          lastError: err instanceof Error ? err.message : String(err),
        });
        break;
      }
    }

    // Reconcile against latest storage by entry.id so concurrent enqueues survive untouched
    const remainingCount = await withLock(storageLocks, storageKey, async () => {
      const latest = await loadClientOutbox(options.storage, storageKey);
      const nextEntries: ClientOutboxEntry[] = [];
      let userRemaining = 0;
      for (const item of latest) {
        if (resolvedIds.has(item.id)) continue;
        const fail = failedMeta.get(item.id);
        const updated = fail
          ? { ...item, attempts: fail.attempts, lastError: fail.lastError }
          : item;
        nextEntries.push(updated);
        if (updated.userId === options.userId) userRemaining += 1;
      }
      await saveClientOutbox(options.storage, nextEntries, storageKey);
      return userRemaining;
    });

    return {
      flushed,
      rejected,
      remaining: remainingCount,
      deviceRevoked,
      authorityState: currentAuthority,
      ...(stoppedReason ? { stoppedReason } : {}),
    };
  });
}
