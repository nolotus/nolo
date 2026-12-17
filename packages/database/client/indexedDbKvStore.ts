// packages/database/client/indexedDbKvStore.ts
// Zero-dependency IndexedDB KV store with browser-level@3 wire compatibility
// and an in-memory sorted-key fallback for non-browser (Bun/Node) runtimes.

export type KvStoreStatus = "opening" | "open" | "closing" | "closed";

export interface KvIteratorOptions {
  gte?: string;
  gt?: string;
  lte?: string;
  lt?: string;
  reverse?: boolean;
  limit?: number;
  keys?: boolean;
  values?: boolean;
  /** Accepted for LevelDB caller compatibility; no-op in IndexedDB/Memory. */
  fillCache?: boolean;
}

export interface KvBatchOperation<V = any> {
  type: "put" | "del";
  key: string;
  value?: V;
}

export interface KvIterator<V = any> extends AsyncIterableIterator<[string, V]> {
  nextv(size: number): Promise<Array<[string, V]>>;
  all(): Promise<Array<[string, V]>>;
  close(): Promise<void>;
}

export interface KvSubIterator<T = any> extends AsyncIterableIterator<T> {
  all(): Promise<T[]>;
  close(): Promise<void>;
}

export interface KvSublevelOptions {
  valueEncoding?: "json" | "utf8";
  separator?: string;
}

export interface ClientKvStore<V = any> {
  readonly location: string;
  readonly status: KvStoreStatus;
  open(): Promise<void>;
  close(): Promise<void>;
  get(key: string): Promise<V>;
  getMany(keys: readonly string[]): Promise<Array<V | undefined>>;
  put(key: string, value: V): Promise<void>;
  del(key: string): Promise<void>;
  batch(operations: ReadonlyArray<KvBatchOperation<V>>): Promise<void>;
  clear(options?: KvIteratorOptions): Promise<void>;
  iterator(options?: KvIteratorOptions): KvIterator<V>;
  keys(options?: KvIteratorOptions): KvSubIterator<string>;
  values(options?: KvIteratorOptions): KvSubIterator<V>;
  sublevel<K extends string = string, SV = any>(
    name: string,
    options?: KvSublevelOptions,
  ): ClientKvStore<SV>;
}

export interface LevelNotFoundError extends Error {
  code: "LEVEL_NOT_FOUND";
  notFound: true;
  status: 404;
}

export interface IndexedDbKvStoreOptions {
  /** IndexedDB database name prefix. Defaults to `"level-js-"` (browser-level default). */
  prefix?: string;
  /** IndexedDB schema version. Defaults to `1` (browser-level default). */
  version?: number;
  /** Optional IDBFactory override (primarily for unit testing). */
  idbFactory?: IDBFactory;
  /** Optional IDBKeyRange override (primarily for unit testing). */
  keyRangeFactory?: typeof IDBKeyRange;
}

/** Exact prefix used by browser-level@3 / level-js so existing user databases stay readable. */
export const DEFAULT_IDB_PREFIX = "level-js-";
export const DEFAULT_IDB_VERSION = 1;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function createNotFoundError(key: string): LevelNotFoundError {
  const err = new Error(`Key not found in database [${key}]`) as LevelNotFoundError;
  err.name = "NotFoundError";
  err.code = "LEVEL_NOT_FOUND";
  err.notFound = true;
  err.status = 404;
  return err;
}

function createDatabaseNotOpenError(action: string): Error & { code: string } {
  const err = new Error(`Database is not open (${action})`) as Error & { code: string };
  err.name = "DatabaseNotOpenError";
  err.code = "LEVEL_DATABASE_NOT_OPEN";
  return err;
}

/**
 * browser-level@3 declares `encodings: { view: true }`, so `abstract-level` encodes
 * UTF-8 keys as `Uint8Array` before calling IndexedDB. Using the same `Uint8Array`
 * key representation ensures 100% in-place compatibility with existing browser-level
 * records and seamless rollback.
 */
export function encodeIdbKey(key: string): Uint8Array<ArrayBuffer> {
  return textEncoder.encode(key) as Uint8Array<ArrayBuffer>;
}

export function decodeIdbKey(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw instanceof Uint8Array) return textDecoder.decode(raw);
  if (raw instanceof ArrayBuffer) return textDecoder.decode(new Uint8Array(raw));
  if (ArrayBuffer.isView(raw)) {
    return textDecoder.decode(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  }
  return String(raw);
}

/**
 * Write values as JSON strings.
 * On rollback to browser-level@3, `browser-level/util/deserialize.js` encodes non-binary
 * string values via `textEncoder.encode(data)` and `abstract-level` parses them with JSON,
 * so JSON strings are 100% readable by both IndexedDbKvStore and browser-level@3.
 */
export function encodeJsonValue(value: unknown): string {
  const encoded = JSON.stringify(value);
  return encoded === undefined ? "null" : encoded;
}

/**
 * Transparently decode values written by:
 * - browser-level@3 (`Uint8Array` or `ArrayBuffer` containing UTF-8 JSON bytes)
 * - IndexedDbKvStore / legacy level-js (`string` containing JSON)
 * - Direct structured-cloned objects (defensive fallback)
 */
