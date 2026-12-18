import fs from "fs";
import path from "path";
import { isLevelLockError } from "core/db/levelLockError";
import { asTrimmedLowercaseString } from "core/trimmedLowercaseString";
import { withPublicationBatch } from "./publicationBatch";
import type { AuthorityStore } from "./authorityStoreTypes";
import { createLegacyServerDb, type LegacyServerDb } from "./legacyServerDb";
import {
  createLevelAuthorityStore,
  safeJsonEncoding,
  type LevelAuthorityStoreOptions,
} from "./levelAuthorityStore";
import {
  formatAdaptiveLevelDbSummary,
  resolveAdaptiveLevelDbOptions,
  splitAdaptiveLevelDbOptionsForOverlay,
  type AdaptiveLevelDbTuningEnv,
} from "./levelDbAdaptiveTuning";
import { migrateLegacyLevelDbToSqliteIfNeeded } from "./levelDbToSqliteMigrator";
import { createMemoryAuthorityStore } from "./memoryAuthorityStore";
import { wrapWithMigrationDeltaTap } from "./migrationDeltaTap";
import {
  createSqliteAuthorityStore,
  type SqliteAuthorityStoreOptions,
} from "./sqliteAuthorityStore";
import {
  attachDialogMessageFts5Projection,
  bindDialogMessageFts5Handle,
} from "./dialogMessageFts5";
import {
  attachMemoryVNextFts5Projection,
  bindMemoryVNextFts5Handle,
} from "./memoryVNextFts5";
import {
  attachDialogUnreadProjection,
  bindDialogUnreadProjectionHandle,
} from "./dialogUnreadProjection";
import {
  attachTokenUsageProjection,
  bindTokenUsageProjectionHandle,
} from "./tokenUsageProjection";
import {
  attachNotificationsProjection,
  bindNotificationsProjectionHandle,
} from "./notificationsProjection";
import {
  attachDialogOwnerProjection,
  bindDialogOwnerProjectionHandle,
} from "./dialogOwnerProjection";
import {
  attachAgentThreadProjection,
  bindAgentThreadProjectionHandle,
} from "./agentThreadProjection";
import {
  attachChangeLogProjection,
  bindChangeLogProjectionHandle,
} from "./changeLogProjection";
import {
  attachTableRowProjection,
  bindTableRowProjectionHandle,
} from "./tableRowProjection";
import { shouldOpenDatabase } from "core/runtimeRole";
import { isShadowModeEnabled } from "core/shadowModeGuard";
import { createOverlayAuthorityStore } from "./overlayAuthorityStore";
import {
  createRoutedAuthorityStore,
  isRoutedAuthorityStore,
  resolveSysDbMode,
  resolveSysDbPath,
  type SysDbMode,
} from "./routedAuthorityStore";
import {
  resolveDiskSpaceFuseThresholds,
  withDiskSpaceWriteFuse,
} from "./diskSpaceFuse";
import {
    ServerDbRoleViolationError,
    SERVER_DB_ROLE_VIOLATION_MESSAGE,
} from "./serverDbRoleViolation";

export type ServerStoreDriver = "level" | "memory" | "sqlite";

export type ServerStoreFactoryEnv = AdaptiveLevelDbTuningEnv & {
  NOLO_SERVER_AUTHORITY_DRIVER?: string | undefined;
  NOLO_SERVER_OVERLAY_BASE_PATH?: string | undefined;
  NOLO_SHADOW_MODE?: string | undefined;
  NOLO_SYS_DB_MODE?: string | undefined;
  NOLO_SQLITE_EXCLUSIVE_LOCK?: string | undefined;
  NOLO_SYS_DB_PATH?: string | undefined;
};

export { safeJsonEncoding };
export type { SysDbMode };

export type ServerStoreRuntime = {
  authorityStore: AuthorityStore;
  serverDb: LegacyServerDb;
};

export type ServerStoreFactoryOptions = {
  driver?: ServerStoreDriver;
  env?: ServerStoreFactoryEnv;
  globalScope?: Record<string, unknown>;
};

function hasNonEmptyFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

