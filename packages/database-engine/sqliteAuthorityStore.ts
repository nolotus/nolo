import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { authorityBacking, MAX_AUTHORITY_BATCH_GET_KEYS } from "./authorityStoreTypes";
import type {
  AuthorityBatchGetItem,
  AuthorityBatchOperation,
  AuthorityBatchWriter,
  AuthorityIteratorOptions,
  AuthorityStore,
} from "./authorityStoreTypes";
import {
  compressNlz1IfBeneficial,
  decompressNlz1,
  DEFAULT_NLZ1_MIN_BYTES,
  isNlz1Blob,
  isZstdRuntimeUnavailableError,
  type ZstdCodecRuntimeOptions,
} from "./zstdCodec";

type IteratorResult = [string, unknown];
type StoredValue = string | Uint8Array;

const DEFAULT_COMPRESS_MIN_BYTES = DEFAULT_NLZ1_MIN_BYTES;

export type SqliteStatement<Row = Record<string, unknown>, Params extends readonly unknown[] = unknown[]> = {
  get(...params: Params): Row | null | undefined;
  run(...params: Params): unknown;
  all(...params: Params): Row[];
  iterate(...params: Params): IterableIterator<Row>;
  finalize?(): void;
};

export interface SqliteProjectionHandle {
  exec(sql: string): void;
  query<Row = Record<string, unknown>, Params extends readonly unknown[] = unknown[]>(
    sql: string,
  ): SqliteStatement<Row, Params>;
  prepare<Row = Record<string, unknown>, Params extends readonly unknown[] = unknown[]>(
    sql: string,
  ): SqliteStatement<Row, Params>;
}

export interface SqliteWriteDeleteOptions {
  /**
   * When true, FTS5 full-text projections retain their indexed document on key
   * deletion (used exclusively when pruning archived cold dialog messages from
   * hot `kv_store` so historical messages remain searchable via FTS5).
   * Non-FTS5 projections still receive `onDel` normally.
   */
  preserveFts5Index?: boolean;
}

export type SqliteBatchDeleteOperation = {
  type: "del";
  key: string;
  preserveFts5Index?: boolean;
};

export type SqliteAuthorityBatchOperation =
  | AuthorityBatchOperation
  | SqliteBatchDeleteOperation;

export interface SqliteWriteProjection {
  readonly name: string;
  ensureSchema(db: SqliteProjectionHandle): void;
  onPut(db: SqliteProjectionHandle, key: string, value: unknown): void;
  onDel(
    db: SqliteProjectionHandle,
    key: string,
    options?: SqliteWriteDeleteOptions,
  ): void;
  deleteByScope?(db: SqliteProjectionHandle, scope: string): void;
}

export interface SqliteAuthorityStore extends AuthorityStore {
  readonly hasDedicatedWalReader?: boolean;
  del(key: string, options?: SqliteWriteDeleteOptions): Promise<void>;
  batchWrite(ops: readonly SqliteAuthorityBatchOperation[]): Promise<void>;
  registerWriteProjection(projection: SqliteWriteProjection): void;
  deleteProjectionScope?(scope: string): Promise<void>;
  runReadOnlyQuery<T>(fn: (db: SqliteProjectionHandle) => T): Promise<T>;
  runWriteTransaction<T>(fn: (db: SqliteProjectionHandle) => T): Promise<T>;
  vacuumInto(targetPath: string): Promise<void>;
  optimize(options?: { forceFull?: boolean }): boolean;
}

export type SqliteDbAdapter = {
  exec(sql: string): void;
  query<Row = Record<string, unknown>, Params extends readonly unknown[] = unknown[]>(sql: string): SqliteStatement<Row, Params>;
  prepare<Row = Record<string, unknown>, Params extends readonly unknown[] = unknown[]>(sql: string): SqliteStatement<Row, Params>;
  transaction<T>(fn: () => T, immediate?: boolean): T;
  close(throwOnError?: boolean): void;
};

type NodeSqliteDatabaseLike = {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
};