export function decodeJsonValue<V = any>(raw: unknown): V {
  if (raw instanceof Uint8Array) {
    return JSON.parse(textDecoder.decode(raw)) as V;
  }
  if (raw instanceof ArrayBuffer) {
    return JSON.parse(textDecoder.decode(new Uint8Array(raw))) as V;
  }
  if (ArrayBuffer.isView(raw)) {
    return JSON.parse(
      textDecoder.decode(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)),
    ) as V;
  }
  if (typeof raw === "string") {
    return JSON.parse(raw) as V;
  }
  return raw as V;
}

function encodeRawValue(value: unknown, valueEncoding: "json" | "utf8"): string {
  if (valueEncoding === "utf8") {
    return typeof value === "string" ? value : String(value);
  }
  return encodeJsonValue(value);
}

function decodeRawValue<V = any>(raw: unknown, valueEncoding: "json" | "utf8"): V {
  if (valueEncoding === "utf8") {
    if (typeof raw === "string") return raw as V;
    if (raw instanceof Uint8Array) return textDecoder.decode(raw) as V;
    if (raw instanceof ArrayBuffer) return textDecoder.decode(new Uint8Array(raw)) as V;
    if (ArrayBuffer.isView(raw)) {
      return textDecoder.decode(
        new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
      ) as V;
    }
    return String(raw) as V;
  }
  return decodeJsonValue<V>(raw);
}

function normalizeLimit(limit?: number): number {
  if (limit === undefined || limit < 0 || !Number.isFinite(limit)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.floor(limit);
}

export function compareUtf8Bytes(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!;
  }
  return a.length - b.length;
}

function compareUtf8Strings(a: string, b: string): number {
  if (a === b) return 0;
  return compareUtf8Bytes(textEncoder.encode(a), textEncoder.encode(b));
}

function matchesKeyBounds(key: string, options: KvIteratorOptions): boolean {
  if (options.gte !== undefined && compareUtf8Strings(key, options.gte) < 0) return false;
  if (options.gt !== undefined && compareUtf8Strings(key, options.gt) <= 0) return false;
  if (options.lte !== undefined && compareUtf8Strings(key, options.lte) > 0) return false;
  if (options.lt !== undefined && compareUtf8Strings(key, options.lt) >= 0) return false;
  return true;
}

function isRangeEmpty(options: KvIteratorOptions): boolean {
  const lower = options.gte !== undefined ? options.gte : options.gt;
  const upper = options.lte !== undefined ? options.lte : options.lt;
  if (lower === undefined || upper === undefined) return false;
  const cmp = compareUtf8Strings(lower, upper);
  if (cmp > 0) return true;
  if (cmp === 0 && (options.gte === undefined || options.lte === undefined)) return true;
  return false;
}

function createIdbKeyRange(
  options: KvIteratorOptions,
  keyRangeFactory: typeof IDBKeyRange,
): IDBKeyRange | null {
  const lowerStr = options.gte !== undefined ? options.gte : options.gt;
  const upperStr = options.lte !== undefined ? options.lte : options.lt;
  const lowerExclusive = options.gte === undefined;
  const upperExclusive = options.lte === undefined;

  const lower = lowerStr !== undefined ? encodeIdbKey(lowerStr) : undefined;
  const upper = upperStr !== undefined ? encodeIdbKey(upperStr) : undefined;

  if (lower !== undefined && upper !== undefined) {
    return keyRangeFactory.bound(lower, upper, lowerExclusive, upperExclusive);
  }
  if (lower !== undefined) {
    return keyRangeFactory.lowerBound(lower, lowerExclusive);
  }
  if (upper !== undefined) {
    return keyRangeFactory.upperBound(upper, upperExclusive);
  }
  return null;
}

function createSnapshotIterator<V>(
  loadEntries: () => Promise<Array<[string, V]>>,
): KvIterator<V> {
  let loaded: Array<[string, V]> | null = null;
  let index = 0;
  let closed = false;

  const ensureLoaded = async (): Promise<Array<[string, V]>> => {
    if (loaded === null) {
      loaded = await loadEntries();
    }
    return loaded;
  };

  const iterator: KvIterator<V> = {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next(): Promise<IteratorResult<[string, V]>> {
      if (closed) return { done: true, value: undefined };
      const entries = await ensureLoaded();
      if (closed || index >= entries.length) {
        closed = true;
        return { done: true, value: undefined };
      }
      return { done: false, value: entries[index++]! };
    },
    async nextv(size: number): Promise<Array<[string, V]>> {
      if (closed || !Number.isFinite(size) || size <= 0) return [];
      const entries = await ensureLoaded();
      if (closed || index >= entries.length) {
        closed = true;
        return [];
      }
      const end = Math.min(entries.length, index + Math.floor(size));
      const slice = entries.slice(index, end);
      index = end;
      if (index >= entries.length) {
        closed = true;
      }
      return slice;
    },
    async all(): Promise<Array<[string, V]>> {
      if (closed) return [];
      const entries = await ensureLoaded();
      if (closed || index >= entries.length) {
        closed = true;
        return [];
      }
      const rest = entries.slice(index);
      index = entries.length;
      closed = true;
      return rest;
    },
    async return(): Promise<IteratorResult<[string, V]>> {
      closed = true;
      return { done: true, value: undefined };
    },
    async close(): Promise<void> {
      closed = true;
    },
  };

  return iterator;
}

