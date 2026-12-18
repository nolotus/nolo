import { prefixRange, rowKey } from "core/db/keys";
import { isTombstoneRecord } from "core/db/tombstones";
import { isRecord } from "core/isRecord";
import type { AuthorityStore } from "./authorityStoreTypes";
import {
  clampProjectionBatchSize,
  createProjectionHandleRegistry,
  isOverlayStore,
} from "./projectionHandleRegistry";
import type {
  SqliteAuthorityStore,
  SqliteProjectionHandle,
  SqliteWriteProjection,
} from "./sqliteAuthorityStore";

export const TABLE_ROWS_PROJ_TABLE = "table_rows_proj";
export const TABLE_ROWS_PROJECTION_META_TABLE = "table_rows_projection_meta";
export const TABLE_ROWS_PROJECTION_SCHEMA_VERSION = 1;

const ROW_KEY_PREFIX = "row-";
const DEFAULT_BACKFILL_BATCH_SIZE = 500;
const MAX_BACKFILL_BATCH_SIZE = 2_000;

export type TableRowOrderBy =
  | "updated_at_desc"
  | "created_at_desc"
  | "row_id_asc";

export interface TableRowParsedKey {
  scopeKey: string;
  tableId: string;
  rowId: string;
}

export interface TableRowExtractedRecord {
  scopeKey: string;
  tableId: string;
  rowId: string;
  kvKey: string;
  updatedAt: number;
  createdAt: number;
  status: string | null;
  isDeleted: boolean;
  rawJson: string;
}

export interface TableRowProjectedRow extends TableRowExtractedRecord {
  value: Record<string, unknown> | null;
}

export interface QueryTableRowsOptions {
  scopeKey: string;
  tableId: string;
  status?: string;
  includeDeleted?: boolean;
  orderBy?: TableRowOrderBy;
  limit: number;
  offset?: number;
}

export interface CountTableRowsOptions {
  scopeKey: string;
  tableId: string;
  status?: string;
  includeDeleted?: boolean;
}

export interface TableRowBackfillOptions {
  batchSize?: number;
}

export interface TableRowBackfillResult {
  scanned: number;
  indexed: number;
}

export interface TableRowProjection extends SqliteWriteProjection {
  readonly tableName: string;
  isBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean>;
  backfill(
    store: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    options?: TableRowBackfillOptions,
  ): Promise<TableRowBackfillResult>;
  ensureBackfilled(
    store: Pick<
      SqliteAuthorityStore,
      "runReadOnlyQuery" | "iterator" | "runWriteTransaction"
    >,
    options?: TableRowBackfillOptions,
  ): Promise<TableRowBackfillResult | null>;
  queryTableRows(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    options: QueryTableRowsOptions,
  ): Promise<TableRowProjectedRow[]>;
  countTableRows(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    options: CountTableRowsOptions,
  ): Promise<number>;
}

export interface TableRowProjectionHandle {
  readonly store: SqliteAuthorityStore;
  readonly projection: TableRowProjection;
}

type TableRowSqlRow = {
  scope_key: string;
  table_id: string;
  row_id: string;
  kv_key: string;
  updated_at: number;
  created_at: number;
  status: string | null;
  is_deleted: number;
  raw_json: string;
};

export function isTableRowCandidateKey(key: string): boolean {
  return typeof key === "string" && key.startsWith(ROW_KEY_PREFIX);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseTimestampMs(value: unknown): number {
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const parsedNum = Number(trimmed);
      return Number.isFinite(parsedNum) && parsedNum >= 0
        ? Math.floor(parsedNum)
        : 0;
    }
    const parsedDate = Date.parse(trimmed);
    return Number.isFinite(parsedDate) && parsedDate >= 0
      ? Math.floor(parsedDate)
      : 0;
  }
  return 0;
}

/**
 * Parses a canonical table row KV key (`row-${tenantId}-${tableId}-${rowId}`).
 *
 * When payload identity hints (`scopeKey`/`tenantId`, `tableId`, `rowId`) are
 * provided, resolves segments against those authoritative hints first so
 * hyphenated tenant/table/row IDs parse unambiguously while rejecting any
 * conflicting identity fields.
 */
