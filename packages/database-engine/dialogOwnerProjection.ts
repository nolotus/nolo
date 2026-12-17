import { DataType } from "core/db/dataType";
import {
  createDialogKey,
  isDialogRecordKey,
  isDialogRecordKeyForId,
  parseDialogKey,
} from "core/db/dialogKey";
import { prefixRange } from "core/db/keys";
import { isRecord } from "core/isRecord";
import { asOptionalTrimmedString } from "core/optionalString";
import { authorityBacking, type AuthorityStore } from "./authorityStoreTypes";
import type {
  SqliteAuthorityStore,
  SqliteProjectionHandle,
  SqliteWriteProjection,
} from "./sqliteAuthorityStore";

export const DIALOG_OWNER_INDEX_TABLE = "dialog_owner_idx";
export const DIALOG_OWNER_PROJECTION_META_TABLE = "dialog_owner_projection_meta";

const DIALOG_PREFIX = `${DataType.DIALOG}-`;
const BACKFILLED_META_KEY = "backfilled_at";

const DEFAULT_BACKFILL_BATCH_SIZE = 200;
const MAX_BACKFILL_BATCH_SIZE = 1_000;

export interface DialogOwnerIndexEntry {
  dialogId: string;
  dialogKey: string;
  userId: string;
}

export interface DialogOwnerBackfillOptions {
  batchSize?: number;
}

export interface DialogOwnerBackfillResult {
  scanned: number;
  indexed: number;
}

export interface DialogOwnerProjection extends SqliteWriteProjection {
  readonly tableName: string;
  isBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean>;
  backfill(
    store: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    options?: DialogOwnerBackfillOptions,
  ): Promise<DialogOwnerBackfillResult>;
  ensureBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery" | "iterator" | "runWriteTransaction">,
    options?: DialogOwnerBackfillOptions,
  ): Promise<DialogOwnerBackfillResult | null>;
  queryOwnersByDialogId(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    dialogId: string,
  ): Promise<DialogOwnerIndexEntry[]>;
}

export interface DialogOwnerProjectionHandle {
  readonly store: SqliteAuthorityStore;
  readonly projection: DialogOwnerProjection;
}

type DialogOwnerRow = {
  dialog_id: string;
  dialog_key: string;
  user_id: string;
};

export function isDialogOwnerCandidateKey(key: string): boolean {
  return isDialogRecordKey(key);
}

/**
 * Matches `dialogLookup.ts` `extractDialogUserId(dialogKey, dialogId)` semantics 100%.
 */
export function extractDialogOwnerUserId(
  dialogKey: string,
  dialogId: string,
): string | null {
  const prefix = DIALOG_PREFIX;
  const suffix = `-${dialogId}`;
  if (!dialogKey.startsWith(prefix) || !dialogKey.endsWith(suffix)) {
    return null;
  }
  const userId = dialogKey.slice(prefix.length, dialogKey.length - suffix.length);
  return userId.length > 0 ? userId : null;
}

function clampBatchSize(batchSize: number | undefined): number {
  if (typeof batchSize !== "number" || !Number.isFinite(batchSize)) {
    return DEFAULT_BACKFILL_BATCH_SIZE;
  }
  return Math.min(MAX_BACKFILL_BATCH_SIZE, Math.max(1, Math.floor(batchSize)));
}

/**
 * Pure extractor for `dialog_owner_idx` matching `dialogLookup.ts` record
 * admission and key-identity rules 100%:
 * - Only candidate dialog record keys (`dialog-*` excluding `-msg-`).
 * - Value must be a plain object with `value.type === DataType.DIALOG`.
 * - When `record.id` is a non-empty trimmed string: requires
 *   `isDialogRecordKeyForId(key, record.id)` and non-empty `userId`.
 * - When `record.id` is absent (legacy record): uses `record.userId` prefix
 *   match (when present) or `parseDialogKey(key)` and verifies exact
 *   `key === createDialogKey.single(userId, dialogId)`.
 */
