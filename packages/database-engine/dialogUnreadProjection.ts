import { parseDialogKey } from "core/db/dialogKey";
import { prefixRange } from "core/db/keys";
import {
  getRestoreTimestamp,
  getTombstoneTimestamp,
  isTombstoneRecord,
} from "core/db/tombstones";
import { isSupportedDialogId } from "core/dialogKeyIdentity";
import { asOptionalTrimmedString } from "core/optionalString";
import { authorityBacking, type AuthorityStore } from "./authorityStoreTypes";
import type {
  SqliteAuthorityStore,
  SqliteProjectionHandle,
  SqliteWriteProjection,
} from "./sqliteAuthorityStore";

export const DIALOG_UNREAD_INDEX_TABLE = "dialog_unread_index";
export const DIALOG_UNREAD_PROJECTION_META_TABLE = "dialog_unread_projection_meta";

const DEFAULT_BACKFILL_BATCH_SIZE = 200;
const MAX_BACKFILL_BATCH_SIZE = 1_000;

export interface DialogUnreadIndexEntry {
  dialogId: string;
  dialogKey: string;
  primaryAgentKey: string | null;
  unreadAt: number;
}

export interface DialogUnreadExtractedRow extends DialogUnreadIndexEntry {
  userId: string;
}

export interface DialogUnreadBackfillOptions {
  batchSize?: number;
}

export interface DialogUnreadBackfillResult {
  scanned: number;
  indexed: number;
}

export interface DialogUnreadProjection extends SqliteWriteProjection {
  readonly tableName: string;
  isBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean>;
  backfill(
    store: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    options?: DialogUnreadBackfillOptions,
  ): Promise<DialogUnreadBackfillResult>;
  ensureBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery" | "iterator" | "runWriteTransaction">,
    options?: DialogUnreadBackfillOptions,
  ): Promise<DialogUnreadBackfillResult | null>;
  queryUnreadForUser(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    userId: string,
  ): Promise<DialogUnreadIndexEntry[]>;
}

export interface DialogUnreadProjectionHandle {
  readonly store: SqliteAuthorityStore;
  readonly projection: DialogUnreadProjection;
}

type UnreadIndexRow = {
  dialog_key: string;
  dialog_id: string;
  primary_agent_key: string | null;
  unread_at: number;
};

type DialogRecordReader = {
  userId?: unknown;
  ownerId?: unknown;
  primaryAgentKey?: unknown;
  runtimeBinding?: unknown;
  agentKeys?: unknown;
  unreadAt?: unknown;
  deletedAt?: unknown;
  restoredAt?: unknown;
};

export function isDialogUnreadCandidateKey(key: string): boolean {
  return key.startsWith("dialog-") && !key.includes("-msg-");
}

function isRecordDeletedOrTombstone(record: unknown): boolean {
  if (!isTombstoneRecord(record)) return false;
  const restoreTs = getRestoreTimestamp(record);
  const tombstoneTs = getTombstoneTimestamp(record);
  if (restoreTs > 0 && tombstoneTs > 0 && restoreTs > tombstoneTs) {
    return false;
  }
  return true;
}

function resolvePrimaryAgentKey(record: DialogRecordReader): string | null {
  const fromPrimary = asOptionalTrimmedString(record.primaryAgentKey);
  if (fromPrimary) return fromPrimary;

  if (record.runtimeBinding && typeof record.runtimeBinding === "object") {
    const fromRuntime = asOptionalTrimmedString(
      (record.runtimeBinding as { agentKey?: unknown }).agentKey,
    );
    if (fromRuntime) return fromRuntime;
  }

  if (Array.isArray(record.agentKeys) && record.agentKeys.length > 0) {
    const firstAgentKey = asOptionalTrimmedString(record.agentKeys[0]);
    return firstAgentKey ?? null;
  }

  return null;
}

function clampBatchSize(batchSize: number | undefined): number {
  if (typeof batchSize !== "number" || !Number.isFinite(batchSize)) {
    return DEFAULT_BACKFILL_BATCH_SIZE;
  }
  return Math.min(MAX_BACKFILL_BATCH_SIZE, Math.max(1, Math.floor(batchSize)));
}

/**
 * Pure extractor matching `dialogUnreadSummaryHandler.ts` rules 100%:
 * - Ignores non-dialog keys and `-msg-` keys.
 * - Ignores deleted/tombstoned records while honoring `restoredAt > deletedAt`.
 * - Requires positive finite `unreadAt`.
 * - Resolves `primaryAgentKey > runtimeBinding.agentKey > agentKeys[0]`.
 * - Resolves `(userId, dialogId)` safely across hyphenated userIds and non-ULID test IDs.
 */
