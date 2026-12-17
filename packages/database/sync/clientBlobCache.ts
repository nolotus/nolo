// A2-Thin Phase 5D: Cross-platform 3-Tier Content-Addressed Client Blob Cache.
// - thin-cache (Mobile/Web): strict byte-budget LRU eviction; pinning disallowed (strictly local; never deletes remote)
// - selective-pin (Mac/Linux Desktop): explicit pin/unpin set immune to LRU eviction + LRU for unpinned
// - durable-anchor (Server/NAS): retains all cached blobs without automatic LRU eviction; unpin/prune are no-ops

export type ClientStorageRole = "thin-cache" | "selective-pin" | "durable-anchor";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const DEFAULT_THIN_CACHE_MAX_BYTES = 256 * 1024 * 1024; // 256 MiB
const DEFAULT_SELECTIVE_PIN_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
export const DEFAULT_BLOB_CACHE_INDEX_KEY = "nolo:sync:blob-cache:index:v1";

export interface CachedBlobEntry {
  sha256: string;
  sizeBytes: number;
  mimeType?: string;
  fileName?: string;
  pinned: boolean;
  createdAt: number;
  lastAccessedAt: number;
}

export interface BlobCacheIndexStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
}

export interface LocalBlobBinaryStore {
  has?(sha256: string): boolean | Promise<boolean>;
  get(sha256: string): Uint8Array | null | Promise<Uint8Array | null>;
  put(sha256: string, data: Uint8Array): void | Promise<void>;
  /** Strictly deletes ONLY the local cached copy — never deletes remote server/R2 blobs. */
  deleteLocal(sha256: string): void | Promise<void>;
}

export interface ClientBlobCacheOptions {
  role: ClientStorageRole;
  maxBytes?: number;
  indexStorage: BlobCacheIndexStorage;
  binaryStore: LocalBlobBinaryStore;
  indexKey?: string;
  now?: () => number;
  /** Optional async sha256 verifier (e.g. WebCrypto subtle.digest) returning lowercase 64-hex */
  computeSha256?: (data: Uint8Array) => Promise<string> | string;
}

export interface PutBlobCacheResult {
  cached: boolean;
  reason?: "exceeds_budget" | "sha256_mismatch" | "invalid_sha256";
  evicted: string[];
  evictedBytes: number;
  entry?: CachedBlobEntry;
}

export interface BlobCacheStats {
  role: ClientStorageRole;
  maxBytes: number;
  totalBytes: number;
  pinnedBytes: number;
  unpinnedBytes: number;
  entryCount: number;
  pinnedCount: number;
}

function isValidEntry(raw: unknown): raw is CachedBlobEntry {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  return (
    typeof r.sha256 === "string" &&
    SHA256_HEX_RE.test(r.sha256) &&
    typeof r.sizeBytes === "number" &&
    Number.isSafeInteger(r.sizeBytes) &&
    r.sizeBytes >= 0 &&
    typeof r.pinned === "boolean" &&
    typeof r.createdAt === "number" &&
    Number.isFinite(r.createdAt) &&
    typeof r.lastAccessedAt === "number" &&
    Number.isFinite(r.lastAccessedAt)
  );
}

export class ClientBlobCache {
  private readonly role: ClientStorageRole;
  private readonly maxBytes: number;
  private readonly indexStorage: BlobCacheIndexStorage;
  private readonly binaryStore: LocalBlobBinaryStore;
  private readonly indexKey: string;
  private readonly now: () => number;
  private readonly computeSha256?: (data: Uint8Array) => Promise<string> | string;
  private entries = new Map<string, CachedBlobEntry>();
  private loadPromise: Promise<void> | null = null;
  private opChain: Promise<void> = Promise.resolve();

  constructor(options: ClientBlobCacheOptions) {
    this.role = options.role;
    this.maxBytes =
      options.role === "durable-anchor"
        ? typeof options.maxBytes === "number" && Number.isFinite(options.maxBytes) && options.maxBytes > 0
          ? Math.floor(options.maxBytes)
          : Number.POSITIVE_INFINITY
        : typeof options.maxBytes === "number" && Number.isFinite(options.maxBytes) && options.maxBytes > 0
          ? Math.floor(options.maxBytes)
          : options.role === "thin-cache"
            ? DEFAULT_THIN_CACHE_MAX_BYTES
            : DEFAULT_SELECTIVE_PIN_MAX_BYTES;
    this.indexStorage = options.indexStorage;
    this.binaryStore = options.binaryStore;
    this.indexKey = options.indexKey ?? DEFAULT_BLOB_CACHE_INDEX_KEY;
    this.now = options.now ?? Date.now;
    this.computeSha256 = options.computeSha256;
  }

