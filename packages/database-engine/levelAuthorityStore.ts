import { authorityBacking, MAX_AUTHORITY_BATCH_GET_KEYS } from "./authorityStoreTypes";
import { batchGetViaSingleGet } from "./batchedIterator";
import { createRequire } from "node:module";

type LevelCtor = new (location: string, options: Record<string, unknown>) => unknown;
let cachedLevelCtor: LevelCtor | null = null;

function loadLevelCtor(): LevelCtor {
  if (!cachedLevelCtor) {
    const req = createRequire(import.meta.url);
    const mod = req("level") as { Level?: LevelCtor };
    if (typeof mod?.Level !== "function") {
      throw new Error("LEVEL_PACKAGE_UNAVAILABLE: optional 'level' package is not installed");
    }
    cachedLevelCtor = mod.Level;
  }
  return cachedLevelCtor;
}

import type {
  AuthorityBatchGetItem,
  AuthorityBatchOperation,
  AuthorityBatchWriter,
  AuthorityIteratorOptions,
  AuthorityStore,
} from "./authorityStoreTypes";

export const safeJsonEncoding = {
  name: "safe-json",
  format: "utf8" as const,
  encode: (data: any) => JSON.stringify(data),
  decode: (data: string) => {
    try {
      return JSON.parse(data);
    } catch {
      console.warn("[LevelDB] Corrupted value:", data?.substring?.(0, 60));
      return null;
    }
  },
};

/**
 * Verified ClassicLevel open/tuning options supported by `classic-level`.
 * Never includes guessed or unsupported flags.
 */
export interface LevelAuthorityStoreOptions {
  /** LRU block cache size in bytes (ClassicLevel default: 8 MiB). */
  cacheSize?: number;
  /** Memtable write buffer size in bytes (ClassicLevel default: 4 MiB). */
  writeBufferSize?: number;
  /** SSTable block size in bytes (ClassicLevel default: 4096). */
  blockSize?: number;
  /** Snappy compression enabled (ClassicLevel default: true). */
  compression?: boolean;
  /** Max open file descriptors (ClassicLevel default: 1000). */
  maxOpenFiles?: number;
}

type LevelBatchWriterLike = {
  put(key: string, value: unknown): void;
  del(key: string): void;
  write(): Promise<void>;
};

