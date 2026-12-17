import { prefixRange } from "core/db/keys";
import { isRecord } from "core/isRecord";
import { asOptionalTrimmedString } from "core/optionalString";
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

export const AGENT_THREADS_INDEX_TABLE = "agent_threads_idx";
export const AGENT_THREADS_PROJECTION_META_TABLE = "agent_threads_projection_meta";

export const AGENT_THREAD_KEY_PREFIX = "agent-thread-";
const AGENT_THREAD_BY_AGENT_PREFIX = "agent-thread-by-agent-";
const AGENT_THREAD_RECORD_TYPE = "agent-thread";
const BACKFILLED_META_KEY = "backfilled_at";

const DEFAULT_BACKFILL_BATCH_SIZE = 200;
const MAX_BACKFILL_BATCH_SIZE = 1_000;

export interface AgentThreadExtractedRow {
  kvKey: string;
  userId: string;
  threadId: string;
  primaryAgentKey: string;
  parentThreadId: string | null;
  status: string;
  updatedAt: number;
}

export interface AgentThreadBackfillOptions {
  batchSize?: number;
}

export interface AgentThreadBackfillResult {
  scanned: number;
  indexed: number;
}

export interface UserAgentThreadKeysQuery {
  userId: string;
  primaryAgentKey?: string;
  parentThreadId?: string;
  limit?: number;
}

export interface ActiveAgentThreadKeysQuery {
  userId?: string;
  primaryAgentKey?: string;
  limit?: number;
}

export interface AgentThreadProjection extends SqliteWriteProjection {
  readonly tableName: string;
  isBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean>;
  backfill(
    store: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    options?: AgentThreadBackfillOptions,
  ): Promise<AgentThreadBackfillResult>;
  ensureBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery" | "iterator" | "runWriteTransaction">,
    options?: AgentThreadBackfillOptions,
  ): Promise<AgentThreadBackfillResult | null>;
  queryUserThreadKeys(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    query: UserAgentThreadKeysQuery,
  ): Promise<string[]>;
  queryActiveThreadKeys(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    query?: ActiveAgentThreadKeysQuery,
  ): Promise<string[]>;
}

export interface AgentThreadProjectionHandle {
  readonly store: SqliteAuthorityStore;
  readonly projection: AgentThreadProjection;
}

type AgentThreadRecordReader = {
  type?: unknown;
  userId?: unknown;
  threadId?: unknown;
  primaryAgentKey?: unknown;
  parentThreadId?: unknown;
  status?: unknown;
  updatedAt?: unknown;
};

export function isAgentThreadCandidateKey(key: string): boolean {
  return (
    key.startsWith(AGENT_THREAD_KEY_PREFIX) &&
    !key.startsWith(AGENT_THREAD_BY_AGENT_PREFIX)
  );
}

function clampBatchSize(batchSize: number | undefined): number {
  if (typeof batchSize !== "number" || !Number.isFinite(batchSize)) {
    return DEFAULT_BACKFILL_BATCH_SIZE;
  }
  return Math.min(MAX_BACKFILL_BATCH_SIZE, Math.max(1, Math.floor(batchSize)));
}

/**
 * Pure extractor for `agent_threads_idx` matching `buildAgentThreadKey`
 * (`agent-thread-${userId}-${threadId}`) and `agentThreadStore.ts` identity
 * validation semantics:
 * - Only candidate keys (`agent-thread-*` excluding `agent-thread-by-agent-*`).
 * - Value must be a plain object with `record.type === "agent-thread"`.
 * - When both `userId` and `threadId` are present, enforces exact
 *   `key === "agent-thread-" + userId + "-" + threadId` (preventing hyphenated
 *   `userId` collisions and spoofed key/payload mismatches).
 * - Supports legacy/partial fixtures where exactly one of `userId` or `threadId`
 *   is absent, extracting the missing half unambiguously from the key.
 * - Rejects explicit empty/whitespace `userId` or `threadId` strings and records
 *   where neither identifier is present.
 */