/**
 * 磁盘真值优先的 Type 1 sys.sqlite 路由模式判定：
 * - 未显式配置 NOLO_SYS_DB_MODE 且磁盘存在非空 sys-leveldb.sqlite 时，自动启用 cutover；
 * - 显式配置关闭（off/false/0）但磁盘存在非空 sys-leveldb.sqlite 且非 shadow 模式时，Fail-Closed 拒绝启动。
 */
export function resolveEffectiveSysDbMode(
  dbPath: string,
  env: ServerStoreFactoryEnv | NodeJS.ProcessEnv = process.env,
): SysDbMode {
  const rawSysDbPath = resolveSysDbPath(dbPath, env).replace(/\/+$/, "");
  const sysDbPath = resolveSqliteFilePath(rawSysDbPath);
  const hasLegacySysLevelDb =
    sysDbPath !== rawSysDbPath && fs.existsSync(path.join(rawSysDbPath, "CURRENT"));
  const hasNonEmptySysDb = hasNonEmptyFile(sysDbPath) || hasLegacySysLevelDb;
  const rawMode = env.NOLO_SYS_DB_MODE?.trim();
  const parsedMode = resolveSysDbMode(env);

  if (!rawMode && hasNonEmptySysDb) {
    return "cutover";
  }
  if (parsedMode === "off" && hasNonEmptySysDb && !isShadowModeEnabled(env)) {
    throw new Error(
      `SYS_DB_FAIL_CLOSED: 磁盘存在非空 sys 库 (${hasNonEmptyFile(sysDbPath) ? sysDbPath : rawSysDbPath})，但 NOLO_SYS_DB_MODE=${rawMode} 显式关闭了 Type 1 路由；拒绝以孤立主库启动（如确需离线演练请设置 NOLO_SHADOW_MODE=1）`,
    );
  }
  return parsedMode;
}

export function getMountedServerSysDbMode(
  globalScope: Record<string, unknown> = globalThis as Record<string, unknown>,
): SysDbMode | null {
  const mode = globalScope.__serverAuthoritySysDbMode;
  if (mode === "off" || mode === "dual-write" || mode === "cutover") {
    return mode;
  }
  const store = globalScope.__serverAuthorityStore;
  if (isRoutedAuthorityStore(store)) {
    return store.routingMode;
  }
  return null;
}