export function createNodeSqliteAdapter(db: NodeSqliteDatabaseLike): SqliteDbAdapter {
  let txDepth = 0;
  return {
    exec(sql) {
      db.exec(sql);
    },
    query<Row = Record<string, unknown>, Params extends readonly unknown[] = unknown[]>(sql: string) {
      return db.prepare(sql) as unknown as SqliteStatement<Row, Params>;
    },
    prepare<Row = Record<string, unknown>, Params extends readonly unknown[] = unknown[]>(sql: string) {
      return db.prepare(sql) as unknown as SqliteStatement<Row, Params>;
    },
    transaction<T>(fn: () => T, immediate = false): T {
      if (txDepth === 0) {
        db.exec(immediate ? "BEGIN IMMEDIATE" : "BEGIN");
        txDepth = 1;
        try {
          const result = fn();
          db.exec("COMMIT");
          return result;
        } catch (error) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // Ignore rollback failure when transaction is already aborted.
          }
          throw error;
        } finally {
          txDepth = 0;
        }
      }
      const savepoint = `sp_${txDepth}`;
      db.exec(`SAVEPOINT ${savepoint}`);
      txDepth += 1;
      try {
        const result = fn();
        db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        return result;
      } catch (error) {
        try {
          db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        } catch {
          // Ignore rollback failure when transaction is already aborted.
        }
        throw error;
      } finally {
        txDepth -= 1;
      }
    },
    close() {
      db.close();
    },
  };
}