export function extractDialogOwnerIndexRow(
  key: string,
  value: unknown,
): DialogOwnerIndexEntry | null {
  if (!isDialogOwnerCandidateKey(key)) return null;
  if (!isRecord(value)) return null;
  if (value.type !== DataType.DIALOG) return null;

  const recordDialogId = asOptionalTrimmedString(value.id);
  if (recordDialogId) {
    if (!isDialogRecordKeyForId(key, recordDialogId)) return null;
    const userId = extractDialogOwnerUserId(key, recordDialogId);
    if (!userId) return null;
    if (key !== createDialogKey.single(userId, recordDialogId)) return null;
    return {
      dialogId: recordDialogId,
      dialogKey: key,
      userId,
    };
  }

  // Legacy record without `record.id`: resolve from `record.userId` prefix if present,
  // otherwise via `parseDialogKey(key)`.
  const recordUserId = asOptionalTrimmedString(value.userId);
  if (recordUserId) {
    const expectedPrefix = createDialogKey.single(recordUserId, "");
    if (key.startsWith(expectedPrefix) && key.length > expectedPrefix.length) {
      const candidateDialogId = key.slice(expectedPrefix.length);
      if (
        candidateDialogId &&
        key === createDialogKey.single(recordUserId, candidateDialogId)
      ) {
        return {
          dialogId: candidateDialogId,
          dialogKey: key,
          userId: recordUserId,
        };
      }
    }
    return null;
  }

  const parsed = parseDialogKey(key);
  if (!parsed || !parsed.userId || !parsed.dialogId) return null;
  if (key !== createDialogKey.single(parsed.userId, parsed.dialogId)) {
    return null;
  }

  return {
    dialogId: parsed.dialogId,
    dialogKey: key,
    userId: parsed.userId,
  };
}

