import type { AuthorityBatchGetItem, AuthorityIteratorOptions, AuthorityStore } from "./authorityStoreTypes";
import { MAX_AUTHORITY_BATCH_GET_KEYS } from "./authorityStoreTypes";

export type NextvCapableIterator = AsyncIterableIterator<[string, unknown]> & {
  nextv?: (size: number) => Promise<Array<[string, unknown]>>;
  close?: () => Promise<void> | void;
};

/**
 * Pulls up to `maxEntries` from an AuthorityStore iterator using native `nextv`
 * when available (reducing N-API & Promise crossings on ClassicLevel), while
 * falling back cleanly to `for await` on backends without `nextv`.
 *
 * Supports a dynamic `batchSize` callback so paginated callers can shrink the
 * pull window to the exact remaining page need and avoid over-fetching.
 *
 * Always closes the iterator in `finally` to avoid leaking LevelDB snapshots.
 */
export async function readIteratorWindow(
  iterator: NextvCapableIterator,
  options: {
    batchSize?: number | (() => number);
    maxEntries?: number;
    onBatch: (entries: Array<[string, unknown]>) => Promise<boolean | void> | boolean | void;
  },
): Promise<void> {
  const resolveBatchSize = () => {
    const raw = typeof options.batchSize === "function" ? options.batchSize() : (options.batchSize ?? 64);
    if (typeof raw !== "number" || !Number.isFinite(raw)) return 64;
    return Math.max(1, Math.min(Math.trunc(raw), 512));
  };
  const rawMaxEntries = options.maxEntries;
  const maxEntries =
    rawMaxEntries === undefined
      ? Number.POSITIVE_INFINITY
      : typeof rawMaxEntries === "number" && !Number.isNaN(rawMaxEntries)
        ? (Number.isFinite(rawMaxEntries) ? Math.floor(rawMaxEntries) : rawMaxEntries)
        : 0;
  let emitted = 0;
  let usedForAwait = false;

  try {
    if (maxEntries <= 0) return;

    if (typeof iterator.nextv === "function") {
      while (emitted < maxEntries) {
        const batchSize = resolveBatchSize();
        const remaining = Number.isFinite(maxEntries) ? Math.min(batchSize, maxEntries - emitted) : batchSize;
        if (remaining <= 0) break;
        const chunk = await iterator.nextv(remaining);
        if (!chunk || chunk.length === 0) break;
        emitted += chunk.length;
        const keepGoing = await options.onBatch(chunk);
        if (keepGoing === false) break;
      }
      return;
    }

    let buffer: Array<[string, unknown]> = [];
    usedForAwait = true;
    for await (const entry of iterator) {
      buffer.push(entry);
      emitted += 1;
      const batchSize = resolveBatchSize();
      if (buffer.length >= batchSize || emitted >= maxEntries) {
        const chunk = buffer;
        buffer = [];
        const keepGoing = await options.onBatch(chunk);
        if (keepGoing === false || emitted >= maxEntries) break;
      }
    }
    if (buffer.length > 0 && emitted <= maxEntries) {
      await options.onBatch(buffer);
    }
  } finally {
    if (typeof iterator.close === "function") {
      await iterator.close();
    } else if (!usedForAwait && typeof (iterator as AsyncIterableIterator<[string, unknown]>).return === "function") {
      await (iterator as AsyncIterableIterator<[string, unknown]>).return?.();
    }
  }
}

/**
 * Streaming generator wrapper that pulls `nextv(batchSize)` chunks when supported
 * by the underlying iterator (e.g. ClassicLevel), falling back cleanly to `for await`,
 * and always closing the iterator in `finally` even on early consumer break.
 */
export async function* iterateIteratorBatched(
  iterator: NextvCapableIterator,
  batchSize = 256,
): AsyncIterableIterator<[string, unknown]> {
  const size =
    typeof batchSize === "number" && Number.isFinite(batchSize)
      ? Math.max(1, Math.min(Math.trunc(batchSize), 512))
      : 256;
  let usedForAwait = false;
  try {
    if (typeof iterator.nextv === "function") {
      while (true) {
        const chunk = await iterator.nextv(size);
        if (!chunk || chunk.length === 0) break;
        for (let i = 0; i < chunk.length; i++) {
          yield chunk[i]!;
        }
      }
      return;
    }
    usedForAwait = true;
    for await (const entry of iterator) {
      yield entry;
    }
  } finally {
    if (typeof iterator.close === "function") {
      await iterator.close();
    } else if (!usedForAwait && typeof iterator.return === "function") {
      await iterator.return();
    }
  }
}

