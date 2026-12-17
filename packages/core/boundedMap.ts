/**
 * Zero-dependency memory-bounded data structures for long-lived server processes:
 * - `BoundedLruMap<K, V>`: O(1) LRU cache with hard `maxEntries` cap and optional `ttlMs`.
 * - `KeyedAsyncLock`: per-key mutual exclusion that automatically evicts idle keys
 *   when the last queued task settles, preventing unbounded lock-map growth.
 */

export interface BoundedLruMapOptions {
  maxEntries: number;
  ttlMs?: number;
  now?: () => number;
}

interface LruEntry<V> {
  value: V;
  expiresAt: number;
}

export class BoundedLruMap<K, V> {
  private readonly store = new Map<K, LruEntry<V>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private expiringCount = 0;

  constructor(options: BoundedLruMapOptions) {
    if (!Number.isInteger(options.maxEntries) || options.maxEntries <= 0) {
      throw new RangeError(`BoundedLruMap maxEntries must be a positive integer, got ${options.maxEntries}`);
    }
    this.maxEntries = options.maxEntries;
    this.ttlMs = options.ttlMs ?? 0;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.store.size;
  }

  private removeEntry(key: K, entry: LruEntry<V>): void {
    if (entry.expiresAt > 0) this.expiringCount -= 1;
    this.store.delete(key);
  }

  has(key: K): boolean {
    const entry = this.store.get(key);
    if (!entry) return false;
    if (entry.expiresAt > 0 && this.now() > entry.expiresAt) {
      this.removeEntry(key, entry);
      return false;
    }
    return true;
  }

  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt > 0 && this.now() > entry.expiresAt) {
      this.removeEntry(key, entry);
      return undefined;
    }
    // Refresh LRU recency in O(1) using Map insertion order.
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V, ttlMsOverride?: number): this {
    const effectiveTtl = ttlMsOverride ?? this.ttlMs;
    const expiresAt = effectiveTtl > 0 ? this.now() + effectiveTtl : 0;
    const existing = this.store.get(key);
    if (existing) {
      this.removeEntry(key, existing);
    } else if (this.store.size >= this.maxEntries) {
      const oldest = this.store.entries().next();
      if (!oldest.done) {
        this.removeEntry(oldest.value[0], oldest.value[1]);
      }
    }
    if (expiresAt > 0) this.expiringCount += 1;
    this.store.set(key, { value, expiresAt });
    return this;
  }

  delete(key: K): boolean {
    const existing = this.store.get(key);
    if (!existing) return false;
    this.removeEntry(key, existing);
    return true;
  }

  clear(): void {
    this.store.clear();
    this.expiringCount = 0;
  }

  evictExpired(): number {
    if (this.expiringCount <= 0) return 0;
    const now = this.now();
    let evicted = 0;
    for (const [k, entry] of this.store) {
      if (entry.expiresAt > 0 && now > entry.expiresAt) {
        this.removeEntry(k, entry);
        evicted += 1;
      }
    }
    return evicted;
  }
}

/**
 * Per-key async mutual exclusion pool that automatically cleans up idle keys
 * so long-running processes never accumulate stale locks.
 */
export class KeyedAsyncLock {
  private readonly tails = new Map<string, Promise<void>>();

  get activeKeyCount(): number {
    return this.tails.size;
  }

  async runExclusive<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.tails.set(key, chained);

    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === chained) {
        this.tails.delete(key);
      }
    }
  }
}

/**
 * Zero-dependency async Mutex drop-in replacement for `async-mutex`.
 * Supports `runExclusive`, `acquire`, `isLocked`, and `waitForUnlock`.
 */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();
  private pendingCount = 0;

  isLocked(): boolean {
    return this.pendingCount > 0;
  }

  waitForUnlock(): Promise<void> {
    return this.tail;
  }

  async acquire(): Promise<() => void> {
    this.pendingCount += 1;
    const previous = this.tail;
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = () => {
        this.pendingCount -= 1;
        resolve();
      };
    });
    this.tail = previous.then(() => next);
    await previous;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      release();
    };
  }

  async runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    const release = await this.acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
