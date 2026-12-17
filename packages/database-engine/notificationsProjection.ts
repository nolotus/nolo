import { DataType } from "core/db/dataType";
import { createNotificationKey, prefixRange } from "core/db/keys";
import { asOptionalFiniteNumber } from "core/optionalNumber";
import {
  authorityBacking,
  MAX_AUTHORITY_BATCH_GET_KEYS,
  type AuthorityBatchGetItem,
  type AuthorityStore,
} from "./authorityStoreTypes";
import type {
  SqliteAuthorityStore,
  SqliteProjectionHandle,
  SqliteWriteProjection,
} from "./sqliteAuthorityStore";

export const NOTIFICATIONS_INDEX_TABLE = "notifications_idx";
export const NOTIFICATIONS_PROJECTION_META_TABLE = "notifications_projection_meta";

const NOTIFICATION_PREFIX = `${DataType.NOTIFICATION}-`;
const BACKFILLED_META_KEY = "backfilled_at";

const DEFAULT_BACKFILL_BATCH_SIZE = 200;
const MAX_BACKFILL_BATCH_SIZE = 1_000;

export interface NotificationIndexEntry {
  kvKey: string;
  sortTs: number;
  isArchived: boolean;
}

export interface NotificationExtractedRow extends NotificationIndexEntry {
  userId: string;
}

export interface NotificationsBackfillOptions {
  batchSize?: number;
}

export interface NotificationsBackfillResult {
  scanned: number;
  indexed: number;
}

export interface UserNotificationKeysQuery {
  userId: string;
  includeArchived: boolean;
  limit: number;
  afterCursor?: {
    sortTs: number;
    kvKey: string;
  };
}

export interface NotificationsProjection extends SqliteWriteProjection {
  readonly tableName: string;
  isBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean>;
  backfill(
    store: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    options?: NotificationsBackfillOptions,
  ): Promise<NotificationsBackfillResult>;
  ensureBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery" | "iterator" | "runWriteTransaction">,
    options?: NotificationsBackfillOptions,
  ): Promise<NotificationsBackfillResult | null>;
  queryUserNotificationKeys(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    query: UserNotificationKeysQuery,
  ): Promise<NotificationIndexEntry[]>;
  countUserNotifications(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    userId: string,
  ): Promise<number>;
  queryOldestUserNotificationKeys(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    userId: string,
    limit: number,
  ): Promise<string[]>;
}

export interface NotificationsProjectionHandle {
  readonly store: SqliteAuthorityStore;
  readonly projection: NotificationsProjection;
}

type NotificationRecordReader = {
  userId?: unknown;
  notificationId?: unknown;
  updatedAt?: unknown;
  createdAt?: unknown;
  archivedAt?: unknown;
  deletedAt?: unknown;
};

type NotificationKeyRow = {
  kv_key: string;
  sort_ts: number;
  is_archived: number;
};

export function isNotificationCandidateKey(key: string): boolean {
  return key.startsWith(NOTIFICATION_PREFIX);
}

/**
 * Normalizes notification sort timestamp identically to `notificationsHandler.ts`:
 * checks `updatedAt`, then `createdAt` (finite number or ISO/parseable date string),
 * else `0`. Preserves exact JS numeric value (including fractional ms if present).
 */
