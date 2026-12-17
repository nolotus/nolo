// packages/database/client/nativeSqliteKvStore.ts
// React Native native SQLite WAL KV store (op-sqlite JSI) implementing the
// ClientKvStore contract with browser-level-equivalent semantics.
//
// Design notes (see docs/rn-native-sqlite-wal.md for the full report):
// - One SQLite file per LevelDB location (`<location>.db`), table
//   `kv_store(key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`.
//   SQLite BINARY collation compares UTF-8 bytes, which is exactly LevelDB's
//   bytewise key order, so gt/gte/lt/lte/reverse/limit semantics match.
// - Values are stored as JSON strings (same wire format as browser-level /
//   IndexedDbKvStore), so rollback to IndexedDbKvStore / @nolo/leveldb stays
//   readable. Sublevels use a `!name!` key prefix per abstract-level and
//   honor `valueEncoding: "utf8"` for raw string values.
// - Backend is dependency-injected: production uses @op-engineering/op-sqlite
//   (synchronous JSI calls wrapped in promises); unit tests use an in-memory
//   fake or a real `bun:sqlite` test backend.
// - The migration completion marker lives in the separate `kv_meta` table so
//   user-facing clear()/iterator() can never delete it and trigger a re-run.

import type {
  ClientKvStore,
  KvBatchOperation,
  KvIterator,
  KvIteratorOptions,
  KvStoreStatus,
  KvSubIterator,
} from "./indexedDbKvStore";
import { createNotFoundError } from "./indexedDbKvStore";

export const NATIVE_SQLITE_TABLE = "kv_store";
export const MIGRATION_META_TABLE = "kv_meta";
const SQLITE_GET_MANY_CHUNK_SIZE = 500;

export interface NativeSqliteRawBackend {
  open(location: string): Promise<void>;
  close(location: string): Promise<void>;
  query(location: string, sql: string, params?: unknown[]): Promise<Array<Record<string, unknown>>>;
  execute(location: string, sql: string, params?: unknown[]): Promise<void>;
  executeBatch(
    location: string,
    commands: Array<[string, ...unknown[]]>,
  ): Promise<void>;
  getRaw(location: string, key: string): Promise<string | undefined>;
  getManyRaw(location: string, keys: readonly string[]): Promise<Array<string | undefined>>;
  putRaw(location: string, key: string, encoded: string): Promise<void>;
  del(location: string, key: string): Promise<void>;
  queryRawEntries(
    location: string,
    options: KvIteratorOptions,
  ): Promise<Array<[string, string]>>;
  clearRange(location: string, options: KvIteratorOptions): Promise<void>;
  isOpen(location: string): boolean;
}

export interface NativeSqliteKvStoreOptions {
  /** Override the raw backend (tests). Defaults to op-sqlite. */
  backend?: NativeSqliteRawBackend;
  /** Value encoding for the root store. Defaults to "json" (browser-level compatible). */
  valueEncoding?: "json" | "utf8";
  /**
   * Optional async hook invoked once during `open()` after tables/PRAGMAs are
   * initialized and BEFORE `_status` transitions to `"open"`. All concurrent
   * store operations await `open()`, so reads/writes are gated until this
   * hook finishes (used for one-shot LevelDB -> SQLite migration).
   */
  onBeforeReady?: (store: NativeSqliteKvStore<any>) => Promise<void>;
}

const SQLITE_OPEN_SQL = [
  `CREATE TABLE IF NOT EXISTS ${NATIVE_SQLITE_TABLE} (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS ${MIGRATION_META_TABLE} (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`,
  "PRAGMA journal_mode = WAL",
  "PRAGMA synchronous = NORMAL",
  "PRAGMA temp_store = MEMORY",
  "PRAGMA busy_timeout = 5000",
];

function encodeJsonValue(value: unknown): string {
  const encoded = JSON.stringify(value);
  return encoded === undefined ? "null" : encoded;
}

function decodeJsonValue<V = any>(raw: string): V {
  return JSON.parse(raw) as V;
}