/** Minimal Level-compatible surface; keep loose so real `level` package instances assign. */
type LevelLike = {
  readonly location?: string;
  readonly status?: string;
  open(): Promise<void>;
  close(): Promise<void>;
  get(key: string): Promise<unknown>;
  getMany?(keys: string[], options?: { fillCache?: boolean }): Promise<unknown[]>;
  put(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  batch(ops?: AuthorityBatchOperation[]): Promise<void> | LevelBatchWriterLike | unknown;
  /**
   * 注意：此处 [string, unknown] 类型仅在 keys !== false 时成立。
   * 实测传 keys: false 时 real Level 产出 [undefined, unknown]（key 为 undefined，不是 null；
   * value 照常返回），若同时传 values: false 则产出零条目。
   * 调用方禁止传 keys: false（见 AuthorityIteratorOptions 注释）。
   */
  iterator(options?: AuthorityIteratorOptions): AsyncIterable<[string, unknown]>;
};

export function createLevelAuthorityStore(
  source: string | LevelLike,
  openOptions?: LevelAuthorityStoreOptions,
): AuthorityStore {
  const levelDb: LevelLike = typeof source === "string"
    ? (new (loadLevelCtor())(source, {
        valueEncoding: safeJsonEncoding,
        ...(openOptions?.cacheSize !== undefined ? { cacheSize: openOptions.cacheSize } : {}),
        ...(openOptions?.writeBufferSize !== undefined ? { writeBufferSize: openOptions.writeBufferSize } : {}),
        ...(openOptions?.blockSize !== undefined ? { blockSize: openOptions.blockSize } : {}),
        ...(openOptions?.compression !== undefined ? { compression: openOptions.compression } : {}),
        ...(openOptions?.maxOpenFiles !== undefined ? { maxOpenFiles: openOptions.maxOpenFiles } : {}),
      } as any) as unknown as LevelLike)
    : source;

  const writeBatchOps = async (ops: AuthorityBatchOperation[]) => {
    const result: unknown = levelDb.batch(ops);
    if (result && typeof (result as { then?: unknown }).then === "function") {
      await (result as Promise<void>);
      return;
    }
    if (result && typeof (result as LevelBatchWriterLike).write === "function") {
      const writer = result as LevelBatchWriterLike;
      for (const op of ops) {
        if (op.type === "put") {
          writer.put(op.key, op.value);
        } else {
          writer.del(op.key);
        }
      }
      await writer.write();
      return;
    }
    throw new Error("Level backing does not support batch writes");
  };

  /**
   * Native `getMany` batch read preserving:
   * - exact input ordering & duplicate keys (deduplicated before hitting LevelDB)
   * - missing key (`undefined`) -> `{ ok: false, error: { code: "NOT_FOUND", message: "Key not found" } }`
   * - JSON `null` -> `{ ok: true, value: null }`
   * - bounded chunking (`MAX_AUTHORITY_BATCH_GET_KEYS`)
   */
  const batchGet = async (keys: string[]): Promise<AuthorityBatchGetItem[]> => {
    if (!Array.isArray(keys)) {
      throw new Error("batchGet keys must be an array");
    }
    if (keys.length === 0) return [];
    if (keys.length > MAX_AUTHORITY_BATCH_GET_KEYS) {
      throw new Error(`batchGet exceeds maximum batch size (${MAX_AUTHORITY_BATCH_GET_KEYS})`);
    }

    const uniqueKeys: string[] = [];
    const keyToIdx = new Map<string, number>();
    for (const key of keys) {
      if (typeof key !== "string") {
        throw new Error("batchGet keys must be strings");
      }
      if (!keyToIdx.has(key)) {
        keyToIdx.set(key, uniqueKeys.length);
        uniqueKeys.push(key);
      }
    }

    if (typeof levelDb.getMany === "function") {
      const rawValues = await levelDb.getMany(uniqueKeys);
      const uniqueItems: AuthorityBatchGetItem[] = rawValues.map((value) =>
        value === undefined
          ? { ok: false, error: { code: "NOT_FOUND", message: "Key not found" } }
          : { ok: true, value },
      );
      return keys.map((k) => uniqueItems[keyToIdx.get(k)!]);
    }

    // Compatible fallback for mock LevelLike objects without getMany
    return batchGetViaSingleGet((key) => levelDb.get(key), keys);
  };

  return {
    [authorityBacking]: levelDb,
    capabilities: { durable: true, atomicBatch: true },
    get location() {
      return levelDb.location;
    },
    get status() {
      return (levelDb as any).status;
    },
    async open() {
      await levelDb.open();
    },
    async close() {
      await levelDb.close();
    },
    async get(key: string): Promise<any> {
      return levelDb.get(key);
    },
    batchGet,
    async put(key: string, value: unknown) {
      await levelDb.put(key, value);
    },
    async del(key: string) {
      await levelDb.del(key);
    },
    async batchWrite(ops: AuthorityBatchOperation[]) {
      await writeBatchOps(ops);
    },
    createBatch(): AuthorityBatchWriter {
      const batch = levelDb.batch() as LevelBatchWriterLike;
      return {
        put(key: string, value: unknown) {
          batch.put(key, value);
        },
        del(key: string) {
          batch.del(key);
        },
        async write() {
          await batch.write();
        },
      };
    },
    iterator(options: AuthorityIteratorOptions = {}) {
      return levelDb.iterator(options) as AsyncIterableIterator<[string, unknown]>;
    },
    ...(typeof (levelDb as { compactRange?: unknown }).compactRange === "function"
      ? {
          compactRange(start: string, end: string): Promise<void> {
            return (
              levelDb as unknown as { compactRange(s: string, e: string): Promise<void> }
            ).compactRange(start, end);
          },
        }
      : {}),
  };
}