function createSubIterator<T>(
  source: KvIterator<any>,
  pick: (entry: [string, any]) => T,
): KvSubIterator<T> {
  let closed = false;

  const sub: KvSubIterator<T> = {
    [Symbol.asyncIterator]() {
      return this;
    },
    async next(): Promise<IteratorResult<T>> {
      if (closed) return { done: true, value: undefined };
      const res = await source.next();
      if (res.done || closed) {
        closed = true;
        return { done: true, value: undefined };
      }
      return { done: false, value: pick(res.value) };
    },
    async all(): Promise<T[]> {
      if (closed) return [];
      const entries = await source.all();
      closed = true;
      return entries.map(pick);
    },
    async return(): Promise<IteratorResult<T>> {
      closed = true;
      await source.close();
      return { done: true, value: undefined };
    },
    async close(): Promise<void> {
      closed = true;
      await source.close();
    },
  };

  return sub;
}

/**
 * In-memory sorted-key KV store implementing the identical ClientKvStore API.
 * Used automatically in Bun/Node tests where `indexedDB` is unavailable so tests
 * never touch disk or create `<cwd>/nolo` directories.
 */
interface RawKvBackend {
  readonly location: string;
  readonly status: KvStoreStatus;
  open(): Promise<void>;
  close(): Promise<void>;
  getRaw(key: string): Promise<unknown>;
  getManyRaw(keys: readonly string[]): Promise<Array<unknown | undefined>>;
  putRaw(key: string, encoded: string): Promise<void>;
  del(key: string): Promise<void>;
  batchRaw(
    operations: ReadonlyArray<
      { type: "put"; key: string; encoded: string } | { type: "del"; key: string }
    >,
  ): Promise<void>;
  clear(options?: KvIteratorOptions): Promise<void>;
  queryRawEntries(options: KvIteratorOptions): Promise<Array<[string, unknown]>>;
}

function buildSublevelPrefix(basePrefix: string, name: string, separator = "!"): string {
  if (typeof name !== "string" || name.length === 0) {
    throw new TypeError("Sublevel name must be a non-empty string");
  }
  if (typeof separator !== "string" || separator.length !== 1) {
    throw new TypeError("Sublevel separator must be a single character");
  }
  return `${basePrefix}${separator}${name}${separator}`;
}

function computePrefixUpperBound(prefix: string): string {
  const lastCharCode = prefix.charCodeAt(prefix.length - 1);
  return `${prefix.slice(0, -1)}${String.fromCharCode(lastCharCode + 1)}`;
}

class SublevelKvStore<V = any> implements ClientKvStore<V> {
  readonly location: string;
  private readonly backend: RawKvBackend;
  private readonly prefix: string;
  private readonly upperBound: string;
  private readonly valueEncoding: "json" | "utf8";

  constructor(
    backend: RawKvBackend,
    prefix: string,
    valueEncoding: "json" | "utf8" = "json",
  ) {
    this.backend = backend;
    this.prefix = prefix;
    this.upperBound = computePrefixUpperBound(prefix);
    this.valueEncoding = valueEncoding;
    this.location = `${backend.location}:${prefix}`;
  }

  get status(): KvStoreStatus {
    return this.backend.status;
  }

  open(): Promise<void> {
    return this.backend.open();
  }

  close(): Promise<void> {
    return this.backend.close();
  }

  async get(key: string): Promise<V> {
    const raw = await this.backend.getRaw(`${this.prefix}${key}`);
    return decodeRawValue<V>(raw, this.valueEncoding);
  }

  async getMany(keys: readonly string[]): Promise<Array<V | undefined>> {
    const raws = await this.backend.getManyRaw(keys.map((k) => `${this.prefix}${k}`));
    return raws.map((raw) =>
      raw === undefined ? undefined : decodeRawValue<V>(raw, this.valueEncoding),
    );
  }

  async put(key: string, value: V): Promise<void> {
    await this.backend.putRaw(
      `${this.prefix}${key}`,
      encodeRawValue(value, this.valueEncoding),
    );
  }

  async del(key: string): Promise<void> {
    await this.backend.del(`${this.prefix}${key}`);
  }

  async batch(operations: ReadonlyArray<KvBatchOperation<V>>): Promise<void> {
    if (operations.length === 0) return;
    const prepared: Array<
      { type: "put"; key: string; encoded: string } | { type: "del"; key: string }
    > = [];
    for (const op of operations) {
      if (op.type === "put") {
        prepared.push({
          type: "put",
          key: `${this.prefix}${op.key}`,
          encoded: encodeRawValue(op.value, this.valueEncoding),
        });
      } else if (op.type === "del") {
        prepared.push({
          type: "del",
          key: `${this.prefix}${op.key}`,
        });
      } else {
        throw new TypeError(
          `Unsupported batch operation type: ${String((op as { type?: unknown }).type)}`,
        );
      }
    }
    await this.backend.batchRaw(prepared);
  }

