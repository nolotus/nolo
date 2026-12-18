// packages/database-engine/tenantChangeLog.ts
//
// A2-Thin monotonic change-log index for O(delta) incremental sync across
// Web / RN / Desktop / CLI and future multi-center migration / R2 WAL shipping.
//
// Key layout (thin pointers only, ~90 bytes each — zero payload duplication in LevelDB):
//   - User stream:  chg:usr:{userId}:{12-digit-zero-padded-seq}
//   - Space stream: chg:sp:{spaceId}:{12-digit-zero-padded-seq}

import { isLevelNotFoundError } from "core/db/levelNotFoundError";
import type { AuthorityBatchGetItem, AuthorityBatchOperation, AuthorityIteratorOptions } from "./authorityStoreTypes";
import { prefixRange } from "core/db/keys";
import { readIteratorWindow, type NextvCapableIterator } from "./batchedIterator";
import { getChangeLogProjectionHandle } from "./changeLogProjection";
function isTombstoneValue(record: unknown): boolean {
  if (!record || typeof record !== "object") return false;
  const deletedAt = (record as Record<string, unknown>).deletedAt;
  if (typeof deletedAt === "string") return deletedAt.trim().length > 0;
  return Boolean(deletedAt);
}

export type ChangeLogStreamKind = "user" | "space";
export type ChangeLogOp = "put" | "tombstone";

export interface ChangeLogStreamRef {
  kind: ChangeLogStreamKind;
  id: string;
}

export interface ChangeLogPointer {
  /** Target business dbKey */
  k: string;
  /** Mutation kind */
  op: ChangeLogOp;
  /** Tenant home epoch (>= 1) */
  e: number;
  /** Strictly monotonic per-stream sequence number (>= 1) */
  s: number;
  /** Wall-clock timestamp (ms) for observability only (never used for ordering) */
  t: number;
}

export interface ChangeLogInferOptions {
  /** Authoritative owner userId when known (resolves hyphenated userIds unambiguously) */
  ownerUserId?: string | null;
  /** Candidate owner userIds to match against key prefix (longest match wins) */
  candidateOwnerIds?: readonly (string | null | undefined)[];
  /** If true, user-scoped keys must match ownerUserId / candidateOwnerIds strictly */
  strictOwnerMatch?: boolean;
}

export interface ChangeLogMutationInput {
  key: string;
  op: ChangeLogOp;
  ts?: number;
  /** Optional explicit stream override when key does not encode ownerId */
  stream?: ChangeLogStreamRef | null;
  /** Optional authoritative owner userId for hyphenated userId disambiguation */
  ownerUserId?: string | null;
  /** Optional candidate owner userIds for hyphenated userId disambiguation */
  candidateOwnerIds?: readonly (string | null | undefined)[];
}

export interface TenantChangeEntry {
  key: string;
  op: ChangeLogOp;
  seq: number;
  epoch: number;
  ts: number;
  tombstone: boolean;
  value?: unknown;
}

export interface ScanTenantChangesResult {
  schemaVersion: 1;
  stream: string;
  epoch: number;
  afterSeq: number;
  latestSeq: number;
  hasMore: boolean;
  entries: TenantChangeEntry[];
}

export interface ChangeLogStore {
  get(key: string): Promise<unknown>;
  put?(key: string, value: unknown): Promise<void>;
  batch?(): { put(key: string, value: unknown): void; del(key: string): void; write(): Promise<void> };
  batchGet?(keys: readonly string[]): Promise<AuthorityBatchGetItem[]>;
  batchWrite?(ops: readonly AuthorityBatchOperation[]): Promise<void>;
  iterator(options?: AuthorityIteratorOptions): AsyncIterable<[string, unknown]>;
}

const SEQ_WIDTH = 12;
export const MAX_CHANGE_SEQ = 999_999_999_999;
export const DEFAULT_CHANGE_SCAN_LIMIT = 200;
export const MAX_CHANGE_SCAN_LIMIT = 500;
export const MAX_TRACKED_CHANGE_STREAMS = 4096;

const USER_PREFIX_TYPES = new Set([
  "app",
  "page",
  "dialog",
  "image",
  "file",
  "meta",
  "table",
  "agent",
]);

const VALID_SEGMENT_RE = /^[A-Za-z0-9_.-]{1,128}$/;

export function isValidStreamSegment(segment: string): boolean {
  return VALID_SEGMENT_RE.test(segment);
}

export function padChangeSeq(seq: number): string {
  if (!Number.isSafeInteger(seq) || seq < 0 || seq > MAX_CHANGE_SEQ) {
    throw new RangeError(`Invalid change-log sequence number: ${seq}`);
  }
  return String(seq).padStart(SEQ_WIDTH, "0");
}