export function parseTableRowKey(
  key: string,
  hints?: { scopeKey?: string; tableId?: string; rowId?: string },
): TableRowParsedKey | null {
  if (
    !isTableRowCandidateKey(key) ||
    key.includes("\0") ||
    key.includes("\uffff")
  ) {
    return null;
  }

  const hintScope = asNonEmptyString(hints?.scopeKey);
  const hintTable = asNonEmptyString(hints?.tableId);
  const hintRow = asNonEmptyString(hints?.rowId);

  if (hintScope && hintTable) {
    const prefix = rowKey.single(hintScope, hintTable, "");
    if (!key.startsWith(prefix) || key.length <= prefix.length) return null;
    const rowId = key.slice(prefix.length);
    if (!rowId) return null;
    if (hintRow && hintRow !== rowId) return null;
    if (rowKey.single(hintScope, hintTable, rowId) !== key) return null;
    return { scopeKey: hintScope, tableId: hintTable, rowId };
  }

  if (hintScope) {
    const scopePrefix = `${ROW_KEY_PREFIX}${hintScope}-`;
    if (!key.startsWith(scopePrefix) || key.length <= scopePrefix.length) {
      return null;
    }
    const afterScope = key.slice(scopePrefix.length);
    if (hintRow) {
      const rowSuffix = `-${hintRow}`;
      if (
        !afterScope.endsWith(rowSuffix) ||
        afterScope.length <= rowSuffix.length
      ) {
        return null;
      }
      const tableId = afterScope.slice(0, afterScope.length - rowSuffix.length);
      if (!tableId || rowKey.single(hintScope, tableId, hintRow) !== key) {
        return null;
      }
      return { scopeKey: hintScope, tableId, rowId: hintRow };
    }
    const dash = afterScope.indexOf("-");
    if (dash <= 0 || dash >= afterScope.length - 1) return null;
    const tableId = afterScope.slice(0, dash);
    const rowId = afterScope.slice(dash + 1);
    if (rowKey.single(hintScope, tableId, rowId) !== key) return null;
    return { scopeKey: hintScope, tableId, rowId };
  }

  const rest = key.slice(ROW_KEY_PREFIX.length);
  if (hintTable && hintRow) {
    const suffix = `-${hintTable}-${hintRow}`;
    if (!rest.endsWith(suffix) || rest.length <= suffix.length) return null;
    const scopeKey = rest.slice(0, rest.length - suffix.length);
    if (!scopeKey || rowKey.single(scopeKey, hintTable, hintRow) !== key) {
      return null;
    }
    return { scopeKey, tableId: hintTable, rowId: hintRow };
  }

  const firstDash = rest.indexOf("-");
  if (firstDash <= 0 || firstDash >= rest.length - 1) return null;
  const scopeKey = rest.slice(0, firstDash);
  const afterScope = rest.slice(firstDash + 1);

  if (hintTable) {
    const tablePrefix = `${hintTable}-`;
    if (
      !afterScope.startsWith(tablePrefix) ||
      afterScope.length <= tablePrefix.length
    ) {
      return null;
    }
    const rowId = afterScope.slice(tablePrefix.length);
    if (!rowId || (hintRow && hintRow !== rowId)) return null;
    if (rowKey.single(scopeKey, hintTable, rowId) !== key) return null;
    return { scopeKey, tableId: hintTable, rowId };
  }

  const secondDash = afterScope.indexOf("-");
  if (secondDash <= 0 || secondDash >= afterScope.length - 1) return null;
  const tableId = afterScope.slice(0, secondDash);
  const rowId = afterScope.slice(secondDash + 1);
  if (!rowId || (hintRow && hintRow !== rowId)) return null;
  if (rowKey.single(scopeKey, tableId, rowId) !== key) return null;
  return { scopeKey, tableId, rowId };
}

function serializeRawJson(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === "string" ? serialized : "null";
  } catch {
    return "{}";
  }
}