  private scopeOptions(options: KvIteratorOptions = {}): KvIteratorOptions {
    const scoped: KvIteratorOptions = {
      reverse: options.reverse,
      limit: options.limit,
      keys: options.keys,
      values: options.values,
      fillCache: options.fillCache,
    };
    if (options.gt !== undefined) {
      scoped.gt = `${this.prefix}${options.gt}`;
    } else if (options.gte !== undefined) {
      scoped.gte = `${this.prefix}${options.gte}`;
    } else {
      scoped.gte = this.prefix;
    }

    if (options.lt !== undefined) {
      scoped.lt = `${this.prefix}${options.lt}`;
    } else if (options.lte !== undefined) {
      scoped.lte = `${this.prefix}${options.lte}`;
    } else {
      scoped.lt = this.upperBound;
    }
    return scoped;
  }

  async clear(options?: KvIteratorOptions): Promise<void> {
    await this.backend.clear(this.scopeOptions(options));
  }

  iterator(options: KvIteratorOptions = {}): KvIterator<V> {
    const includeKeys = options.keys !== false;
    const includeValues = options.values !== false;
    const scoped = this.scopeOptions({ ...options, keys: true });
    return createSnapshotIterator<V>(async () => {
      const rawEntries = await this.backend.queryRawEntries(scoped);
      return rawEntries.map(([fullKey, rawVal]) => [
        (includeKeys ? fullKey.slice(this.prefix.length) : undefined) as string,
        (includeValues ? decodeRawValue<V>(rawVal, this.valueEncoding) : undefined) as V,
      ]);
    });
  }

  keys(options: KvIteratorOptions = {}): KvSubIterator<string> {
    return createSubIterator(
      this.iterator({ ...options, keys: true, values: false }),
      ([key]) => key,
    );
  }

  values(options: KvIteratorOptions = {}): KvSubIterator<V> {
    return createSubIterator(
      this.iterator({ ...options, keys: false, values: true }),
      ([, value]) => value,
    );
  }

  sublevel<K extends string = string, SV = any>(
    name: string,
    options?: KvSublevelOptions,
  ): ClientKvStore<SV> {
    const nextPrefix = buildSublevelPrefix(this.prefix, name, options?.separator);
    return new SublevelKvStore<SV>(
      this.backend,
      nextPrefix,
      options?.valueEncoding ?? this.valueEncoding,
    );
  }
}

export class MemoryKvStore<V = any> implements ClientKvStore<V>, RawKvBackend {
  readonly location: string;
  private _status: KvStoreStatus = "closed";
  private explicitlyClosed = false;
  private readonly store = new Map<string, string>();

  constructor(location = "nolo") {
    if (typeof location !== "string" || location.length === 0) {
      throw new TypeError("The first argument 'location' must be a non-empty string");
    }
    this.location = location;
  }

  get status(): KvStoreStatus {
    return this._status;
  }

  async open(): Promise<void> {
    this.explicitlyClosed = false;
    this._status = "open";
  }

  async close(): Promise<void> {
    if (this._status === "closed") {
      this.explicitlyClosed = true;
      return;
    }
    this._status = "closing";
    this.explicitlyClosed = true;
    this._status = "closed";
  }

  private ensureOpen(action: string): void {
    if (this._status === "open") return;
    if (this.explicitlyClosed || this._status === "closing") {
      throw createDatabaseNotOpenError(action);
    }
    this._status = "open";
  }

  async get(key: string): Promise<V> {
    this.ensureOpen("get");
    const raw = this.store.get(key);
    if (raw === undefined) {
      throw createNotFoundError(key);
    }
    return JSON.parse(raw) as V;
  }

  async getMany(keys: readonly string[]): Promise<Array<V | undefined>> {
    this.ensureOpen("getMany");
    return keys.map((key) => {
      const raw = this.store.get(key);
      return raw === undefined ? undefined : (JSON.parse(raw) as V);
    });
  }

  async put(key: string, value: V): Promise<void> {
    this.ensureOpen("put");
    this.store.set(key, encodeJsonValue(value));
  }

  async del(key: string): Promise<void> {
    this.ensureOpen("del");
    this.store.delete(key);
  }

  async batch(operations: ReadonlyArray<KvBatchOperation<V>>): Promise<void> {
    this.ensureOpen("batch");
    if (operations.length === 0) return;

    // Pre-encode all puts so a serialization failure never leaves a partial batch.
    const prepared: Array<
      { type: "put"; key: string; encoded: string } | { type: "del"; key: string }
    > = [];
    for (const op of operations) {
      if (op.type === "put") {
        prepared.push({ type: "put", key: op.key, encoded: encodeJsonValue(op.value) });
      } else if (op.type === "del") {
        prepared.push({ type: "del", key: op.key });
      } else {
        throw new TypeError(
          `Unsupported batch operation type: ${String((op as { type?: unknown }).type)}`,
        );
      }
    }

    for (const op of prepared) {
      if (op.type === "put") {
        this.store.set(op.key, op.encoded);
      } else {
        this.store.delete(op.key);
      }
    }
  }

  async clear(options?: KvIteratorOptions): Promise<void> {
    this.ensureOpen("clear");
    const opts = options ?? {};
    const hasBounds =
      opts.gte !== undefined ||
      opts.gt !== undefined ||
      opts.lte !== undefined ||
      opts.lt !== undefined;
    const limit = normalizeLimit(opts.limit);

    if (!hasBounds && limit === Number.POSITIVE_INFINITY) {
      this.store.clear();
      return;
    }

    const keys = this.collectMatchingKeys(opts);
    for (const key of keys) {
      this.store.delete(key);
    }
  }