export function normalizeNotificationTimestamp(
  record: Pick<NotificationRecordReader, "updatedAt" | "createdAt">,
): number {
  const candidates = [record.updatedAt, record.createdAt];
  for (const candidate of candidates) {
    const asNumber = asOptionalFiniteNumber(candidate);
    if (asNumber !== undefined) return asNumber;
    if (typeof candidate === "string") {
      const parsed = Date.parse(candidate);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return 0;
}

function clampBatchSize(batchSize: number | undefined): number {
  if (typeof batchSize !== "number" || !Number.isFinite(batchSize)) {
    return DEFAULT_BACKFILL_BATCH_SIZE;
  }
  return Math.min(MAX_BACKFILL_BATCH_SIZE, Math.max(1, Math.floor(batchSize)));
}

/**
 * Pure extractor for `notifications_idx` matching `notificationsHandler.ts`'s
 * `isOwnedNotificationEntry(key, record, userId)` and range check semantics 100%,
 * including hyphenated `userId` (e.g. `alice-corp`) and hyphenated `notificationId`
 * (e.g. `agent-notice:1700:abc`).
 *
 * Returns `null` for non-notification keys, non-object values, soft-deleted records
 * (`deletedAt` truthy), or records failing key/ownership consistency.
 */
export function extractNotificationIndexRow(
  key: string,
  value: unknown,
): NotificationExtractedRow | null {
  if (!isNotificationCandidateKey(key)) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const record = value as NotificationRecordReader;
  if (record.deletedAt) return null;

  // An explicit empty string userId can never equal any non-empty userId in
  // `isOwnedNotificationEntry` and must not fall through to legacy extraction.
  if (typeof record.userId === "string" && record.userId.length === 0) {
    return null;
  }

  const recordUserId =
    typeof record.userId === "string" && record.userId.length > 0
      ? record.userId
      : null;
  const notificationId =
    typeof record.notificationId === "string" && record.notificationId.length > 0
      ? record.notificationId
      : null;

  let userId: string;
  if (recordUserId !== null) {
    if (notificationId !== null) {
      if (key !== createNotificationKey.single(recordUserId, notificationId)) {
        return null;
      }
    } else {
      const expectedPrefix = createNotificationKey.single(recordUserId, "");
      if (!key.startsWith(expectedPrefix) || key.length <= expectedPrefix.length) {
        return null;
      }
    }
    userId = recordUserId;
  } else if (notificationId !== null) {
    const suffix = `-${notificationId}`;
    if (
      !key.startsWith(NOTIFICATION_PREFIX) ||
      !key.endsWith(suffix) ||
      key.length <= NOTIFICATION_PREFIX.length + suffix.length
    ) {
      return null;
    }
    userId = key.slice(NOTIFICATION_PREFIX.length, key.length - suffix.length);
  } else {
    return null;
  }

  if (!userId) return null;
  const { start, end } = createNotificationKey.rangeOfUser(userId);
  if (!key.startsWith(start) || key > end) return null;

  return {
    userId,
    kvKey: key,
    sortTs: normalizeNotificationTimestamp(record),
    isArchived: Boolean(record.archivedAt),
  };
}

/**
 * Hydrates authoritative KV notification records via `batchGet` (chunked at
 * `MAX_AUTHORITY_BATCH_GET_KEYS`) or fallback `get`, preserving exact key order.
 */
export async function hydrateNotificationRecordsByKeys(
  store: {
    batchGet?: (keys: string[]) => Promise<AuthorityBatchGetItem[]>;
    get?: <T = unknown>(key: string) => Promise<T>;
  },
  keys: readonly string[],
): Promise<Array<unknown | undefined>> {
  if (keys.length === 0) return [];
  const results = new Array<unknown | undefined>(keys.length);
  if (typeof store.batchGet === "function") {
    for (let offset = 0; offset < keys.length; offset += MAX_AUTHORITY_BATCH_GET_KEYS) {
      const chunk = keys.slice(offset, offset + MAX_AUTHORITY_BATCH_GET_KEYS);
      const items: AuthorityBatchGetItem[] = await store.batchGet(chunk);
      for (let i = 0; i < chunk.length; i += 1) {
        const item = items[i];
        results[offset + i] = item?.ok ? item.value : undefined;
      }
    }
    return results;
  }

  if (typeof store.get === "function") {
    for (let i = 0; i < keys.length; i += 1) {
      try {
        results[i] = await store.get(keys[i]!);
      } catch {
        results[i] = undefined;
      }
    }
  }
  return results;
}

export function isReadOnlyNotificationsProjectionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; message?: unknown };
  const code = typeof err.code === "string" ? err.code.toUpperCase() : "";
  if (
    code === "SERVER_DB_READONLY" ||
    code === "SQLITE_READONLY" ||
    code.startsWith("SQLITE_READONLY_") ||
    code === "DISK_SPACE_READ_ONLY" ||
    code === "OVERLAY_BASE_READ_ONLY"
  ) {
    return true;
  }
  const msg = typeof err.message === "string" ? err.message.toLowerCase() : "";
  return msg.includes("readonly") || msg.includes("read-only");
}