export function ensureServerDbDirectory(dbPath: string) {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function createLevelBackedAuthorityStore(
  dbPath: string,
  options?: LevelAuthorityStoreOptions,
): AuthorityStore {
  const store = createLevelAuthorityStore(dbPath, options);
  const fuse = resolveDiskSpaceFuseThresholds();
  return withDiskSpaceWriteFuse(store, {
    targetPath: dbPath,
    minFreeBytes: fuse.minFreeBytes,
    minFreeRatio: fuse.minFreeRatio,
    disabled: fuse.disabled,
  });
}

/**
 * 将逻辑 dbPath 归一为 SQLite 文件路径：
 * - 若调用方已显式传入 `.sqlite` / `.db` 文件路径（且不是已有目录），保持原样；
 * - 若传入的是 LevelDB 风格目录路径（如 `data/leveldb` 或已存在的目录），自动追加 `.sqlite`
 *   后缀，与 `scripts/migrate/migrateLevelDbToSqlite.ts` 保持 1:1 一致，彻底避免 `SQLITE_CANTOPEN`。
 */
export function resolveSqliteFilePath(dbPath: string): string {
  const trimmed = dbPath.replace(/\/+$/, "");
  const isExistingDir = (() => {
    try {
      return fs.existsSync(trimmed) && fs.statSync(trimmed).isDirectory();
    } catch {
      return false;
    }
  })();
  if (!isExistingDir && /\.(?:sqlite|sqlite3|db)$/i.test(trimmed)) {
    return trimmed;
  }
  return `${trimmed}.sqlite`;
}

type SqliteProjectionProfile = "none" | "state" | "sys";

function createLegacyLevelDbAutoMigrateHook(
  legacyLevelDbDir: string,
): (targetSqlitePath: string) => Promise<void> {
  return async (targetSqlitePath: string) => {
    if (
      fs.existsSync(targetSqlitePath) ||
      !fs.existsSync(path.join(legacyLevelDbDir, "CURRENT"))
    ) {
      return;
    }
    try {
      const result = await migrateLegacyLevelDbToSqliteIfNeeded({
        sqliteDbPath: targetSqlitePath,
        legacyLevelDbDir,
      });
      if (result.migrated) {
        process.stderr.write(
          `✅ 已自动将遗留 LevelDB (${legacyLevelDbDir}) 无损迁移至 SQLite (${targetSqlitePath}, ${result.entryCount} 条记录)，原目录已保留作只读备份。\n`,
        );
      }
    } catch (cause) {
      if (
        isLevelLockError(cause) ||
        (cause as { code?: unknown } | null)?.code === "LEVEL_LOCKED"
      ) {
        throw cause;
      }
      const err = new Error(
        `LEGACY_LEVELDB_MIGRATION_FAILED: 检测到遗留 LevelDB (${legacyLevelDbDir}/CURRENT) 但自动迁移至 ${targetSqlitePath} 失败；已拒绝以空 SQLite 启动以防止遮蔽旧数据。请排查后重试或手动运行 bun scripts/migrate/migrateLevelDbToSqlite.ts。原因: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      ) as Error & { code: string };
      err.code = "LEGACY_LEVELDB_MIGRATION_FAILED";
      throw err;
    }
  };
}

function createSqliteBackedAuthorityStoreInternal(
  dbPath: string,
  options: SqliteAuthorityStoreOptions | undefined,
  projectionProfile: SqliteProjectionProfile,
): AuthorityStore {
  const sqliteFilePath = resolveSqliteFilePath(dbPath);
  const trimmedDbPath = dbPath.replace(/\/+$/, "");
  const shouldAutoMigrateLegacy =
    sqliteFilePath !== trimmedDbPath &&
    !options?.readonly &&
    !options?.bulkLoadMode &&
    !options?.onBeforeOpen;
  try {
    if (
      shouldAutoMigrateLegacy &&
      !fs.existsSync(sqliteFilePath) &&
      fs.existsSync(path.join(trimmedDbPath, "CURRENT"))
    ) {
      process.stderr.write(
        `⚠️ 检测到遗留 LevelDB 目录 (${trimmedDbPath}/CURRENT) 但尚未生成 ${sqliteFilePath}；` +
          `将在 open() 时自动执行纯 TS 无损迁移（失败将 Fail-Closed 拒绝建空库，如需回退可设置 NOLO_SERVER_AUTHORITY_DRIVER=level）。\n`,
      );
    }
  } catch {
    // Non-fatal diagnostic probe; never block store creation.
  }
  ensureServerDbDirectory(sqliteFilePath);
  const effectiveOptions: SqliteAuthorityStoreOptions | undefined = shouldAutoMigrateLegacy
    ? {
        ...options,
        onBeforeOpen: createLegacyLevelDbAutoMigrateHook(trimmedDbPath),
      }
    : options;
  const store = createSqliteAuthorityStore(sqliteFilePath, effectiveOptions);
  if (typeof store.registerWriteProjection === "function") {
    if (projectionProfile === "state") {
      attachDialogMessageFts5Projection(store);
      attachMemoryVNextFts5Projection(store);
      attachDialogUnreadProjection(store);
      attachTokenUsageProjection(store);
      attachNotificationsProjection(store);
      attachDialogOwnerProjection(store);
      attachAgentThreadProjection(store);
      attachChangeLogProjection(store);
      attachTableRowProjection(store);
    } else if (projectionProfile === "sys") {
      attachTokenUsageProjection(store);
    }
  }
  const fuse = resolveDiskSpaceFuseThresholds();
  const wrapped = withDiskSpaceWriteFuse(store, {
    targetPath: sqliteFilePath,
    minFreeBytes: fuse.minFreeBytes,
    minFreeRatio: fuse.minFreeRatio,
    disabled: fuse.disabled,
  });
  if (projectionProfile === "state") {
    bindDialogMessageFts5Handle(wrapped, store);
    bindMemoryVNextFts5Handle(wrapped, store);
    bindDialogUnreadProjectionHandle(wrapped, store);
    bindTokenUsageProjectionHandle(wrapped, store);
    bindNotificationsProjectionHandle(wrapped, store);
    bindDialogOwnerProjectionHandle(wrapped, store);
    bindAgentThreadProjectionHandle(wrapped, store);
    bindChangeLogProjectionHandle(wrapped, store);
    bindTableRowProjectionHandle(wrapped, store);
  } else if (projectionProfile === "sys") {
    bindTokenUsageProjectionHandle(wrapped, store);
  }
  return wrapped;
}

export function createSqliteBackedAuthorityStore(
  dbPath: string,
  options?: SqliteAuthorityStoreOptions,
): AuthorityStore {
  return createSqliteBackedAuthorityStoreInternal(dbPath, options, "none");
}

/**
 * Whether SQLite authority stores enforce a single-writer `.lock` file (default `true`).
 * Set `NOLO_SQLITE_EXCLUSIVE_LOCK=0` only for controlled blue-green dual-slot WAL overlap
 * paired with `NOLO_WORKER_MODE=standby` and `NOLO_WORKER_LEADER_LOCK_PATH`.
 * Fail-closed on unknown values.
 */
export function resolveSqliteExclusiveLock(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.NOLO_SQLITE_EXCLUSIVE_LOCK?.trim().toLowerCase();
  if (!raw || raw === "1" || raw === "true") {
    return true;
  }
  if (raw === "0" || raw === "false") {
    return false;
  }
  throw new Error(
    `Invalid NOLO_SQLITE_EXCLUSIVE_LOCK="${env.NOLO_SQLITE_EXCLUSIVE_LOCK}" (expected "1"/"true" or "0"/"false")`,
  );
}

export function resolveServerStoreDriver(
  env: ServerStoreFactoryEnv | NodeJS.ProcessEnv = process.env
): ServerStoreDriver {
  const rawDriver = asTrimmedLowercaseString(env.NOLO_SERVER_AUTHORITY_DRIVER);
  if (!rawDriver) return "sqlite";
  if (rawDriver === "sqlite") return "sqlite";
  if (rawDriver === "level") return "level";
  if (rawDriver === "memory") return "memory";
  throw new Error(`Unsupported server authority store driver: ${rawDriver}`);
}

function createReadOnlyBaseWrapper(store: AuthorityStore): AuthorityStore {
  const rejectWrite = (): never => {
    const err = new Error("Overlay base store is strictly read-only") as Error & { code: string };
    err.code = "OVERLAY_BASE_READ_ONLY";
    throw err;
  };
  return {
    get capabilities() {
      return { durable: store.capabilities?.durable ?? false, atomicBatch: false };
    },
    get location() { return store.location; },
    get status() { return store.status; },
    open: () => store.open(),
    close: () => store.close(),
    get: <T>(key: string) => store.get<T>(key),
    ...(typeof store.batchGet === "function" ? { batchGet: (keys: string[]) => store.batchGet!(keys) } : {}),
    iterator: (opts) => store.iterator(opts),
    async put() { rejectWrite(); },
    async del() { rejectWrite(); },
    async batchWrite() { rejectWrite(); },
    createBatch() { return rejectWrite(); },
  };
}

export function createAuthorityStoreForDriver(
  driver: ServerStoreDriver,
  dbPath: string,
  env: ServerStoreFactoryEnv | NodeJS.ProcessEnv = process.env,
): AuthorityStore {
  switch (driver) {
    case "level": {
      const levelOptions = resolveAdaptiveLevelDbOptions({ env });
      const overlayBasePath = env.NOLO_SERVER_OVERLAY_BASE_PATH?.trim();
      if (overlayBasePath) {
        if (!isShadowModeEnabled(env)) {
          throw new Error(
            "NOLO_SERVER_OVERLAY_BASE_PATH requires NOLO_SHADOW_MODE=1 to prevent external side effects against production user data",
          );
        }
        if (path.resolve(overlayBasePath) === path.resolve(dbPath)) {
          throw new Error(
            `NOLO_SERVER_OVERLAY_BASE_PATH (${overlayBasePath}) must not equal the writable overlay dbPath (${dbPath})`,
          );
        }
        const { base: baseOptions, delta: deltaOptions } =
          splitAdaptiveLevelDbOptionsForOverlay(levelOptions);
        process.stderr.write(
          `- LevelDB 自适应调优 (overlay): ${formatAdaptiveLevelDbSummary(levelOptions)}\n`,
        );
        const readOnlyBase = createReadOnlyBaseWrapper(
          createLevelAuthorityStore(overlayBasePath, baseOptions),
        );
        const deltaStore = createLevelBackedAuthorityStore(dbPath, deltaOptions);
        return createOverlayAuthorityStore(readOnlyBase, deltaStore);
      }
      process.stderr.write(
        `- LevelDB 自适应调优: ${formatAdaptiveLevelDbSummary(levelOptions)}\n`,
      );
      const tapBase = (env as Record<string, string | undefined>).NOLO_MIGRATION_DELTA_TAP_PATH?.trim();
      const rawStateStore = createLevelBackedAuthorityStore(dbPath, levelOptions);
      const stateStore = tapBase
        ? wrapWithMigrationDeltaTap(rawStateStore, tapBase.endsWith(".jsonl") ? tapBase : path.join(tapBase, "state.delta.jsonl"))
        : rawStateStore;
      const sysDbMode = resolveSysDbMode(env);
      if (sysDbMode !== "off") {
        const sysDbPath = resolveSysDbPath(dbPath, env);
        ensureServerDbDirectory(sysDbPath);
        const rawSysStore = createLevelBackedAuthorityStore(sysDbPath, levelOptions);
        const sysStore = tapBase
          ? wrapWithMigrationDeltaTap(rawSysStore, tapBase.endsWith(".jsonl") ? `${tapBase}.sys.jsonl` : path.join(tapBase, "sys.delta.jsonl"))
          : rawSysStore;
        process.stderr.write(
          `- Type 1 sys.db 物理路由已启用 (mode=${sysDbMode}, path=${sysDbPath})\n`,
        );
        return createRoutedAuthorityStore({
          stateStore,
          sysStore,
          mode: sysDbMode,
        });
      }
      return stateStore;
    }
    case "memory":
      return createMemoryAuthorityStore(dbPath);
    case "sqlite": {
      const overlayBasePath = env.NOLO_SERVER_OVERLAY_BASE_PATH?.trim();
      if (overlayBasePath) {
        if (!isShadowModeEnabled(env)) {
          throw new Error(
            "NOLO_SERVER_OVERLAY_BASE_PATH requires NOLO_SHADOW_MODE=1 to prevent external side effects against production user data",
          );
        }
        const resolvedBase = resolveSqliteFilePath(overlayBasePath);
        const resolvedDelta = resolveSqliteFilePath(dbPath);
        if (path.resolve(resolvedBase) === path.resolve(resolvedDelta)) {
          throw new Error(
            `NOLO_SERVER_OVERLAY_BASE_PATH (${overlayBasePath}) must not equal the writable overlay dbPath (${dbPath})`,
          );
        }
        const readOnlyBase = createReadOnlyBaseWrapper(
          createSqliteAuthorityStore(resolvedBase, { readonly: true }),
        );
        const deltaStore = createSqliteBackedAuthorityStore(resolvedDelta, {
          synchronous: "NORMAL",
          pageSize: 8192,
        });
        return createOverlayAuthorityStore(readOnlyBase, deltaStore);
      }

      const rawSysDbPath = resolveSysDbPath(dbPath, env);
      const sysDbPath = resolveSqliteFilePath(rawSysDbPath);
      const sysDbMode = resolveEffectiveSysDbMode(dbPath, env);
      const exclusiveLock = resolveSqliteExclusiveLock(env);
      const stateStore = createSqliteBackedAuthorityStoreInternal(
        dbPath,
        {
          synchronous: "NORMAL",
          pageSize: 8192,
          exclusiveLock,
        },
        "state",
      );
      if (sysDbMode !== "off") {
        ensureServerDbDirectory(sysDbPath);
        const sysStore = createSqliteBackedAuthorityStoreInternal(
          rawSysDbPath,
          {
            synchronous: "FULL",
            pageSize: 4096,
            exclusiveLock,
          },
          "sys",
        );
        process.stderr.write(
          `- Type 1 sys.sqlite 物理路由已启用 (mode=${sysDbMode}, path=${sysDbPath})\n`,
        );
        return createRoutedAuthorityStore({
          stateStore,
          sysStore,
          mode: sysDbMode,
        });
      }
      return stateStore;
    }
  }
}

/**
 * chat-proxy 等非 core 角色使用的「拒绝访问」store。
 *
 * 存在的唯一理由：**绝不能构造 real Level 实例**。`new Level()` 的构造器会在
 * `process.nextTick` 自动 open（abstract-level 的 autoOpen），于是「只是 import
 * 了 db.ts」就足以握住 LevelDB 的 LOCK —— 2026-10-18 生产整站 502 就是这么来的：
 * chat-proxy 先起、抢锁，core 等 NOLO_SERVER_DB_OPEN_LOCK_TIMEOUT_MS 超时崩溃循环。
 * 事后在 ensureServerDbOpen() 里补门禁已经太晚（实测：import 时 status 就是 opening）。
 *
 * 因此这里返回一个永远不碰磁盘的 store：open/get/put/... 一律抛 tagged 错误，
 * status 恒为 "closed"（如实反映「本进程没有库」）。close() 是 no-op —— 关机路径
 * 会无条件调用它，不该因为「本来就没开」而让关机失败。
 */
export function createRoleBlockedAuthorityStore(dbPath: string): AuthorityStore {
  const blocked = (): never => {
    throw new ServerDbRoleViolationError(SERVER_DB_ROLE_VIOLATION_MESSAGE);
  };
  async function* blockedIterator(): AsyncIterableIterator<[string, unknown]> {
    blocked();
  }
  return {
    capabilities: { durable: false, atomicBatch: false },
    location: dbPath,
    status: "closed",
    async open() {
      blocked();
    },
    async close() {
      // 从未打开过：让 shutdown 路径照常走完。
    },
    async get<T>(): Promise<T> {
      return blocked();
    },
    async put() {
      blocked();
    },
    async del() {
      blocked();
    },
    async batchWrite() {
      blocked();
    },
    createBatch() {
      return blocked();
    },
    iterator: blockedIterator,
  };
}

export function getOrCreateServerStoreRuntime(
  dbPath: string,
  options: ServerStoreFactoryOptions = {}
): ServerStoreRuntime {
  // 角色守卫必须在**任何**磁盘副作用之前：不 mkdir、不 new Level、不写 globalScope。
  // 放在 ensureServerDbDirectory/构造之后都晚了 —— 构造即抢锁（见 createRoleBlockedAuthorityStore）。
  if (!shouldOpenDatabase()) {
    const blocker = createRoleBlockedAuthorityStore(dbPath);
    return { authorityStore: blocker, serverDb: createLegacyServerDb(blocker) };
  }

  const globalScope =
    options.globalScope ?? (globalThis as Record<string, unknown>);
  const driver = options.driver ?? resolveServerStoreDriver(options.env);
  const cachedDriver = globalScope.__serverAuthorityStoreDriver;

  ensureServerDbDirectory(dbPath);

  if (
    globalScope.__serverAuthorityStore &&
    typeof cachedDriver === "string" &&
    cachedDriver !== driver
  ) {
    throw new Error(
      `Server authority store already initialized with driver ${cachedDriver}, cannot reuse it for ${driver}`
    );
  }

  if (!globalScope.__serverAuthorityStore) {
    const rawStore = createAuthorityStoreForDriver(
      driver,
      dbPath,
      options.env ?? process.env
    );
    globalScope.__serverAuthorityStore = withPublicationBatch(rawStore);
    globalScope.__serverAuthorityStoreDriver = driver;
    globalScope.__serverAuthoritySysDbMode = isRoutedAuthorityStore(rawStore)
      ? rawStore.routingMode
      : "off";
  } else if (!cachedDriver) {
    globalScope.__serverAuthorityStoreDriver = driver;
  }

  const authorityStore = globalScope.__serverAuthorityStore as AuthorityStore;

  if (!globalScope.__serverDb) {
    globalScope.__serverDb = createLegacyServerDb(authorityStore);
  }

  return {
    authorityStore,
    serverDb: globalScope.__serverDb as LegacyServerDb,
  };
}