export function changeStreamPrefix(kind: ChangeLogStreamKind, id: string): string {
  if (!isValidStreamSegment(id)) {
    throw new Error(`Invalid change-log stream id: ${id}`);
  }
  const shortKind = kind === "user" ? "usr" : "sp";
  return `chg:${shortKind}:${id}:`;
}

export function changeLogKey(kind: ChangeLogStreamKind, id: string, seq: number): string {
  return `${changeStreamPrefix(kind, id)}${padChangeSeq(seq)}`;
}

function changeStreamEpochKey(kind: ChangeLogStreamKind, id: string): string {
  if (!isValidStreamSegment(id)) {
    throw new Error(`Invalid change-log stream id: ${id}`);
  }
  const shortKind = kind === "user" ? "usr" : "sp";
  return `sys:chg:epoch:${shortKind}:${id}`;
}

function parsePersistedEpoch(raw: unknown): number {
  let val = raw;
  if (typeof raw === "string") {
    try {
      val = JSON.parse(raw);
    } catch {
      const n = Number(raw);
      return Number.isSafeInteger(n) && n >= 1 ? n : 1;
    }
  }
  if (typeof val === "number" && Number.isSafeInteger(val) && val >= 1) return val;
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const ep = (val as Record<string, unknown>).epoch;
    if (typeof ep === "number" && Number.isSafeInteger(ep) && ep >= 1) return ep;
  }
  return 1;
}

async function getPersistedStreamEpoch(
  store: Pick<ChangeLogStore, "get">,
  kind: ChangeLogStreamKind,
  id: string,
): Promise<number> {
  try {
    const raw = await store.get(changeStreamEpochKey(kind, id));
    return parsePersistedEpoch(raw);
  } catch (err: any) {
    if (isLevelNotFoundError(err) || (err && typeof err === "object" && err.status === 404)) {
      return 1;
    }
    throw err;
  }
}

/**
 * Monotonically advances the persistent numeric stream epoch for `(kind, id)` to at least
 * `minNextEpoch` (e.g. after standby WAL replay + `promoteHome: true` so the promoted node
 * writes and ships WAL segments at `manifest.latestEpoch + 1`, fencing the old primary).
 */
export async function advanceStreamEpoch(
  store: ChangeLogStore,
  kind: ChangeLogStreamKind,
  id: string,
  minNextEpoch: number,
  options: {
    now?: number;
    extraOps?: (ctx: { localHeadSeq: number; nextEpoch: number; now: number }) => readonly AuthorityBatchOperation[];
  } = {},
): Promise<number> {
  if (!Number.isSafeInteger(minNextEpoch) || minNextEpoch < 1) {
    throw new RangeError(`Invalid stream epoch: ${minNextEpoch}`);
  }
  const now = options.now ?? Date.now();
  const tracker = getStoreTracker(store);
  const streamKey = `${kind}:${id}`;
  return withStreamLock(tracker, streamKey, async () => {
    const head =
      lruGet(tracker.streamHeads, streamKey) ??
      (await readStreamHeadFromStore(store, kind, id));
    const nextEpoch = Math.max(1, head.persistedEpoch, head.epoch, minNextEpoch);
    const key = changeStreamEpochKey(kind, id);
    const record = { epoch: nextEpoch, updatedAt: now };
    const extra = options.extraOps ? options.extraOps({ localHeadSeq: head.seq, nextEpoch, now }) : [];
    const ops: AuthorityBatchOperation[] = [{ type: "put", key, value: record }, ...extra];
    if (typeof store.batchWrite === "function") {
      await store.batchWrite(ops);
    } else if (typeof store.batch === "function") {
      const writer = store.batch();
      for (const op of ops) {
        if (op.type === "del") writer.del(op.key);
        else writer.put(op.key, op.value);
      }
      await writer.write();
    } else if (typeof store.put === "function") {
      for (const op of ops) {
        if (op.type === "put") await store.put(op.key, op.value);
      }
    } else {
      throw new Error("Store does not support put, batch, or batchWrite");
    }
    lruSet(tracker.streamHeads, streamKey, {
      seq: head.seq,
      epoch: nextEpoch,
      persistedEpoch: nextEpoch,
    });
    return nextEpoch;
  });
}

