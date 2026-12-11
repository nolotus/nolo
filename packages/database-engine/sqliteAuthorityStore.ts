import { Database, type Statement } from "bun:sqlite";
import { closeSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { authorityBacking, MAX_AUTHORITY_BATCH_GET_KEYS } from "./authorityStoreTypes";
import type {
  AuthorityBatchGetItem,
  AuthorityBatchOperation,
  AuthorityBatchWriter,
  AuthorityIteratorOptions,
  AuthorityStore,
} from "./authorityStoreTypes";

type IteratorResult = [string, unknown];
type StoredValue = string | Uint8Array;

// 4-byte magic prefix "NLZ1" (Nolo Zstd v1) for transparently compressed BLOB values.
const ZSTD_MAGIC_0 = 0x4e; // 'N'
const ZSTD_MAGIC_1 = 0x4c; // 'L'
const ZSTD_MAGIC_2 = 0x5a; // 'Z'
const ZSTD_MAGIC_3 = 0x31; // '1'
const ZSTD_HEADER_BYTES = 4;
const DEFAULT_COMPRESS_MIN_BYTES = 512;
const DEFAULT_ZSTD_LEVEL = 3;

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS kv_store (
    key TEXT PRIMARY KEY NOT NULL,
    value BLOB NOT NULL
  ) WITHOUT ROWID
`;

function isZstdBlob(value: Uint8Array): boolean {
  return (
    value.byteLength >= ZSTD_HEADER_BYTES &&
    value[0] === ZSTD_MAGIC_0 &&
    value[1] === ZSTD_MAGIC_1 &&
    value[2] === ZSTD_MAGIC_2 &&
    value[3] === ZSTD_MAGIC_3
  );
}

const textDecoder = new TextDecoder();

export type SqliteAuthorityStoreOptions = {
  /** 只读打开模式（用于 Shadow 只读基线等只读挂载场景，跳过写 PRAGMA 与建表 DDL）。 */
  readonly?: boolean;
  /** 落盘级别：sys.sqlite（账号/账本）建议 FULL，state.sqlite 默认 NORMAL。 */
  synchronous?: "NORMAL" | "FULL";
  /** WAL 自动 checkpoint 页数阈值，默认 1000。 */
  walAutocheckpoint?: number;
  /** mmap 大小（字节），默认 256MB（设为 0 可关闭）。 */
  mmapSizeBytes?: number;
  /** SQLite busy_timeout（毫秒），默认 5000。 */
  busyTimeoutMs?: number;
  /** 超过该字节数的 JSON value 自动使用 zstd 透明压缩存储（默认 512，设为 0 关闭压缩）。 */
  compressMinBytes?: number;
  /** 离线全量建库模式（仅限临时文件导入，启用 MEMORY 日志 + synchronous=OFF + 256MB 页缓存；线上严禁开启）。 */
  bulkLoadMode?: boolean;
  /** SQLite 页大小（仅新建库时生效）：state 库推荐 8192（避免 WITHOUT ROWID 1KB+ 记录溢出），sys 库推荐 4096。 */
  pageSize?: 4096 | 8192 | 16384 | 32768;
  /** 后台定期执行 PRAGMA wal_checkpoint(PASSIVE) 的周期（毫秒），默认 5 分钟；设为 0 关闭。 */
  walCheckpointIntervalMs?: number;
  /** -wal 文件超过该字节数时触发告警并尝试 PASSIVE checkpoint（默认 256MB）。 */
  walWarnBytes?: number;
  /**
   * 非只读模式下是否启用单进程独占写锁（`${dbPath}.lock`，默认 true）。
   * 保护账本/媒体任务恢复/ChangeLog seq 等依赖单写者契约的业务，防止双进程脑裂。
   */
  exclusiveLock?: boolean;
};

const activeExclusiveLockPaths = new Set<string>();
let exitLockCleanupRegistered = false;

function registerExitLockCleanup() {
  if (exitLockCleanupRegistered) return;
  exitLockCleanupRegistered = true;
  process.once("exit", () => {
    for (const lockPath of activeExclusiveLockPaths) {
      try {
        unlinkSync(lockPath);
      } catch {
        // Best-effort cleanup on process exit
      }
    }
    activeExclusiveLockPaths.clear();
  });
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    // EPERM means the process exists under another UID.
    return err?.code === "EPERM";
  }
}

function createLevelLockedError(dbPath: string, ownerPid?: number): Error & { code: string } {
  const detail = ownerPid ? ` (held by pid ${ownerPid})` : "";
  const err = new Error(
    `SQLite authority store is locked by another writer${detail}: ${dbPath}`,
  ) as Error & { code: string };
  err.code = "LEVEL_LOCKED";
  return err;
}

function acquireExclusiveLock(dbPath: string): string {
  const lockPath = resolve(`${dbPath}.lock`);
  if (activeExclusiveLockPaths.has(lockPath)) {
    throw createLevelLockedError(dbPath, process.pid);
  }
  const tryCreate = (): boolean => {
    const fd = openSync(lockPath, "wx", 0o600);
    try {
      writeSync(fd, `${process.pid}\n${Date.now()}\n`);
    } finally {
      closeSync(fd);
    }
    activeExclusiveLockPaths.add(lockPath);
    registerExitLockCleanup();
    return true;
  };
  try {
    tryCreate();
    return lockPath;
  } catch (err: any) {
    if (err?.code !== "EEXIST") throw err;
    let ownerPid = 0;
    try {
      const content = readFileSync(lockPath, "utf8");
      ownerPid = Number.parseInt(content.split(/\r?\n/)[0] ?? "", 10);
    } catch {
      ownerPid = 0;
    }
    if (ownerPid > 0 && isProcessAlive(ownerPid)) {
      throw createLevelLockedError(dbPath, ownerPid);
    }
    // Stale lock left by a dead process — reclaim once.
    try {
      unlinkSync(lockPath);
    } catch {
      // Another process may have already unlinked/replaced it.
    }
    try {
      tryCreate();
      return lockPath;
    } catch (retryErr: any) {
      if (retryErr?.code === "EEXIST") {
        throw createLevelLockedError(dbPath);
      }
      throw retryErr;
    }
  }
}

function releaseExclusiveLock(lockPath: string | undefined) {
  if (!lockPath) return;
  activeExclusiveLockPaths.delete(lockPath);
  try {
    unlinkSync(lockPath);
  } catch {
    // Already removed
  }
}

const DEFAULT_WAL_CHECKPOINT_INTERVAL_MS = 5 * 60_000;
const DEFAULT_WAL_WARN_BYTES = 256 * 1024 * 1024;

const BUSY_RETRY_MAX_ATTEMPTS = 6;

function isSqliteBusyError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "SQLITE_BUSY" || code === "SQLITE_LOCKED") return true;
  const msg = String((error as { message?: unknown } | null)?.message ?? error ?? "");
  return /SQLITE_BUSY|database is locked/i.test(msg);
}

async function runWithBusyRetry<T>(fn: () => T): Promise<T> {
  for (let attempt = 1; attempt <= BUSY_RETRY_MAX_ATTEMPTS; attempt += 1) {
    try {
      return fn();
    } catch (error) {
      if (!isSqliteBusyError(error) || attempt >= BUSY_RETRY_MAX_ATTEMPTS) {
        throw error;
      }
      const jitterMs = 2 * attempt + Math.floor(Math.random() * 6);
      await new Promise((resolve) => setTimeout(resolve, jitterMs));
    }
  }
  // Unreachable, satisfies TS
  return fn();
}

export function createSqliteAuthorityStore(
  dbPath: string,
  options: SqliteAuthorityStoreOptions = {},
): AuthorityStore {
  let db: Database | undefined;
  let isOpen = false;
  let heldLockPath: string | undefined;
  let walCheckpointTimer: ReturnType<typeof setInterval> | undefined;
  let selectValueStmt: Statement<{ value: StoredValue }, [string]> | undefined;
  let insertStmt: Statement<unknown, [string, StoredValue]> | undefined;
  let deleteStmt: Statement<unknown, [string]> | undefined;
  const activeFinalizers = new Set<() => void>();
  const backingIdentity = {};

  const isReadonly = options.readonly === true;
  const isBulkLoad = !isReadonly && options.bulkLoadMode === true;
  const isEphemeralPath =
    dbPath === ":memory:" ||
    dbPath === "" ||
    /^file:(?::memory:|.*[?&]mode=memory(?:&|$))/i.test(dbPath);
  const useExclusiveLock =
    !isReadonly && !isEphemeralPath && options.exclusiveLock !== false;
  const synchronous = options.synchronous === "FULL" ? "FULL" : "NORMAL";
  const walAutocheckpoint =
    typeof options.walAutocheckpoint === "number" && options.walAutocheckpoint >= 0
      ? Math.floor(options.walAutocheckpoint)
      : 1000;
  const mmapSizeBytes =
    typeof options.mmapSizeBytes === "number" && options.mmapSizeBytes >= 0
      ? Math.floor(options.mmapSizeBytes)
      : 268_435_456;
  const busyTimeoutMs =
    typeof options.busyTimeoutMs === "number" && options.busyTimeoutMs >= 0
      ? Math.floor(options.busyTimeoutMs)
      : 5000;
  const compressMinBytes =
    typeof options.compressMinBytes === "number" && options.compressMinBytes >= 0
      ? Math.floor(options.compressMinBytes)
      : DEFAULT_COMPRESS_MIN_BYTES;
  const pageSize =
    options.pageSize === 4096 ||
    options.pageSize === 8192 ||
    options.pageSize === 16384 ||
    options.pageSize === 32768
      ? options.pageSize
      : 8192;
  const walCheckpointIntervalMs =
    typeof options.walCheckpointIntervalMs === "number" && options.walCheckpointIntervalMs >= 0
      ? Math.floor(options.walCheckpointIntervalMs)
      : DEFAULT_WAL_CHECKPOINT_INTERVAL_MS;
  const walWarnBytes =
    typeof options.walWarnBytes === "number" && options.walWarnBytes > 0
      ? Math.floor(options.walWarnBytes)
      : DEFAULT_WAL_WARN_BYTES;

  const runWalMaintenance = () => {
    if (!isOpen || !db || isReadonly || isBulkLoad) return;
    try {
      let walBytes = 0;
      try {
        walBytes = statSync(`${dbPath}-wal`).size;
      } catch {
        walBytes = 0;
      }
      if (walBytes >= walWarnBytes) {
        console.warn(
          `[SQLite] WAL size ${(walBytes / (1024 * 1024)).toFixed(1)} MiB exceeded threshold on ${dbPath}; running PASSIVE checkpoint`
        );
        db.exec("PRAGMA wal_checkpoint(PASSIVE);");
      } else if (walBytes > 0) {
        db.exec("PRAGMA wal_checkpoint(PASSIVE);");
      }
    } catch (error) {
      console.warn("[SQLite] Periodic WAL checkpoint skipped:", error instanceof Error ? error.message : String(error));
    }
  };

  const ensureTable = () => {
    db!.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
    if (mmapSizeBytes > 0) {
      db!.exec(`PRAGMA mmap_size = ${mmapSizeBytes};`);
    }
    if (!isReadonly) {
      // PRAGMA page_size 必须在首次建表/切换 journal_mode 前执行（对已有库无副作用）。
      db!.exec(`PRAGMA page_size = ${pageSize};`);
      if (isBulkLoad) {
        db!.exec("PRAGMA journal_mode = MEMORY;");
        db!.exec("PRAGMA synchronous = OFF;");
        db!.exec("PRAGMA temp_store = MEMORY;");
        db!.exec("PRAGMA cache_size = -262144;");
      } else {
        db!.exec("PRAGMA journal_mode = WAL;");
        db!.exec(`PRAGMA synchronous = ${synchronous};`);
        db!.exec(`PRAGMA wal_autocheckpoint = ${walAutocheckpoint};`);
      }
      db!.exec(CREATE_TABLE_SQL);
      insertStmt = db!.query("INSERT OR REPLACE INTO kv_store (key, value) VALUES (?, ?)");
      deleteStmt = db!.query("DELETE FROM kv_store WHERE key = ?");
    }
    selectValueStmt = db!.query("SELECT value FROM kv_store WHERE key = ?");
  };

  const assertOpen = () => {
    if (!isOpen || !db || !selectValueStmt) {
      const err = new Error("SQLite authority store is not open") as Error & { code: string };
      err.code = "SERVER_DB_CLOSED";
      throw err;
    }
  };

  const assertWritable = () => {
    assertOpen();
    if (isReadonly || !insertStmt || !deleteStmt) {
      const err = new Error("SQLite authority store is opened readonly") as Error & { code: string };
      err.code = "SERVER_DB_READONLY";
      throw err;
    }
  };

  const encodeValue = (value: unknown): StoredValue => {
    if (value === undefined) {
      throw new TypeError("Cannot store undefined value in SQLite authority store");
    }
    const json = JSON.stringify(value);
    if (typeof json !== "string") {
      throw new TypeError("Value is not JSON-serializable for SQLite authority store");
    }
    if (compressMinBytes > 0 && json.length * 3 >= compressMinBytes) {
      const raw = Buffer.from(json, "utf8");
      if (raw.byteLength >= compressMinBytes) {
        const compressed = Bun.zstdCompressSync(raw, { level: DEFAULT_ZSTD_LEVEL });
        if (compressed.byteLength + ZSTD_HEADER_BYTES < raw.byteLength) {
          const out = new Uint8Array(ZSTD_HEADER_BYTES + compressed.byteLength);
          out[0] = ZSTD_MAGIC_0;
          out[1] = ZSTD_MAGIC_1;
          out[2] = ZSTD_MAGIC_2;
          out[3] = ZSTD_MAGIC_3;
          out.set(compressed, ZSTD_HEADER_BYTES);
          return out;
        }
      }
    }
    return json;
  };
  const applyOps = (ops: AuthorityBatchOperation[]) => {
    const insert = insertStmt!;
    const remove = deleteStmt!;
    for (const op of ops) {
      if (op.type === "put") insert.run(op.key, encodeValue(op.value));
      else remove.run(op.key);
    }
  };

  const decodeToJsonString = (stored: StoredValue): string => {
    if (typeof stored === "string") {
      return stored;
    }
    if (isZstdBlob(stored)) {
      const decompressed = Bun.zstdDecompressSync(stored.subarray(ZSTD_HEADER_BYTES));
      return textDecoder.decode(decompressed);
    }
    return textDecoder.decode(stored);
  };

  const decodeValue = (stored: StoredValue): unknown => {
    let jsonStr = "";
    try {
      jsonStr = decodeToJsonString(stored);
      return JSON.parse(jsonStr);
    } catch {
      console.warn("[SQLite] Corrupted value:", jsonStr?.substring?.(0, 60));
      return null;
    }
  };

  const storedValueEqualsExpected = (
    stored: StoredValue | undefined,
    expected: unknown
  ): boolean => {
    if (expected === null) return stored === undefined;
    if (stored === undefined) return false;
    try {
      const storedJson = decodeToJsonString(stored);
      if (storedJson === JSON.stringify(expected)) return true;
      return isDeepStrictEqual(JSON.parse(storedJson), expected);
    } catch {
      return false;
    }
  };

  return {
    [authorityBacking]: backingIdentity,
    capabilities: { durable: !isEphemeralPath && !isBulkLoad, atomicBatch: !isReadonly },
    get location() {
      return dbPath;
    },
    get status() {
      return isOpen ? "open" : "closed";
    },
    async open() {
      if (isOpen) return;
      if (useExclusiveLock) {
        heldLockPath = acquireExclusiveLock(dbPath);
      }
      try {
        db = isReadonly
          ? new Database(dbPath, { readonly: true })
          : new Database(dbPath, { create: true });
        ensureTable();
        isOpen = true;
        if (!isReadonly && !isBulkLoad && walCheckpointIntervalMs > 0) {
          walCheckpointTimer = setInterval(runWalMaintenance, walCheckpointIntervalMs);
          walCheckpointTimer.unref?.();
        }
      } catch (err) {
        if (db) {
          try {
            db.close(false);
          } catch {
            // ignore close error on failed open
          }
          db = undefined;
        }
        releaseExclusiveLock(heldLockPath);
        heldLockPath = undefined;
        throw err;
      }
    },
    async close() {
      if (!isOpen) {
        releaseExclusiveLock(heldLockPath);
        heldLockPath = undefined;
        return;
      }
      if (walCheckpointTimer) {
        clearInterval(walCheckpointTimer);
        walCheckpointTimer = undefined;
      }
      selectValueStmt = undefined;
      insertStmt = undefined;
      deleteStmt = undefined;
      // Release any still-active iterator statements before WAL checkpoint & close
      // so stale read cursors cannot block TRUNCATE or fail db.close(false) with SQLITE_BUSY.
      for (const finalize of Array.from(activeFinalizers)) {
        try {
          finalize();
        } catch {
          // Ignore already-finalized cursor errors
        }
      }
      activeFinalizers.clear();
      try {
        if (db) {
          if (!isReadonly && !isBulkLoad) {
            try {
              db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
            } catch {
              // Best-effort flush on close; never block shutdown.
            }
          }
          db.close(false);
          db = undefined;
        }
      } finally {
        isOpen = false;
        releaseExclusiveLock(heldLockPath);
        heldLockPath = undefined;
      }
    },
    async get(key: string): Promise<any> {
      assertOpen();
      const row = await runWithBusyRetry(() => selectValueStmt!.get(key));
      if (!row) {
        // 与 classic-level (level v9) 保持一致：缺失键返回 undefined，避免业务层
        // 未包裹 try/catch 的只读查询在切换驱动后意外抛出 500 NotFound。
        return undefined;
      }
      return decodeValue(row.value);
    },
    async batchGet(keys: string[]): Promise<AuthorityBatchGetItem[]> {
      assertOpen();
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

      const select = selectValueStmt!;
      const uniqueItems = await runWithBusyRetry(() =>
        db!.transaction(() =>
          uniqueKeys.map((key): AuthorityBatchGetItem => {
            const row = select.get(key);
            if (!row) {
              return { ok: false, error: { code: "NOT_FOUND", message: "Key not found" } };
            }
            return { ok: true, value: decodeValue(row.value) };
          }),
        )(),
      );

      return keys.map((k) => uniqueItems[keyToIdx.get(k)!]!);
    },
    async put(key: string, value: unknown) {
      assertWritable();
      await runWithBusyRetry(() => insertStmt!.run(key, encodeValue(value)));
    },
    async del(key: string) {
      assertWritable();
      await runWithBusyRetry(() => deleteStmt!.run(key));
    },
    async compareAndBatch(checks, ops) {
      assertWritable();
      return runWithBusyRetry(() =>
        db!.transaction(() => {
          const select = selectValueStmt!;
          for (const [key, expected] of checks) {
            const row = select.get(key);
            if (!storedValueEqualsExpected(row?.value, expected)) return false;
          }
          applyOps(ops);
          return true;
        }).immediate(),
      );
    },
    async batchWrite(ops: AuthorityBatchOperation[]) {
      assertWritable();
      await runWithBusyRetry(() => db!.transaction(() => applyOps(ops)).immediate());
    },
    createBatch(): AuthorityBatchWriter {
      const buffered: AuthorityBatchOperation[] = [];
      return {
        put(key, value) { buffered.push({ type: "put", key, value }); },
        del(key) { buffered.push({ type: "del", key }); },
        async write() {
          assertWritable();
          const ops = buffered.splice(0, buffered.length);
          await runWithBusyRetry(() => db!.transaction(() => applyOps(ops)).immediate());
        },
      };
    },
    iterator(
      options: AuthorityIteratorOptions = {}
    ): AsyncIterableIterator<IteratorResult> & { close: () => Promise<void> } {
      assertOpen();
      const conditions: string[] = [];
      const params: (string | number)[] = [];

      if (options.gt !== undefined) {
        conditions.push("key > ?");
        params.push(options.gt);
      }
      if (options.gte !== undefined) {
        conditions.push("key >= ?");
        params.push(options.gte);
      }
      if (options.lte !== undefined) {
        conditions.push("key <= ?");
        params.push(options.lte);
      }
      if (options.lt !== undefined) {
        conditions.push("key < ?");
        params.push(options.lt);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const orderClause = options.reverse ? "ORDER BY key DESC" : "ORDER BY key ASC";
      const selectClause = options.values === false ? "SELECT key FROM kv_store" : "SELECT key, value FROM kv_store";

      const limited = Number.isSafeInteger(options.limit) && options.limit! >= 0;
      if (limited) params.push(options.limit!);
      // 必须使用 db.prepare() 而非 db.query()：db.query() 会缓存 Statement，若在 finally 中
      // finalize() 会污染缓存导致下一次同形 SQL 的 iterator() 抛出 "Statement has finalized"；
      // prepare() 每次分配独立游标，支持嵌套/并发迭代且 finalize() 可安全立即释放读快照。
      const stmt = db!.prepare(`${selectClause} ${whereClause} ${orderClause}${limited ? " LIMIT ?" : ""}`);
      let finalized = false;
      const finalizeStmt = () => {
        if (finalized) return;
        finalized = true;
        activeFinalizers.delete(finalizeStmt);
        stmt.finalize();
      };
      activeFinalizers.add(finalizeStmt);

      const YIELD_EVERY_ROWS = 64;
      const yieldEventLoop = () =>
        new Promise<void>((resolveYield) => setImmediate(resolveYield));

      const gen = (async function* (): AsyncIterableIterator<IteratorResult> {
        // 有界分页（<= 1000 条）先一次性读出并释放读游标，防止调用方在 for-await 循环体内
        // 执行写操作或提前 break 时长时间占住读快照阻塞 WAL checkpoint。
        if (limited && options.limit! <= 1_000) {
          let rows: Array<{ key: string; value?: StoredValue }>;
          try {
            rows = stmt.all(...params) as Array<{ key: string; value?: StoredValue }>;
          } finally {
            finalizeStmt();
          }
          let yielded = 0;
          for (const row of rows) {
            const value = options.values === false ? undefined : decodeValue(row.value!);
            yield [row.key, value];
            yielded += 1;
            if (yielded % YIELD_EVERY_ROWS === 0) {
              await yieldEventLoop();
            }
          }
          return;
        }
        try {
          let yielded = 0;
          for (const row of stmt.iterate(...params)) {
            const value = options.values === false ? undefined : decodeValue((row as any).value);
            yield [(row as any).key, value];
            yielded += 1;
            if (yielded % YIELD_EVERY_ROWS === 0) {
              await yieldEventLoop();
            }
          }
        } finally {
          finalizeStmt();
        }
      })();

      return Object.assign(gen, {
        async close(): Promise<void> {
          try {
            await gen.return?.(undefined);
          } finally {
            finalizeStmt();
          }
        },
      });
    },
  };
}