export function extractAgentThreadIndexRow(
  key: string,
  value: unknown,
): AgentThreadExtractedRow | null {
  if (!isAgentThreadCandidateKey(key)) return null;
  if (!isRecord(value)) return null;

  const record = value as AgentThreadRecordReader;
  if (record.type !== AGENT_THREAD_RECORD_TYPE) return null;

  const recordUserId = asOptionalTrimmedString(record.userId);
  const recordThreadId = asOptionalTrimmedString(record.threadId);

  // Explicit empty/whitespace string must never fall through to legacy extraction.
  if (typeof record.userId === "string" && !recordUserId) return null;
  if (typeof record.threadId === "string" && !recordThreadId) return null;

  let userId: string;
  let threadId: string;

  if (recordUserId && recordThreadId) {
    if (key !== `${AGENT_THREAD_KEY_PREFIX}${recordUserId}-${recordThreadId}`) {
      return null;
    }
    userId = recordUserId;
    threadId = recordThreadId;
  } else if (recordThreadId) {
    const suffix = `-${recordThreadId}`;
    if (
      !key.endsWith(suffix) ||
      key.length <= AGENT_THREAD_KEY_PREFIX.length + suffix.length
    ) {
      return null;
    }
    const extractedUserId = key.slice(
      AGENT_THREAD_KEY_PREFIX.length,
      key.length - suffix.length,
    );
    if (!extractedUserId || extractedUserId.trim().length === 0) return null;
    if (key !== `${AGENT_THREAD_KEY_PREFIX}${extractedUserId}-${recordThreadId}`) {
      return null;
    }
    userId = extractedUserId;
    threadId = recordThreadId;
  } else if (recordUserId) {
    const expectedPrefix = `${AGENT_THREAD_KEY_PREFIX}${recordUserId}-`;
    if (!key.startsWith(expectedPrefix) || key.length <= expectedPrefix.length) {
      return null;
    }
    const extractedThreadId = key.slice(expectedPrefix.length);
    if (!extractedThreadId || extractedThreadId.trim().length === 0) return null;
    if (key !== `${AGENT_THREAD_KEY_PREFIX}${recordUserId}-${extractedThreadId}`) {
      return null;
    }
    userId = recordUserId;
    threadId = extractedThreadId;
  } else {
    return null;
  }

  const primaryAgentKey =
    typeof record.primaryAgentKey === "string" ? record.primaryAgentKey : "";
  const parentThreadId = asOptionalTrimmedString(record.parentThreadId) ?? null;
  const status = typeof record.status === "string" ? record.status : "";
  const updatedAt =
    typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt)
      ? record.updatedAt
      : 0;

  return {
    kvKey: key,
    userId,
    threadId,
    primaryAgentKey,
    parentThreadId,
    status,
    updatedAt,
  };
}

/**
 * Hydrates authoritative KV agent-thread records via `batchGet` (chunked at
 * `MAX_AUTHORITY_BATCH_GET_KEYS`) or fallback `get`, preserving exact key order.
 */