function parseChangeSeqFromKey(key: string): number | null {
  const lastColon = key.lastIndexOf(":");
  if (lastColon < 0) return null;
  const raw = key.slice(lastColon + 1);
  if (raw.length !== SEQ_WIDTH || !/^\d{12}$/.test(raw)) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

const EXCLUDED_AGENT_PREFIXES = [
  "agent-pub-",
  "agent-system-",
  "agent-thread-",
  "agent-threadidx-",
] as const;

function collectCandidateOwners(options?: ChangeLogInferOptions): string[] {
  if (!options) return [];
  const unique = new Set<string>();
  const add = (raw: string | null | undefined) => {
    if (typeof raw !== "string") return;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "local" || trimmed === "undefined") return;
    if (isValidStreamSegment(trimmed)) unique.add(trimmed);
  };
  add(options.ownerUserId);
  if (options.candidateOwnerIds) {
    for (const c of options.candidateOwnerIds) add(c);
  }
  // Longest-first avoids prefix shadowing (e.g. "user-1" vs "user")
  return Array.from(unique).sort((a, b) => b.length - a.length);
}

function extractUserOwnerFromRest(rest: string, options?: ChangeLogInferOptions): string | null {
  const candidates = collectCandidateOwners(options);
  for (const candidate of candidates) {
    if (rest.startsWith(`${candidate}-`) && rest.length > candidate.length + 1) {
      return candidate;
    }
  }
  if (options?.strictOwnerMatch) return null;
  const dash = rest.indexOf("-");
  if (dash <= 0) return null;
  const userId = rest.slice(0, dash);
  if (!userId || userId === "local" || userId === "undefined" || !isValidStreamSegment(userId)) {
    return null;
  }
  return userId;
}

/**
 * Deterministically maps a business dbKey to its A2-Thin change-log stream.
 * Returns null for internal/excluded keys (chg:*, sys:*, dialog-*-msg-*, agent-pub/system/thread*, token-stats-*).
 */
export function inferChangeLogStream(
  dbKey: string,
  options?: ChangeLogInferOptions,
): ChangeLogStreamRef | null {
  if (!dbKey || dbKey.startsWith("chg:") || dbKey.startsWith("sys:")) return null;
  if (dbKey.startsWith("token-stats-")) return null;
  if (EXCLUDED_AGENT_PREFIXES.some((p) => dbKey.startsWith(p))) return null;

  // Canonical Space subtree: sp:{spaceId}:{meta|cat:*|item:*|mem:*}
  if (dbKey.startsWith("sp:")) {
    const parts = dbKey.split(":");
    const spaceId = parts[1] ?? "";
    const sub = parts[2] ?? "";
    if (
      parts.length >= 3 &&
      isValidStreamSegment(spaceId) &&
      (sub === "meta" || sub === "cat" || sub === "item" || sub === "mem")
    ) {
      return { kind: "space", id: spaceId };
    }
    return null;
  }

  // Canonical User Space membership index: usr:{userId}:sp:{spaceId}
  if (dbKey.startsWith("usr:")) {
    const parts = dbKey.split(":");
    const userId = parts[1] ?? "";
    if (parts.length === 4 && parts[2] === "sp" && isValidStreamSegment(userId) && userId !== "local") {
      if (options?.strictOwnerMatch) {
        const candidates = collectCandidateOwners(options);
        if (!candidates.includes(userId)) return null;
      }
      return { kind: "user", id: userId };
    }
    return null;
  }

  // Compound user-scoped automation records: agent-automation-{userId}-{id}
  if (dbKey.startsWith("agent-automation-")) {
    const rest = dbKey.slice("agent-automation-".length);
    const userId = extractUserOwnerFromRest(rest, options);
    return userId ? { kind: "user", id: userId } : null;
  }

  // Standard hyphenated business records: {type}-{userId}-{id}
  // Explicitly exclude append-only dialog messages (including hyphenated dialogIds): dialog-*-msg-*
  if (dbKey.startsWith("dialog-") && dbKey.includes("-msg-")) return null;

  const firstDash = dbKey.indexOf("-");
  if (firstDash <= 0) return null;
  const typePrefix = dbKey.slice(0, firstDash);
  if (!USER_PREFIX_TYPES.has(typePrefix)) return null;

  const rest = dbKey.slice(firstDash + 1);
  const userId = extractUserOwnerFromRest(rest, options);
  return userId ? { kind: "user", id: userId } : null;
}

/**
 * Defense-in-depth check ensuring a change-log pointer's target key legitimately
 * belongs to the requested stream before passing it to batchGet.
 */
export function isKeyAllowedInStream(
  dbKey: string,
  kind: ChangeLogStreamKind,
  id: string,
): boolean {
  if (!dbKey || !isValidStreamSegment(id)) return false;
  if (kind === "space") {
    if (!dbKey.startsWith(`sp:${id}:`)) return false;
    const inferred = inferChangeLogStream(dbKey);
    return inferred?.kind === "space" && inferred.id === id;
  }
  const inferred = inferChangeLogStream(dbKey, {
    ownerUserId: id,
    strictOwnerMatch: true,
  });
  return inferred?.kind === "user" && inferred.id === id;
}

