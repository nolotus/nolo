import { join } from "node:path";
import { isLevelLockError } from "core/db/levelLockError";
import {
  migrateLegacyLevelDbToSqliteIfNeeded,
  type LevelDbMigrationResult,
} from "database-engine/levelDbToSqliteMigrator";

export type DesktopAuthorityDriver = "sqlite" | "level";

export type DesktopSqliteMigrationOutcome =
  | LevelDbMigrationResult
  | {
      migrated: false;
      entryCount: 0;
      skippedReason: "rollback-level-driver" | "migration-failed";
      error?: unknown;
    };

export type BootstrapDesktopAuthorityStorageOptions = {
  desktopChannelDir: string;
  env?: Record<string, string | undefined>;
  migrate?: (args: {
    sqliteDbPath: string;
    legacyLevelDbDir: string;
  }) => Promise<LevelDbMigrationResult>;
  log?: (message: string) => void;
  warn?: (message: string, error?: unknown) => void;
};

export type BootstrapDesktopAuthorityStorageResult = {
  driver: DesktopAuthorityDriver;
  dbPath: string;
  sqliteDbPath: string;
  legacyLevelDbDir: string;
  migration: DesktopSqliteMigrationOutcome;
};

function isDesktopLevelLockedError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    if ((current as { code?: unknown }).code === "LEVEL_LOCKED" || isLevelLockError(current)) {
      return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Configures desktop authority storage env (`NOLO_SERVER_AUTHORITY_DRIVER` and
 * `NOLO_SERVER_DB_PATH`) and performs a one-shot read-only migration from
 * `<desktopChannelDir>/data/leveldb` into `<desktopChannelDir>/data/authority.sqlite`
 * before spawning `serverChild` or calling `bootstrapServer()`.
 *
 * Escape hatch: setting `NOLO_SERVER_AUTHORITY_DRIVER=level` explicitly keeps the
 * legacy LevelDB directory and skips SQLite migration.
 */
export async function bootstrapDesktopAuthorityStorage(
  options: BootstrapDesktopAuthorityStorageOptions,
): Promise<BootstrapDesktopAuthorityStorageResult> {
  const {
    desktopChannelDir,
    env = process.env,
    migrate = migrateLegacyLevelDbToSqliteIfNeeded,
    log = (message) => console.log(message),
    warn = (message, error) => console.warn(message, error),
  } = options;

  const dataDir = join(desktopChannelDir, "data");
  const sqliteDbPath = join(dataDir, "authority.sqlite");
  const legacyLevelDbDir = join(dataDir, "leveldb");
  const requestedDriver = env.NOLO_SERVER_AUTHORITY_DRIVER?.trim().toLowerCase();

  if (requestedDriver === "level") {
    env.NOLO_SERVER_AUTHORITY_DRIVER = "level";
    env.NOLO_SERVER_DB_PATH = legacyLevelDbDir;
    log(`[desktop] authority storage rollback override active: driver=level path=${legacyLevelDbDir}`);
    return {
      driver: "level",
      dbPath: legacyLevelDbDir,
      sqliteDbPath,
      legacyLevelDbDir,
      migration: {
        migrated: false,
        entryCount: 0,
        skippedReason: "rollback-level-driver",
      },
    };
  }

  env.NOLO_SERVER_AUTHORITY_DRIVER = "sqlite";
  env.NOLO_SERVER_DB_PATH = sqliteDbPath;

  try {
    const migration = await migrate({
      sqliteDbPath,
      legacyLevelDbDir,
    });
    if (migration.migrated) {
      log(
        `[desktop] migrated legacy LevelDB (${migration.entryCount} entries) from ${legacyLevelDbDir} to ${sqliteDbPath}`,
      );
    }
    return {
      driver: "sqlite",
      dbPath: sqliteDbPath,
      sqliteDbPath,
      legacyLevelDbDir,
      migration,
    };
  } catch (error) {
    if (isDesktopLevelLockedError(error)) {
      throw error;
    }
    warn(
      `[desktop] failed to migrate legacy LevelDB at ${legacyLevelDbDir} into ${sqliteDbPath}; ` +
        "preserving data/leveldb untouched and continuing with SQLite",
      error,
    );
    return {
      driver: "sqlite",
      dbPath: sqliteDbPath,
      sqliteDbPath,
      legacyLevelDbDir,
      migration: {
        migrated: false,
        entryCount: 0,
        skippedReason: "migration-failed",
        error,
      },
    };
  }
}