export async function hydrateAgentThreadRecordsByKeys(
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

export function isReadOnlyAgentThreadProjectionError(error: unknown): boolean {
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

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS ${AGENT_THREADS_INDEX_TABLE} (
    kv_key TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    primary_agent_key TEXT NOT NULL,
    parent_thread_id TEXT,
    status TEXT NOT NULL,
    updated_at REAL NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_agent_threads_user_updated
    ON ${AGENT_THREADS_INDEX_TABLE} (user_id, updated_at DESC, kv_key ASC);
  CREATE INDEX IF NOT EXISTS idx_agent_threads_user_agent_updated
    ON ${AGENT_THREADS_INDEX_TABLE} (user_id, primary_agent_key, updated_at DESC, kv_key ASC);
  CREATE INDEX IF NOT EXISTS idx_agent_threads_user_parent_updated
    ON ${AGENT_THREADS_INDEX_TABLE} (user_id, parent_thread_id, updated_at DESC, kv_key ASC);
  CREATE INDEX IF NOT EXISTS idx_agent_threads_status_user
    ON ${AGENT_THREADS_INDEX_TABLE} (status, user_id, kv_key ASC);
  CREATE TABLE IF NOT EXISTS ${AGENT_THREADS_PROJECTION_META_TABLE} (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) WITHOUT ROWID;
`;

const UPSERT_SQL = `
  INSERT OR REPLACE INTO ${AGENT_THREADS_INDEX_TABLE}
    (kv_key, user_id, thread_id, primary_agent_key, parent_thread_id, status, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
`;

const DELETE_BY_KV_KEY_SQL = `
  DELETE FROM ${AGENT_THREADS_INDEX_TABLE}
  WHERE kv_key = ?
`;

const MARK_BACKFILLED_SQL = `
  INSERT OR REPLACE INTO ${AGENT_THREADS_PROJECTION_META_TABLE} (key, value)
  VALUES (?, ?)
`;

const SELECT_BACKFILLED_SQL = `
  SELECT value
  FROM ${AGENT_THREADS_PROJECTION_META_TABLE}
  WHERE key = ?
`;

export function createAgentThreadProjection(
  store?: SqliteAuthorityStore,
): AgentThreadProjection {
  const ensureSchema = (db: SqliteProjectionHandle): void => {
    db.exec(SCHEMA_SQL);
  };

  const applyPut = (
    db: SqliteProjectionHandle,
    key: string,
    value: unknown,
  ): boolean => {
    if (!isAgentThreadCandidateKey(key)) return false;
    const entry = extractAgentThreadIndexRow(key, value);
    if (!entry) {
      db.query(DELETE_BY_KV_KEY_SQL).run(key);
      return false;
    }
    db.query(UPSERT_SQL).run(
      entry.kvKey,
      entry.userId,
      entry.threadId,
      entry.primaryAgentKey,
      entry.parentThreadId,
      entry.status,
      entry.updatedAt,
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
    if (!isAgentThreadCandidateKey(key)) return;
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
    options?: AgentThreadBackfillOptions,
  ): Promise<AgentThreadBackfillResult> => {
    const batchSize = clampBatchSize(options?.batchSize);
    const range = prefixRange(AGENT_THREAD_KEY_PREFIX);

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
          if (!isAgentThreadCandidateKey(key)) continue;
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
    Promise<AgentThreadBackfillResult | null>
  >();

  const ensureBackfilled = (
    targetStore: Pick<
      SqliteAuthorityStore,
      "runReadOnlyQuery" | "iterator" | "runWriteTransaction"
    >,
    options?: AgentThreadBackfillOptions,
  ): Promise<AgentThreadBackfillResult | null> => {
    const existing = inFlightBackfills.get(targetStore);
    if (existing) {
      return existing;
    }

    const task = (async (): Promise<AgentThreadBackfillResult | null> => {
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

  const queryUserThreadKeys = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    query: UserAgentThreadKeysQuery,
  ): Promise<string[]> => {
    const userId = asOptionalTrimmedString(query.userId);
    if (!userId) return [];

    if (
      query.limit !== undefined &&
      (!Number.isFinite(query.limit) || query.limit <= 0)
    ) {
      return [];
    }

    const clauses: string[] = ["user_id = ?"];
    const params: unknown[] = [userId];

    if (
      typeof query.primaryAgentKey === "string" &&
      query.primaryAgentKey.length > 0
    ) {
      clauses.push("primary_agent_key = ?");
      params.push(query.primaryAgentKey);
    }

    const parentThreadId = asOptionalTrimmedString(query.parentThreadId);
    if (parentThreadId) {
      clauses.push("parent_thread_id = ?");
      params.push(parentThreadId);
    }

    let limitSql = "";
    if (typeof query.limit === "number") {
      limitSql = "\n      LIMIT ?";
      params.push(Math.max(1, Math.floor(query.limit)));
    }

    const sql = `
      SELECT kv_key
      FROM ${AGENT_THREADS_INDEX_TABLE}
      WHERE ${clauses.join(" AND ")}
      ORDER BY updated_at DESC, kv_key ASC${limitSql}
    `;

    const rows = await targetStore.runReadOnlyQuery((db) =>
      db.query<{ kv_key: string }>(sql).all(...params),
    );

    const expectedPrefix = `${AGENT_THREAD_KEY_PREFIX}${userId}-`;
    const keys: string[] = [];
    for (const row of rows) {
      const kvKey = String(row.kv_key ?? "");
      if (!kvKey.startsWith(expectedPrefix)) continue;
      keys.push(kvKey);
    }
    return keys;
  };

  const queryActiveThreadKeys = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    query: ActiveAgentThreadKeysQuery = {},
  ): Promise<string[]> => {
    if (
      query.limit !== undefined &&
      (!Number.isFinite(query.limit) || query.limit <= 0)
    ) {
      return [];
    }

    const clauses: string[] = ["status IN ('running', 'pending')"];
    const params: unknown[] = [];

    const userId = asOptionalTrimmedString(query.userId);
    if (typeof query.userId === "string" && !userId) {
      return [];
    }
    if (userId) {
      clauses.push("user_id = ?");
      params.push(userId);
    }

    if (
      typeof query.primaryAgentKey === "string" &&
      query.primaryAgentKey.length > 0
    ) {
      clauses.push("primary_agent_key = ?");
      params.push(query.primaryAgentKey);
    }

    let limitSql = "";
    if (typeof query.limit === "number") {
      limitSql = "\n      LIMIT ?";
      params.push(Math.max(1, Math.floor(query.limit)));
    }

    const sql = `
      SELECT kv_key
      FROM ${AGENT_THREADS_INDEX_TABLE}
      WHERE ${clauses.join(" AND ")}
      ORDER BY kv_key ASC${limitSql}
    `;

    const rows = await targetStore.runReadOnlyQuery((db) =>
      db.query<{ kv_key: string }>(sql).all(...params),
    );

    const expectedPrefix = userId ? `${AGENT_THREAD_KEY_PREFIX}${userId}-` : AGENT_THREAD_KEY_PREFIX;
    const keys: string[] = [];
    for (const row of rows) {
      const kvKey = String(row.kv_key ?? "");
      if (!kvKey.startsWith(expectedPrefix)) continue;
      keys.push(kvKey);
    }
    return keys;
  };

  const projection: AgentThreadProjection = {
    name: "agent-threads-index",
    tableName: AGENT_THREADS_INDEX_TABLE,
    ensureSchema,
    onPut,
    onDel,
    isBackfilled,
    backfill,
    ensureBackfilled,
    queryUserThreadKeys,
    queryActiveThreadKeys,
  };

  if (store) {
    store.registerWriteProjection(projection);
  }

  return projection;
}

const handleRegistry = new WeakMap<object, AgentThreadProjectionHandle>();

function isOverlayStore(store: unknown): boolean {
  return Boolean(
    store &&
      typeof store === "object" &&
      (store as { isOverlay?: unknown }).isOverlay === true,
  );
}

/**
 * Attaches the agent-threads secondary index projection to a
 * `SqliteAuthorityStore` (idempotent per store instance) and registers its
 * handle in the WeakMap.
 */
export function attachAgentThreadProjection(
  store: SqliteAuthorityStore,
): AgentThreadProjectionHandle {
  const existing = handleRegistry.get(store);
  if (existing) return existing;

  const projection = createAgentThreadProjection(store);
  const handle: AgentThreadProjectionHandle = { store, projection };
  handleRegistry.set(store, handle);
  const backing = (store as AuthorityStore)[authorityBacking];
  if (backing && typeof backing === "object") {
    handleRegistry.set(backing, handle);
  }
  return handle;
}

/**
 * Forwards an attached agent-threads projection handle from `target` to a
 * transparent `wrapper` (such as `withDiskSpaceWriteFuse`,
 * `createRoutedAuthorityStore`, or `withPublicationBatch`).
 * Intentionally ignores `OverlayAuthorityStore` instances.
 */
export function bindAgentThreadProjectionHandle(
  wrapper: AuthorityStore,
  target: AuthorityStore,
): void {
  if (!wrapper || typeof wrapper !== "object" || isOverlayStore(wrapper)) {
    return;
  }
  const handle = getAgentThreadProjectionHandle(target);
  if (!handle) return;
  handleRegistry.set(wrapper, handle);
}

/**
 * Resolves the attached agent-threads projection handle for a store or wrapper.
 * Always returns `null` for `OverlayAuthorityStore`, `sysStore`, `level`, and `memory`.
 */
export function getAgentThreadProjectionHandle(
  store: unknown,
): AgentThreadProjectionHandle | null {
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