// Per-store bounded O(1) LRU cache of authoritative stream heads (seq + epoch + persistedEpoch)
// + per-stream serialization locks. Eliminates redundant LevelDB get/iterator round-trips on
// every write and every 0-delta / headOnly sync request.
interface StreamHeadState {
  seq: number;
  /** Effective head epoch: Math.max(latestPointerEpoch, persistedEpoch) */
  epoch: number;
  /** Exact persisted value of sys:chg:epoch:{kind}:{id} (defaults to 1 when absent) */
  persistedEpoch: number;
}

interface StoreTracker {
  streamHeads: Map<string, StreamHeadState>;
  locksByStream: Map<string, Promise<void>>;
}

const storeTrackers = new WeakMap<object, StoreTracker>();

function getStoreTracker(store: object): StoreTracker {
  let tracker = storeTrackers.get(store);
  if (!tracker) {
    tracker = {
      streamHeads: new Map(),
      locksByStream: new Map(),
    };
    storeTrackers.set(store, tracker);
  }
  return tracker;
}

function lruGet<V>(map: Map<string, V>, key: string): V | undefined {
  const val = map.get(key);
  if (val !== undefined) {
    map.delete(key);
    map.set(key, val);
  }
  return val;
}

function lruSet<V>(map: Map<string, V>, key: string, val: V): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= MAX_TRACKED_CHANGE_STREAMS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, val);
}

/**
 * Monotonically populates the cold stream-head cache without ever regressing a newer
 * concurrent writer's head or racing an in-flight stream lock.
 */
function mergeColdStreamHead(
  tracker: StoreTracker,
  streamKey: string,
  discovered: StreamHeadState,
): void {
  if (tracker.locksByStream.has(streamKey)) return;
  const existing = tracker.streamHeads.get(streamKey);
  if (existing && (existing.seq > discovered.seq || existing.epoch > discovered.epoch || existing.persistedEpoch > discovered.persistedEpoch)) {
    return;
  }
  lruSet(tracker.streamHeads, streamKey, discovered);
}

/**
 * Invalidates cached stream head(s) for a store (e.g. if an external tool or test
 * mutates `chg:*` or `sys:chg:epoch:*` out-of-band without using tenantChangeLog APIs).
 */
export function invalidateTenantChangeStreamCache(
  store: object,
  ref?: ChangeLogStreamRef,
): void {
  const tracker = storeTrackers.get(store);
  if (!tracker) return;
  if (ref) {
    tracker.streamHeads.delete(`${ref.kind}:${ref.id}`);
  } else {
    tracker.streamHeads.clear();
  }
}

async function withStreamLock<T>(
  tracker: StoreTracker,
  streamId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = tracker.locksByStream.get(streamId) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => next);
  tracker.locksByStream.set(streamId, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (tracker.locksByStream.get(streamId) === tail) {
      tracker.locksByStream.delete(streamId);
    }
  }
}

async function readStreamHeadFromStore(
  store: Pick<ChangeLogStore, "iterator"> & Partial<Pick<ChangeLogStore, "get">>,
  kind: ChangeLogStreamKind,
  id: string,
): Promise<StreamHeadState> {
  const persistedEpoch =
    typeof store.get === "function"
      ? await getPersistedStreamEpoch(store as Pick<ChangeLogStore, "get">, kind, id)
      : 1;
  const prefix = changeStreamPrefix(kind, id);
  const projectionHandle = getChangeLogProjectionHandle(store);
  if (projectionHandle) {
    try {
      await projectionHandle.projection.ensureBackfilled(projectionHandle.store);
      const latest = await projectionHandle.projection.getLatestEntry(
        projectionHandle.store,
        kind,
        id,
      );
      if (!latest) {
        return { seq: 0, epoch: persistedEpoch, persistedEpoch };
      }
      const seq = latest.valid && latest.ptrSeq !== null ? latest.ptrSeq : latest.seq;
      const epoch = Math.max(latest.valid ? latest.epoch : 1, persistedEpoch);
      return { seq, epoch, persistedEpoch };
    } catch {
      // Transparent fallback to KV iterator scan when projection is unready/readonly.
    }
  }
  let head: StreamHeadState | null = null;
  await readIteratorWindow(
    store.iterator({
      ...prefixRange(prefix),
      reverse: true,
      limit: 1,
    }) as NextvCapableIterator,
    {
      batchSize: 1,
      maxEntries: 1,
      onBatch: (chunk) => {
        const entry = chunk[0];
        if (!entry) return false;
        const parsedSeq = parseChangeSeqFromKey(String(entry[0]));
        const ptr = parsePointer(entry[1]);
        const seq = ptr?.s ?? parsedSeq ?? 0;
        const epoch = Math.max(ptr?.e ?? 1, persistedEpoch);
        head = { seq, epoch, persistedEpoch };
        return false;
      },
    },
  );
  return head ?? { seq: 0, epoch: persistedEpoch, persistedEpoch };
}