function encodeRawValue(value: unknown, valueEncoding: "json" | "utf8"): string {
  if (valueEncoding === "utf8") {
    return typeof value === "string" ? value : String(value);
  }
  return encodeJsonValue(value);
}

function decodeRawValue<V = any>(raw: string, valueEncoding: "json" | "utf8"): V {
  if (valueEncoding === "utf8") return raw as V;
  return decodeJsonValue<V>(raw);
}

export function normalizeLimit(limit?: number): number {
  if (limit === undefined || limit < 0 || !Number.isFinite(limit)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.floor(limit);
}

/**
 * Build WHERE clause + params for key-range options.
 * Bounds are compared with SQLite BINARY collation (UTF-8 byte order),
 * matching LevelDB bytewise ordering including non-BMP / emoji keys.
 */
export function buildRangeClause(
  prefix: string,
  upperBound: string | null,
  options: KvIteratorOptions,
): { where: string; params: unknown[]; limit: number } {
  const conditions: string[] = [];
  const params: unknown[] = [];
  // Prefix scope (sublevel isolation).
  if (prefix.length > 0) {
    conditions.push("key >= ?");
    params.push(prefix);
    if (upperBound !== null) {
      conditions.push("key < ?");
      params.push(upperBound);
    }
  }
  if (options.gt !== undefined) {
    conditions.push("key > ?");
    params.push(`${prefix}${options.gt}`);
  }
  if (options.gte !== undefined) {
    conditions.push("key >= ?");
    params.push(`${prefix}${options.gte}`);
  }
  if (options.lt !== undefined) {
    conditions.push("key < ?");
    params.push(`${prefix}${options.lt}`);
  }
  if (options.lte !== undefined) {
    conditions.push("key <= ?");
    params.push(`${prefix}${options.lte}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  return { where, params, limit: normalizeLimit(options.limit) };
}

export function buildPrefixUpperBound(prefix: string): string {
  const lastCharCode = prefix.charCodeAt(prefix.length - 1);
  return `${prefix.slice(0, -1)}${String.fromCharCode(lastCharCode + 1)}`;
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

type RawOp =
  | { type: "put"; key: string; encoded: string }
  | { type: "del"; key: string };

function createSnapshotIterator<V>(
  loadEntries: () => Promise<Array<[string, V]>>,
): KvIterator<V> {
  let loaded: Array<[string, V]> | null = null;
  let index = 0;
  let closed = false;
  const ensureLoaded = async (): Promise<Array<[string, V]>> => {
    if (loaded === null) loaded = await loadEntries();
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
      if (closed || size <= 0) return [];
      const entries = await ensureLoaded();
      if (closed || index >= entries.length) {
        closed = true;
        return [];
      }
      const end = Math.min(entries.length, index + Math.floor(size));
      const slice = entries.slice(index, end);
      index = end;
      if (index >= entries.length) closed = true;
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

class NativeSqliteSublevelStore<V = any> implements ClientKvStore<V> {
  readonly location: string;
  private readonly parent: NativeSqliteKvStore<any>;
  private readonly prefix: string;
  private readonly upperBound: string;
  private readonly valueEncoding: "json" | "utf8";

  constructor(
    parent: NativeSqliteKvStore<any>,
    prefix: string,
    valueEncoding: "json" | "utf8" = "json",
  ) {
    this.parent = parent;
    this.prefix = prefix;
    this.upperBound = buildPrefixUpperBound(prefix);
    this.valueEncoding = valueEncoding;
    this.location = `${parent.location}:${prefix}`;
  }

  get status(): KvStoreStatus {
    return this.parent.status;
  }

  open(): Promise<void> {
    return this.parent.open();
  }

  close(): Promise<void> {
    return this.parent.close();
  }

  async get(key: string): Promise<V> {
    const raw = await this.parent.getRawPublic(`${this.prefix}${key}`);
    if (raw === undefined) throw createNotFoundError(`${this.prefix}${key}`);
    return decodeRawValue<V>(raw, this.valueEncoding);
  }

  async getMany(keys: readonly string[]): Promise<Array<V | undefined>> {
    const raws = await this.parent.getManyRawPublic(keys.map((k) => `${this.prefix}${k}`));
    return raws.map((raw) =>
      raw === undefined ? undefined : decodeRawValue<V>(raw, this.valueEncoding),
    );
  }

  async put(key: string, value: V): Promise<void> {
    await this.parent.putRawPublic(
      `${this.prefix}${key}`,
      encodeRawValue(value, this.valueEncoding),
    );
  }

  async del(key: string): Promise<void> {
    await this.parent.delPublic(`${this.prefix}${key}`);
  }

  async batch(operations: ReadonlyArray<KvBatchOperation<V>>): Promise<void> {
    const prepared: RawOp[] = [];
    for (const op of operations) {
      if (op.type === "put") {
        prepared.push({
          type: "put",
          key: `${this.prefix}${op.key}`,
          encoded: encodeRawValue(op.value, this.valueEncoding),
        });
      } else if (op.type === "del") {
        prepared.push({ type: "del", key: `${this.prefix}${op.key}` });
      } else {
        throw new TypeError(
          `Unsupported batch operation type: ${String((op as { type?: unknown }).type)}`,
        );
      }
    }
    await this.parent.batchRawPublic(prepared);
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
    }
    if (options.gte !== undefined) {
      scoped.gte = `${this.prefix}${options.gte}`;
    }
    if (options.gt === undefined && options.gte === undefined) {
      scoped.gte = this.prefix;
    }
    if (options.lt !== undefined) {
      scoped.lt = `${this.prefix}${options.lt}`;
    }
    if (options.lte !== undefined) {
      scoped.lte = `${this.prefix}${options.lte}`;
    }
    if (options.lt === undefined && options.lte === undefined) {
      scoped.lt = this.upperBound;
    }
    return scoped;
  }

  async clear(options?: KvIteratorOptions): Promise<void> {
    await this.parent.clearPublic(this.scopeOptions(options));
  }

  iterator(options: KvIteratorOptions = {}): KvIterator<V> {
    const includeKeys = options.keys !== false;
    const includeValues = options.values !== false;
    const scoped = this.scopeOptions({ ...options, keys: true, values: true });
    return createSnapshotIterator<V>(async () => {
      const rawEntries = await this.parent.queryRawEntriesPublic(scoped);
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
    options?: { valueEncoding?: "json" | "utf8"; separator?: string },
  ): ClientKvStore<SV> {
    const nextPrefix = buildSublevelPrefix(this.prefix, name, options?.separator);
    return new NativeSqliteSublevelStore<SV>(
      this.parent,
      nextPrefix,
      options?.valueEncoding ?? this.valueEncoding,
    );
  }
}

export class NativeSqliteKvStore<V = any> implements ClientKvStore<V> {
  readonly location: string;
  private _status: KvStoreStatus = "closed";
  private explicitlyClosed = false;
  private readonly backend: NativeSqliteRawBackend;
  private openPromise: Promise<void> | null = null;
  private readonly prefix = "";
  private readonly valueEncoding: "json" | "utf8";
  private readonly onBeforeReady?: (store: NativeSqliteKvStore<any>) => Promise<void>;
  private beforeReadyRan = false;

  constructor(location = "nolo", options: NativeSqliteKvStoreOptions = {}) {
    if (typeof location !== "string" || location.length === 0) {
      throw new TypeError("The first argument 'location' must be a non-empty string");
    }
    this.location = location;
    this.valueEncoding = options.valueEncoding ?? "json";
    this.backend = options.backend ?? createDefaultBackend();
    this.onBeforeReady = options.onBeforeReady;
  }

  get status(): KvStoreStatus {
    return this._status;
  }

  async open(): Promise<void> {
    if (this._status === "open") return;
    if (this.openPromise) return this.openPromise;
    this.explicitlyClosed = false;
    this._status = "opening";
    this.openPromise = (async () => {
      await this.backend.open(this.location);
      if (this.explicitlyClosed) return;
      for (const sql of SQLITE_OPEN_SQL) {
        await this.backend.execute(this.location, sql);
        if (this.explicitlyClosed) return;
      }
      if (this.onBeforeReady && !this.beforeReadyRan) {
        this.beforeReadyRan = true;
        await this.onBeforeReady(this);
        if (this.explicitlyClosed) return;
      }
      this._status = "open";
    })().finally(() => {
      this.openPromise = null;
    });
    try {
      await this.openPromise;
    } catch (err) {
      this._status = "closed";
      throw err;
    }
  }

  async close(): Promise<void> {
    if (this._status === "closed" && !this.openPromise) {
      this.explicitlyClosed = true;
      return;
    }
    this.explicitlyClosed = true;
    this._status = "closing";
    if (this.openPromise) {
      try {
        await this.openPromise;
      } catch {
        // ignore open failure while closing
      }
    }
    try {
      await this.backend.close(this.location);
    } finally {
      this._status = "closed";
    }
  }

  private async ensureOpen(action: string): Promise<void> {
    if (this._status === "open") return;
    if (this.explicitlyClosed || this._status === "closing") {
      const err = new Error(
        `Database not open (action: ${action}, status: ${this._status})`,
      ) as Error & { code: string };
      err.name = "DatabaseNotOpenError";
      err.code = "LEVEL_DATABASE_NOT_OPEN";
      throw err;
    }
    await this.open();
  }

  private async ensureRawReady(action: string): Promise<void> {
    // Allow raw helpers called from inside `onBeforeReady` (status === "opening"
    // and backend already open) without re-entering `open()`.
    if (this._status === "opening" && this.backend.isOpen(this.location) && !this.explicitlyClosed) {
      return;
    }
    await this.ensureOpen(action);
  }

  // --- public raw helpers used by sublevels (prefix already applied) ---
  async getRawPublic(key: string): Promise<string | undefined> {
    await this.ensureOpen("get");
    return this.backend.getRaw(this.location, key);
  }

  async getManyRawPublic(keys: readonly string[]): Promise<Array<string | undefined>> {
    await this.ensureOpen("getMany");
    return this.backend.getManyRaw(this.location, keys);
  }

  async putRawPublic(key: string, encoded: string): Promise<void> {
    await this.ensureOpen("put");
    await this.backend.putRaw(this.location, key, encoded);
  }

  async delPublic(key: string): Promise<void> {
    await this.ensureOpen("del");
    await this.backend.del(this.location, key);
  }

  async batchRawPublic(operations: ReadonlyArray<RawOp>): Promise<void> {
    await this.ensureOpen("batch");
    if (operations.length === 0) return;
    const commands: Array<[string, ...unknown[]]> = operations.map((op) =>
      op.type === "put"
        ? [`INSERT INTO ${NATIVE_SQLITE_TABLE} (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, op.key, op.encoded]
        : [`DELETE FROM ${NATIVE_SQLITE_TABLE} WHERE key = ?`, op.key],
    );
    await this.backend.executeBatch(this.location, commands);
  }

  async queryRawEntriesPublic(options: KvIteratorOptions): Promise<Array<[string, string]>> {
    await this.ensureOpen("iterator");
    return this.backend.queryRawEntries(this.location, options);
  }

  async clearPublic(options?: KvIteratorOptions): Promise<void> {
    await this.ensureOpen("clear");
    await this.backend.clearRange(this.location, options ?? {});
  }

  // --- ClientKvStore<V> ---
  async get(key: string): Promise<V> {
    const raw = await this.getRawPublic(key);
    if (raw === undefined) throw createNotFoundError(key);
    return decodeRawValue<V>(raw, this.valueEncoding);
  }

  async getMany(keys: readonly string[]): Promise<Array<V | undefined>> {
    const raws = await this.getManyRawPublic(keys);
    return raws.map((raw) =>
      raw === undefined ? undefined : decodeRawValue<V>(raw, this.valueEncoding),
    );
  }

  async put(key: string, value: V): Promise<void> {
    await this.putRawPublic(key, encodeRawValue(value, this.valueEncoding));
  }

  async del(key: string): Promise<void> {
    await this.delPublic(key);
  }

  async batch(operations: ReadonlyArray<KvBatchOperation<V>>): Promise<void> {
    const prepared: RawOp[] = [];
    for (const op of operations) {
      if (op.type === "put") {
        prepared.push({
          type: "put",
          key: op.key,
          encoded: encodeRawValue(op.value, this.valueEncoding),
        });
      } else if (op.type === "del") {
        prepared.push({ type: "del", key: op.key });
      } else {
        throw new TypeError(
          `Unsupported batch operation type: ${String((op as { type?: unknown }).type)}`,
        );
      }
    }
    await this.batchRawPublic(prepared);
  }

  async clear(options?: KvIteratorOptions): Promise<void> {
    await this.clearPublic(options);
  }

  iterator(options: KvIteratorOptions = {}): KvIterator<V> {
    const includeKeys = options.keys !== false;
    const includeValues = options.values !== false;
    return createSnapshotIterator<V>(async () => {
      const rawEntries = await this.queryRawEntriesPublic(options);
      return rawEntries.map(([k, rawVal]) => [
        (includeKeys ? k : undefined) as string,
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
    options?: { valueEncoding?: "json" | "utf8"; separator?: string },
  ): ClientKvStore<SV> {
    const nextPrefix = buildSublevelPrefix(this.prefix, name, options?.separator);
    return new NativeSqliteSublevelStore<SV>(
      this,
      nextPrefix,
      options?.valueEncoding ?? this.valueEncoding,
    );
  }

  /** Escape hatch for migration / diagnostics: raw SELECT passthrough. */
  async rawQuery(sql: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> {
    await this.ensureRawReady("rawQuery");
    return this.backend.query(this.location, sql, params);
  }

  /** Direct raw write passthrough (migration). */
  async rawExecute(sql: string, params: unknown[] = []): Promise<void> {
    await this.ensureRawReady("rawExecute");
    await this.backend.execute(this.location, sql, params);
  }

  async rawExecuteBatch(commands: Array<[string, ...unknown[]]>): Promise<void> {
    await this.ensureRawReady("rawExecuteBatch");
    await this.backend.executeBatch(this.location, commands);
  }
}

// ---------------------------------------------------------------------------
// Default backends
// ---------------------------------------------------------------------------

function createDefaultBackend(): NativeSqliteRawBackend {
  // React Native: op-sqlite (JSI). Loaded lazily so importing this module in
  // Bun/Node test environments without the native host never crashes at
  // module-eval time; the throw only happens on first open().
  return createOpSqliteBackend();
}

/** op-sqlite backend. Native calls are synchronous JSI; wrapped as promises. */
function createOpSqliteBackend(): NativeSqliteRawBackend {
  let mod: any = null;
  const dbs = new Map<string, any>();
  const load = () => {
    if (mod) return mod;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require("@op-engineering/op-sqlite");
    return mod;
  };
  const getDb = (location: string) => {
    const db = dbs.get(location);
    if (!db) throw new Error(`[NativeSqlite] database "${location}" is not open`);
    return db;
  };
  const fileName = (location: string) => `${location}.db`;
  return {
    async open(location) {
      if (dbs.has(location)) return;
      const { open } = load();
      const db = open({ name: fileName(location) });
      dbs.set(location, db);
    },
    async close(location) {
      const db = dbs.get(location);
      if (!db) return;
      dbs.delete(location);
      try {
        await db.closeAsync?.();
      } catch {
        db.close?.();
      }
    },
    async query(location, sql, params = []) {
      const db = getDb(location);
      const res = await db.execute(sql, params as any[]);
      return (res?.rows ?? []) as Array<Record<string, unknown>>;
    },
    async execute(location, sql, params = []) {
      const db = getDb(location);
      await db.execute(sql, params as any[]);
    },
    async executeBatch(location, commands) {
      const db = getDb(location);
      if (commands.length === 0) return;
      // op-sqlite expects SQLBatchTuple: [sql] | [sql, params[]]. Our raw
      // backend interface uses variadic [sql, ...params]; convert here.
      const tuples = commands.map(([sql, ...params]) =>
        params.length > 0 ? [sql, params] : [sql],
      );
      await db.executeBatch(tuples as any);
    },
    async getRaw(location, key) {
      const db = getDb(location);
      const res = await db.execute(
        `SELECT value FROM ${NATIVE_SQLITE_TABLE} WHERE key = ?`,
        [key],
      );
      const row = res?.rows?.[0];
      return row ? String((row as any).value) : undefined;
    },
    async getManyRaw(location, keys) {
      if (keys.length === 0) return [];
      const db = getDb(location);
      const byKey = new Map<string, string>();
      for (let i = 0; i < keys.length; i += SQLITE_GET_MANY_CHUNK_SIZE) {
        const chunk = keys.slice(i, i + SQLITE_GET_MANY_CHUNK_SIZE);
        const placeholders = chunk.map(() => "?").join(", ");
        const res = await db.execute(
          `SELECT key, value FROM ${NATIVE_SQLITE_TABLE} WHERE key IN (${placeholders})`,
          chunk as any[],
        );
        for (const row of res?.rows ?? []) {
          byKey.set(String((row as any).key), String((row as any).value));
        }
      }
      return keys.map((k) => byKey.get(k));
    },
    async putRaw(location, key, encoded) {
      const db = getDb(location);
      await db.execute(
        `INSERT INTO ${NATIVE_SQLITE_TABLE} (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [key, encoded],
      );
    },
    async del(location, key) {
      const db = getDb(location);
      await db.execute(`DELETE FROM ${NATIVE_SQLITE_TABLE} WHERE key = ?`, [key]);
    },
    async queryRawEntries(location, options) {
      const db = getDb(location);
      const { where, params, limit } = buildRangeClause("", null, options);
      const dir = options.reverse ? "DESC" : "ASC";
      const limitClause = Number.isFinite(limit) ? ` LIMIT ${Math.floor(limit)}` : "";
      const sql = `SELECT key, value FROM ${NATIVE_SQLITE_TABLE} ${where} ORDER BY key ${dir}${limitClause}`;
      const res = await db.execute(sql, params as any[]);
      return (res?.rows ?? []).map((row: any) => [String(row.key), String(row.value)] as [string, string]);
    },
    async clearRange(location, options) {
      const db = getDb(location);
      const { where, params, limit } = buildRangeClause("", null, options);
      if (Number.isFinite(limit)) {
        // Range delete with limit: collect keys first, then delete in one batch.
        const dir = options.reverse ? "DESC" : "ASC";
        const rows = await db.execute(
          `SELECT key FROM ${NATIVE_SQLITE_TABLE} ${where} ORDER BY key ${dir} LIMIT ${Math.floor(limit)}`,
          params as any[],
        );
        const keys = (rows?.rows ?? []).map((r: any) => String(r.key));
        if (keys.length === 0) return;
        await db.executeBatch(
          keys.map((k: string) => [`DELETE FROM ${NATIVE_SQLITE_TABLE} WHERE key = ?`, k]) as any,
        );
        return;
      }
      if (where) {
        await db.execute(`DELETE FROM ${NATIVE_SQLITE_TABLE} ${where}`, params as any[]);
      } else {
        await db.execute(`DELETE FROM ${NATIVE_SQLITE_TABLE}`);
      }
    },
    isOpen(location) {
      return dbs.has(location);
    },
  };
}

/** In-memory backend for tests (no native dependency). */
export function createMemoryBackend(): NativeSqliteRawBackend {
  const stores = new Map<string, Map<string, string>>();
  const metaStores = new Map<string, Map<string, string>>();
  const ensure = (location: string) => {
    let m = stores.get(location);
    if (!m) {
      m = new Map();
      stores.set(location, m);
    }
    return m;
  };
  const ensureMeta = (location: string) => {
    let m = metaStores.get(location);
    if (!m) {
      m = new Map();
      metaStores.set(location, m);
    }
    return m;
  };
  const tableForSql = (location: string, sql: string) =>
    sql.includes(MIGRATION_META_TABLE) ? ensureMeta(location) : ensure(location);
  const compare = (a: string, b: string) => {
    const ea = new TextEncoder().encode(a);
    const eb = new TextEncoder().encode(b);
    const len = Math.min(ea.length, eb.length);
    for (let i = 0; i < len; i++) if (ea[i] !== eb[i]) return ea[i]! - eb[i]!;
    return ea.length - eb.length;
  };
  const sortedEntries = (location: string, options: KvIteratorOptions): Array<[string, string]> => {
    const m = ensure(location);
    let entries = [...m.entries()].sort(([a], [b]) => compare(a, b));
    if (options.gte !== undefined) entries = entries.filter(([k]) => compare(k, options.gte!) >= 0);
    if (options.gt !== undefined) entries = entries.filter(([k]) => compare(k, options.gt!) > 0);
    if (options.lte !== undefined) entries = entries.filter(([k]) => compare(k, options.lte!) <= 0);
    if (options.lt !== undefined) entries = entries.filter(([k]) => compare(k, options.lt!) < 0);
    if (options.reverse) entries.reverse();
    const lim = normalizeLimit(options.limit);
    if (Number.isFinite(lim)) entries = entries.slice(0, lim);
    return entries;
  };
  return {
    async open(location) {
      ensure(location);
    },
    async close(_location) {
      // keep data (mirrors disk durability across close/reopen in tests)
    },
    async query(location, sql, params = []) {
      const m = tableForSql(location, sql);
      const key = params[0];
      if (typeof key === "string" && sql.includes("WHERE key =")) {
        const v = m.get(key);
        return v === undefined ? [] : [{ key, value: v }];
      }
      throw new Error(`[MemoryBackend] unsupported query: ${sql}`);
    },
    async execute(_location, _sql, _params = []) {
      // CREATE TABLE / PRAGMA are no-ops in memory.
    },
    async executeBatch(location, commands) {
      const dataSnapshot = new Map(ensure(location));
      const metaSnapshot = new Map(ensureMeta(location));
      try {
        for (const [sql, ...params] of commands) {
          const target = sql.includes(MIGRATION_META_TABLE) ? metaSnapshot : dataSnapshot;
          if (sql.startsWith("INSERT")) {
            target.set(String(params[0]), String(params[1]));
          } else if (sql.startsWith("DELETE FROM")) {
            target.delete(String(params[0]));
          } else {
            throw new Error(`[MemoryBackend] unsupported batch sql: ${sql}`);
          }
        }
        stores.set(location, dataSnapshot);
        metaStores.set(location, metaSnapshot);
      } catch (err) {
        // Snapshots discarded; live maps remain untouched (atomic rollback).
        throw err;
      }
    },
    async getRaw(location, key) {
      return ensure(location).get(key);
    },
    async getManyRaw(location, keys) {
      const m = ensure(location);
      return keys.map((k) => m.get(k));
    },
    async putRaw(location, key, encoded) {
      m_set(ensure(location), key, encoded);
    },
    async del(location, key) {
      ensure(location).delete(key);
    },
    async queryRawEntries(location, options) {
      return sortedEntries(location, options);
    },
    async clearRange(location, options) {
      const entries = sortedEntries(location, options);
      const m = ensure(location);
      for (const [k] of entries) m.delete(k);
    },
    isOpen(location) {
      return stores.has(location);
    },
  };
  function m_set(m: Map<string, string>, k: string, v: string) {
    m.set(k, v);
  }
}

export function createClientKvStoreFromNativeSqlite(
  location: string,
  options?: NativeSqliteKvStoreOptions,
): ClientKvStore<any> {
  return new NativeSqliteKvStore(location, options);
}