function tryParseObjectJson(raw: unknown): Record<string, unknown> | null {
  if (isRecord(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Pure, never-throwing extractor for `table_rows_proj`.
 * Extracts `updatedAt`, `createdAt`, `status`, tombstone flag, and `rawJson`
 * cleanly even on legacy or malformed JSON payloads.
 */
export function extractTableRow(
  key: string,
  value: unknown,
): TableRowExtractedRecord | null {
  if (!isTableRowCandidateKey(key)) return null;

  const rec = tryParseObjectJson(value);
  if (rec && typeof rec.dbKey === "string" && rec.dbKey !== key) {
    return null;
  }

  const parsedKey = parseTableRowKey(
    key,
    rec
      ? {
          scopeKey:
            asNonEmptyString(rec.tenantId) ?? asNonEmptyString(rec.scopeKey),
          tableId: asNonEmptyString(rec.tableId),
          rowId: asNonEmptyString(rec.rowId),
        }
      : undefined,
  );
  if (!parsedKey) return null;

  const rawJson = serializeRawJson(value);

  if (!rec) {
    return {
      scopeKey: parsedKey.scopeKey,
      tableId: parsedKey.tableId,
      rowId: parsedKey.rowId,
      kvKey: key,
      updatedAt: 0,
      createdAt: 0,
      status: null,
      isDeleted: false,
      rawJson,
    };
  }

  const createdAt = parseTimestampMs(
    rec.createdAt ?? rec.created_at ?? rec.created,
  );
  const updatedAt =
    rec.updatedAt !== undefined
      ? parseTimestampMs(rec.updatedAt)
      : rec.updated_at !== undefined
        ? parseTimestampMs(rec.updated_at)
        : createdAt;

  const status =
    typeof rec.status === "string" && rec.status.length > 0 ? rec.status : null;

  const isDeleted =
    isTombstoneRecord(rec) ||
    rec.deleted === true ||
    rec.isDeleted === true ||
    rec._deleted === true;

  return {
    scopeKey: parsedKey.scopeKey,
    tableId: parsedKey.tableId,
    rowId: parsedKey.rowId,
    kvKey: key,
    updatedAt,
    createdAt,
    status,
    isDeleted,
    rawJson,
  };
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS ${TABLE_ROWS_PROJ_TABLE} (
    scope_key TEXT NOT NULL,
    table_id TEXT NOT NULL,
    row_id TEXT NOT NULL,
    kv_key TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    status TEXT,
    is_deleted INTEGER NOT NULL,
    raw_json TEXT NOT NULL,
    PRIMARY KEY (scope_key, table_id, row_id)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS idx_table_rows_proj_updated
    ON ${TABLE_ROWS_PROJ_TABLE} (scope_key, table_id, is_deleted, updated_at DESC, row_id ASC);
  CREATE INDEX IF NOT EXISTS idx_table_rows_proj_status_updated
    ON ${TABLE_ROWS_PROJ_TABLE} (scope_key, table_id, is_deleted, status, updated_at DESC, row_id ASC);
  CREATE INDEX IF NOT EXISTS idx_table_rows_proj_created
    ON ${TABLE_ROWS_PROJ_TABLE} (scope_key, table_id, is_deleted, created_at DESC, row_id ASC);
  CREATE INDEX IF NOT EXISTS idx_table_rows_proj_status_created
    ON ${TABLE_ROWS_PROJ_TABLE} (scope_key, table_id, is_deleted, status, created_at DESC, row_id ASC);
  CREATE INDEX IF NOT EXISTS idx_table_rows_proj_kv_key
    ON ${TABLE_ROWS_PROJ_TABLE} (kv_key);
  CREATE TABLE IF NOT EXISTS ${TABLE_ROWS_PROJECTION_META_TABLE} (
    table_name TEXT PRIMARY KEY,
    schema_version INTEGER NOT NULL,
    backfilled_at INTEGER NOT NULL
  );
`;

const UPSERT_SQL = `
  INSERT OR REPLACE INTO ${TABLE_ROWS_PROJ_TABLE}
    (scope_key, table_id, row_id, kv_key, updated_at, created_at, status, is_deleted, raw_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const BACKFILL_UPSERT_SQL = `
  INSERT OR IGNORE INTO ${TABLE_ROWS_PROJ_TABLE}
    (scope_key, table_id, row_id, kv_key, updated_at, created_at, status, is_deleted, raw_json)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
  WHERE EXISTS (SELECT 1 FROM kv_store WHERE key = ?)
    AND NOT EXISTS (SELECT 1 FROM ${TABLE_ROWS_PROJ_TABLE} WHERE kv_key = ?)
`;

const DELETE_BY_KV_KEY_SQL = `
  DELETE FROM ${TABLE_ROWS_PROJ_TABLE}
  WHERE kv_key = ?
`;

const DELETE_STALE_IDENTITY_FOR_KV_KEY_SQL = `
  DELETE FROM ${TABLE_ROWS_PROJ_TABLE}
  WHERE kv_key = ? AND (scope_key != ? OR table_id != ? OR row_id != ?)
`;

const DELETE_BY_SCOPE_SQL = `
  DELETE FROM ${TABLE_ROWS_PROJ_TABLE}
  WHERE scope_key = ?
`;

const MARK_BACKFILLED_SQL = `
  INSERT OR REPLACE INTO ${TABLE_ROWS_PROJECTION_META_TABLE}
    (table_name, schema_version, backfilled_at)
  VALUES (?, ?, ?)
`;

const SELECT_BACKFILLED_SQL = `
  SELECT backfilled_at
  FROM ${TABLE_ROWS_PROJECTION_META_TABLE}
  WHERE table_name = ? AND schema_version = ?
`;

export function buildQueryTableRowsSql(options: QueryTableRowsOptions): {
  sql: string;
  params: (string | number)[];
} {
  const orderBy: TableRowOrderBy = options.orderBy ?? "updated_at_desc";
  const includeDeleted = options.includeDeleted === true;
  const hasStatus = typeof options.status === "string" && options.status.length > 0;
  const safeLimit = Math.max(1, Math.floor(options.limit));
  const safeOffset =
    typeof options.offset === "number" &&
    Number.isFinite(options.offset) &&
    options.offset > 0
      ? Math.floor(options.offset)
      : 0;

  const whereClauses: string[] = ["scope_key = ?", "table_id = ?"];
  const params: (string | number)[] = [options.scopeKey, options.tableId];

  if (!includeDeleted) {
    whereClauses.push("is_deleted = 0");
  } else if (hasStatus) {
    // Enables index seek on idx_table_rows_proj_status_updated / idx_table_rows_proj_status_created
    whereClauses.push("is_deleted IN (0, 1)");
  }

  if (hasStatus) {
    whereClauses.push("status = ?");
    params.push(options.status!);
  }

  let orderClause: string;
  switch (orderBy) {
    case "created_at_desc":
      orderClause = "ORDER BY created_at DESC, row_id ASC";
      break;
    case "row_id_asc":
      orderClause = "ORDER BY row_id ASC";
      break;
    case "updated_at_desc":
    default:
      orderClause = "ORDER BY updated_at DESC, row_id ASC";
      break;
  }

  const sql =
    safeOffset > 0
      ? `SELECT scope_key, table_id, row_id, kv_key, updated_at, created_at, status, is_deleted, raw_json
         FROM ${TABLE_ROWS_PROJ_TABLE}
         WHERE ${whereClauses.join(" AND ")}
         ${orderClause}
         LIMIT ? OFFSET ?`
      : `SELECT scope_key, table_id, row_id, kv_key, updated_at, created_at, status, is_deleted, raw_json
         FROM ${TABLE_ROWS_PROJ_TABLE}
         WHERE ${whereClauses.join(" AND ")}
         ${orderClause}
         LIMIT ?`;

  params.push(safeLimit);
  if (safeOffset > 0) {
    params.push(safeOffset);
  }

  return { sql, params };
}

export function buildCountTableRowsSql(options: CountTableRowsOptions): {
  sql: string;
  params: (string | number)[];
} {
  const includeDeleted = options.includeDeleted === true;
  const hasStatus = typeof options.status === "string" && options.status.length > 0;

  const whereClauses: string[] = ["scope_key = ?", "table_id = ?"];
  const params: (string | number)[] = [options.scopeKey, options.tableId];

  if (!includeDeleted) {
    whereClauses.push("is_deleted = 0");
  } else if (hasStatus) {
    whereClauses.push("is_deleted IN (0, 1)");
  }

  if (hasStatus) {
    whereClauses.push("status = ?");
    params.push(options.status!);
  }

  const sql = `SELECT COUNT(*) AS cnt FROM ${TABLE_ROWS_PROJ_TABLE} WHERE ${whereClauses.join(" AND ")}`;
  return { sql, params };
}

function hydrateProjectedRow(row: TableRowSqlRow): TableRowProjectedRow {
  const rawJson = String(row.raw_json ?? "");
  return {
    scopeKey: String(row.scope_key),
    tableId: String(row.table_id),
    rowId: String(row.row_id),
    kvKey: String(row.kv_key),
    updatedAt: Number(row.updated_at) || 0,
    createdAt: Number(row.created_at) || 0,
    status: typeof row.status === "string" ? row.status : null,
    isDeleted: Number(row.is_deleted) === 1,
    rawJson,
    value: tryParseObjectJson(rawJson),
  };
}

async function runQueryTableRows(
  targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  options: QueryTableRowsOptions,
): Promise<TableRowProjectedRow[]> {
  if (
    !options.scopeKey ||
    !options.tableId ||
    !Number.isFinite(options.limit) ||
    options.limit <= 0
  ) {
    return [];
  }

  const { sql, params } = buildQueryTableRowsSql(options);
  const rows = await targetStore.runReadOnlyQuery((db) =>
    db.query<TableRowSqlRow>(sql).all(...params),
  );

  const results: TableRowProjectedRow[] = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    results[i] = hydrateProjectedRow(rows[i]!);
  }
  return results;
}

async function runCountTableRows(
  targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  options: CountTableRowsOptions,
): Promise<number> {
  if (!options.scopeKey || !options.tableId) {
    return 0;
  }

  const { sql, params } = buildCountTableRowsSql(options);
  const row = await targetStore.runReadOnlyQuery((db) =>
    db.query<{ cnt: number }>(sql).get(...params),
  );
  const count = Number(row?.cnt ?? 0);
  return Number.isSafeInteger(count) && count >= 0 ? count : 0;
}

export function createTableRowProjection(
  store?: SqliteAuthorityStore,
): TableRowProjection {
  const knownBackfilledStores = new WeakSet<object>();
  const inFlightBackfills = new WeakMap<
    object,
    Promise<TableRowBackfillResult | null>
  >();

  const ensureSchema = (db: SqliteProjectionHandle): void => {
    db.exec(SCHEMA_SQL);
  };

  const applyPut = (
    db: SqliteProjectionHandle,
    key: string,
    value: unknown,
  ): boolean => {
    if (!isTableRowCandidateKey(key)) return false;
    const row = extractTableRow(key, value);
    if (!row) {
      db.query(DELETE_BY_KV_KEY_SQL).run(key);
      return false;
    }
    db.query(DELETE_STALE_IDENTITY_FOR_KV_KEY_SQL).run(
      row.kvKey,
      row.scopeKey,
      row.tableId,
      row.rowId,
    );
    db.query(UPSERT_SQL).run(
      row.scopeKey,
      row.tableId,
      row.rowId,
      row.kvKey,
      row.updatedAt,
      row.createdAt,
      row.status,
      row.isDeleted ? 1 : 0,
      row.rawJson,
    );
    return true;
  };

  const applyBackfillPut = (
    db: SqliteProjectionHandle,
    key: string,
    value: unknown,
  ): boolean => {
    if (!isTableRowCandidateKey(key)) return false;
    const row = extractTableRow(key, value);
    if (!row) return false;
    const res = db.query(BACKFILL_UPSERT_SQL).run(
      row.scopeKey,
      row.tableId,
      row.rowId,
      row.kvKey,
      row.updatedAt,
      row.createdAt,
      row.status,
      row.isDeleted ? 1 : 0,
      row.rawJson,
      key,
      key,
    ) as { changes?: number } | null | undefined;
    return typeof res?.changes === "number" ? res.changes > 0 : true;
  };

  const onPut = (
    db: SqliteProjectionHandle,
    key: string,
    value: unknown,
  ): void => {
    applyPut(db, key, value);
  };

  const onDel = (db: SqliteProjectionHandle, key: string): void => {
    if (!isTableRowCandidateKey(key)) return;
    db.query(DELETE_BY_KV_KEY_SQL).run(key);
  };

  const deleteByScope = (db: SqliteProjectionHandle, scope: string): void => {
    if (!scope) return;
    db.query(DELETE_BY_SCOPE_SQL).run(scope);
  };

  const isBackfilled = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean> => {
    try {
      return await targetStore.runReadOnlyQuery((db) => {
        const row = db
          .query<{ backfilled_at: number }>(SELECT_BACKFILLED_SQL)
          .get(TABLE_ROWS_PROJ_TABLE, TABLE_ROWS_PROJECTION_SCHEMA_VERSION);
        return (
          row !== null &&
          row !== undefined &&
          Number.isFinite(Number(row.backfilled_at))
        );
      });
    } catch {
      return false;
    }
  };

  const backfill = async (
    targetStore: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    options?: TableRowBackfillOptions,
  ): Promise<TableRowBackfillResult> => {
    const batchSize = clampProjectionBatchSize(
      options?.batchSize,
      DEFAULT_BACKFILL_BATCH_SIZE,
      MAX_BACKFILL_BATCH_SIZE,
    );
    const range = prefixRange(ROW_KEY_PREFIX);

    // Fail fast on readonly stores in O(1) before scanning kv_store, and ensure schema up front.
    await targetStore.runWriteTransaction((db) => {
      ensureSchema(db);
    });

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
          db.query(MARK_BACKFILLED_SQL).run(
            TABLE_ROWS_PROJ_TABLE,
            TABLE_ROWS_PROJECTION_SCHEMA_VERSION,
            Date.now(),
          );
        });
        markedBackfilled = true;
        break;
      }

      lastKey = batch[batch.length - 1]![0];
      const isFinalBatch = batch.length < batchSize;

      const counts = await targetStore.runWriteTransaction((db) => {
        let batchScanned = 0;
        let batchIndexed = 0;
        for (const [key, value] of batch) {
          if (!isTableRowCandidateKey(key)) continue;
          batchScanned += 1;
          if (applyBackfillPut(db, key, value)) {
            batchIndexed += 1;
          }
        }
        if (isFinalBatch) {
          db.query(MARK_BACKFILLED_SQL).run(
            TABLE_ROWS_PROJ_TABLE,
            TABLE_ROWS_PROJECTION_SCHEMA_VERSION,
            Date.now(),
          );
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
        db.query(MARK_BACKFILLED_SQL).run(
          TABLE_ROWS_PROJ_TABLE,
          TABLE_ROWS_PROJECTION_SCHEMA_VERSION,
          Date.now(),
        );
      });
    }

    knownBackfilledStores.add(targetStore);
    return { scanned, indexed };
  };

  const ensureBackfilled = (
    targetStore: Pick<
      SqliteAuthorityStore,
      "runReadOnlyQuery" | "iterator" | "runWriteTransaction"
    >,
    options?: TableRowBackfillOptions,
  ): Promise<TableRowBackfillResult | null> => {
    if (knownBackfilledStores.has(targetStore)) {
      return Promise.resolve(null);
    }

    const existing = inFlightBackfills.get(targetStore);
    if (existing) {
      return existing;
    }

    const task = (async (): Promise<TableRowBackfillResult | null> => {
      if (await isBackfilled(targetStore)) {
        knownBackfilledStores.add(targetStore);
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

  const projection: TableRowProjection = {
    name: "table-rows-projection",
    tableName: TABLE_ROWS_PROJ_TABLE,
    ensureSchema,
    onPut,
    onDel,
    deleteByScope,
    isBackfilled,
    backfill,
    ensureBackfilled,
    queryTableRows: runQueryTableRows,
    countTableRows: runCountTableRows,
  };

  if (store) {
    store.registerWriteProjection(projection);
  }

  return projection;
}

const handleRegistry = createProjectionHandleRegistry<TableRowProjectionHandle>(
  (store) => ({
    store,
    projection: createTableRowProjection(store),
  }),
);

export const attachTableRowProjection = (
  store: SqliteAuthorityStore,
): TableRowProjectionHandle => handleRegistry.attach(store);

export const bindTableRowProjectionHandle = (
  wrapper: AuthorityStore,
  target: AuthorityStore,
): void => handleRegistry.bind(wrapper, target);

export const getTableRowProjectionHandle = (
  store: unknown,
): TableRowProjectionHandle | null => handleRegistry.get(store);

function resolveReadOnlyTarget(
  store: Pick<SqliteAuthorityStore, "runReadOnlyQuery"> | AuthorityStore,
): Pick<SqliteAuthorityStore, "runReadOnlyQuery"> | null {
  if (!store || typeof store !== "object" || isOverlayStore(store)) {
    return null;
  }
  const handle = getTableRowProjectionHandle(store);
  if (handle) return handle.store;
  if (
    typeof (store as Pick<SqliteAuthorityStore, "runReadOnlyQuery">)
      .runReadOnlyQuery === "function"
  ) {
    return store as Pick<SqliteAuthorityStore, "runReadOnlyQuery">;
  }
  return null;
}

export async function queryTableRows(
  store: Pick<SqliteAuthorityStore, "runReadOnlyQuery"> | AuthorityStore,
  options: QueryTableRowsOptions,
): Promise<TableRowProjectedRow[]> {
  const target = resolveReadOnlyTarget(store);
  if (!target) {
    throw new Error("TableRowProjection is unavailable for this store");
  }
  return await runQueryTableRows(target, options);
}

export async function countTableRows(
  store: Pick<SqliteAuthorityStore, "runReadOnlyQuery"> | AuthorityStore,
  options: CountTableRowsOptions,
): Promise<number> {
  const target = resolveReadOnlyTarget(store);
  if (!target) {
    throw new Error("TableRowProjection is unavailable for this store");
  }
  return await runCountTableRows(target, options);
}