export async function getLatestStreamHead(
  store: Pick<ChangeLogStore, "iterator"> & Partial<Pick<ChangeLogStore, "get">>,
  kind: ChangeLogStreamKind,
  id: string,
): Promise<{ seq: number; epoch: number }> {
  const streamKey = `${kind}:${id}`;
  const tracker = getStoreTracker(store);
  const cached = lruGet(tracker.streamHeads, streamKey);
  if (cached) {
    return { seq: cached.seq, epoch: cached.epoch };
  }
  const discovered = await readStreamHeadFromStore(store, kind, id);
  mergeColdStreamHead(tracker, streamKey, discovered);
  return { seq: discovered.seq, epoch: discovered.epoch };
}

export async function getLatestStreamSeq(
  store: Pick<ChangeLogStore, "iterator">,
  kind: ChangeLogStreamKind,
  id: string,
): Promise<number> {
  const tracker = getStoreTracker(store);
  const cached = lruGet(tracker.streamHeads, `${kind}:${id}`);
  if (cached) return cached.seq;
  const prefix = changeStreamPrefix(kind, id);
  const projectionHandle = getChangeLogProjectionHandle(store);
  if (projectionHandle) {
    try {
      await projectionHandle.projection.ensureBackfilled(projectionHandle.store);
      return await projectionHandle.projection.getLatestSeq(
        projectionHandle.store,
        kind,
        id,
      );
    } catch {
      // Transparent fallback to KV iterator scan when projection is unready/readonly.
    }
  }
  let latestSeq = 0;
  await readIteratorWindow(
    store.iterator({
      ...prefixRange(prefix),
      reverse: true,
      limit: 1,
      values: false,
    }) as NextvCapableIterator,
    {
      batchSize: 1,
      maxEntries: 1,
      onBatch: (chunk) => {
        const entry = chunk[0];
        if (!entry) return false;
        const parsed = parseChangeSeqFromKey(String(entry[0]));
        if (parsed !== null) latestSeq = parsed;
        return false;
      },
    },
  );
  return latestSeq;
}

/**
 * Appends thin change-log pointers for one or more business mutations.
 * Strictly serializes sequence allocation per stream so concurrent writes
 * never collide on seq numbers.
 */
export async function appendTenantChanges(
  store: ChangeLogStore,
  mutations: readonly ChangeLogMutationInput[],
  options: { epoch?: number; now?: number } = {},
): Promise<ChangeLogPointer[]> {
  if (mutations.length === 0) return [];
  const explicitEpoch = options.epoch;
  const now = options.now ?? Date.now();
  const tracker = getStoreTracker(store);

  // Group mutations by stream preserving arrival order
  const byStream = new Map<string, { ref: ChangeLogStreamRef; items: ChangeLogMutationInput[] }>();
  for (const m of mutations) {
    const ref =
      m.stream !== undefined
        ? m.stream
        : inferChangeLogStream(m.key, {
            ownerUserId: m.ownerUserId,
            candidateOwnerIds: m.candidateOwnerIds,
          });
    if (!ref) continue;
    const streamKey = `${ref.kind}:${ref.id}`;
    let bucket = byStream.get(streamKey);
    if (!bucket) {
      bucket = { ref, items: [] };
      byStream.set(streamKey, bucket);
    }
    bucket.items.push(m);
  }

  if (byStream.size === 0) return [];

  const writtenPointers: ChangeLogPointer[] = [];
  await Promise.all(
    Array.from(byStream.entries()).map(([streamKey, { ref, items }]) =>
      withStreamLock(tracker, streamKey, async () => {
        const head =
          lruGet(tracker.streamHeads, streamKey) ??
          (await readStreamHeadFromStore(store, ref.kind, ref.id));
        let curSeq = head.seq;
        const persistedEpoch = head.persistedEpoch;
        const epoch = Math.max(explicitEpoch ?? 1, head.epoch, persistedEpoch);
        const ops: AuthorityBatchOperation[] = [];
        const batchPointers: ChangeLogPointer[] = [];
        for (const item of items) {
          curSeq += 1;
          const ptr: ChangeLogPointer = {
            k: item.key,
            op: item.op,
            e: epoch,
            s: curSeq,
            t: item.ts ?? now,
          };
          ops.push({
            type: "put",
            key: changeLogKey(ref.kind, ref.id, curSeq),
            value: ptr,
          });
          batchPointers.push(ptr);
        }
        if (typeof store.batch === "function") {
          const writer = store.batch();
          for (const op of ops) {
            if (op.type === "put") writer.put(op.key, op.value);
          }
          await writer.write();
        } else if (typeof store.batchWrite === "function") {
          await store.batchWrite(ops);
        } else if (typeof store.put === "function") {
          for (const op of ops) {
            if (op.type === "put") await store.put(op.key, op.value);
          }
        }
        lruSet(tracker.streamHeads, streamKey, { seq: curSeq, epoch, persistedEpoch });
        notifyTenantChangeCommitted([{ kind: ref.kind, id: ref.id, seq: curSeq, epoch }]);
        writtenPointers.push(...batchPointers);
      }),
    ),
  );

  return writtenPointers;
}

