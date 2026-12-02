import { isDeviceLocalDbKey } from "database/authority/deviceLocal";
import { Message } from "./types";
import { fetchMessages as fetchLocalMessages } from "./fetchMessages";
import {
  fetchConvMsgsResult, throwIfHistoryReadAborted,
  type FetchConvMsgsFailure, type FetchConvMsgsResult,
} from "./fetchConvMsgs";
import { normalizeKnownServerOrigin } from "database/config";
import { dialogMessageKey } from "database/keys";
import { DataType } from "create/types";
import {
  isTombstoneRecord,
  shouldReplaceWithNextRecord,
} from "database/tombstones";

type MessageRecord = Message & { deletedAt?: string; createdAt?: string | number | Date };

interface FetchAndCacheOptions {
  db: any; // Local LevelDB instance
  dialogId: string;
  dialogKey?: string;
  limit?: number;
  beforeKey?: string;
  token?: string | null;
  remoteServers?: string[];
  /** Configured read authority, not the first (possibly preferred/replica) source. */
  authorityServer?: string;
  signal?: AbortSignal;
}

export type RemoteHistoryFailure = FetchConvMsgsFailure & { server: string };

type HistoryAuthority =
  | { authoritativeOk: true; authorityServer: string | null; authoritativeMessages: Message[] }
  | { authoritativeOk: false; authorityServer: string | null };

export type FetchAndCacheMessagesResult = HistoryAuthority & {
  messages: MessageRecord[];
  remoteFailures: RemoteHistoryFailure[];
  succeededServers?: string[];
  remoteMessageCount?: number;
};

interface FetchAndCacheMessagesLocalFirstResult {
  localMessages: MessageRecord[];
  remotePromise: Promise<MessageRecord[]>;
  resultPromise: Promise<FetchAndCacheMessagesResult>;
  /**
   * Earliest display view: resolves as soon as the first configured source in
   * `remoteServers` — getAllServers order, NOT an authority (it can be a
   * sync/runtime node when currentServer is unset) — settles, merged over the
   * initial local read with the shared tombstone/restore precedence. Resolves
   * `[]` when there is no extra source to wait for, the source yielded
   * nothing, or the call was aborted. `remotePromise` remains the only full
   * reconcile.
   */
  partialPromise: Promise<MessageRecord[]>;
  /**
   * Winning tombstone records from the full reconcile merge, keyed by id.
   * Populated by the time `remotePromise` settles. The init flow uses it as the
   * only deletion evidence for late removal — absence from one page is not proof.
   */
  finalTombstonesById: Map<string, MessageRecord>;
  earlyReturned: boolean;
}

const sortByCreatedAtDesc = (a: MessageRecord, b: MessageRecord): number => {
  const aCreated = a && typeof a === "object" && "createdAt" in a ? a.createdAt : undefined;
  const bCreated = b && typeof b === "object" && "createdAt" in b ? b.createdAt : undefined;
  const tA = new Date((aCreated as string | number | Date | undefined) || 0).getTime();
  const tB = new Date((bCreated as string | number | Date | undefined) || 0).getTime();
  return tB - tA;
};

/**
 * Visible-view merge for the early per-source snapshot: newest record per id
 * wins under the shared tombstone/restore precedence (database/tombstones),
 * tombstones are hidden. The full reconcile below keeps its own cache-tracking
 * loop but shares the same precedence helper and comparator, so this stays a
 * strict subset view — never a second merge truth.
 */
const mergeVisibleRecords = (
  seed: MessageRecord[],
  incoming: MessageRecord[],
): MessageRecord[] => {
  const byId = new Map<string, MessageRecord>();
  const put = (m: MessageRecord | null | undefined) => {
    if (!m || !m.id) return;
    const existing = byId.get(m.id);
    if (existing && !shouldReplaceWithNextRecord(m, existing)) return;
    byId.set(m.id, m);
  };
  seed.forEach(put);
  incoming.forEach(put);
  return Array.from(byId.values())
    .filter((message) => !isTombstoneRecord(message))
    .sort(sortByCreatedAtDesc);
};

