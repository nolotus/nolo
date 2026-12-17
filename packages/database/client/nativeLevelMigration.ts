// packages/database/client/nativeLevelMigration.ts
// One-shot, idempotent, lossless migration from the legacy @nolo/leveldb
// store ("nolo" + "rn-space-upload-file-ids") to NativeSqliteKvStore.
//
// Invariants:
// - The legacy LevelDB directories are NEVER deleted. They remain as the
//   rollback backup; `NOLO_RN_DB_BACKEND=leveldb` falls back to the legacy
//   LevelDB-backed store with zero data loss (see db.native.ts).
// - Re-running is a no-op once the migration marker (stored in the separate
//   `kv_meta` table, outside the user keyspace) is written. The marker is
//   written in its own tiny transaction AFTER all data chunks commit, so a
//   crash mid-migration leaves no marker and the next launch re-copies
//   everything (INSERT OR REPLACE semantics make this safe/idempotent).
// - Callers must gate all reads/writes on migration completion (db.native.ts
//   does: every store operation awaits `ready`), otherwise first-launch
//   reads can observe an empty/partial store and window writes can be
//   overwritten by the re-copy.
// - Batches commit transactionally (500 keys per executeBatch transaction).

import { NATIVE_SQLITE_TABLE, MIGRATION_META_TABLE } from "./nativeSqliteKvStore";
import type { NativeSqliteKvStore } from "./nativeSqliteKvStore";

/** Key inside the `kv_meta` table holding the migration completion marker. */
export const MIGRATION_MARKER_META_KEY = "migration:leveldb-to-sqlite:v1";

export interface LegacyLevelSource {
  /** Iterate [key, rawJsonStringValue] pairs in key order. Values must be the
   *  raw stored strings (the legacy wrapper stored `json`-encoded values);
   *  the migration copies them verbatim so decoding stays identical. */
  entries(): AsyncIterable<[string, string]>;
  countHint?: number;
}

export interface MigrationResult {
  migrated: boolean;
  /** "already-done" | "no-legacy-data" | "migrated" */
  reason: "already-done" | "no-legacy-data" | "migrated";
  copiedKeys: number;
  markerWritten: boolean;
}

export const MIGRATION_BATCH_SIZE = 500;

async function readMarker(target: NativeSqliteKvStore<any>): Promise<boolean> {
  const rows = await target.rawQuery(
    `SELECT value FROM ${MIGRATION_META_TABLE} WHERE key = ?`,
    [MIGRATION_MARKER_META_KEY],
  );
  if (rows.length === 0) return false;
  try {
    const parsed = JSON.parse(String(rows[0]!.value));
    return parsed?.version === 1;
  } catch {
    return false;
  }
}

/**
 * Copy all legacy entries into the SQLite target and write the completion
 * marker. Idempotent: safe to call on every launch; cheap no-op after first
 * success. `sourceName` is recorded in the marker for diagnostics.
 */
export async function migrateNativeLevelToSqliteIfNeeded(
  target: NativeSqliteKvStore<any>,
  sources: ReadonlyArray<{ name: string; source: LegacyLevelSource; keyPrefix: string }>,
  options: { batchSize?: number; now?: () => number } = {},
): Promise<MigrationResult> {
  const batchSize =
    typeof options.batchSize === "number" && Number.isFinite(options.batchSize)
      ? Math.max(1, Math.floor(options.batchSize))
      : MIGRATION_BATCH_SIZE;
  const now = options.now ?? (() => Date.now());
  // If called from inside `NativeSqliteKvStore.open()` (`onBeforeReady`),
  // status is already "opening" with backend open — awaiting `target.open()`
  // would deadlock on `openPromise`. `rawQuery` handles both states safely.
  if (target.status === "closed") {
    await target.open();
  }
  if (await readMarker(target)) {
    return { migrated: false, reason: "already-done", copiedKeys: 0, markerWritten: true };
  }

  let copied = 0;
  let pending: Array<[string, ...unknown[]]> = [];
  const flush = async () => {
    if (pending.length === 0) return;
    await target.rawExecuteBatch(pending);
    copied += pending.length;
    pending = [];
  };

  for (const { name, source, keyPrefix } of sources) {
    void name;
    for await (const [key, rawValue] of source.entries()) {
      pending.push([
        `INSERT OR REPLACE INTO ${NATIVE_SQLITE_TABLE} (key, value) VALUES (?, ?)`,
        `${keyPrefix}${key}`,
        rawValue,
      ]);
      if (pending.length >= batchSize) await flush();
    }
  }
  await flush();

  // Marker in its own transaction after all data chunks committed. A crash
  // before this point simply re-runs the whole (idempotent) copy next launch.
  const marker = JSON.stringify({
    version: 1,
    migratedAt: new Date(now()).toISOString(),
    sources: sources.map((s) => s.name),
    copiedKeys: copied,
  });
  await target.rawExecuteBatch([
    [
      `INSERT OR REPLACE INTO ${MIGRATION_META_TABLE} (key, value) VALUES (?, ?)`,
      MIGRATION_MARKER_META_KEY,
      marker,
    ],
  ]);

  return {
    migrated: true,
    reason: copied === 0 ? "no-legacy-data" : "migrated",
    copiedKeys: copied,
    markerWritten: true,
  };
}

/**
 * Legacy @nolo/leveldb source backed by the leveldb wrapper's iterator.
 * The wrapper already decodes values according to the DB's valueEncoding
 * (json for "nolo", utf8 for the mapping DB); for migration we need the RAW
 * stored strings. The wrapper's iterator returns decoded values when the DB
 * was opened with valueEncoding json, so we re-encode the DECODED value with
 * JSON.stringify to restore the exact on-disk representation. This must be
 * unconditional in the json branch: a legacy string value "hello" is stored
 * as `"hello"` (with quotes) on disk and decodes to the JS string `hello`;
 * copying it verbatim would store bare `hello`, which the new JSON reader
 * cannot parse. Legacy `null` was encoded as `""` and decodes to
 * `undefined`, which stringifies back to `""` via the explicit check below.
 * Callers pass `rawStringValues: true` for utf8 mapping DBs where values are
 * already raw strings and must be copied verbatim.
 */
export function legacyLevelSource(
  getIterator: (options: { keys: boolean; values: boolean }) => Promise<{
    [Symbol.asyncIterator](): AsyncIterator<[string, unknown]>;
    close(): Promise<void>;
  }>,
  opts: { rawStringValues?: boolean } = {},
): LegacyLevelSource {
  return {
    async *entries() {
      const iter = await getIterator({ keys: true, values: true });
      try {
        for await (const [key, value] of iter) {
          const raw = opts.rawStringValues
            ? String(value)
            : value === undefined
              ? ""
              : JSON.stringify(value);
          yield [key, raw] as [string, string];
        }
      } finally {
        await iter.close().catch(() => undefined);
      }
    },
  };
}

/** Env/flag helper: explicit rollback switch to the legacy LevelDB backend. */
export function shouldUseLegacyLeveldb(
  env: Record<string, string | undefined> | undefined =
    typeof process === "undefined" ? undefined : process.env,
): boolean {
  const v = env?.NOLO_RN_DB_BACKEND?.trim().toLowerCase();
  return v === "leveldb" || v === "level";
}