/**
 * Acquires per-stream locks in deterministic sorted order, builds thin change-log ops,
 * executes caller's single atomic commitFn(changeOps), and advances LRU seq cursors
 * only after commitFn succeeds.
 */
export async function withAtomicTenantChangeOps<T>(
  store: ChangeLogStore,
  mutations: readonly ChangeLogMutationInput[],
  commitFn: (changeOps: AuthorityBatchOperation[]) => Promise<T>,
  options: { epoch?: number; now?: number } = {},
): Promise<T> {
  const explicitEpoch = options.epoch;
  const now = options.now ?? Date.now();
  const byStream = new Map<string, { ref: ChangeLogStreamRef; items: ChangeLogMutationInput[] }>();
  for (const m of mutations) {
    const ref =
      m.stream !== undefined
        ? m.stream
        : inferChangeLogStream(m.key, {
            ownerUserId: m.ownerUserId,
            candidateOwnerIds: m.candidateOwnerIds,
          });
    if (!ref) continue;
    const streamKey = `${ref.kind}:${ref.id}`;
    let bucket = byStream.get(streamKey);
    if (!bucket) {
      bucket = { ref, items: [] };
      byStream.set(streamKey, bucket);
    }
    bucket.items.push(m);
  }
  if (byStream.size === 0) {
    return commitFn([]);
  }

  const tracker = getStoreTracker(store);
  // Deterministic sorted lock order prevents deadlocks across multi-stream batches
  const sortedStreamKeys = Array.from(byStream.keys()).sort();

  const runNested = async (
    index: number,
    collectedOps: AuthorityBatchOperation[],
    nextHeads: Array<[string, StreamHeadState]>,
  ): Promise<T> => {
    if (index >= sortedStreamKeys.length) {
      let result: T;
      try {
        result = await commitFn(collectedOps);
      } catch (error) {
        // commitFn may have partially persisted chg:* ops before throwing (e.g. state.db committed
        // while sys.db failed); invalidate affected streamHeads so subsequent writes reload true
        // max seq from disk instead of reusing stale cached head.seq and overwriting chg:* entries.
        for (const [sk] of nextHeads) {
          tracker.streamHeads.delete(sk);
        }
        throw error;
      }
      const committedHints: TenantChangeHint[] = [];
      for (const [sk, nextHead] of nextHeads) {
        lruSet(tracker.streamHeads, sk, nextHead);
        const bucket = byStream.get(sk);
        if (bucket) {
          committedHints.push({
            kind: bucket.ref.kind,
            id: bucket.ref.id,
            seq: nextHead.seq,
            epoch: nextHead.epoch,
          });
        }
      }
      notifyTenantChangeCommitted(committedHints);
      return result;
    }
    const streamKey = sortedStreamKeys[index]!;
    const { ref, items } = byStream.get(streamKey)!;
    return withStreamLock(tracker, streamKey, async () => {
      const head =
        lruGet(tracker.streamHeads, streamKey) ??
        (await readStreamHeadFromStore(store, ref.kind, ref.id));
      let curSeq = head.seq;
      const persistedEpoch = head.persistedEpoch;
      const streamEpoch = Math.max(explicitEpoch ?? 1, head.epoch, persistedEpoch);
      for (const item of items) {
        curSeq += 1;
        collectedOps.push({
          type: "put",
          key: changeLogKey(ref.kind, ref.id, curSeq),
          value: {
            k: item.key,
            op: item.op,
            e: streamEpoch,
            s: curSeq,
            t: item.ts ?? now,
          } satisfies ChangeLogPointer,
        });
      }
      nextHeads.push([streamKey, { seq: curSeq, epoch: streamEpoch, persistedEpoch }]);
      return runNested(index + 1, collectedOps, nextHeads);
    });
  };

  return runNested(0, [], []);
}