// `sort_ts DESC, kv_key ASC` matches `notificationsHandler.ts`'s KV scan (`kv_key ASC`)
// followed by JS stable `Array.prototype.sort((l, r) => normalizeTimestamp(r) - normalizeTimestamp(l))`
// so tie-breaking is 100% identical.
const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS ${NOTIFICATIONS_INDEX_TABLE} (
    user_id TEXT NOT NULL,
    kv_key TEXT NOT NULL,
    sort_ts INTEGER NOT NULL,
    is_archived INTEGER NOT NULL,
    PRIMARY KEY (user_id, kv_key)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_notifications_user_active_ts
    ON ${NOTIFICATIONS_INDEX_TABLE} (user_id, is_archived, sort_ts DESC, kv_key ASC);
  CREATE INDEX IF NOT EXISTS idx_notifications_user_ts
    ON ${NOTIFICATIONS_INDEX_TABLE} (user_id, sort_ts DESC, kv_key ASC);
  CREATE INDEX IF NOT EXISTS idx_notifications_kv_key
    ON ${NOTIFICATIONS_INDEX_TABLE} (kv_key);
  CREATE TABLE IF NOT EXISTS ${NOTIFICATIONS_PROJECTION_META_TABLE} (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) WITHOUT ROWID;
`;

const UPSERT_SQL = `
  INSERT OR REPLACE INTO ${NOTIFICATIONS_INDEX_TABLE}
    (user_id, kv_key, sort_ts, is_archived)
  VALUES (?, ?, ?, ?)
`;

const DELETE_BY_KV_KEY_SQL = `
  DELETE FROM ${NOTIFICATIONS_INDEX_TABLE}
  WHERE kv_key = ?
`;

const DELETE_STALE_USER_FOR_KV_KEY_SQL = `
  DELETE FROM ${NOTIFICATIONS_INDEX_TABLE}
  WHERE kv_key = ? AND user_id != ?
`;

const MARK_BACKFILLED_SQL = `
  INSERT OR REPLACE INTO ${NOTIFICATIONS_PROJECTION_META_TABLE} (key, value)
  VALUES (?, ?)
`;

const SELECT_BACKFILLED_SQL = `
  SELECT value
  FROM ${NOTIFICATIONS_PROJECTION_META_TABLE}
  WHERE key = ?
`;

const COUNT_USER_NOTIFICATIONS_SQL = `
  SELECT COUNT(*) AS cnt
  FROM ${NOTIFICATIONS_INDEX_TABLE}
  WHERE user_id = ?
`;

const SELECT_OLDEST_USER_KEYS_SQL = `
  SELECT kv_key
  FROM ${NOTIFICATIONS_INDEX_TABLE}
  WHERE user_id = ?
  ORDER BY sort_ts ASC, kv_key ASC
  LIMIT ?
`;

export function createNotificationsProjection(
  store?: SqliteAuthorityStore,
): NotificationsProjection {
  const ensureSchema = (db: SqliteProjectionHandle): void => {
    db.exec(SCHEMA_SQL);
  };

  const applyPut = (
    db: SqliteProjectionHandle,
    key: string,
    value: unknown,
  ): boolean => {
    if (!isNotificationCandidateKey(key)) return false;
    const entry = extractNotificationIndexRow(key, value);
    if (!entry) {
      db.query(DELETE_BY_KV_KEY_SQL).run(key);
      return false;
    }
    db.query(DELETE_STALE_USER_FOR_KV_KEY_SQL).run(entry.kvKey, entry.userId);
    db.query(UPSERT_SQL).run(
      entry.userId,
      entry.kvKey,
      entry.sortTs,
      entry.isArchived ? 1 : 0,
    );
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
    if (!isNotificationCandidateKey(key)) return;
    db.query(DELETE_BY_KV_KEY_SQL).run(key);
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
    options?: NotificationsBackfillOptions,
  ): Promise<NotificationsBackfillResult> => {
    const batchSize = clampBatchSize(options?.batchSize);
    const range = prefixRange(NOTIFICATION_PREFIX);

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
          if (!isNotificationCandidateKey(key)) continue;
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
    Promise<NotificationsBackfillResult | null>
  >();

  const ensureBackfilled = (
    targetStore: Pick<
      SqliteAuthorityStore,
      "runReadOnlyQuery" | "iterator" | "runWriteTransaction"
    >,
    options?: NotificationsBackfillOptions,
  ): Promise<NotificationsBackfillResult | null> => {
    const existing = inFlightBackfills.get(targetStore);
    if (existing) {
      return existing;
    }

    const task = (async (): Promise<NotificationsBackfillResult | null> => {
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

  const queryUserNotificationKeys = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    query: UserNotificationKeysQuery,
  ): Promise<NotificationIndexEntry[]> => {
    const userId = typeof query.userId === "string" ? query.userId : "";
    if (!userId || !Number.isFinite(query.limit) || query.limit <= 0) {
      return [];
    }

    const expectedPrefix = createNotificationKey.single(userId, "");
    const clauses: string[] = ["user_id = ?"];
    const params: unknown[] = [userId];

    if (!query.includeArchived) {
      clauses.push("is_archived = 0");
    }

    if (
      query.afterCursor &&
      Number.isFinite(query.afterCursor.sortTs) &&
      typeof query.afterCursor.kvKey === "string"
    ) {
      clauses.push("(sort_ts < ? OR (sort_ts = ? AND kv_key > ?))");
      params.push(
        query.afterCursor.sortTs,
        query.afterCursor.sortTs,
        query.afterCursor.kvKey,
      );
    }

    const clampedLimit = Math.max(1, Math.floor(query.limit));
    params.push(clampedLimit);

    const sql = `
      SELECT kv_key, sort_ts, is_archived
      FROM ${NOTIFICATIONS_INDEX_TABLE}
      WHERE ${clauses.join(" AND ")}
      ORDER BY sort_ts DESC, kv_key ASC
      LIMIT ?
    `;

    const rows = await targetStore.runReadOnlyQuery((db) =>
      db.query<NotificationKeyRow>(sql).all(...params),
    );

    const results: NotificationIndexEntry[] = [];
    for (const row of rows) {
      const kvKey = String(row.kv_key ?? "");
      if (!kvKey.startsWith(expectedPrefix)) continue;
      const sortTs = Number(row.sort_ts);
      if (!Number.isFinite(sortTs)) continue;
      results.push({
        kvKey,
        sortTs,
        isArchived: Number(row.is_archived) !== 0,
      });
    }
    return results;
  };

  const countUserNotifications = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    userId: string,
  ): Promise<number> => {
    if (typeof userId !== "string" || userId.length === 0) return 0;
    return await targetStore.runReadOnlyQuery((db) => {
      const row = db
        .query<{ cnt: number }>(COUNT_USER_NOTIFICATIONS_SQL)
        .get(userId);
      return Number(row?.cnt ?? 0);
    });
  };

  const queryOldestUserNotificationKeys = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    userId: string,
    limit: number,
  ): Promise<string[]> => {
    if (
      typeof userId !== "string" ||
      userId.length === 0 ||
      !Number.isFinite(limit) ||
      limit <= 0
    ) {
      return [];
    }
    const expectedPrefix = createNotificationKey.single(userId, "");
    const clampedLimit = Math.max(1, Math.floor(limit));
    const rows = await targetStore.runReadOnlyQuery((db) =>
      db
        .query<{ kv_key: string }>(SELECT_OLDEST_USER_KEYS_SQL)
        .all(userId, clampedLimit),
    );

    const keys: string[] = [];
    for (const row of rows) {
      const kvKey = String(row.kv_key ?? "");
      if (!kvKey.startsWith(expectedPrefix)) continue;
      keys.push(kvKey);
    }
    return keys;
  };

  const projection: NotificationsProjection = {
    name: "notifications-index",
    tableName: NOTIFICATIONS_INDEX_TABLE,
    ensureSchema,
    onPut,
    onDel,
    isBackfilled,
    backfill,
    ensureBackfilled,
    queryUserNotificationKeys,
    countUserNotifications,
    queryOldestUserNotificationKeys,
  };

  if (store) {
    store.registerWriteProjection(projection);
  }

  return projection;
}

const handleRegistry = new WeakMap<object, NotificationsProjectionHandle>();

function isOverlayStore(store: unknown): boolean {
  return Boolean(
    store &&
      typeof store === "object" &&
      (store as { isOverlay?: unknown }).isOverlay === true,
  );
}

/**
 * Attaches the notifications secondary index projection to a
 * `SqliteAuthorityStore` (idempotent per store instance) and registers its
 * handle in the WeakMap.
 */
export function attachNotificationsProjection(
  store: SqliteAuthorityStore,
): NotificationsProjectionHandle {
  const existing = handleRegistry.get(store);
  if (existing) return existing;

  const projection = createNotificationsProjection(store);
  const handle: NotificationsProjectionHandle = { store, projection };
  handleRegistry.set(store, handle);
  const backing = (store as AuthorityStore)[authorityBacking];
  if (backing && typeof backing === "object") {
    handleRegistry.set(backing, handle);
  }
  return handle;
}

/**
 * Forwards an attached notifications projection handle from `target` to a
 * transparent `wrapper` (such as `withDiskSpaceWriteFuse`,
 * `createRoutedAuthorityStore`, or `withPublicationBatch`).
 * Intentionally ignores `OverlayAuthorityStore` instances.
 */
export function bindNotificationsProjectionHandle(
  wrapper: AuthorityStore,
  target: AuthorityStore,
): void {
  if (!wrapper || typeof wrapper !== "object" || isOverlayStore(wrapper)) {
    return;
  }
  const handle = getNotificationsProjectionHandle(target);
  if (!handle) return;
  handleRegistry.set(wrapper, handle);
}

/**
 * Resolves the attached notifications projection handle for a store or wrapper.
 * Always returns `null` for `OverlayAuthorityStore`, `sysStore`, `level`, and `memory`.
 */
export function getNotificationsProjectionHandle(
  store: unknown,
): NotificationsProjectionHandle | null {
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