/**
 * Deduplicating, bounded fallback for `get()`-only stores (reused by both
 * `batchGetValues` and `createLevelAuthorityStore` when a custom mock LevelLike
 * lacks `getMany`). Chunks by `MAX_AUTHORITY_BATCH_GET_KEYS` to bound memory.
 */
export async function batchGetViaSingleGet(
  get: (key: string) => Promise<unknown>,
  keys: readonly string[],
): Promise<AuthorityBatchGetItem[]> {
  if (keys.length === 0) return [];
  const out: AuthorityBatchGetItem[] = [];
  for (let offset = 0; offset < keys.length; offset += MAX_AUTHORITY_BATCH_GET_KEYS) {
    const slice = keys.slice(offset, offset + MAX_AUTHORITY_BATCH_GET_KEYS);
    const uniqueKeys: string[] = [];
    const keyToIdx = new Map<string, number>();
    for (const k of slice) {
      if (!keyToIdx.has(k)) {
        keyToIdx.set(k, uniqueKeys.length);
        uniqueKeys.push(k);
      }
    }
    const uniqueResults = await Promise.all(
      uniqueKeys.map(async (key): Promise<AuthorityBatchGetItem> => {
        try {
          const value = await get(key);
          if (value === undefined) {
            return { ok: false, error: { code: "NOT_FOUND", message: "Key not found" } };
          }
          return { ok: true, value };
        } catch (error: any) {
          const isNotFound =
            error?.notFound === true ||
            error?.code === "LEVEL_NOT_FOUND" ||
            error?.code === "LEVEL_NOT_FOUND_ERROR" ||
            error?.code === "NOT_FOUND" ||
            error?.name === "NotFoundError" ||
            error?.message === "NotFound";
          return {
            ok: false,
            error: {
              code: isNotFound ? "NOT_FOUND" : (typeof error?.code === "string" ? error.code : "STORAGE_ERROR"),
              message: error instanceof Error ? error.message : String(error),
            },
          };
        }
      }),
    );
    for (const k of slice) {
      out.push(uniqueResults[keyToIdx.get(k)!]);
    }
  }
  return out;
}

/**
 * Convenience helper for callers that may receive either a store with native `batchGet`
 * (LevelDB `getMany`, Broker client, wrapped PublicationBatch) or a plain `get`-only store.
 * Preserves input order, deduplicates duplicate keys, and enforces `MAX_AUTHORITY_BATCH_GET_KEYS`
 * chunking so memory stays bounded.
 */
export async function batchGetValues(
  store: Pick<AuthorityStore, "get" | "batchGet">,
  keys: readonly string[],
): Promise<AuthorityBatchGetItem[]> {
  if (keys.length === 0) return [];
  if (typeof store.batchGet === "function" && keys.length <= MAX_AUTHORITY_BATCH_GET_KEYS) {
    return store.batchGet([...keys]);
  }
  if (typeof store.batchGet === "function") {
    const out: AuthorityBatchGetItem[] = [];
    for (let i = 0; i < keys.length; i += MAX_AUTHORITY_BATCH_GET_KEYS) {
      const chunk = keys.slice(i, i + MAX_AUTHORITY_BATCH_GET_KEYS);
      const part = await store.batchGet(chunk);
      for (const item of part) out.push(item);
    }
    return out;
  }

  return batchGetViaSingleGet((key) => store.get(key), keys);
}

export function createBatchedStoreIterator(
  store: Pick<AuthorityStore, "iterator">,
  options: AuthorityIteratorOptions,
): NextvCapableIterator {
  return store.iterator(options) as NextvCapableIterator;
}

/**
 * Fetches multiple keys into a Map via native `batchGet` (LevelDB `getMany`),
 * chunked by `MAX_AUTHORITY_BATCH_GET_KEYS` with `get()` fallback.
 * Missing keys (`NOT_FOUND`) are omitted; non-NotFound I/O errors fail closed.
 */
export async function batchGetOptionalMap(
  store: Pick<AuthorityStore, "get" | "batchGet">,
  keys: readonly string[],
): Promise<Map<string, unknown>> {
  const out = new Map<string, unknown>();
  if (keys.length === 0) return out;
  const items = await batchGetValues(store, keys);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const item = items[i];
    if (item?.ok) {
      out.set(key, item.value);
    } else if (item && item.error?.code !== "NOT_FOUND") {
      const err = new Error(item.error?.message || `Failed to read key ${key}`) as Error & {
        code?: string;
      };
      if (item.error?.code) err.code = item.error.code;
      throw err;
    }
  }
  return out;
}
