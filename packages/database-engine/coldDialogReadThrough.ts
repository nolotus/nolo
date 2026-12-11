/**
 * Wave 21B — Carrier 5 Opt-In Cold Dialog Read-Through Fallback
 *
 * Strictly gated behind `NOLO_COLD_DIALOG_READ_THROUGH=1` (default OFF).
 * Provides server-only transparent read-through merging between live `state.db`
 * and per-dialog Carrier 5 `.jsonl.gz` cold archives (`coldDialogArchive.ts`):
 *
 *   1. Zero-overhead fast path when disabled or when a dialog has no cold segment.
 *   2. Hot-wins semantics: any live edit OR tombstone in `state.db` always
 *      overrides the archived copy of the same key.
 *   3. Newest-first ordering (`_key` descending) matching `fetchMessages` and
 *      `/rpc/getConvMsgs` streaming projector contracts.
 */

import { isRecord } from "core/isRecord";
import { dialogMessageRange } from "core/db/dialogKey";
import { iterateIteratorBatched, type NextvCapableIterator } from "./batchedIterator";
import { isTombstoneRecord } from "core/db/tombstones";
import {
  listDialogColdArchiveSegments,
  readDialogColdArchiveMessages,
  resolveColdDialogArchiveRoot,
  sanitizeDialogIdForArchive,
} from "./coldDialogArchive";

export function isColdDialogReadThroughEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.NOLO_COLD_DIALOG_READ_THROUGH === "1";
}

export interface ColdDialogReadThroughOptions {
  enabled?: boolean;
  archiveRootDir?: string;
  limit?: number;
  beforeKey?: string | null;
  includeDeleted?: boolean;
  /** Keys known to be tombstoned in hot `state.db` so archived copies stay hidden. */
  hotTombstoneKeys?: ReadonlySet<string>;
}

function isPositiveLimit(limit: number | null | undefined): limit is number {
  return typeof limit === "number" && Number.isFinite(limit) && limit > 0;
}

function safeReadColdDialogRecords(archiveRoot: string, dialogId: string) {
  try {
    sanitizeDialogIdForArchive(dialogId);
  } catch {
    return [];
  }
  const segments = listDialogColdArchiveSegments(archiveRoot, dialogId);
  if (segments.length === 0) return [];
  return readDialogColdArchiveMessages(archiveRoot, dialogId, { verifySha256: true });
}

/**
 * Merges hot `fetchMessages` results (newest-first) with optional Carrier 5 cold
 * archive segments for the same `dialogId`.
 */
export function mergeMessagesWithColdDialogArchive<T extends { _key: string }>(
  hotMessages: T[],
  dialogId: string,
  options: ColdDialogReadThroughOptions = {},
): T[] {
  const enabled = options.enabled ?? isColdDialogReadThroughEnabled();
  if (!enabled) return hotMessages;

  // If caller asked for a bounded newest-first page and hot DB already filled it,
  // cold archive (strictly older keys) cannot displace any returned item.
  const limit = isPositiveLimit(options.limit) ? Math.floor(options.limit) : null;
  if (limit !== null && hotMessages.length >= limit) {
    return hotMessages;
  }

  const archiveRoot = resolveColdDialogArchiveRoot(options.archiveRootDir);
  const coldRecords = safeReadColdDialogRecords(archiveRoot, dialogId);
  if (coldRecords.length === 0) return hotMessages;

  const beforeKey = options.beforeKey ?? null;
  const includeDeleted = options.includeDeleted === true;
  const hotTombstoneKeys = options.hotTombstoneKeys;

  const merged = new Map<string, T>();
  for (const rec of coldRecords) {
    if (beforeKey && rec.key >= beforeKey) continue;
    if (hotTombstoneKeys?.has(rec.key)) continue;
    if (!includeDeleted && isTombstoneRecord(rec.value)) continue;
    if (!(isRecord(rec.value) && rec.value.id && rec.value.createdAt)) continue;
    merged.set(rec.key, { ...(rec.value as unknown as T), _key: rec.key });
  }

  // Hot `state.db` entries always win over archived copies
  for (const msg of hotMessages) {
    merged.set(msg._key, msg);
  }

  const sortedNewestFirst = Array.from(merged.values()).sort((a, b) =>
    a._key > b._key ? -1 : a._key < b._key ? 1 : 0,
  );
  return limit !== null ? sortedNewestFirst.slice(0, limit) : sortedNewestFirst;
}

/**
 * Streaming newest-first `[key, value]` iterator over hot `state.db` followed by
 * Carrier 5 cold archive fallback (when enabled).
 *
 * Yields hot entries first (including tombstones in `seenKeys` so hot deletes
 * suppress archived copies) and never touches disk for cold archives if the
 * consumer breaks early once its budget/limit is satisfied.
 */
export async function* iterateDialogMessagesNewestFirstWithColdFallback(
  db: { iterator: (opts: any) => any },
  dialogId: string,
  options: {
    beforeKey?: string | null;
    enabled?: boolean;
    archiveRootDir?: string;
  } = {},
): AsyncIterableIterator<[string, unknown]> {
  const { start, end } = dialogMessageRange(dialogId);
  const beforeKey = options.beforeKey ?? null;
  const iteratorOptions: Record<string, unknown> = {
    gte: start,
    reverse: true,
    ...(beforeKey ? { lt: beforeKey } : { lte: end }),
  };

  let iterator = db.iterator(iteratorOptions);
  if (iterator && typeof iterator.then === "function") {
    iterator = await iterator;
  }

  const seenKeys = new Set<string>();
  const enabled = options.enabled ?? isColdDialogReadThroughEnabled();

  for await (const [rawKey, value] of iterateIteratorBatched(iterator as NextvCapableIterator, 64)) {
    const key = String(rawKey);
    if (enabled) seenKeys.add(key);
    yield [key, value];
  }

  if (!enabled) return;

  const archiveRoot = resolveColdDialogArchiveRoot(options.archiveRootDir);
  const coldRecords = safeReadColdDialogRecords(archiveRoot, dialogId);
  if (coldRecords.length === 0) return;

  // coldRecords are sorted ascending by key; walk backwards for newest-first order
  for (let i = coldRecords.length - 1; i >= 0; i--) {
    const rec = coldRecords[i]!;
    if (beforeKey && rec.key >= beforeKey) continue;
    if (seenKeys.has(rec.key)) continue;
    yield [rec.key, rec.value];
  }
}