export async function recordTenantChangesBestEffort(
  store: ChangeLogStore | null | undefined,
  mutations: readonly ChangeLogMutationInput[],
  options?: { epoch?: number; now?: number },
): Promise<void> {
  if (!store || mutations.length === 0) return;
  try {
    await appendTenantChanges(store, mutations, options);
  } catch (err) {
    console.warn("[tenantChangeLog] best-effort append failed:", err);
  }
}

function parsePointer(raw: unknown): ChangeLogPointer | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  if (
    typeof rec.k !== "string" ||
    !rec.k ||
    (rec.op !== "put" && rec.op !== "tombstone") ||
    typeof rec.s !== "number" ||
    !Number.isSafeInteger(rec.s) ||
    rec.s <= 0
  ) {
    return null;
  }
  return {
    k: rec.k,
    op: rec.op,
    e: typeof rec.e === "number" && Number.isSafeInteger(rec.e) && rec.e >= 1 ? rec.e : 1,
    s: rec.s,
    t: typeof rec.t === "number" && Number.isFinite(rec.t) ? rec.t : 0,
  };
}

/**
 * O(delta) incremental scan over a user or space change stream.
 * - 0 changes => 0 keys scanned, 0 batchGet calls.
 * - N changes => scans only pointers > afterSeq, deduplicates by key, and batchGets unique keys once.
 */
