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
import { registerColdDialogReadThroughRuntime } from "./coldDialogReadThroughBridge";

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

export function safeReadColdDialogRecords(archiveRoot: string, dialogId: string) {
  try {
    sanitizeDialogIdForArchive(dialogId);
  } catch {
    return [];
  }
  const segments = listDialogColdArchiveSegments(archiveRoot, dialogId);
  if (segments.length === 0) return [];
  return readDialogColdArchiveMessages(archiveRoot, dialogId, { verifySha256: true });
}

export function readColdDialogArchiveRecordMap(
  dialogId: string,
  options: { enabled?: boolean; archiveRootDir?: string } = {},
): Map<string, Record<string, unknown>> {
  const result = new Map<string, Record<string, unknown>>();
  const enabled = options.enabled ?? isColdDialogReadThroughEnabled();
  if (!enabled) return result;
  const archiveRoot = resolveColdDialogArchiveRoot(options.archiveRootDir);
  const records = safeReadColdDialogRecords(archiveRoot, dialogId);
  for (const rec of records) {
    if (isRecord(rec.value)) {
      result.set(rec.key, rec.value);
    }
  }
  return result;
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

  const archiveRoot = resolveColdDialogArchiveRoot(options.archiveRootDir);
  const coldRecords = safeReadColdDialogRecords(archiveRoot, dialogId);
  const limit = isPositiveLimit(options.limit) ? Math.floor(options.limit) : null;
  if (coldRecords.length === 0) {
    return limit !== null && hotMessages.length > limit
      ? hotMessages.slice(0, limit)
      : hotMessages;
  }

  const beforeKey = options.beforeKey ?? null;
  let coldMaxKey: string | null = null;
  for (let i = coldRecords.length - 1; i >= 0; i -= 1) {
    const k = coldRecords[i]!.key;
    if (beforeKey && k >= beforeKey) continue;
    coldMaxKey = k;
    break;
  }
  if (coldMaxKey === null) {
    return limit !== null && hotMessages.length > limit
      ? hotMessages.slice(0, limit)
      : hotMessages;
  }

  // Only short-circuit when all top-`limit` hot keys are strictly newer than
  // the newest cold record in `< beforeKey`. Edited cold messages written back
  // to hot DB break key monotonicity and require merging.
  if (
    limit !== null &&
    hotMessages.length >= limit &&
    hotMessages[limit - 1]!._key > coldMaxKey
  ) {
    return hotMessages.length === limit ? hotMessages : hotMessages.slice(0, limit);
  }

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

  const enabled = options.enabled ?? isColdDialogReadThroughEnabled();
  const coldRecords = enabled
    ? safeReadColdDialogRecords(resolveColdDialogArchiveRoot(options.archiveRootDir), dialogId)
    : [];

  let iterator = db.iterator(iteratorOptions);
  if (iterator && typeof iterator.then === "function") {
    iterator = await iterator;
  }

  if (coldRecords.length === 0) {
    for await (const [rawKey, value] of iterateIteratorBatched(iterator as NextvCapableIterator, 64)) {
      yield [String(rawKey), value];
    }
    return;
  }

  let coldIdx = coldRecords.length - 1;
  while (coldIdx >= 0 && beforeKey && coldRecords[coldIdx]!.key >= beforeKey) {
    coldIdx -= 1;
  }

  const hotGen = iterateIteratorBatched(iterator as NextvCapableIterator, 64);
  const readNextHot = async (): Promise<[string, unknown] | null> => {
    const step = await hotGen.next();
    if (step.done) return null;
    return [String(step.value[0]), step.value[1]];
  };

  try {
    let nextHot = await readNextHot();
    while (nextHot !== null || coldIdx >= 0) {
      const coldRec = coldIdx >= 0 ? coldRecords[coldIdx]! : null;
      if (nextHot !== null && (coldRec === null || nextHot[0] > coldRec.key)) {
        yield nextHot;
        nextHot = await readNextHot();
      } else if (nextHot !== null && coldRec !== null && nextHot[0] === coldRec.key) {
        // Hot-wins: live hot edit or hot tombstone suppresses the archived copy.
        yield nextHot;
        nextHot = await readNextHot();
        coldIdx -= 1;
      } else if (coldRec !== null) {
        yield [coldRec.key, coldRec.value];
        coldIdx -= 1;
      }
    }
  } finally {
    await hotGen.return?.();
  }
}

registerColdDialogReadThroughRuntime({
  isColdDialogReadThroughEnabled,
  readColdDialogArchiveRecordMap,
  iterateDialogMessagesNewestFirstWithColdFallback,
});
