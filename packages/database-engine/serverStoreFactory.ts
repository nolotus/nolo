import fs from "fs";
import path from "path";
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
import { createMemoryAuthorityStore } from "./memoryAuthorityStore";
import { createSqliteAuthorityStore } from "./sqliteAuthorityStore";
import { shouldOpenDatabase } from "core/runtimeRole";
import { isShadowModeEnabled } from "core/shadowModeGuard";
import { createOverlayAuthorityStore } from "./overlayAuthorityStore";
import {
  createRoutedAuthorityStore,
  resolveSysDbMode,
  resolveSysDbPath,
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
  NOLO_SYS_DB_PATH?: string | undefined;
};

export { safeJsonEncoding };

export type ServerStoreRuntime = {
  authorityStore: AuthorityStore;
  serverDb: LegacyServerDb;
};

export type ServerStoreFactoryOptions = {
  driver?: ServerStoreDriver;
  env?: ServerStoreFactoryEnv;
  globalScope?: Record<string, unknown>;
};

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

export function resolveServerStoreDriver(
  env: ServerStoreFactoryEnv | NodeJS.ProcessEnv = process.env
): ServerStoreDriver {
  const rawDriver = asTrimmedLowercaseString(env.NOLO_SERVER_AUTHORITY_DRIVER);
  if (!rawDriver) return "level";
  if (rawDriver === "level") return "level";
  if (rawDriver === "memory") return "memory";
  if (rawDriver === "sqlite") return "sqlite";
  throw new Error(`Unsupported server authority store driver: ${rawDriver}`);
}

function createReadOnlyBaseWrapper(store: AuthorityStore): AuthorityStore {
  const rejectWrite = (): never => {
    const err = new Error("Overlay base store is strictly read-only") as Error & { code: string };
    err.code = "OVERLAY_BASE_READ_ONLY";
    throw err;
  };
  return {
    get location() { return store.location; },
    get status() { return store.status; },
    open: () => store.open(),
    close: () => store.close(),
    get: <T>(key: string) => store.get<T>(key),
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
      const stateStore = createLevelBackedAuthorityStore(dbPath, levelOptions);
      const sysDbMode = resolveSysDbMode(env);
      if (sysDbMode !== "off") {
        const sysDbPath = resolveSysDbPath(dbPath, env);
        ensureServerDbDirectory(sysDbPath);
        const sysStore = createLevelBackedAuthorityStore(sysDbPath, levelOptions);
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
    case "sqlite":
      return createSqliteAuthorityStore(dbPath);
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
    globalScope.__serverAuthorityStore = withPublicationBatch(createAuthorityStoreForDriver(
      driver,
      dbPath,
      options.env ?? process.env
    ));
    globalScope.__serverAuthorityStoreDriver = driver;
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
