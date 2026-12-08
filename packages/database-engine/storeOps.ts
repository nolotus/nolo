// Store-level batch read primitive. Pure data layer — no auth, no routing.
// Lives in the public engine surface (moved to engine/ in stage C step 1).

import { asOptionalPositiveFiniteNumber } from "core/optionalPositiveNumber";
import {
  MAX_AUTHORITY_BATCH_GET_KEYS,
  type AuthorityBatchGetItem,
} from "./authorityStoreTypes";

export type StoreGetLike = {
  get(key: string): Promise<unknown>;
  batchGet?(keys: string[]): Promise<AuthorityBatchGetItem[]>;
};

/**
 * Batch-read many keys, preferring native `store.batchGet` (chunked by
 * `MAX_AUTHORITY_BATCH_GET_KEYS`) when available and falling back to
 * in-flight concurrent `store.get` (default unbounded Promise.all).
 * Missing keys are omitted from the map (same as swallow-NotFound per key).
 * Prefer this over N× serial `store.get` in handlers / query subject-ref paths.
 *
 * Auth is still the caller's responsibility — this only removes I/O amplification.
 */
export async function storeGetMany(
  store: StoreGetLike,
  keys: readonly string[],
  options?: { concurrency?: number }
): Promise<Map<string, unknown>> {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    if (typeof key !== "string" || !key || seen.has(key)) continue;
    seen.add(key);
    unique.push(key);
  }

  const out = new Map<string, unknown>();
  if (unique.length === 0) return out;

  if (typeof store.batchGet === "function") {
    for (let offset = 0; offset < unique.length; offset += MAX_AUTHORITY_BATCH_GET_KEYS) {
      const chunk = unique.slice(offset, offset + MAX_AUTHORITY_BATCH_GET_KEYS);
      const items = await store.batchGet(chunk);
      for (let i = 0; i < chunk.length; i++) {
        const item = items[i];
        if (item?.ok) {
          out.set(chunk[i]!, item.value);
        }
      }
    }
    return out;
  }

  const positiveConcurrency = asOptionalPositiveFiniteNumber(
    options?.concurrency,
  );
  const concurrency =
    positiveConcurrency !== undefined
      ? Math.min(Math.floor(positiveConcurrency), unique.length)
      : unique.length;

  let next = 0;
  const worker = async () => {
    while (next < unique.length) {
      const index = next;
      next += 1;
      const key = unique[index];
      try {
        const value = await store.get(key);
        if (value !== undefined) {
          out.set(key, value);
        }
      } catch {
        // miss / not found — omit
      }
    }
  };

  await Promise.all(
    Array.from({ length: concurrency }, () => worker())
  );
  return out;
}