export function extractDialogUnreadRow(
  key: string,
  value: unknown,
): DialogUnreadExtractedRow | null {
  if (!isDialogUnreadCandidateKey(key)) return null;
  if (!value || typeof value !== "object") return null;

  const record = value as DialogRecordReader;
  if (isRecordDeletedOrTombstone(record)) return null;

  const unreadAt = record.unreadAt;
  if (typeof unreadAt !== "number" || !Number.isFinite(unreadAt) || unreadAt <= 0) {
    return null;
  }

  const recordOwner =
    asOptionalTrimmedString(record.userId) ?? asOptionalTrimmedString(record.ownerId);
  const parsedKey = parseDialogKey(key);

  let userId: string;
  let dialogId: string;

  if (parsedKey && isSupportedDialogId(parsedKey.dialogId)) {
    if (recordOwner && recordOwner !== parsedKey.userId) {
      return null;
    }
    userId = parsedKey.userId;
    dialogId = parsedKey.dialogId;
  } else if (recordOwner) {
    const expectedPrefix = `dialog-${recordOwner}-`;
    if (!key.startsWith(expectedPrefix)) {
      return null;
    }
    userId = recordOwner;
    dialogId = key.slice(expectedPrefix.length).trim();
  } else if (parsedKey) {
    const candidateUserId = parsedKey.userId.trim();
    const candidateDialogId = parsedKey.dialogId.trim();
    if (!candidateUserId || !candidateDialogId) {
      return null;
    }
    if (key !== `dialog-${candidateUserId}-${candidateDialogId}`) {
      return null;
    }
    userId = candidateUserId;
    dialogId = candidateDialogId;
  } else {
    return null;
  }

  if (!userId || !dialogId) return null;
  if (!key.startsWith(`dialog-${userId}-`)) return null;

  return {
    dialogKey: key,
    userId,
    dialogId,
    primaryAgentKey: resolvePrimaryAgentKey(record),
    unreadAt,
  };
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS ${DIALOG_UNREAD_INDEX_TABLE} (
    dialog_key TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    dialog_id TEXT NOT NULL,
    primary_agent_key TEXT,
    unread_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_dialog_unread_user
    ON ${DIALOG_UNREAD_INDEX_TABLE} (user_id, dialog_key ASC);
  CREATE TABLE IF NOT EXISTS ${DIALOG_UNREAD_PROJECTION_META_TABLE} (
    table_name TEXT PRIMARY KEY,
    backfilled_at INTEGER NOT NULL
  );
`;

const UPSERT_SQL = `
  INSERT OR REPLACE INTO ${DIALOG_UNREAD_INDEX_TABLE}
    (dialog_key, user_id, dialog_id, primary_agent_key, unread_at)
  VALUES (?, ?, ?, ?, ?)
`;

const DELETE_SQL = `DELETE FROM ${DIALOG_UNREAD_INDEX_TABLE} WHERE dialog_key = ?`;

const MARK_BACKFILLED_SQL = `
  INSERT OR REPLACE INTO ${DIALOG_UNREAD_PROJECTION_META_TABLE} (table_name, backfilled_at)
  VALUES (?, ?)
`;

const SELECT_BACKFILLED_SQL = `
  SELECT backfilled_at FROM ${DIALOG_UNREAD_PROJECTION_META_TABLE} WHERE table_name = ?
`;

const SELECT_UNREAD_FOR_USER_SQL = `
  SELECT dialog_key, dialog_id, primary_agent_key, unread_at
  FROM ${DIALOG_UNREAD_INDEX_TABLE}
  WHERE user_id = ?
  ORDER BY dialog_key ASC
`;

export function createDialogUnreadProjection(
  store?: SqliteAuthorityStore,
): DialogUnreadProjection {
  const ensureSchema = (db: SqliteProjectionHandle): void => {
    db.exec(SCHEMA_SQL);
  };

  const applyPut = (db: SqliteProjectionHandle, key: string, value: unknown): boolean => {
    if (!isDialogUnreadCandidateKey(key)) return false;
    const entry = extractDialogUnreadRow(key, value);
    if (!entry) {
      db.query(DELETE_SQL).run(key);
      return false;
    }
    db.query(UPSERT_SQL).run(
      entry.dialogKey,
      entry.userId,
      entry.dialogId,
      entry.primaryAgentKey,
      entry.unreadAt,
    );
    return true;
  };

  const onPut = (db: SqliteProjectionHandle, key: string, value: unknown): void => {
    applyPut(db, key, value);
  };

  const onDel = (db: SqliteProjectionHandle, key: string): void => {
    if (!isDialogUnreadCandidateKey(key)) return;
    db.query(DELETE_SQL).run(key);
  };

  const isBackfilled = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean> => {
    try {
      return await targetStore.runReadOnlyQuery((db) => {
        const row = db
          .query<{ backfilled_at: number }>(SELECT_BACKFILLED_SQL)
          .get(DIALOG_UNREAD_INDEX_TABLE);
        return row !== null && row !== undefined && Number.isFinite(Number(row.backfilled_at));
      });
    } catch {
      return false;
    }
  };

  const backfill = async (
    targetStore: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    options?: DialogUnreadBackfillOptions,
  ): Promise<DialogUnreadBackfillResult> => {
    const batchSize = clampBatchSize(options?.batchSize);
    const range = prefixRange("dialog-");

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
          db.query(MARK_BACKFILLED_SQL).run(DIALOG_UNREAD_INDEX_TABLE, Date.now());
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
          if (!isDialogUnreadCandidateKey(key)) continue;
          batchScanned += 1;
          if (applyPut(db, key, value)) {
            batchIndexed += 1;
          }
        }
        if (isFinalBatch) {
          db.query(MARK_BACKFILLED_SQL).run(DIALOG_UNREAD_INDEX_TABLE, Date.now());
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
        db.query(MARK_BACKFILLED_SQL).run(DIALOG_UNREAD_INDEX_TABLE, Date.now());
      });
    }

    return { scanned, indexed };
  };

  const inFlightBackfills = new WeakMap<object, Promise<DialogUnreadBackfillResult | null>>();

  const ensureBackfilled = (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery" | "iterator" | "runWriteTransaction">,
    options?: DialogUnreadBackfillOptions,
  ): Promise<DialogUnreadBackfillResult | null> => {
    const existing = inFlightBackfills.get(targetStore);
    if (existing) {
      return existing;
    }

    const task = (async (): Promise<DialogUnreadBackfillResult | null> => {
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

  const queryUnreadForUser = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    userId: string,
  ): Promise<DialogUnreadIndexEntry[]> => {
    const normalizedUserId = asOptionalTrimmedString(userId);
    if (!normalizedUserId) return [];
    const expectedPrefix = `dialog-${normalizedUserId}-`;

    const rows = await targetStore.runReadOnlyQuery((db) =>
      db.query<UnreadIndexRow>(SELECT_UNREAD_FOR_USER_SQL).all(normalizedUserId),
    );

    const results: DialogUnreadIndexEntry[] = [];
    for (const row of rows) {
      const dialogKey = String(row.dialog_key ?? "");
      if (!dialogKey.startsWith(expectedPrefix)) continue;
      const dialogId = String(row.dialog_id ?? "").trim();
      if (!dialogId) continue;
      const unreadAt = Number(row.unread_at);
      if (!Number.isFinite(unreadAt) || unreadAt <= 0) continue;
      const primaryAgentKey =
        typeof row.primary_agent_key === "string" && row.primary_agent_key.trim().length > 0
          ? row.primary_agent_key.trim()
          : null;

      results.push({
        dialogId,
        dialogKey,
        primaryAgentKey,
        unreadAt,
      });
    }

    return results;
  };

  const projection: DialogUnreadProjection = {
    name: "dialog-unread-index",
    tableName: DIALOG_UNREAD_INDEX_TABLE,
    ensureSchema,
    onPut,
    onDel,
    isBackfilled,
    backfill,
    ensureBackfilled,
    queryUnreadForUser,
  };

  if (store) {
    store.registerWriteProjection(projection);
  }

  return projection;
}

const handleRegistry = new WeakMap<object, DialogUnreadProjectionHandle>();

function isOverlayStore(store: unknown): boolean {
  return Boolean(
    store &&
      typeof store === "object" &&
      (store as { isOverlay?: unknown }).isOverlay === true,
  );
}

/**
 * Attaches the dialog unread partial secondary index projection to a
 * `SqliteAuthorityStore` (idempotent per store instance) and registers its
 * handle in the WeakMap.
 */
export function attachDialogUnreadProjection(
  store: SqliteAuthorityStore,
): DialogUnreadProjectionHandle {
  const existing = handleRegistry.get(store);
  if (existing) return existing;

  const projection = createDialogUnreadProjection(store);
  const handle: DialogUnreadProjectionHandle = { store, projection };
  handleRegistry.set(store, handle);
  const backing = (store as AuthorityStore)[authorityBacking];
  if (backing && typeof backing === "object") {
    handleRegistry.set(backing, handle);
  }
  return handle;
}

/**
 * Forwards an attached dialog unread projection handle from `target` to a
 * transparent `wrapper` (such as `withDiskSpaceWriteFuse`,
 * `createRoutedAuthorityStore`, or `withPublicationBatch`).
 * Intentionally ignores `OverlayAuthorityStore` instances.
 */
export function bindDialogUnreadProjectionHandle(
  wrapper: AuthorityStore,
  target: AuthorityStore,
): void {
  if (!wrapper || typeof wrapper !== "object" || isOverlayStore(wrapper)) {
    return;
  }
  const handle = getDialogUnreadProjectionHandle(target);
  if (!handle) return;
  handleRegistry.set(wrapper, handle);
}

/**
 * Resolves the attached dialog unread projection handle for a store or wrapper.
 * Always returns `null` for `OverlayAuthorityStore` (and for non-SQLite stores).
 */
export function getDialogUnreadProjectionHandle(
  store: unknown,
): DialogUnreadProjectionHandle | null {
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
