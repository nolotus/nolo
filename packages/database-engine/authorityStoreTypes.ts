export type AuthorityBatchOperation =
  | { type: "put"; key: string; value: unknown }
  | { type: "del"; key: string };

/** Upper bound on keys accepted in a single batchGet call to keep memory bounded. */
export const MAX_AUTHORITY_BATCH_GET_KEYS = 512;

export type AuthorityBatchGetItem =
  | { ok: true; value: unknown }
  | { ok: false; error: { code: string; message: string; retryable?: boolean } };

export type AuthorityIteratorOptions = {
  gt?: string;
  gte?: string;
  lte?: string;
  lt?: string;
  reverse?: boolean;
  /** Maximum entries returned by local authority iterators. Omit for no limit. */
  limit?: number;
  /**
   * 是否返回键。
   * 注意：实测 real level 传 keys: false 时产出 [undefined, value]（key 为 undefined，不是 null；
   * value 照常返回），若同时传 values: false 则产出零条目；
   * memory/sqlite 忽略此字段、始终返回真实 key。
   * 【调用方约束】禁止传入 keys: false；只有 values: false 是三端统一支持且行为一致的。
   */
  keys?: boolean;
  /**
   * 是否返回值。设为 false 时底层跳过读取/解码 value（keys-only 扫描；三端有 conformance 用例覆盖）。
   * level/sqlite/memory 三后端行为一致：产出 [key, undefined]，调用方请按 nullish (== null) 判定。
   */
  values?: boolean;
  /**
   * LevelDB 块缓存填充开关（默认 true）。
   * 长扫描、导出、批量清理等低复读场景可设为 false 避免污染热路径 LRU 缓存；
   * 不支持的后端（sqlite/memory）会安全忽略。
   */
  fillCache?: boolean;
  /**
   * LevelDB iterator 原生批量预取字节上限（默认 16 KiB）。
   * 不支持的后端会安全忽略。
   */
  highWaterMarkBytes?: number;
};

export interface AuthorityBatchWriter {
  put(key: string, value: unknown): void;
  del(key: string): void;
  write(): Promise<void>;
}

/** Conflict never includes the current payload. null expects an absent key. */
export type AuthorityConditionalPutResult = { status: "updated" } | { status: "conflict" };

export const authorityBacking = Symbol("authorityBacking");

/** Optional locking scope hint for `runPublicationBatch`. */
export interface PublicationBatchOptions {
  /**
   * Explicit set of keys read/written inside `runPublicationBatch`.
   * When provided and non-empty, only the corresponding lock stripes are acquired
   * (in ascending order) instead of taking the full-store exclusive barrier.
   */
  lockKeys?: readonly string[];
}

export interface AuthorityStoreCapabilities {
  /** Backed by durable persistent storage (false for in-memory test stores). */
  readonly durable: boolean;
  /** Supports single-transaction atomic multi-key batchWrite on one backing store. */
  readonly atomicBatch: boolean;
}

export interface AuthorityStore {
  /** Stable in-process identity for adapters over the same local backing. */
  readonly [authorityBacking]?: object;
  readonly location?: string;
  readonly status?: string;
  /** Declarative storage capabilities so upper layers never branch on driver names. */
  readonly capabilities?: AuthorityStoreCapabilities;
  /** In-process invalidation token for read-side Legacy App identity indexes. */
  readonly legacyAppRevision?: number;
  open(): Promise<void>;
  close(): Promise<void>;
  /**
   * Schema-free KV payloads.
   * Non-generic overload first so bare `get(key)` stays `Promise<any>`
   * (generic-only `get<T=any>` collapses under expect/NoInfer to `undefined`).
   */
  get(key: string): Promise<any>;
  get<T>(key: string): Promise<T>;
  /** Optional capability: expectedRevision is a nonnegative safe integer; null expects absence.
   * Replacement must be an object with revision = expectedRevision + 1 (1 for absence).
   * Implemented by the local broker owner, not by generic get/put fallback.
   * Compares the payload revision, not an independent storage generation: all writers of
   * revisioned records must advance revisions, never recreate deleted keys, and never
   * reuse an ID. This is NOT delete/recreate ABA-safe. Unconditional writes retain their
   * original semantics and can invalidate these preconditions. A timeout is an unknown
   * outcome, not cancellation; reload before deciding whether to retry.
   */
  conditionalPut?(key: string, expectedRevision: number | null, value: unknown): Promise<AuthorityConditionalPutResult>;
  /** Atomic removal under the same owner write queue; expects an existing revision. */
  conditionalDelete?(key: string, expectedRevision: number): Promise<AuthorityConditionalPutResult>;
  /** Optional batch get capability implemented natively by LevelDB (`getMany`) and broker clients. */
  batchGet?(keys: string[]): Promise<AuthorityBatchGetItem[]>;
  /** Atomically compare KV values (null = absent) and apply the batch. Expected values are JSON records read from this store. */
  compareAndBatch?(checks: ReadonlyArray<readonly [key: string, expected: object | null]>, ops: AuthorityBatchOperation[]): Promise<boolean>;
  /** Local store only: guard a publication read + single batch against intervening writes. */
  runPublicationBatch?<T>(
    task: (store: Pick<AuthorityStore, "get" | "batchGet" | "batchWrite">) => Promise<T>,
    options?: PublicationBatchOptions,
  ): Promise<T>;
  put(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  batchWrite(ops: AuthorityBatchOperation[]): Promise<void>;
  createBatch(): AuthorityBatchWriter;
  iterator(
    options?: AuthorityIteratorOptions
  ): AsyncIterableIterator<[string, unknown]>;
  /** Optional LevelDB range compaction hook to reclaim SSTable space online. */
  compactRange?(start: string, end: string): Promise<void>;
}

/**
 * Returns true when a store supports durable atomic multi-key batch writes.
 *
 * - Real stores declare `capabilities` explicitly: `level` and `sqlite` declare
 *   `{ durable: true, atomicBatch: true }`; `memory` and role-blocked stores
 *   declare `durable: false` and fail closed.
 * - Minimal in-test stub stores that omit `capabilities` remain compatible as
 *   long as they implement `batchWrite`.
 */
export function supportsDurableAtomicBatch(
  store: Pick<AuthorityStore, "capabilities" | "batchWrite"> | null | undefined,
): boolean {
  if (!store || typeof store.batchWrite !== "function") return false;
  if (store.capabilities) {
    return store.capabilities.durable && store.capabilities.atomicBatch;
  }
  return true;
}