  private ensureLoaded(): Promise<void> {
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        try {
          const raw = await this.indexStorage.getItem(this.indexKey);
          if (!raw) return;
          const parsed = JSON.parse(raw);
          if (!Array.isArray(parsed)) return;
          for (const item of parsed) {
            if (isValidEntry(item)) {
              const normalizedPinned =
                this.role === "thin-cache"
                  ? false
                  : this.role === "durable-anchor"
                    ? true
                    : item.pinned;
              this.entries.set(item.sha256, { ...item, pinned: normalizedPinned });
            }
          }
        } catch {
          this.entries.clear();
        }
      })();
    }
    return this.loadPromise;
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opChain.then(async () => {
      await this.ensureLoaded();
      return fn();
    });
    this.opChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async persistIndex(): Promise<void> {
    await this.indexStorage.setItem(
      this.indexKey,
      JSON.stringify(Array.from(this.entries.values())),
    );
  }

  async getStats(): Promise<BlobCacheStats> {
    await this.ensureLoaded();
    let totalBytes = 0;
    let pinnedBytes = 0;
    let pinnedCount = 0;
    for (const e of this.entries.values()) {
      totalBytes += e.sizeBytes;
      if (e.pinned) {
        pinnedBytes += e.sizeBytes;
        pinnedCount += 1;
      }
    }
    return {
      role: this.role,
      maxBytes: this.maxBytes,
      totalBytes,
      pinnedBytes,
      unpinnedBytes: totalBytes - pinnedBytes,
      entryCount: this.entries.size,
      pinnedCount,
    };
  }

  async listEntries(): Promise<CachedBlobEntry[]> {
    await this.ensureLoaded();
    return Array.from(this.entries.values())
      .sort((a, b) => b.lastAccessedAt - a.lastAccessedAt)
      .map((e) => ({ ...e }));
  }

  async get(sha256: string): Promise<Uint8Array | null> {
    const sha = sha256.toLowerCase();
    if (!SHA256_HEX_RE.test(sha)) return null;
    return this.serialize(async () => {
      const entry = this.entries.get(sha);
      if (!entry) return null;
      const data = await this.binaryStore.get(sha);
      if (!data) {
        this.entries.delete(sha);
        await this.persistIndex();
        return null;
      }
      entry.lastAccessedAt = this.now();
      await this.persistIndex();
      return data;
    });
  }

  async put(params: {
    sha256: string;
    data: Uint8Array;
    mimeType?: string;
    fileName?: string;
    pin?: boolean;
  }): Promise<PutBlobCacheResult> {
    const sha = params.sha256.toLowerCase();
    if (!SHA256_HEX_RE.test(sha)) {
      return { cached: false, reason: "invalid_sha256", evicted: [], evictedBytes: 0 };
    }
    if (this.computeSha256) {
      const actual = (await this.computeSha256(params.data)).toLowerCase();
      if (actual !== sha) {
        return { cached: false, reason: "sha256_mismatch", evicted: [], evictedBytes: 0 };
      }
    }

    return this.serialize(async () => {
      const sizeBytes = params.data.byteLength;
      const existing = this.entries.get(sha);
      const pinned =
        this.role === "durable-anchor"
          ? true
          : this.role === "thin-cache"
            ? false
            : params.pin === true
              ? true
              : existing?.pinned ?? false;

      const evicted: string[] = [];
      let evictedBytes = 0;

      if (this.role !== "durable-anchor") {
        let currentTotal = 0;
        let pinnedTotal = 0;
        for (const e of this.entries.values()) {
          if (e.sha256 === sha) continue;
          currentTotal += e.sizeBytes;
          if (e.pinned) pinnedTotal += e.sizeBytes;
        }

        if (!pinned && pinnedTotal + sizeBytes > this.maxBytes) {
          return { cached: false, reason: "exceeds_budget", evicted: [], evictedBytes: 0 };
        }

        if (currentTotal + sizeBytes > this.maxBytes) {
          const candidates = Array.from(this.entries.values())
            .filter((e) => !e.pinned && e.sha256 !== sha)
            .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);

          let evictionCompleted = false;
          try {
            for (const cand of candidates) {
              if (currentTotal + sizeBytes <= this.maxBytes) break;
              await this.binaryStore.deleteLocal(cand.sha256);
              this.entries.delete(cand.sha256);
              currentTotal -= cand.sizeBytes;
              evicted.push(cand.sha256);
              evictedBytes += cand.sizeBytes;
            }
            evictionCompleted = true;
          } finally {
            if (!evictionCompleted && evicted.length > 0) {
              await this.persistIndex();
            }
          }
        }
      }

      let putSucceeded = false;
      try {
        await this.binaryStore.put(sha, params.data);
        putSucceeded = true;
      } finally {
        if (!putSucceeded && evicted.length > 0) {
          await this.persistIndex();
        }
      }

      const ts = this.now();
      const mimeType = params.mimeType ?? existing?.mimeType;
      const fileName = params.fileName ?? existing?.fileName;
      const entry: CachedBlobEntry = {
        sha256: sha,
        sizeBytes,
        ...(mimeType ? { mimeType } : {}),
        ...(fileName ? { fileName } : {}),
        pinned,
        createdAt: existing?.createdAt ?? ts,
        lastAccessedAt: ts,
      };
      this.entries.set(sha, entry);
      await this.persistIndex();
      return { cached: true, evicted, evictedBytes, entry: { ...entry } };
    });
  }

  async pin(sha256: string): Promise<boolean> {
    if (this.role === "thin-cache") return false;
    const sha = sha256.toLowerCase();
    if (!SHA256_HEX_RE.test(sha)) return false;
    return this.serialize(async () => {
      const entry = this.entries.get(sha);
      if (!entry) return false;
      if (!entry.pinned) {
        entry.pinned = true;
        entry.lastAccessedAt = this.now();
        await this.persistIndex();
      }
      return true;
    });
  }

  async unpin(sha256: string): Promise<{ unpinned: boolean; evicted: string[]; evictedBytes: number }> {
    if (this.role === "durable-anchor") {
      return { unpinned: false, evicted: [], evictedBytes: 0 };
    }
    const sha = sha256.toLowerCase();
    if (!SHA256_HEX_RE.test(sha)) {
      return { unpinned: false, evicted: [], evictedBytes: 0 };
    }
    return this.serialize(async () => {
      const entry = this.entries.get(sha);
      if (!entry) return { unpinned: false, evicted: [], evictedBytes: 0 };
      entry.pinned = false;
      entry.lastAccessedAt = this.now();
      const prune = await this.pruneToBudgetUnlocked(this.maxBytes);
      await this.persistIndex();
      return { unpinned: true, ...prune };
    });
  }

  private async pruneToBudgetUnlocked(
    targetBytes: number,
  ): Promise<{ evicted: string[]; evictedBytes: number }> {
    if (this.role === "durable-anchor") return { evicted: [], evictedBytes: 0 };
    if (!Number.isFinite(targetBytes) || targetBytes < 0) return { evicted: [], evictedBytes: 0 };

    let total = 0;
    for (const e of this.entries.values()) total += e.sizeBytes;
    const evicted: string[] = [];
    let evictedBytes = 0;
    if (total <= targetBytes) return { evicted, evictedBytes };

    const candidates = Array.from(this.entries.values())
      .filter((e) => !e.pinned)
      .sort((a, b) => a.lastAccessedAt - b.lastAccessedAt);

    try {
      for (const cand of candidates) {
        if (total <= targetBytes) break;
        await this.binaryStore.deleteLocal(cand.sha256);
        this.entries.delete(cand.sha256);
        total -= cand.sizeBytes;
        evicted.push(cand.sha256);
        evictedBytes += cand.sizeBytes;
      }
    } finally {
      if (evicted.length > 0) {
        await this.persistIndex();
      }
    }
    return { evicted, evictedBytes };
  }

  async pruneToBudget(targetBytes: number = this.maxBytes): Promise<{ evicted: string[]; evictedBytes: number }> {
    return this.serialize(() => this.pruneToBudgetUnlocked(targetBytes));
  }

  async wipeAllLocal(): Promise<number> {
    return this.serialize(async () => {
      let deletedCount = 0;
      const shas = Array.from(this.entries.keys());
      try {
        for (const sha of shas) {
          await this.binaryStore.deleteLocal(sha);
          this.entries.delete(sha);
          deletedCount += 1;
        }
      } finally {
        if (deletedCount > 0) {
          await this.persistIndex();
        }
      }
      return deletedCount;
    });
  }
}