async function openSqliteAdapter(
  dbPath: string,
  options: { readonly?: boolean } = {},
): Promise<SqliteDbAdapter> {
  const isEphemeral =
    dbPath === ":memory:" ||
    dbPath === "" ||
    /^file:(?::memory:|.*[?&]mode=memory(?:&|$))/i.test(dbPath);
  if (!options.readonly && !isEphemeral) {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
    const { Database } = await import("bun:sqlite");
    const db = options.readonly
      ? new Database(dbPath, { readonly: true })
      : new Database(dbPath, { create: true });
    return {
      exec(sql) {
        db.exec(sql);
      },
      query<Row = Record<string, unknown>, Params extends readonly unknown[] = unknown[]>(sql: string) {
        return db.query(sql) as unknown as SqliteStatement<Row, Params>;
      },
      prepare<Row = Record<string, unknown>, Params extends readonly unknown[] = unknown[]>(sql: string) {
        return db.prepare(sql) as unknown as SqliteStatement<Row, Params>;
      },
      transaction<T>(fn: () => T, immediate = false): T {
        const tx = db.transaction(fn);
        return immediate ? tx.immediate() : tx();
      },
      close(throwOnError = false) {
        db.close(throwOnError);
      },
    };
  }
  const nodeSqliteModule = "node:sqlite";
  let DatabaseSync: new (location: string, opts?: { readOnly?: boolean }) => {
    exec(sql: string): void;
    prepare(sql: string): SqliteStatement;
    close(): void;
  };
  try {
    ({ DatabaseSync } = (await import(nodeSqliteModule)) as {
      DatabaseSync: typeof DatabaseSync;
    });
  } catch (error) {
    throw new Error(
      `Failed to load built-in "node:sqlite" (Node.js >= 22.13.0 or Bun is required; current runtime: ${process.version}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const db = new DatabaseSync(dbPath, options.readonly ? { readOnly: true } : undefined);
  return createNodeSqliteAdapter(db);
}

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS kv_store (
    key TEXT PRIMARY KEY NOT NULL,
    value BLOB NOT NULL
  ) WITHOUT ROWID
`;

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
  /** 后台定期执行 WAL checkpoint 维护的周期（毫秒），默认 5 分钟；设为 0 关闭。 */
  walCheckpointIntervalMs?: number;
  /** -wal 文件达到该字节数时触发告警并执行 TRUNCATE checkpoint 回收磁盘空间（默认 256MB）；低于阈值时执行 PASSIVE checkpoint。 */
  walWarnBytes?: number;
  /**
   * 非只读模式下是否启用单进程独占写锁（`${dbPath}.lock`，默认 true）。
   * 保护账本/媒体任务恢复/ChangeLog seq 等依赖单写者契约的业务，防止双进程脑裂。
   */
  exclusiveLock?: boolean;
  /** 可选 Zstd 运行时后端覆盖（用于跨运行时 Node `node:zlib` 回退测试，零全局污染）。 */
  zstdRuntimeOptions?: ZstdCodecRuntimeOptions;
  /** 可选同事务写投影（如 FTS5 全文检索索引），与 kv_store 在同一 SQLite 事务内原子提交或回滚。 */
  projections?: readonly SqliteWriteProjection[];
  /** 可选底层 SQLite 适配器工厂覆盖（用于故障注入测试，零全局污染）。 */
  openAdapter?: (dbPath: string, opts: { readonly?: boolean }) => Promise<SqliteDbAdapter>;
  /**
   * 非只读、非内存、非 bulkLoad 模式下，在获取独占写锁和打开 SQLite 文件前调用的一次性异步钩子。
   * 用于自托管/服务端在发现未迁移的遗留 LevelDB 目录时自动无损迁移并 Fail-Closed，防止空库遮蔽旧数据。
   */
  onBeforeOpen?: (dbPath: string) => Promise<void>;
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

function createLevelLockedError(
  dbPath: string,
  ownerPid?: number,
): Error & { code: "LEVEL_LOCKED"; ownerPid?: number } {
  const detail = ownerPid ? ` (held by pid ${ownerPid})` : "";
  const err = new Error(
    `SQLite authority store is locked by another writer${detail}: ${dbPath}`,
  ) as Error & { code: "LEVEL_LOCKED"; ownerPid?: number };
  err.code = "LEVEL_LOCKED";
  if (ownerPid !== undefined) {
    err.ownerPid = ownerPid;
  }
  return err;
}

const UNWRITTEN_LOCK_GRACE_MS = 5_000;

export function acquireExclusiveLock(dbPath: string): string {
  const lockPath = resolve(`${dbPath}.lock`);
  if (activeExclusiveLockPaths.has(lockPath)) {
    throw createLevelLockedError(dbPath, process.pid);
  }
  mkdirSync(dirname(lockPath), { recursive: true });
  const tryCreate = (): boolean => {
    const fd = openSync(lockPath, "wx", 0o600);
    try {
      writeSync(fd, `${process.pid}\n${Date.now()}\n`);
    } catch (writeErr) {
      try {
        closeSync(fd);
      } catch {}
      try {
        unlinkSync(lockPath);
      } catch {}
      throw writeErr;
    }
    closeSync(fd);
    activeExclusiveLockPaths.add(lockPath);
    registerExitLockCleanup();
    return true;
  };
  const inspectLockOwner = (): "missing" | "stale" => {
    let ownerPid = 0;
    try {
      const content = readFileSync(lockPath, "utf8");
      ownerPid = Number.parseInt(content.split(/\r?\n/)[0] ?? "", 10);
    } catch (readErr: any) {
      if (readErr?.code === "ENOENT") return "missing";
      throw createLevelLockedError(dbPath);
    }
    if (Number.isSafeInteger(ownerPid) && ownerPid > 0 && isProcessAlive(ownerPid)) {
      throw createLevelLockedError(dbPath, ownerPid);
    }
    if (!Number.isSafeInteger(ownerPid) || ownerPid <= 0) {
      let mtimeMs = Date.now();
      try {
        mtimeMs = statSync(lockPath).mtimeMs;
      } catch (statErr: any) {
        if (statErr?.code === "ENOENT") return "missing";
        throw createLevelLockedError(dbPath);
      }
      // Newly created lock file whose PID has not been written yet: do not steal.
      if (Date.now() - mtimeMs < UNWRITTEN_LOCK_GRACE_MS) {
        throw createLevelLockedError(dbPath);
      }
    }
    return "stale";
  };

  const reclaimLockPath = `${lockPath}.reclaim`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      tryCreate();
      return lockPath;
    } catch (err: any) {
      if (err?.code !== "EEXIST") throw err;
      if (inspectLockOwner() === "missing") continue;

      // Serialize stale-lock re-inspection, quarantine, and replacement behind an exclusive
      // reclaim lock so two concurrent reclaimers can never delete a winner's fresh live lock.
      let reclaimFd: number | null = null;
      try {
        try {
          reclaimFd = openSync(reclaimLockPath, "wx", 0o600);
        } catch (reclaimErr: any) {
          if (reclaimErr?.code !== "EEXIST") throw createLevelLockedError(dbPath);
          let reclaimMtimeMs = Date.now();
          try {
            reclaimMtimeMs = statSync(reclaimLockPath).mtimeMs;
          } catch (statErr: any) {
            if (statErr?.code === "ENOENT") continue;
            throw createLevelLockedError(dbPath);
          }
          if (Date.now() - reclaimMtimeMs < UNWRITTEN_LOCK_GRACE_MS) {
            throw createLevelLockedError(dbPath);
          }
          try {
            rmSync(reclaimLockPath, { force: true });
            reclaimFd = openSync(reclaimLockPath, "wx", 0o600);
          } catch {
            throw createLevelLockedError(dbPath);
          }
        }

        const recheck = inspectLockOwner();
        if (recheck === "stale") {
          const quarantine = `${lockPath}.stale-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          try {
            renameSync(lockPath, quarantine);
            rmSync(quarantine, { force: true });
          } catch (renameErr: any) {
            if (renameErr?.code !== "ENOENT") {
              throw createLevelLockedError(dbPath);
            }
          }
        }
        try {
          tryCreate();
          return lockPath;
        } catch (createErr: any) {
          if (createErr?.code !== "EEXIST") throw createErr;
        }
      } finally {
        if (reclaimFd !== null) {
          try {
            closeSync(reclaimFd);
          } catch {}
          try {
            unlinkSync(reclaimLockPath);
          } catch {}
        }
      }
    }
  }
  throw createLevelLockedError(dbPath);
}

export function releaseExclusiveLock(lockPath: string | undefined) {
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
const DEFAULT_READER_CACHE_SIZE_KIB = 4_000;
const MAX_READER_MMAP_SIZE_BYTES = 64 * 1024 * 1024;
const DEFAULT_ANALYSIS_LIMIT = 400;

const BUSY_RETRY_MAX_ATTEMPTS = 6;

function isSqliteBusyError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (
    typeof code === "string" &&
    (code === "SQLITE_BUSY" ||
      code.startsWith("SQLITE_BUSY_") ||
      code === "SQLITE_LOCKED" ||
      code.startsWith("SQLITE_LOCKED_"))
  ) {
    return true;
  }
  const msg = String((error as { message?: unknown } | null)?.message ?? error ?? "");
  return /SQLITE_BUSY|SQLITE_LOCKED|database(?: table)? is locked/i.test(msg);
}

function isSqliteReadonlyError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (
    typeof code === "string" &&
    (code === "SQLITE_READONLY" || code.startsWith("SQLITE_READONLY_"))
  ) {
    return true;
  }
  const msg = String((error as { message?: unknown } | null)?.message ?? error ?? "");
  return /SQLITE_READONLY|attempt to write a readonly database/i.test(msg);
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

export type SqliteValueCorruptedError = Error & {
  code: "SQLITE_VALUE_CORRUPTED";
  key: string;
};

function createValueCorruptedError(
  key: string,
  stage: "zstd" | "json",
  cause: unknown,
): SqliteValueCorruptedError {
  const err = new Error(
    `Corrupted SQLite value for key "${key}" (${stage} decode failed)`,
  ) as SqliteValueCorruptedError;
  err.code = "SQLITE_VALUE_CORRUPTED";
  err.key = key;
  (err as Error & { cause?: unknown }).cause = cause;
  return err;
}

function isValueCorruptedError(error: unknown): error is SqliteValueCorruptedError {
  return (
    error instanceof Error &&
    (error as { code?: unknown }).code === "SQLITE_VALUE_CORRUPTED"
  );
}

function parseWalCheckpointRow(row: unknown): {
  busy: number;
  log: number;
  checkpointed: number;
} {
  const r = (row ?? {}) as {
    busy?: unknown;
    log?: unknown;
    checkpointed?: unknown;
  };
  const toInt = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  return {
    busy: toInt(r.busy),
    log: toInt(r.log),
    checkpointed: toInt(r.checkpointed),
  };
}

export function createSqliteAuthorityStore(
  dbPath: string,
  options: SqliteAuthorityStoreOptions = {},
): SqliteAuthorityStore {
  let db: SqliteDbAdapter | undefined;
  let readerDb: SqliteDbAdapter | undefined;
  let projectionHandle: SqliteProjectionHandle | undefined;
  let readerProjectionHandle: SqliteProjectionHandle | undefined;
  let isOpen = false;
  let inWriteTransactionDepth = 0;
  let openingPromise: Promise<void> | undefined;
  let heldLockPath: string | undefined;
  let walCheckpointTimer: ReturnType<typeof setInterval> | undefined;
  let selectValueStmt: SqliteStatement<{ value: StoredValue }, [string]> | undefined;
  let readerSelectValueStmt: SqliteStatement<{ value: StoredValue }, [string]> | undefined;
  let insertStmt: SqliteStatement<unknown, [string, StoredValue]> | undefined;
  let deleteStmt: SqliteStatement<unknown, [string]> | undefined;
  const activeFinalizers = new Set<() => void>();
  const backingIdentity = {};
  const projections: SqliteWriteProjection[] = options.projections
    ? [...options.projections]
    : [];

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
    if (!isOpen || !db || isReadonly || isBulkLoad || isEphemeralPath) return;
    try {
      let walBytes = 0;
      try {
        walBytes = statSync(`${dbPath}-wal`).size;
      } catch {
        walBytes = 0;
      }
      if (walBytes <= 0) return;

      const walMiB = (walBytes / (1024 * 1024)).toFixed(1);
      const mode = walBytes >= walWarnBytes ? "TRUNCATE" : "PASSIVE";
      if (mode === "TRUNCATE") {
        console.warn(
          `[SQLite] WAL size ${walMiB} MiB exceeded threshold on ${dbPath}; running TRUNCATE checkpoint`,
        );
      }
      let rawResult: unknown;
      if (mode === "TRUNCATE" && busyTimeoutMs > 0) {
        // TRUNCATE invokes SQLite's busy handler; temporarily set busy_timeout=0 so
        // periodic background maintenance never blocks the event loop when a reader pins WAL.
        db.exec("PRAGMA busy_timeout = 0;");
        try {
          rawResult = db.query("PRAGMA wal_checkpoint(TRUNCATE);").get();
        } finally {
          db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
        }
      } else {
        rawResult = db.query(`PRAGMA wal_checkpoint(${mode});`).get();
      }
      const result = parseWalCheckpointRow(rawResult);
      if (result.busy === 1 && (mode === "TRUNCATE" || (result.log > 0 && result.checkpointed < result.log))) {
        console.warn(
          `[SQLite] WAL checkpoint stalled by active reader on ${dbPath} (mode=${mode}, busy=${result.busy}, checkpointed=${result.checkpointed}, log=${result.log}, walMiB=${walMiB})`,
        );
      }
    } catch (error) {
      console.warn(
        "[SQLite] Periodic WAL checkpoint skipped:",
        error instanceof Error ? error.message : String(error),
      );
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
      db!.exec(`PRAGMA analysis_limit = ${DEFAULT_ANALYSIS_LIMIT};`);
      db!.exec(CREATE_TABLE_SQL);
      insertStmt = db!.query("INSERT OR REPLACE INTO kv_store (key, value) VALUES (?, ?)");
      deleteStmt = db!.query("DELETE FROM kv_store WHERE key = ?");
    }
    projectionHandle = createProjectionHandle(db!);
    if (!isReadonly) {
      for (const projection of projections) {
        projection.ensureSchema(projectionHandle);
      }
    }
    selectValueStmt = db!.query("SELECT value FROM kv_store WHERE key = ?");
  };

  const createProjectionHandle = (adapter: SqliteDbAdapter): SqliteProjectionHandle => ({
    exec(sql: string) {
      adapter.exec(sql);
    },
    query<Row = Record<string, unknown>, Params extends readonly unknown[] = unknown[]>(sql: string) {
      return adapter.query<Row, Params>(sql);
    },
    prepare<Row = Record<string, unknown>, Params extends readonly unknown[] = unknown[]>(sql: string) {
      return adapter.prepare<Row, Params>(sql);
    },
  });

  const configureReader = (reader: SqliteDbAdapter) => {
    reader.exec("PRAGMA query_only = ON;");
    reader.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
    reader.exec("PRAGMA temp_store = MEMORY;");
    reader.exec(`PRAGMA cache_size = -${DEFAULT_READER_CACHE_SIZE_KIB};`);
    const readerMmapBytes = Math.min(mmapSizeBytes, MAX_READER_MMAP_SIZE_BYTES);
    if (readerMmapBytes > 0) {
      reader.exec(`PRAGMA mmap_size = ${readerMmapBytes};`);
    }
    readerProjectionHandle = createProjectionHandle(reader);
    readerSelectValueStmt = reader.query("SELECT value FROM kv_store WHERE key = ?");
  };

  const useDedicatedReader = (): boolean =>
    readerDb !== undefined && inWriteTransactionDepth === 0;

  const withWriteTxDepth = <T>(fn: () => T): T => {
    inWriteTransactionDepth += 1;
    try {
      return fn();
    } finally {
      inWriteTransactionDepth -= 1;
    }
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
      const compressed = compressNlz1IfBeneficial(raw, compressMinBytes, options.zstdRuntimeOptions);
      if (compressed !== null) {
        return compressed;
      }
    }
    return json;
  };
  const applyOps = (ops: readonly SqliteAuthorityBatchOperation[]) => {
    const insert = insertStmt!;
    const remove = deleteStmt!;
    const handle = projectionHandle!;
    for (const op of ops) {
      if (op.type === "put") {
        insert.run(op.key, encodeValue(op.value));
        for (const projection of projections) {
          projection.onPut(handle, op.key, op.value);
        }
      } else {
        remove.run(op.key);
        const delOpts =
          (op as SqliteBatchDeleteOperation).preserveFts5Index === true
            ? { preserveFts5Index: true }
            : undefined;
        for (const projection of projections) {
          projection.onDel(handle, op.key, delOpts);
        }
      }
    }
  };

  const decodeToJsonString = (stored: StoredValue): string => {
    if (typeof stored === "string") {
      return stored;
    }
    if (isNlz1Blob(stored)) {
      const decompressed = decompressNlz1(stored, options.zstdRuntimeOptions);
      return textDecoder.decode(decompressed);
    }
    return textDecoder.decode(stored);
  };

  const decodeValue = (stored: StoredValue, key: string): unknown => {
    let jsonStr: string;
    try {
      jsonStr = decodeToJsonString(stored);
    } catch (cause) {
      if (isZstdRuntimeUnavailableError(cause)) {
        throw cause;
      }
      throw createValueCorruptedError(key, "zstd", cause);
    }
    try {
      return JSON.parse(jsonStr);
    } catch (cause) {
      throw createValueCorruptedError(key, "json", cause);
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
    } catch (cause) {
      if (isZstdRuntimeUnavailableError(cause)) {
        throw cause;
      }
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
    get hasDedicatedWalReader() {
      return isOpen && readerDb !== undefined;
    },
    async open() {
      if (isOpen) return;
      if (openingPromise) return openingPromise;
      const pending = (async () => {
        if (!isReadonly && !isEphemeralPath && !isBulkLoad && options.onBeforeOpen) {
          await options.onBeforeOpen(dbPath);
        }
        if (!isReadonly && !isEphemeralPath) {
          mkdirSync(dirname(dbPath), { recursive: true });
        }
        if (useExclusiveLock) {
          heldLockPath = acquireExclusiveLock(dbPath);
        }
        try {
          db = await (options.openAdapter ?? openSqliteAdapter)(dbPath, { readonly: isReadonly });
          ensureTable();
          if (!isReadonly && !isBulkLoad && !isEphemeralPath && !options.openAdapter) {
            const jmRow = db.query<{ journal_mode?: unknown }>("PRAGMA journal_mode;").get();
            if (String(jmRow?.journal_mode ?? "").toLowerCase() === "wal") {
              readerDb = await openSqliteAdapter(dbPath, { readonly: true });
              configureReader(readerDb);
            }
          }
          isOpen = true;
          if (!isReadonly && !isBulkLoad && walCheckpointIntervalMs > 0) {
            walCheckpointTimer = setInterval(runWalMaintenance, walCheckpointIntervalMs);
            walCheckpointTimer.unref?.();
          }
        } catch (err) {
          if (readerDb) {
            try {
              readerDb.close(false);
            } catch {
              // ignore close error on failed open
            }
            readerDb = undefined;
          }
          readerSelectValueStmt = undefined;
          readerProjectionHandle = undefined;
          if (db) {
            try {
              db.close(false);
            } catch {
              // ignore close error on failed open
            }
            db = undefined;
          }
          selectValueStmt = undefined;
          insertStmt = undefined;
          deleteStmt = undefined;
          projectionHandle = undefined;
          releaseExclusiveLock(heldLockPath);
          heldLockPath = undefined;
          throw err;
        }
      })();
      openingPromise = pending;
      try {
        await pending;
      } finally {
        if (openingPromise === pending) {
          openingPromise = undefined;
        }
      }
    },
    async close() {
      if (openingPromise) {
        await openingPromise.catch(() => {});
      }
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
      readerSelectValueStmt = undefined;
      insertStmt = undefined;
      deleteStmt = undefined;
      projectionHandle = undefined;
      readerProjectionHandle = undefined;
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
      let closeError: unknown;
      try {
        if (readerDb) {
          try {
            readerDb.close(false);
          } catch (err) {
            closeError = err;
          } finally {
            readerDb = undefined;
          }
        }
        if (db) {
          if (!isReadonly && !isBulkLoad && !isEphemeralPath) {
            try {
              // Avoid stalling shutdown for busyTimeoutMs when a readonly reader pins WAL
              // or an external blue-green writer holds a write lock.
              if (busyTimeoutMs > 0) db.exec("PRAGMA busy_timeout = 0;");
              try {
                db.exec("PRAGMA optimize;");
              } catch {
                // Best-effort query-planner stats persistence on close; never block shutdown.
              }
              db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
            } catch {
              // Best-effort flush on close; never block shutdown.
            }
          }
          try {
            db.close(false);
          } catch (err) {
            if (closeError === undefined) closeError = err;
          } finally {
            db = undefined;
          }
        }
      } finally {
        isOpen = false;
        inWriteTransactionDepth = 0;
        releaseExclusiveLock(heldLockPath);
        heldLockPath = undefined;
      }
      if (closeError !== undefined) {
        throw closeError;
      }
    },
    async get(key: string): Promise<any> {
      assertOpen();
      const stmt = useDedicatedReader() ? readerSelectValueStmt! : selectValueStmt!;
      const row = await runWithBusyRetry(() => stmt.get(key));
      if (!row) {
        // 与 classic-level (level v9) 保持一致：缺失键返回 undefined，避免业务层
        // 未包裹 try/catch 的只读查询在切换驱动后意外抛出 500 NotFound。
        return undefined;
      }
      return decodeValue(row.value, key);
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

      const useReader = useDedicatedReader();
      const select = useReader ? readerSelectValueStmt! : selectValueStmt!;
      const readBatchItem = (key: string): AuthorityBatchGetItem => {
        const row = select.get(key);
        if (!row) {
          return { ok: false, error: { code: "NOT_FOUND", message: "Key not found" } };
        }
        try {
          return { ok: true, value: decodeValue(row.value, key) };
        } catch (error) {
          if (isValueCorruptedError(error)) {
            return {
              ok: false,
              error: { code: error.code, message: error.message },
            };
          }
          throw error;
        }
      };
      const uniqueItems = await runWithBusyRetry(() =>
        useReader
          ? readerDb!.transaction(() => uniqueKeys.map(readBatchItem))
          : db!.transaction(() => uniqueKeys.map(readBatchItem)),
      );

      return keys.map((k) => uniqueItems[keyToIdx.get(k)!]!);
    },
    async put(key: string, value: unknown) {
      assertWritable();
      const encoded = encodeValue(value);
      if (projections.length === 0) {
        await runWithBusyRetry(() => insertStmt!.run(key, encoded));
        return;
      }
      const handle = projectionHandle!;
      await runWithBusyRetry(() =>
        db!.transaction(
          () =>
            withWriteTxDepth(() => {
              insertStmt!.run(key, encoded);
              for (const projection of projections) {
                projection.onPut(handle, key, value);
              }
            }),
          true
        ),
      );
    },
    async del(key: string, delOptions?: SqliteWriteDeleteOptions) {
      assertWritable();
      if (projections.length === 0) {
        await runWithBusyRetry(() => deleteStmt!.run(key));
        return;
      }
      const handle = projectionHandle!;
      const normalizedOpts =
        delOptions?.preserveFts5Index === true ? { preserveFts5Index: true } : undefined;
      await runWithBusyRetry(() =>
        db!.transaction(
          () =>
            withWriteTxDepth(() => {
              deleteStmt!.run(key);
              for (const projection of projections) {
                projection.onDel(handle, key, normalizedOpts);
              }
            }),
          true
        ),
      );
    },
    registerWriteProjection(projection: SqliteWriteProjection): void {
      if (projections.some((existing) => existing === projection || existing.name === projection.name)) {
        return;
      }
      projections.push(projection);
      if (isOpen && !isReadonly && projectionHandle) {
        projection.ensureSchema(projectionHandle);
      }
    },
    async runReadOnlyQuery<T>(fn: (db: SqliteProjectionHandle) => T): Promise<T> {
      assertOpen();
      const handle = useDedicatedReader() ? readerProjectionHandle! : projectionHandle!;
      return runWithBusyRetry(() => fn(handle));
    },
    async runWriteTransaction<T>(fn: (db: SqliteProjectionHandle) => T): Promise<T> {
      assertWritable();
      const handle = projectionHandle!;
      return runWithBusyRetry(() => db!.transaction(() => withWriteTxDepth(() => fn(handle)), true));
    },
    async deleteProjectionScope(scope: string): Promise<void> {
      assertWritable();
      if (!scope || projections.length === 0) return;
      const handle = projectionHandle!;
      await runWithBusyRetry(() =>
        db!.transaction(
          () =>
            withWriteTxDepth(() => {
              for (const projection of projections) {
                projection.deleteByScope?.(handle, scope);
              }
            }),
          true
        ),
      );
    },
    async vacuumInto(targetPath: string): Promise<void> {
      assertOpen();
      if (typeof targetPath !== "string" || targetPath.trim().length === 0 || targetPath.includes("\0")) {
        throw new Error("SQLite vacuumInto targetPath must be a non-empty string");
      }
      const resolvedTarget = resolve(targetPath.trim());
      if (existsSync(resolvedTarget)) {
        throw new Error(`SQLite vacuumInto target already exists: ${resolvedTarget}`);
      }
      mkdirSync(dirname(resolvedTarget), { recursive: true });
      await runWithBusyRetry(() => {
        const stmt = db!.prepare("VACUUM INTO ?");
        try {
          stmt.run(resolvedTarget);
        } finally {
          stmt.finalize?.();
        }
      });
    },
    optimize(optimizeOptions?: { forceFull?: boolean }): boolean {
      if (!isOpen || !db || isReadonly || inWriteTransactionDepth > 0) {
        return false;
      }
      const forceFull = optimizeOptions?.forceFull === true;
      const shouldZeroBusyTimeout = busyTimeoutMs > 0;
      if (shouldZeroBusyTimeout) {
        try {
          db.exec("PRAGMA busy_timeout = 0;");
        } catch (err) {
          if (isSqliteBusyError(err) || isSqliteReadonlyError(err)) {
            return false;
          }
          throw err;
        }
      }
      try {
        if (forceFull) {
          try {
            db.exec("PRAGMA optimize=0x10002;");
            return true;
          } catch (err) {
            if (isSqliteBusyError(err) || isSqliteReadonlyError(err)) {
              return false;
            }
            // Fallback for older SQLite builds (< 3.46) that do not support the 0x10002 bitmask.
            db.exec("PRAGMA optimize;");
            return true;
          }
        }
        db.exec("PRAGMA optimize;");
        return true;
      } catch (err) {
        if (isSqliteBusyError(err) || isSqliteReadonlyError(err)) {
          return false;
        }
        throw err;
      } finally {
        if (shouldZeroBusyTimeout) {
          try {
            db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
          } catch {
            // Best-effort restore if connection faulted.
          }
        }
      }
    },
    async compareAndBatch(checks, ops) {
      assertWritable();
      return runWithBusyRetry(() =>
        db!.transaction(
          () =>
            withWriteTxDepth(() => {
              const select = selectValueStmt!;
              for (const [key, expected] of checks) {
                const row = select.get(key);
                if (!storedValueEqualsExpected(row?.value, expected)) return false;
              }
              applyOps(ops);
              return true;
            }),
          true
        ),
      );
    },
    async batchWrite(ops: readonly SqliteAuthorityBatchOperation[]) {
      assertWritable();
      await runWithBusyRetry(() => db!.transaction(() => withWriteTxDepth(() => applyOps(ops)), true));
    },
    createBatch(): AuthorityBatchWriter {
      const buffered: AuthorityBatchOperation[] = [];
      return {
        put(key, value) { buffered.push({ type: "put", key, value }); },
        del(key) { buffered.push({ type: "del", key }); },
        async write() {
          assertWritable();
          const ops = buffered.splice(0, buffered.length);
          await runWithBusyRetry(() => db!.transaction(() => withWriteTxDepth(() => applyOps(ops)), true));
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
      // 延迟到生成器首次执行时才 prepare，避免调用方构造迭代器后直接 return() 或弃用时泄漏 Statement 与 activeFinalizers。
      const sql = `${selectClause} ${whereClause} ${orderClause}${limited ? " LIMIT ?" : ""}`;
      let stmt: SqliteStatement | undefined;
      let activeCursor: IterableIterator<Record<string, unknown>> | undefined;
      let finalized = false;
      const finalizeStmt = () => {
        if (finalized) return;
        finalized = true;
        activeFinalizers.delete(finalizeStmt);
        try {
          activeCursor?.return?.();
        } catch {
          // Ignore cursor close error during teardown
        }
        activeCursor = undefined;
        stmt?.finalize?.();
        stmt = undefined;
      };

      const YIELD_EVERY_ROWS = 64;
      const yieldEventLoop = () =>
        new Promise<void>((resolveYield) => setImmediate(resolveYield));

      const gen = (async function* (): AsyncIterableIterator<IteratorResult> {
        if (finalized) return;
        assertOpen();
        const targetDb = useDedicatedReader() ? readerDb! : db!;
        stmt = targetDb.prepare(sql);
        activeFinalizers.add(finalizeStmt);

        // 有界分页（<= 1000 条）先一次性读出并释放读游标，防止调用方在 for-await 循环体内
        // 执行写操作或提前 break 时长时间占住读快照阻塞 WAL checkpoint。
        if (limited && options.limit! <= 1_000) {
          let rows: Array<{ key: string; value?: StoredValue }>;
          try {
            rows = await runWithBusyRetry(
              () => stmt!.all(...params) as Array<{ key: string; value?: StoredValue }>,
            );
          } finally {
            finalizeStmt();
          }
          let yielded = 0;
          for (const row of rows) {
            const value = options.values === false ? undefined : decodeValue(row.value!, row.key);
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
          const cursor = await runWithBusyRetry(() => {
            const iter = stmt!.iterate(...params)[Symbol.iterator]();
            try {
              const first = iter.next();
              return { iter, first };
            } catch (err) {
              try {
                iter.return?.();
              } catch {}
              throw err;
            }
          });
          activeCursor = cursor.iter;
          let step = cursor.first;
          while (!step.done) {
            const rowTyped = step.value as { key: string; value?: StoredValue };
            const value = options.values === false ? undefined : decodeValue(rowTyped.value!, rowTyped.key);
            yield [rowTyped.key, value];
            yielded += 1;
            if (yielded % YIELD_EVERY_ROWS === 0) {
              await yieldEventLoop();
            }
            step = cursor.iter.next();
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