  private collectMatchingKeys(options: KvIteratorOptions): string[] {
    const limit = normalizeLimit(options.limit);
    if (limit === 0 || isRangeEmpty(options)) return [];

    const matched: string[] = [];
    for (const key of this.store.keys()) {
      if (matchesKeyBounds(key, options)) {
        matched.push(key);
      }
    }

    matched.sort(compareUtf8Strings);
    if (options.reverse) {
      matched.reverse();
    }
    if (limit < matched.length) {
      matched.length = limit;
    }
    return matched;
  }

  iterator(options: KvIteratorOptions = {}): KvIterator<V> {
    const includeKeys = options.keys !== false;
    const includeValues = options.values !== false;
    return createSnapshotIterator<V>(async () => {
      this.ensureOpen("iterator");
      const matchedKeys = this.collectMatchingKeys(options);
      return matchedKeys.map((key) => [
        (includeKeys ? key : undefined) as string,
        (includeValues ? (JSON.parse(this.store.get(key)!) as V) : undefined) as V,
      ]);
    });
  }

  keys(options: KvIteratorOptions = {}): KvSubIterator<string> {
    return createSubIterator(
      this.iterator({ ...options, keys: true, values: false }),
      ([key]) => key,
    );
  }

  values(options: KvIteratorOptions = {}): KvSubIterator<V> {
    return createSubIterator(
      this.iterator({ ...options, keys: false, values: true }),
      ([, value]) => value,
    );
  }

  async getRaw(key: string): Promise<unknown> {
    this.ensureOpen("get");
    const raw = this.store.get(key);
    if (raw === undefined) {
      throw createNotFoundError(key);
    }
    return raw;
  }

  async getManyRaw(keys: readonly string[]): Promise<Array<unknown | undefined>> {
    this.ensureOpen("getMany");
    return keys.map((key) => this.store.get(key));
  }

  async putRaw(key: string, encoded: string): Promise<void> {
    this.ensureOpen("put");
    this.store.set(key, encoded);
  }

  async batchRaw(
    operations: ReadonlyArray<
      { type: "put"; key: string; encoded: string } | { type: "del"; key: string }
    >,
  ): Promise<void> {
    this.ensureOpen("batch");
    for (const op of operations) {
      if (op.type === "put") {
        this.store.set(op.key, op.encoded);
      } else {
        this.store.delete(op.key);
      }
    }
  }

  async queryRawEntries(options: KvIteratorOptions): Promise<Array<[string, unknown]>> {
    this.ensureOpen("iterator");
    const includeValues = options.values !== false;
    const matchedKeys = this.collectMatchingKeys(options);
    return matchedKeys.map((key) => [key, includeValues ? this.store.get(key) : undefined]);
  }

  sublevel<K extends string = string, SV = any>(
    name: string,
    options?: KvSublevelOptions,
  ): ClientKvStore<SV> {
    const prefix = buildSublevelPrefix("", name, options?.separator);
    return new SublevelKvStore<SV>(this, prefix, options?.valueEncoding ?? "json");
  }
}

/**
 * Zero-dependency IndexedDB KV store compatible with browser-level@3 databases.
 *
 * Schema compatibility with `new Level("nolo", { valueEncoding: "json" })`:
 * - IndexedDB database name: `level-js-${location}` (default: `level-js-nolo`)
 * - IndexedDB version: `1`
 * - ObjectStore name: `${location}` (default: `nolo`)
 * - Keys: UTF-8 `Uint8Array` (with transparent read/delete fallback for legacy string keys)
 * - Values: writes JSON strings (readable on rollback by browser-level@3 via `deserialize.js`);
 *   reads `Uint8Array`, `ArrayBuffer`, JSON `string`, and plain objects transparently.
 */
export class IndexedDbKvStore<V = any> implements ClientKvStore<V>, RawKvBackend {
  readonly location: string;
  readonly dbName: string;
  readonly storeName: string;
  readonly version: number;

  private readonly idbFactory: IDBFactory | undefined;
  private readonly keyRangeFactory: typeof IDBKeyRange | undefined;
  private db: IDBDatabase | null = null;
  private openPromise: Promise<IDBDatabase> | null = null;
  private _status: KvStoreStatus = "closed";
  private explicitlyClosed = false;

  constructor(location = "nolo", options: IndexedDbKvStoreOptions = {}) {
    if (typeof location !== "string" || location.length === 0) {
      throw new TypeError("The first argument 'location' must be a non-empty string");
    }
    const prefix = options.prefix ?? DEFAULT_IDB_PREFIX;
    this.location = location;
    this.storeName = location;
    this.dbName = `${prefix}${location}`;
    this.version = options.version ?? DEFAULT_IDB_VERSION;
    this.idbFactory =
      options.idbFactory ?? (typeof indexedDB !== "undefined" ? indexedDB : undefined);
    this.keyRangeFactory =
      options.keyRangeFactory ?? (typeof IDBKeyRange !== "undefined" ? IDBKeyRange : undefined);
  }

  get status(): KvStoreStatus {
    return this._status;
  }