export async function scanTenantChanges(
  store: Pick<ChangeLogStore, "get" | "batchGet" | "iterator">,
  params: {
    kind: ChangeLogStreamKind;
    id: string;
    afterSeq?: number;
    limit?: number;
    includeValues?: boolean;
    epoch?: number;
  },
): Promise<ScanTenantChangesResult> {
  const afterSeq =
    typeof params.afterSeq === "number" && Number.isSafeInteger(params.afterSeq) && params.afterSeq >= 0
      ? params.afterSeq
      : 0;
  const requestedLimit =
    typeof params.limit === "number" && Number.isFinite(params.limit)
      ? params.limit
      : DEFAULT_CHANGE_SCAN_LIMIT;
  const limit = Math.min(
    MAX_CHANGE_SCAN_LIMIT,
    Math.max(1, Math.floor(requestedLimit)),
  );
  const includeValues = params.includeValues !== false;
  const prefix = changeStreamPrefix(params.kind, params.id);
  const streamKey = `${params.kind}:${params.id}`;
  const tracker = getStoreTracker(store);
  const cachedHead = lruGet(tracker.streamHeads, streamKey);

  // O(1) zero-I/O fast path: stream head is known in RAM and client is already caught up.
  if (cachedHead && afterSeq >= cachedHead.seq) {
    return {
      schemaVersion: 1,
      stream: streamKey,
      epoch: Math.max(params.epoch ?? 1, cachedHead.epoch, cachedHead.persistedEpoch),
      afterSeq,
      latestSeq: afterSeq,
      hasMore: false,
      entries: [],
    };
  }

  const startExclusive = `${prefix}${padChangeSeq(afterSeq)}`;

  const rawPointers: ChangeLogPointer[] = [];
  let hasMore = false;
  let scannedCount = 0;
  let latestSeq = afterSeq;
  let lastPtrEpoch = 1;
  const persistedEpoch = cachedHead
    ? cachedHead.persistedEpoch
    : await getPersistedStreamEpoch(store, params.kind, params.id);
  let maxEpoch = Math.max(params.epoch ?? 1, persistedEpoch);

  const projectionHandle = getChangeLogProjectionHandle(store);
  let usedProjection = false;
  if (projectionHandle) {
    try {
      await projectionHandle.projection.ensureBackfilled(projectionHandle.store);
      const projectedRows = await projectionHandle.projection.queryEntriesAfterSeq(
        projectionHandle.store,
        params.kind,
        params.id,
        afterSeq,
        limit + 1,
      );
      usedProjection = true;
      for (let i = 0; i < projectedRows.length; i++) {
        if (scannedCount >= limit) {
          hasMore = true;
          break;
        }
        scannedCount += 1;
        const row = projectedRows[i]!;
        if (!row.valid || !row.pointer) {
          if (row.seq > latestSeq) {
            latestSeq = row.seq;
          }
          continue;
        }
        const ptr = row.pointer;
        if (ptr.s > latestSeq) {
          latestSeq = ptr.s;
          lastPtrEpoch = ptr.e;
        }
        if (ptr.e > maxEpoch) maxEpoch = ptr.e;
        if (!isKeyAllowedInStream(ptr.k, params.kind, params.id)) continue;
        rawPointers.push(ptr);
      }
    } catch {
      // Transparent fallback to KV iterator scan when projection is unready/readonly.
      rawPointers.length = 0;
      hasMore = false;
      scannedCount = 0;
      latestSeq = afterSeq;
      lastPtrEpoch = 1;
      maxEpoch = Math.max(params.epoch ?? 1, persistedEpoch);
      usedProjection = false;
    }
  }

  if (!usedProjection) {
    await readIteratorWindow(
      store.iterator({
        gt: startExclusive,
        lt: prefixRange(prefix).lt,
        limit: limit + 1,
        fillCache: false,
      }) as any,
      {
        batchSize: Math.min(256, limit + 1),
        onBatch: (chunk) => {
          for (let i = 0; i < chunk.length; i++) {
            if (scannedCount >= limit) {
              hasMore = true;
              return false;
            }
            scannedCount += 1;
            const ptr = parsePointer(chunk[i]![1]);
            if (!ptr) {
              const keySeq = parseChangeSeqFromKey(String(chunk[i]![0]));
              if (keySeq !== null && keySeq > latestSeq) {
                latestSeq = keySeq;
              }
              continue;
            }
            if (ptr.s > latestSeq) {
              latestSeq = ptr.s;
              lastPtrEpoch = ptr.e;
            }
            if (ptr.e > maxEpoch) maxEpoch = ptr.e;
            if (!isKeyAllowedInStream(ptr.k, params.kind, params.id)) continue;
            rawPointers.push(ptr);
          }
        },
      },
    );
  }
  if (!cachedHead && !hasMore && (scannedCount > 0 || afterSeq === 0)) {
    mergeColdStreamHead(tracker, streamKey, {
      seq: scannedCount > 0 ? latestSeq : 0,
      epoch: Math.max(lastPtrEpoch, persistedEpoch),
      persistedEpoch,
    });
  }
  // Deduplicate repeated mutations to the same key within this page, keeping latest seq
  const dedupByKey = new Map<string, ChangeLogPointer>();
  for (const ptr of rawPointers) {
    if (ptr.s > latestSeq) latestSeq = ptr.s;
    if (ptr.e > maxEpoch) maxEpoch = ptr.e;
    if (dedupByKey.has(ptr.k)) {
      dedupByKey.delete(ptr.k);
    }
    dedupByKey.set(ptr.k, ptr);
  }

  const orderedPointers = Array.from(dedupByKey.values());
  const valuesByKey = new Map<string, unknown>();

  if (includeValues && orderedPointers.length > 0) {
    const keys = orderedPointers.map((p) => p.k);
    if (typeof store.batchGet === "function") {
      const batchRes = await store.batchGet(keys);
      for (let i = 0; i < keys.length; i++) {
        const item = batchRes[i];
        if (item?.ok) {
          valuesByKey.set(keys[i]!, item.value);
        }
      }
    } else {
      await Promise.all(
        keys.map(async (k) => {
          try {
            const val = await store.get(k);
            if (val !== undefined) valuesByKey.set(k, val);
          } catch {
            // missing/hard-deleted key
          }
        }),
      );
    }
  }

  const entries: TenantChangeEntry[] = orderedPointers.map((ptr) => {
    const hasVal = valuesByKey.has(ptr.k);
    const val = hasVal ? valuesByKey.get(ptr.k) : undefined;
    const isTomb = ptr.op === "tombstone" || (hasVal && isTombstoneValue(val));
    return {
      key: ptr.k,
      op: isTomb ? "tombstone" : "put",
      seq: ptr.s,
      epoch: ptr.e,
      ts: ptr.t,
      tombstone: isTomb,
      ...(includeValues && hasVal ? { value: val } : {}),
    };
  });

  return {
    schemaVersion: 1,
    stream: `${params.kind}:${params.id}`,
    epoch: maxEpoch,
    afterSeq,
    latestSeq,
    hasMore,
    entries,
  };
}

export interface TenantChangeHint {
  kind: ChangeLogStreamKind;
  id: string;
  seq: number;
  epoch: number;
}

type TenantChangeCommittedListener = (hint: TenantChangeHint) => void;
const tenantChangeCommittedListeners = new Set<TenantChangeCommittedListener>();

export function registerTenantChangeCommittedListener(
  listener: TenantChangeCommittedListener,
): () => void {
  tenantChangeCommittedListeners.add(listener);
  return () => {
    tenantChangeCommittedListeners.delete(listener);
  };
}

function notifyTenantChangeCommitted(hints: readonly TenantChangeHint[]): void {
  if (tenantChangeCommittedListeners.size === 0 || hints.length === 0) return;
  for (const hint of hints) {
    for (const listener of tenantChangeCommittedListeners) {
      try {
        listener(hint);
      } catch {
        // Best-effort realtime wake hint; never disrupt committed storage operations.
      }
    }
  }
}
