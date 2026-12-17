/**
 * Type 6 Physical Carrier: Bounded TTL + LRU Ephemeral Store.
 *
 * Designed for short-lived operational state (deploy job progress, transient
 * locks/leases, UI polling state) that must NEVER pollute authoritative
 * LevelDB storage or trigger full-database scans.
 *
 * Guarantees:
 * - Zero disk / LevelDB writes (in-memory only).
 * - Hard upper bound on entry count (`maxEntries`) with expired-first then LRU eviction.
 * - Per-entry TTL expiration enforced on read and iteration.
 */

export interface EphemeralStoreOptions {
  /** Maximum number of live entries retained in memory. Defaults to 1024. */
  maxEntries?: number;
  /** Default TTL in milliseconds for entries without an explicit per-set TTL. */
  defaultTtlMs: number;
  /** Clock function for deterministic testing. Defaults to `Date.now`. */
  now?: () => number;
}

export interface EphemeralStoreStats {
  size: number;
  maxEntries: number;
  hits: number;
  misses: number;
  evictions: number;
  expirations: number;
}

interface StoredEntry<T> {
  value: T;
  expiresAt: number;
}

export interface EphemeralStore<T> {
  get(key: string): T | undefined;
  set(key: string, value: T, ttlMs?: number): void;
  delete(key: string): boolean;
  has(key: string): boolean;
  values(): T[];
  entries(): Array<[string, T]>;
  prune(): number;
  clear(): void;
  size(): number;
  stats(): EphemeralStoreStats;
}

export function createEphemeralStore<T>(
  options: EphemeralStoreOptions,
): EphemeralStore<T> {
  const maxEntries =
    typeof options.maxEntries === "number" && Number.isFinite(options.maxEntries)
      ? Math.max(1, Math.floor(options.maxEntries))
      : 1024;
  const defaultTtlMs =
    typeof options.defaultTtlMs === "number" && Number.isFinite(options.defaultTtlMs)
      ? Math.max(1, Math.floor(options.defaultTtlMs))
      : 60_000;
  const nowFn = options.now ?? (() => Date.now());

  const map = new Map<string, StoredEntry<T>>();
  let hits = 0;
  let misses = 0;
  let evictions = 0;
  let expirations = 0;

  const isExpired = (entry: StoredEntry<T>, now: number): boolean =>
    entry.expiresAt <= now;

  const prune = (): number => {
    const now = nowFn();
    let removed = 0;
    for (const [key, entry] of map) {
      if (isExpired(entry, now)) {
        map.delete(key);
        removed += 1;
        expirations += 1;
      }
    }
    return removed;
  };

  const evictIfNeeded = () => {
    if (map.size < maxEntries) return;
    prune();
    while (map.size >= maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
      evictions += 1;
    }
  };

  return {
    get(key: string): T | undefined {
      const entry = map.get(key);
      if (!entry) {
        misses += 1;
        return undefined;
      }
      if (isExpired(entry, nowFn())) {
        map.delete(key);
        expirations += 1;
        misses += 1;
        return undefined;
      }
      // Refresh LRU recency by re-inserting at the tail of the Map.
      map.delete(key);
      map.set(key, entry);
      hits += 1;
      return entry.value;
    },

    set(key: string, value: T, ttlMs?: number): void {
      const effectiveTtl =
        typeof ttlMs === "number" && Number.isFinite(ttlMs) && ttlMs > 0
          ? ttlMs
          : defaultTtlMs;
      if (map.has(key)) {
        map.delete(key);
      } else {
        evictIfNeeded();
      }
      map.set(key, {
        value,
        expiresAt: nowFn() + effectiveTtl,
      });
    },

    delete(key: string): boolean {
      return map.delete(key);
    },

    has(key: string): boolean {
      const entry = map.get(key);
      if (!entry) return false;
      if (isExpired(entry, nowFn())) {
        map.delete(key);
        expirations += 1;
        return false;
      }
      return true;
    },

    values(): T[] {
      const now = nowFn();
      const result: T[] = [];
      for (const [key, entry] of map) {
        if (isExpired(entry, now)) {
          map.delete(key);
          expirations += 1;
          continue;
        }
        result.push(entry.value);
      }
      return result;
    },

    entries(): Array<[string, T]> {
      const now = nowFn();
      const result: Array<[string, T]> = [];
      for (const [key, entry] of map) {
        if (isExpired(entry, now)) {
          map.delete(key);
          expirations += 1;
          continue;
        }
        result.push([key, entry.value]);
      }
      return result;
    },

    prune,

    clear(): void {
      map.clear();
    },

    size(): number {
      return map.size;
    },

    stats(): EphemeralStoreStats {
      return {
        size: map.size,
        maxEntries,
        hits,
        misses,
        evictions,
        expirations,
      };
    },
  };
}