  async open(): Promise<void> {
    if (this._status === "closing") {
      throw createDatabaseNotOpenError("open");
    }
    this.explicitlyClosed = false;
    await this.ensureDb("open");
  }

  async close(): Promise<void> {
    this.explicitlyClosed = true;
    if (this._status === "closed") return;
    this._status = "closing";
    const pending = this.openPromise;
    this.openPromise = null;
    if (pending) {
      try {
        const opened = await pending;
        opened.close();
      } catch {
        // Ignore open errors when closing.
      }
    }
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this._status = "closed";
  }

  private async ensureDb(action: string): Promise<IDBDatabase> {
    if (this.db && this._status === "open") {
      return this.db;
    }
    if (this.explicitlyClosed || this._status === "closing") {
      throw createDatabaseNotOpenError(action);
    }
    if (this.openPromise) {
      return this.openPromise;
    }

    const factory = this.idbFactory;
    if (!factory) {
      throw new Error("IndexedDB is not available in this environment");
    }

    this._status = "opening";
    const openTask = new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(this.dbName, this.version);

      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(this.storeName)) {
          database.createObjectStore(this.storeName);
        }
      };

      request.onerror = () => {
        this._status = "closed";
        this.openPromise = null;
        reject(request.error ?? new Error(`Failed to open IndexedDB "${this.dbName}"`));
      };

      request.onsuccess = () => {
        const database = request.result;
        if (this.explicitlyClosed) {
          database.close();
          this._status = "closed";
          this.openPromise = null;
          reject(createDatabaseNotOpenError(action));
          return;
        }
        database.onversionchange = () => {
          database.close();
          if (this.db === database) {
            this.db = null;
            this._status = "closed";
          }
        };
        this.db = database;
        this._status = "open";
        this.openPromise = null;
        resolve(database);
      };
    });

    this.openPromise = openTask;
    return openTask;
  }

  async get(key: string): Promise<V> {
    const database = await this.ensureDb("get");
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = database.transaction([this.storeName], "readonly");
      const store = tx.objectStore(this.storeName);
      let found: unknown = undefined;

      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
      tx.oncomplete = () => resolve(found);

      const primaryReq = store.get(encodeIdbKey(key));
      primaryReq.onsuccess = () => {
        if (primaryReq.result !== undefined) {
          found = primaryReq.result;
          return;
        }
        // Fallback for legacy string-keyed IndexedDB entries (level-js < 5.0.0).
        const fallbackReq = store.get(key);
        fallbackReq.onsuccess = () => {
          found = fallbackReq.result;
        };
      };
    });

    if (raw === undefined) {
      throw createNotFoundError(key);
    }
    return decodeJsonValue<V>(raw);
  }

  async getMany(keys: readonly string[]): Promise<Array<V | undefined>> {
    const database = await this.ensureDb("getMany");
    if (keys.length === 0) return [];

    const rawValues = await new Promise<unknown[]>((resolve, reject) => {
      const tx = database.transaction([this.storeName], "readonly");
      const store = tx.objectStore(this.storeName);
      const results = new Array<unknown>(keys.length);

      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
      tx.oncomplete = () => resolve(results);

      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        const req = store.get(encodeIdbKey(key));
        req.onsuccess = () => {
          if (req.result !== undefined) {
            results[i] = req.result;
            return;
          }
          const fallbackReq = store.get(key);
          fallbackReq.onsuccess = () => {
            results[i] = fallbackReq.result;
          };
        };
      }
    });

    return rawValues.map((raw) => (raw === undefined ? undefined : decodeJsonValue<V>(raw)));
  }

  async put(key: string, value: V): Promise<void> {
    const database = await this.ensureDb("put");
    const encodedValue = encodeJsonValue(value);
    const encodedKey = encodeIdbKey(key);

    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction([this.storeName], "readwrite");
      const store = tx.objectStore(this.storeName);

      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
      tx.oncomplete = () => resolve();

      store.put(encodedValue, encodedKey);
    });
  }

  async del(key: string): Promise<void> {
    const database = await this.ensureDb("del");
    const encodedKey = encodeIdbKey(key);

    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction([this.storeName], "readwrite");
      const store = tx.objectStore(this.storeName);

      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
      tx.oncomplete = () => resolve();

      store.delete(encodedKey);
      store.delete(key);
    });
  }

  async batch(operations: ReadonlyArray<KvBatchOperation<V>>): Promise<void> {
    const database = await this.ensureDb("batch");
    if (operations.length === 0) return;

    const prepared: Array<
      | { type: "put"; key: Uint8Array<ArrayBuffer>; encoded: string }
      | { type: "del"; key: Uint8Array<ArrayBuffer>; rawKey: string }
    > = [];
    for (const op of operations) {
      if (op.type === "put") {
        prepared.push({
          type: "put",
          key: encodeIdbKey(op.key),
          encoded: encodeJsonValue(op.value),
        });
      } else if (op.type === "del") {
        prepared.push({
          type: "del",
          key: encodeIdbKey(op.key),
          rawKey: op.key,
        });
      } else {
        throw new TypeError(
          `Unsupported batch operation type: ${String((op as { type?: unknown }).type)}`,
        );
      }
    }

    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction([this.storeName], "readwrite");
      const store = tx.objectStore(this.storeName);

      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
      tx.oncomplete = () => resolve();

      for (const op of prepared) {
        if (op.type === "put") {
          store.put(op.encoded, op.key);
        } else {
          store.delete(op.key);
          store.delete(op.rawKey);
        }
      }
    });
  }

  async clear(options?: KvIteratorOptions): Promise<void> {
    const database = await this.ensureDb("clear");
    const opts = options ?? {};
    const limit = normalizeLimit(opts.limit);
    const hasBounds =
      opts.gte !== undefined ||
      opts.gt !== undefined ||
      opts.lte !== undefined ||
      opts.lt !== undefined;

    if (!hasBounds && limit === Number.POSITIVE_INFINITY) {
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction([this.storeName], "readwrite");
        const store = tx.objectStore(this.storeName);
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
        tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
        tx.oncomplete = () => resolve();
        store.clear();
      });
      return;
    }

    if (limit === 0 || isRangeEmpty(opts)) return;

    if (limit === Number.POSITIVE_INFINITY && this.keyRangeFactory) {
      let keyRange: IDBKeyRange | null;
      try {
        keyRange = createIdbKeyRange(opts, this.keyRangeFactory);
      } catch {
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction([this.storeName], "readwrite");
        const store = tx.objectStore(this.storeName);
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
        tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
        tx.oncomplete = () => resolve();
        if (keyRange) {
          store.delete(keyRange);
        } else {
          store.clear();
        }
      });
      return;
    }

    const keysToDelete = await this.keys(opts).all();
    if (keysToDelete.length === 0) return;
    await this.batch(keysToDelete.map((key) => ({ type: "del", key })));
  }

  private async queryEntries(options: KvIteratorOptions): Promise<Array<[string, V]>> {
    const database = await this.ensureDb("iterator");
    const limit = normalizeLimit(options.limit);
    if (limit === 0 || isRangeEmpty(options)) return [];

    const includeKeys = options.keys !== false;
    const includeValues = options.values !== false;
    const reverse = options.reverse === true;

    let keyRange: IDBKeyRange | null = null;
    if (this.keyRangeFactory) {
      try {
        keyRange = createIdbKeyRange(options, this.keyRangeFactory);
      } catch {
        // Inverted range (e.g. lower > upper): IndexedDB throws DataError, treat as empty.
        return [];
      }
    }

    return new Promise<Array<[string, V]>>((resolve, reject) => {
      const tx = database.transaction([this.storeName], "readonly");
      const store = tx.objectStore(this.storeName);
      const rawEntries: Array<[string | undefined, unknown]> = [];

      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
      tx.oncomplete = () => {
        try {
          const entries: Array<[string, V]> = new Array(rawEntries.length);
          for (let i = 0; i < rawEntries.length; i++) {
            const [key, rawValue] = rawEntries[i];
            entries[i] = [
              key as string,
              (includeValues ? decodeJsonValue<V>(rawValue) : undefined) as V,
            ];
          }
          resolve(entries);
        } catch (err) {
          reject(err);
        }
      };

      // Fast path for forward scans when getAllKeys / getAll are supported and keyRange was built.
      const canUseGetAll =
        !reverse &&
        this.keyRangeFactory !== undefined &&
        typeof store.getAllKeys === "function" &&
        typeof store.getAll === "function";

      if (canUseGetAll) {
        const count = Number.isFinite(limit) ? limit : undefined;
        let rawKeys: unknown[] | undefined = includeKeys ? undefined : [];
        let rawValues: unknown[] | undefined = includeValues ? undefined : [];

        const finish = () => {
          if (rawKeys === undefined || rawValues === undefined) return;
          const length = Math.max(rawKeys.length, rawValues.length);
          for (let i = 0; i < length; i++) {
            rawEntries.push([
              includeKeys ? decodeIdbKey(rawKeys[i]) : undefined,
              includeValues ? rawValues[i] : undefined,
            ]);
          }
        };

        if (includeKeys) {
          const keysReq = store.getAllKeys(keyRange ?? undefined, count);
          keysReq.onsuccess = () => {
            rawKeys = keysReq.result as unknown[];
            finish();
          };
        }
        if (includeValues) {
          const valuesReq = store.getAll(keyRange ?? undefined, count);
          valuesReq.onsuccess = () => {
            rawValues = valuesReq.result as unknown[];
            finish();
          };
        }
        if (!includeKeys && !includeValues) {
          finish();
        }
        return;
      }

      const direction: IDBCursorDirection = reverse ? "prev" : "next";
      const useKeyCursor = !includeValues && typeof store.openKeyCursor === "function";
      const cursorReq = useKeyCursor
        ? store.openKeyCursor(keyRange, direction)
        : store.openCursor(keyRange, direction);

      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result as (IDBCursor & { value?: unknown }) | null;
        if (!cursor) return;

        const keyStr = decodeIdbKey(cursor.key);
        if (this.keyRangeFactory || matchesKeyBounds(keyStr, options)) {
          rawEntries.push([
            includeKeys ? keyStr : undefined,
            includeValues ? cursor.value : undefined,
          ]);
        }

        if (rawEntries.length < limit) {
          cursor.continue();
        }
      };
    });
  }

  iterator(options: KvIteratorOptions = {}): KvIterator<V> {
    return createSnapshotIterator<V>(() => this.queryEntries(options));
  }

  keys(options: KvIteratorOptions = {}): KvSubIterator<string> {
    return createSubIterator(
      this.iterator({ ...options, keys: true, values: false }),
      ([key]) => key,
    );
  }

  values(options: KvIteratorOptions = {}): KvSubIterator<V> {
    return createSubIterator(
      this.iterator({ ...options, keys: false, values: true }),
      ([, value]) => value,
    );
  }

  async getRaw(key: string): Promise<unknown> {
    const database = await this.ensureDb("get");
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = database.transaction([this.storeName], "readonly");
      const store = tx.objectStore(this.storeName);
      let found: unknown = undefined;

      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
      tx.oncomplete = () => resolve(found);

      const primaryReq = store.get(encodeIdbKey(key));
      primaryReq.onsuccess = () => {
        if (primaryReq.result !== undefined) {
          found = primaryReq.result;
          return;
        }
        const fallbackReq = store.get(key);
        fallbackReq.onsuccess = () => {
          found = fallbackReq.result;
        };
      };
    });

    if (raw === undefined) {
      throw createNotFoundError(key);
    }
    return raw;
  }

  async getManyRaw(keys: readonly string[]): Promise<Array<unknown | undefined>> {
    const database = await this.ensureDb("getMany");
    if (keys.length === 0) return [];

    return new Promise<Array<unknown | undefined>>((resolve, reject) => {
      const tx = database.transaction([this.storeName], "readonly");
      const store = tx.objectStore(this.storeName);
      const results = new Array<unknown | undefined>(keys.length);

      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
      tx.oncomplete = () => resolve(results);

      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!;
        const req = store.get(encodeIdbKey(key));
        req.onsuccess = () => {
          if (req.result !== undefined) {
            results[i] = req.result;
            return;
          }
          const fallbackReq = store.get(key);
          fallbackReq.onsuccess = () => {
            results[i] = fallbackReq.result;
          };
        };
      }
    });
  }

  async putRaw(key: string, encoded: string): Promise<void> {
    const database = await this.ensureDb("put");
    const encodedKey = encodeIdbKey(key);

    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction([this.storeName], "readwrite");
      const store = tx.objectStore(this.storeName);

      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
      tx.oncomplete = () => resolve();

      store.put(encoded, encodedKey);
    });
  }

  async batchRaw(
    operations: ReadonlyArray<
      { type: "put"; key: string; encoded: string } | { type: "del"; key: string }
    >,
  ): Promise<void> {
    const database = await this.ensureDb("batch");
    if (operations.length === 0) return;

    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction([this.storeName], "readwrite");
      const store = tx.objectStore(this.storeName);

      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
      tx.oncomplete = () => resolve();

      for (const op of operations) {
        if (op.type === "put") {
          store.put(op.encoded, encodeIdbKey(op.key));
        } else {
          store.delete(encodeIdbKey(op.key));
          store.delete(op.key);
        }
      }
    });
  }

  async queryRawEntries(options: KvIteratorOptions): Promise<Array<[string, unknown]>> {
    const database = await this.ensureDb("iterator");
    const limit = normalizeLimit(options.limit);
    if (limit === 0 || isRangeEmpty(options)) return [];

    const includeValues = options.values !== false;
    const reverse = options.reverse === true;

    let keyRange: IDBKeyRange | null = null;
    if (this.keyRangeFactory) {
      try {
        keyRange = createIdbKeyRange(options, this.keyRangeFactory);
      } catch {
        return [];
      }
    }

    return new Promise<Array<[string, unknown]>>((resolve, reject) => {
      const tx = database.transaction([this.storeName], "readonly");
      const store = tx.objectStore(this.storeName);
      const entries: Array<[string, unknown]> = [];

      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction error"));
      tx.oncomplete = () => resolve(entries);

      const direction: IDBCursorDirection = reverse ? "prev" : "next";
      const useKeyCursor = !includeValues && typeof store.openKeyCursor === "function";
      const cursorReq = useKeyCursor
        ? store.openKeyCursor(keyRange, direction)
        : store.openCursor(keyRange, direction);

      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result as (IDBCursor & { value?: unknown }) | null;
        if (!cursor) return;

        const keyStr = decodeIdbKey(cursor.key);
        if (this.keyRangeFactory || matchesKeyBounds(keyStr, options)) {
          entries.push([keyStr, includeValues ? cursor.value : undefined]);
        }

        if (entries.length < limit) {
          cursor.continue();
        }
      };
    });
  }

  sublevel<K extends string = string, SV = any>(
    name: string,
    options?: KvSublevelOptions,
  ): ClientKvStore<SV> {
    const prefix = buildSublevelPrefix("", name, options?.separator);
    return new SublevelKvStore<SV>(this, prefix, options?.valueEncoding ?? "json");
  }
}

/**
 * Factory selecting IndexedDbKvStore in browsers and MemoryKvStore in non-browser runtimes.
 */
export function createClientKvStore<V = any>(
  location = "nolo",
  options?: IndexedDbKvStoreOptions,
): ClientKvStore<V> {
  if (options?.idbFactory || typeof indexedDB !== "undefined") {
    return new IndexedDbKvStore<V>(location, options);
  }
  return new MemoryKvStore<V>(location);
}