// Composite PK `(dialog_id, dialog_key)` preserves ALL owner keys for a `dialog_id`
// in exact `dialog_key ASC` order (required for `registrationCandidateOwnerId` verification).
const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS ${DIALOG_OWNER_INDEX_TABLE} (
    dialog_id TEXT NOT NULL,
    dialog_key TEXT NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY (dialog_id, dialog_key)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_dialog_owner_key
    ON ${DIALOG_OWNER_INDEX_TABLE} (dialog_key);
  CREATE TABLE IF NOT EXISTS ${DIALOG_OWNER_PROJECTION_META_TABLE} (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) WITHOUT ROWID;
`;

const UPSERT_SQL = `
  INSERT OR REPLACE INTO ${DIALOG_OWNER_INDEX_TABLE}
    (dialog_id, dialog_key, user_id)
  VALUES (?, ?, ?)
`;

const DELETE_BY_DIALOG_KEY_SQL = `
  DELETE FROM ${DIALOG_OWNER_INDEX_TABLE}
  WHERE dialog_key = ?
`;

const DELETE_STALE_DIALOG_ID_FOR_KEY_SQL = `
  DELETE FROM ${DIALOG_OWNER_INDEX_TABLE}
  WHERE dialog_key = ? AND dialog_id != ?
`;

const MARK_BACKFILLED_SQL = `
  INSERT OR REPLACE INTO ${DIALOG_OWNER_PROJECTION_META_TABLE} (key, value)
  VALUES (?, ?)
`;

const SELECT_BACKFILLED_SQL = `
  SELECT value
  FROM ${DIALOG_OWNER_PROJECTION_META_TABLE}
  WHERE key = ?
`;

const SELECT_OWNERS_BY_DIALOG_ID_SQL = `
  SELECT dialog_id, dialog_key, user_id
  FROM ${DIALOG_OWNER_INDEX_TABLE}
  WHERE dialog_id = ?
  ORDER BY dialog_key ASC
`;

export function createDialogOwnerProjection(
  store?: SqliteAuthorityStore,
): DialogOwnerProjection {
  const ensureSchema = (db: SqliteProjectionHandle): void => {
    db.exec(SCHEMA_SQL);
  };

  const applyPut = (
    db: SqliteProjectionHandle,
    key: string,
    value: unknown,
  ): boolean => {
    if (!isDialogOwnerCandidateKey(key)) return false;
    const entry = extractDialogOwnerIndexRow(key, value);
    if (!entry) {
      db.query(DELETE_BY_DIALOG_KEY_SQL).run(key);
      return false;
    }
    db.query(DELETE_STALE_DIALOG_ID_FOR_KEY_SQL).run(
      entry.dialogKey,
      entry.dialogId,
    );
    db.query(UPSERT_SQL).run(entry.dialogId, entry.dialogKey, entry.userId);
    return true;
  };

  const onPut = (
    db: SqliteProjectionHandle,
    key: string,
    value: unknown,
  ): void => {
    applyPut(db, key, value);
  };

  const onDel = (db: SqliteProjectionHandle, key: string): void => {
    if (!isDialogOwnerCandidateKey(key)) return;
    db.query(DELETE_BY_DIALOG_KEY_SQL).run(key);
  };

  const isBackfilled = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean> => {
    try {
      return await targetStore.runReadOnlyQuery((db) => {
        const row = db
          .query<{ value: string }>(SELECT_BACKFILLED_SQL)
          .get(BACKFILLED_META_KEY);
        return (
          row !== null &&
          row !== undefined &&
          row.value.length > 0 &&
          Number.isFinite(Number(row.value))
        );
      });
    } catch {
      return false;
    }
  };

  const backfill = async (
    targetStore: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    options?: DialogOwnerBackfillOptions,
  ): Promise<DialogOwnerBackfillResult> => {
    const batchSize = clampBatchSize(options?.batchSize);
    const range = prefixRange(DIALOG_PREFIX);

    let schemaEnsured = false;
    let scanned = 0;
    let indexed = 0;
    let lastKey: string | undefined;
    let markedBackfilled = false;

    while (true) {
      const iterOptions =
        lastKey === undefined
          ? { gte: range.gte, lt: range.lt, limit: batchSize }
          : { gt: lastKey, lt: range.lt, limit: batchSize };

      const batch: Array<[string, unknown]> = [];
      for await (const entry of targetStore.iterator(iterOptions)) {
        batch.push(entry);
      }

      if (batch.length === 0) {
        await targetStore.runWriteTransaction((db) => {
          if (!schemaEnsured) {
            ensureSchema(db);
            schemaEnsured = true;
          }
          db.query(MARK_BACKFILLED_SQL).run(BACKFILLED_META_KEY, String(Date.now()));
        });
        markedBackfilled = true;
        break;
      }

      lastKey = batch[batch.length - 1]![0];
      const isFinalBatch = batch.length < batchSize;

      const counts = await targetStore.runWriteTransaction((db) => {
        if (!schemaEnsured) {
          ensureSchema(db);
          schemaEnsured = true;
        }
        let batchScanned = 0;
        let batchIndexed = 0;
        for (const [key, value] of batch) {
          if (!isDialogOwnerCandidateKey(key)) continue;
          batchScanned += 1;
          if (applyPut(db, key, value)) {
            batchIndexed += 1;
          }
        }
        if (isFinalBatch) {
          db.query(MARK_BACKFILLED_SQL).run(BACKFILLED_META_KEY, String(Date.now()));
        }
        return { batchScanned, batchIndexed };
      });

      scanned += counts.batchScanned;
      indexed += counts.batchIndexed;

      if (isFinalBatch) {
        markedBackfilled = true;
        break;
      }
    }

    if (!markedBackfilled) {
      await targetStore.runWriteTransaction((db) => {
        if (!schemaEnsured) {
          ensureSchema(db);
          schemaEnsured = true;
        }
        db.query(MARK_BACKFILLED_SQL).run(BACKFILLED_META_KEY, String(Date.now()));
      });
    }

    return { scanned, indexed };
  };

  const inFlightBackfills = new WeakMap<
    object,
    Promise<DialogOwnerBackfillResult | null>
  >();

  const ensureBackfilled = (
    targetStore: Pick<
      SqliteAuthorityStore,
      "runReadOnlyQuery" | "iterator" | "runWriteTransaction"
    >,
    options?: DialogOwnerBackfillOptions,
  ): Promise<DialogOwnerBackfillResult | null> => {
    const existing = inFlightBackfills.get(targetStore);
    if (existing) {
      return existing;
    }

    const task = (async (): Promise<DialogOwnerBackfillResult | null> => {
      if (await isBackfilled(targetStore)) {
        return null;
      }
      return await backfill(targetStore, options);
    })().finally(() => {
      if (inFlightBackfills.get(targetStore) === task) {
        inFlightBackfills.delete(targetStore);
      }
    });

    inFlightBackfills.set(targetStore, task);
    return task;
  };

  const queryOwnersByDialogId = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    dialogId: string,
  ): Promise<DialogOwnerIndexEntry[]> => {
    const normalizedDialogId = asOptionalTrimmedString(dialogId);
    if (!normalizedDialogId) return [];

    const rows = await targetStore.runReadOnlyQuery((db) =>
      db
        .query<DialogOwnerRow>(SELECT_OWNERS_BY_DIALOG_ID_SQL)
        .all(normalizedDialogId),
    );

    const results: DialogOwnerIndexEntry[] = [];
    for (const row of rows) {
      const rowDialogId = String(row.dialog_id ?? "");
      const dialogKey = String(row.dialog_key ?? "");
      const userId = String(row.user_id ?? "");
      if (!rowDialogId || !dialogKey || !userId) continue;
      if (!isDialogRecordKeyForId(dialogKey, normalizedDialogId)) continue;
      results.push({
        dialogId: rowDialogId,
        dialogKey,
        userId,
      });
    }
    return results;
  };

  const projection: DialogOwnerProjection = {
    name: "dialog-owner-index",
    tableName: DIALOG_OWNER_INDEX_TABLE,
    ensureSchema,
    onPut,
    onDel,
    isBackfilled,
    backfill,
    ensureBackfilled,
    queryOwnersByDialogId,
  };

  if (store) {
    store.registerWriteProjection(projection);
  }

  return projection;
}

const handleRegistry = new WeakMap<object, DialogOwnerProjectionHandle>();

function isOverlayStore(store: unknown): boolean {
  return Boolean(
    store &&
      typeof store === "object" &&
      (store as { isOverlay?: unknown }).isOverlay === true,
  );
}

/**
 * Attaches the dialog owner secondary index projection to a
 * `SqliteAuthorityStore` (idempotent per store instance) and registers its
 * handle in the WeakMap.
 */
export function attachDialogOwnerProjection(
  store: SqliteAuthorityStore,
): DialogOwnerProjectionHandle {
  const existing = handleRegistry.get(store);
  if (existing) return existing;

  const projection = createDialogOwnerProjection(store);
  const handle: DialogOwnerProjectionHandle = { store, projection };
  handleRegistry.set(store, handle);
  const backing = (store as AuthorityStore)[authorityBacking];
  if (backing && typeof backing === "object") {
    handleRegistry.set(backing, handle);
  }
  return handle;
}

/**
 * Forwards an attached dialog owner projection handle from `target` to a
 * transparent `wrapper` (such as `withDiskSpaceWriteFuse`,
 * `createRoutedAuthorityStore`, or `withPublicationBatch`).
 * Intentionally ignores `OverlayAuthorityStore` instances.
 */
export function bindDialogOwnerProjectionHandle(
  wrapper: AuthorityStore,
  target: AuthorityStore,
): void {
  if (!wrapper || typeof wrapper !== "object" || isOverlayStore(wrapper)) {
    return;
  }
  const handle = getDialogOwnerProjectionHandle(target);
  if (!handle) return;
  handleRegistry.set(wrapper, handle);
}

/**
 * Resolves the attached dialog owner projection handle for a store or wrapper.
 * Always returns `null` for `OverlayAuthorityStore`, `sysStore`, `level`, and `memory`.
 */
export function getDialogOwnerProjectionHandle(
  store: unknown,
): DialogOwnerProjectionHandle | null {
  if (!store || typeof store !== "object") return null;
  if (isOverlayStore(store)) return null;
  const direct = handleRegistry.get(store);
  if (direct) return direct;
  const backing = (store as AuthorityStore)[authorityBacking];
  if (backing && typeof backing === "object" && backing !== store) {
    if (isOverlayStore(backing)) return null;
    return handleRegistry.get(backing) ?? null;
  }
  return null;
}