export const fetchAndCacheMessagesLocalFirst = async ({
  db,
  dialogId,
  dialogKey,
  // Default: full dialog history (no 50-message window that blinds multi-turn agents).
  limit,
  beforeKey,
  token,
  remoteServers = [],
  authorityServer,
  signal,
}: FetchAndCacheOptions): Promise<FetchAndCacheMessagesLocalFirstResult> => {
  const startedAt =
    typeof performance !== "undefined" ? performance.now() : Date.now();

  const deviceLocal = isDeviceLocalDbKey(dialogKey);
  // 1. local query
  const localPromise = fetchLocalMessages(db, dialogId, {
    limit,
    beforeKey,
    throwOnError: false,
    includeDeleted: true,
  }).catch(() => [] as MessageRecord[]);

  // Start every read concurrently. Source order is for the early view only.
  const authorityOrigin = deviceLocal ? null : normalizeKnownServerOrigin(authorityServer);
  const serverPromises: Promise<{ server: string; result: FetchConvMsgsResult }>[] = token && !deviceLocal ? remoteServers.map(async (server) => ({
    server,
    result: await fetchConvMsgsResult(server, token, { dialogId, dialogKey, limit, beforeKey }, { signal }),
  })) : [];
  const remotePromise = Promise.all(serverPromises);
  // Observe early rejection while the local read is pending. Keep the original
  // promise so the full merge below still propagates failures to its caller.
  void remotePromise.catch(() => {});

  let localSettledAt: number | null = null;
  const localTimingPromise = localPromise.then((value) => {
    localSettledAt =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    return value;
  });

  const localMsgs = await localTimingPromise;
  const localMs =
    localSettledAt !== null ? Math.round(localSettledAt - startedAt) : null;
  const earlyReturned = localMsgs.length > 0;

  // 2b. earliest visible view of the first configured source only. Fires only
  // when a slower peer actually exists (>= 2 sources); a single source is
  // already the full reconcile, so the existing mode is kept unchanged there.
  const partialPromise: Promise<MessageRecord[]> = (async () => {
    if (!token || remoteServers.length < 2) return [] as MessageRecord[];
    const primaryServerPromise = serverPromises[0];
    if (!primaryServerPromise) return [] as MessageRecord[];
    try {
      const { result } = await primaryServerPromise;
      if (signal?.aborted || !result.ok || result.messages.length === 0) return [];
      const primaryMsgs = result.messages;
      // Re-read local after the primary source settles: tombstone/restore/
      // stream-end writes that landed while it was in flight must not be
      // overwritten by the stale seed snapshot. On read failure, fall back to
      // the primary-only view instead of the stale seed.
      const freshLocal = await fetchLocalMessages(db, dialogId, {
        limit,
        beforeKey,
        throwOnError: false,
        includeDeleted: true,
      }).catch(() => [] as MessageRecord[]);
      if (signal?.aborted) return [] as MessageRecord[];
      return mergeVisibleRecords(freshLocal, primaryMsgs);
    } catch {
      // Best-effort early view; the full reconcile below reports errors.
      return [] as MessageRecord[];
    }
  })();

  // 3. background remote merge + persist
  // Tombstones that win the full merge, exposed as deletion evidence for the
  // init flow (absence from a page alone must never drive a removal).
  const finalTombstonesById = new Map<string, MessageRecord>();
  const remotePromiseWithMerge = (async () => {
    let remoteSettledAt: number | null = null;
    const sources = await remotePromise.then((value) => {
      remoteSettledAt =
        typeof performance !== "undefined" ? performance.now() : Date.now();
      return value;
    });

    throwIfHistoryReadAborted(signal);
    const authoritative = sources.find(({ server }) =>
      authorityOrigin !== null && normalizeKnownServerOrigin(server) === authorityOrigin);
    const remoteFailures = sources.flatMap(({ server, result }) =>
      result.ok ? [] : [{ server, ...result }]);
    const succeededServers = sources
      .filter(({ result }) => result.ok)
      .map(({ server }) => server);
    const remoteMsgs = sources.flatMap(({ result }) => result.ok ? result.messages : []);

    // Re-read local after remote settles so concurrent messageStreamEnd writes
    // (quick-chat first turn) are not lost when remote is empty/stale.
    const freshLocal = await fetchLocalMessages(db, dialogId, {
      limit,
      beforeKey,
      throwOnError: deviceLocal,
      includeDeleted: true,
    }).then(messages => ({ ok: true as const, messages }), () => ({ ok: false as const, messages: [] as MessageRecord[] }));
    const freshLocalMsgs = freshLocal.messages;
    const authority: HistoryAuthority = deviceLocal && freshLocal.ok
      ? { authoritativeOk: true, authorityServer: null, authoritativeMessages: freshLocalMsgs }
      : authoritative?.result.ok
        ? { authoritativeOk: true, authorityServer: authoritative.server, authoritativeMessages: authoritative.result.messages }
        : { authoritativeOk: false, authorityServer: authorityOrigin };

    const uniqueMap = new Map<string, MessageRecord>();
    const changedMessagesToCache = new Map<string, MessageRecord>();
    const put = (m: MessageRecord | null | undefined, trackChange = false) => {
      if (!m || !m.id) return;
      const existing = uniqueMap.get(m.id);
      if (existing && !shouldReplaceWithNextRecord(m, existing)) return;
      uniqueMap.set(m.id, m);
      if (trackChange) changedMessagesToCache.set(m.id, m);
    };
    // Seed with initial local, then fresher local, then remote (remote may track cache writes).
    localMsgs.forEach((m) => put(m));
    freshLocalMsgs.forEach((m) => put(m));
    throwIfHistoryReadAborted(signal);
    if (authorityOrigin !== null && !authority.authoritativeOk) {
      // A replica can supply display-only additions, not replace cached rows or
      // write speculative history that could change a later retry's cursor.
      remoteMsgs.forEach((m) => { if (m?.id && !uniqueMap.has(m.id)) put(m); });
    } else {
      remoteMsgs.forEach((m) => put(m, true));
    }

    for (const [recordId, record] of uniqueMap) {
      if (isTombstoneRecord(record)) finalTombstonesById.set(recordId, record);
    }

    if (changedMessagesToCache.size > 0) {
      try {
        const ops = Array.from(changedMessagesToCache.values()).map((msg) => {
          let key = msg.dbKey || (msg as MessageRecord).dbKey;

          if (!key) {
            key = dialogMessageKey(dialogId, msg.id);
          }

          return {
            type: "put",
            key,
            value: {
              ...msg,
              dbKey: key,
              type: DataType.MSG,
            },
          };
        });

        await db.batch(ops);
      } catch {
        // Silently ignore cache write errors
      }
    }

    throwIfHistoryReadAborted(signal);
    console.info("[fetchAndCacheMessages-perf]", {
      dialogId,
      localMs,
      remoteMs:
        remoteSettledAt !== null
          ? Math.round(remoteSettledAt - startedAt)
          : null,
      totalMs: Math.round(
        (typeof performance !== "undefined" ? performance.now() : Date.now()) -
          startedAt,
      ),
      localCount: localMsgs.length,
      remoteCount: remoteMsgs.length,
      remoteServerCount: remoteServers.length,
      hasToken: !!token,
      earlyReturned,
    });

    const messages = Array.from(uniqueMap.values())
      .filter((message) => !isTombstoneRecord(message))
      .sort(sortByCreatedAtDesc);
    return {
      ...authority,
      messages,
      remoteFailures,
      succeededServers,
      remoteMessageCount: remoteMsgs.length,
    } satisfies FetchAndCacheMessagesResult;
  })();

  const resultPromise = remotePromiseWithMerge;
  const mergedMessagesPromise = resultPromise.then(({ messages }) => messages);
  // Either API may be used by the caller; observe the compatibility projection
  // even when the caller only awaits the structured result (or vice versa).
  void mergedMessagesPromise.catch(() => {});

  return {
    localMessages: earlyReturned ? localMsgs : await mergedMessagesPromise,
    remotePromise: mergedMessagesPromise,
    resultPromise,
    partialPromise,
    finalTombstonesById,
    earlyReturned,
  };
};

export const fetchAndCacheMessagesWithStatus = async (
  options: FetchAndCacheOptions,
): Promise<FetchAndCacheMessagesResult> => {
  const { resultPromise } = await fetchAndCacheMessagesLocalFirst(options);
  return resultPromise;
};

export const fetchAndCacheMessages = async (
  options: FetchAndCacheOptions,
): Promise<Message[]> => (await fetchAndCacheMessagesWithStatus(options)).messages;
