import { prefixRange } from "core/db/keys";
import { asOptionalFiniteNumber } from "core/optionalNumber";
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

export const TOKEN_USAGE_INDEX_TABLE = "token_usage_idx";
export const TOKEN_ACTIVITY_HOURLY_TABLE = "token_activity_hourly";
export const TOKEN_USAGE_PROJECTION_META_TABLE = "token_usage_projection_meta";

const TOKEN_PREFIX = "token-";
const TOKEN_STATS_PREFIX = "token-stats-";
const VALID_TOKEN_SUFFIX_RE = /^(?:\d+(?:-|$)|call-|failed-call-)/;

const DEFAULT_BACKFILL_BATCH_SIZE = 200;
const MAX_BACKFILL_BATCH_SIZE = 1_000;

export interface TokenUsageExtractedRow {
  kvKey: string;
  userId: string;
  dialogId: string;
  agentId: string;
  model: string;
  provider: string;
  serviceTier: string;
  eventTs: number | null;
  utcDate: string | null;
  utcWeekday: number | null;
  utcHour: number | null;
  stablePrefixHash: string;
}

export interface TokenUsageBackfillOptions {
  batchSize?: number;
}

export interface TokenUsageBackfillResult {
  scanned: number;
  indexed: number;
}

export interface TokenUsageRecordKeyQuery {
  userId: string;
  startTime: number;
  endTime: number;
  model?: string;
  agentId?: string;
  dialogId?: string;
  limit: number;
  afterEventTs?: number;
  afterKvKey?: string;
}

export interface TokenUsageKeyWithTs {
  kvKey: string;
  eventTs: number;
}

export interface TokenActivityRollupResult {
  hourCounts: number[];
  weekdayCounts: number[][];
  totalRecords: number;
  totalIndexed: number;
  expiredOrInvalid: number;
}

export interface TokenUsageProjection extends SqliteWriteProjection {
  readonly tableName: string;
  readonly hourlyTableName: string;
  isBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean>;
  backfill(
    store: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    options?: TokenUsageBackfillOptions,
  ): Promise<TokenUsageBackfillResult>;
  ensureBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery" | "iterator" | "runWriteTransaction">,
    options?: TokenUsageBackfillOptions,
  ): Promise<TokenUsageBackfillResult | null>;
  queryKeysByUserAndDialog(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    userId: string,
    dialogId: string,
    limit: number,
  ): Promise<string[]>;
  queryUsageRecordKeysPage(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    query: TokenUsageRecordKeyQuery,
  ): Promise<TokenUsageKeyWithTs[]>;
  queryActivityStats(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    cutoff: number,
  ): Promise<TokenActivityRollupResult | null>;
}

export interface TokenUsageProjectionHandle {
  readonly store: SqliteAuthorityStore;
  readonly projection: TokenUsageProjection;
}

type ExistingBucketRow = {
  utc_date: string | null;
  utc_hour: number | null;
};

type ActivityBucketRow = {
  utc_weekday: number;
  utc_hour: number;
  total: number;
};

type TokenRecordReader = {
  userId?: unknown;
  dialogId?: unknown;
  agentId?: unknown;
  model?: unknown;
  provider?: unknown;
  billing_service_tier?: unknown;
  service_tier?: unknown;
  timestamp?: unknown;
  createdAt?: unknown;
  stable_prefix_hash?: unknown;
  stablePrefixHash?: unknown;
};

export function isTokenUsageCandidateKey(key: string): boolean {
  return key.startsWith(TOKEN_PREFIX) && !key.startsWith(TOKEN_STATS_PREFIX);
}

/**
 * Parses trailing epoch-ms timestamp from `token-{userId}-{timestamp}` matching
 * `activityStatsHandler.tryTimestampFromTokenKey`.
 */
export function tryTimestampFromTokenUsageKey(key: string): number | undefined {
  const i = key.lastIndexOf("-");
  if (i <= TOKEN_PREFIX.length - 1) return undefined;
  const raw = key.slice(i + 1);
  if (!raw || raw.length < 10 || raw.length > 16) return undefined;
  for (let c = 0; c < raw.length; c++) {
    const code = raw.charCodeAt(c);
    if (code < 48 || code > 57) return undefined;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1_000_000_000_000 || n > 9_999_999_999_999) {
    return undefined;
  }
  return n;
}

function parseTimestampValue(value: unknown): number | undefined {
  const asNumber = asOptionalFiniteNumber(value);
  if (asNumber !== undefined) return asNumber;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * Resolves the authoritative event timestamp for a token record, matching both
 * `usageRecordsHandler` (numeric `timestamp` ?? `createdAt`) and
 * `activityStatsHandler` (numeric/ISO string `timestamp` ?? `createdAt` ?? key suffix).
 */
export function extractTokenUsageTimestamp(
  key: string,
  record: TokenRecordReader,
): number | null {
  if (typeof record.timestamp === "number" && Number.isFinite(record.timestamp)) {
    return record.timestamp;
  }
  if (record.timestamp !== undefined && record.timestamp !== null) {
    const parsedTs = parseTimestampValue(record.timestamp);
    if (parsedTs !== undefined) return parsedTs;
  }
  if (typeof record.createdAt === "number" && Number.isFinite(record.createdAt)) {
    return record.createdAt;
  }
  if (record.createdAt !== undefined && record.createdAt !== null) {
    const parsedCreatedAt = parseTimestampValue(record.createdAt);
    if (parsedCreatedAt !== undefined) return parsedCreatedAt;
  }
  const fromKey = tryTimestampFromTokenUsageKey(key);
  return fromKey !== undefined ? fromKey : null;
}

export function computeUtcBucket(eventTs: number | null): {
  utcDate: string | null;
  utcWeekday: number | null;
  utcHour: number | null;
} {
  if (eventTs === null || !Number.isFinite(eventTs)) {
    return { utcDate: null, utcWeekday: null, utcHour: null };
  }
  const date = new Date(eventTs);
  if (Number.isNaN(date.getTime())) {
    return { utcDate: null, utcWeekday: null, utcHour: null };
  }
  const year = date.getUTCFullYear();
  if (year < 0 || year > 9999) {
    return { utcDate: null, utcWeekday: null, utcHour: null };
  }
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return {
    utcDate: `${String(year).padStart(4, "0")}-${month}-${day}`,
    utcWeekday: date.getUTCDay(),
    utcHour: date.getUTCHours(),
  };
}

/**
 * Parses `userId` from `token-<userId>-<suffix>` where `<suffix>` satisfies
 * `/^(?:\d+(?:-|$)|call-|failed-call-)/`. Supports hyphenated `userId`s
 * (e.g. `alice-corp`, `user-1`) and legacy records lacking payload `userId`.
 */
export function parseTokenUsageUserId(
  key: string,
  payloadUserId?: string,
): string | null {
  if (!isTokenUsageCandidateKey(key)) return null;

  if (payloadUserId !== undefined) {
    if (payloadUserId.length === 0) return null;
    const expectedPrefix = `${TOKEN_PREFIX}${payloadUserId}-`;
    if (!key.startsWith(expectedPrefix)) return null;
    const suffix = key.slice(expectedPrefix.length);
    if (!VALID_TOKEN_SUFFIX_RE.test(suffix)) return null;
    return payloadUserId;
  }

  const rest = key.slice(TOKEN_PREFIX.length);
  if (!rest) return null;

  // 1. Failed stable call key: token-<userId>-failed-call-<callId>
  const failedCallIdx = rest.indexOf("-failed-call-");
  if (failedCallIdx > 0) {
    const userId = rest.slice(0, failedCallIdx);
    const suffix = rest.slice(failedCallIdx + 1);
    return VALID_TOKEN_SUFFIX_RE.test(suffix) ? userId : null;
  }

  // 2. Stable call key: token-<userId>-call-<callId>
  const callIdx = rest.indexOf("-call-");
  if (callIdx > 0) {
    const userId = rest.slice(0, callIdx);
    const suffix = rest.slice(callIdx + 1);
    return VALID_TOKEN_SUFFIX_RE.test(suffix) ? userId : null;
  }

  // 3. Epoch-ms charge key: token-<userId>-<epochMs>-<chargeId>
  const epochChargeMatch = rest.match(/^(.+)-(\d{10,16})-(.+)$/);
  if (epochChargeMatch) {
    const userId = epochChargeMatch[1]!;
    const suffix = `${epochChargeMatch[2]}-${epochChargeMatch[3]}`;
    return VALID_TOKEN_SUFFIX_RE.test(suffix) ? userId : null;
  }

  // 4. Standard timestamp key: token-<userId>-<digits>
  const trailingDigitsMatch = rest.match(/^(.+)-(\d+)$/);
  if (trailingDigitsMatch) {
    const userId = trailingDigitsMatch[1]!;
    const suffix = trailingDigitsMatch[2]!;
    return VALID_TOKEN_SUFFIX_RE.test(suffix) ? userId : null;
  }

  return null;
}

/**
 * Pure extractor for `token_usage_idx` and `token_activity_hourly`.
 * Never mutates or rewrites source records.
 */
export function extractTokenUsageRow(
  key: string,
  value: unknown,
): TokenUsageExtractedRow | null {
  if (!isTokenUsageCandidateKey(key)) return null;
  if (!value || typeof value !== "object") return null;

  const record = value as TokenRecordReader;
  const payloadUserId =
    typeof record.userId === "string" ? record.userId : undefined;
  const parsedUserId = parseTokenUsageUserId(key, payloadUserId);
  if (!parsedUserId) return null;
  if (payloadUserId !== undefined && payloadUserId !== parsedUserId) {
    return null;
  }

  const eventTs = extractTokenUsageTimestamp(key, record);
  const { utcDate, utcWeekday, utcHour } = computeUtcBucket(eventTs);

  const dialogId = typeof record.dialogId === "string" ? record.dialogId : "";
  const agentId = typeof record.agentId === "string" ? record.agentId : "";
  const model = typeof record.model === "string" ? record.model : "";
  const provider = typeof record.provider === "string" ? record.provider : "";
  const serviceTier =
    typeof record.billing_service_tier === "string"
      ? record.billing_service_tier
      : typeof record.service_tier === "string"
        ? record.service_tier
        : "";
  const stablePrefixHash =
    typeof record.stable_prefix_hash === "string"
      ? record.stable_prefix_hash
      : typeof record.stablePrefixHash === "string"
        ? record.stablePrefixHash
        : "";

  return {
    kvKey: key,
    userId: parsedUserId,
    dialogId,
    agentId,
    model,
    provider,
    serviceTier,
    eventTs,
    utcDate,
    utcWeekday,
    utcHour,
    stablePrefixHash,
  };
}

function clampBatchSize(batchSize: number | undefined): number {
  if (typeof batchSize !== "number" || !Number.isFinite(batchSize)) {
    return DEFAULT_BACKFILL_BATCH_SIZE;
  }
  return Math.min(MAX_BACKFILL_BATCH_SIZE, Math.max(1, Math.floor(batchSize)));
}

/**
 * Helper to hydrate authoritative KV records via `batchGet` (chunked at
 * `MAX_AUTHORITY_BATCH_GET_KEYS`) while preserving exact input key order.
 */
export async function hydrateTokenRecordsByKeys(
  store: Pick<AuthorityStore, "get" | "batchGet">,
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

  for (let i = 0; i < keys.length; i += 1) {
    try {
      results[i] = await store.get(keys[i]!);
    } catch {
      results[i] = undefined;
    }
  }
  return results;
}

export function isReadOnlyTokenProjectionError(error: unknown): boolean {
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
  CREATE TABLE IF NOT EXISTS ${TOKEN_USAGE_INDEX_TABLE} (
    kv_key TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    dialog_id TEXT NOT NULL DEFAULT '',
    agent_id TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT '',
    service_tier TEXT NOT NULL DEFAULT '',
    event_ts INTEGER,
    utc_date TEXT,
    utc_weekday INTEGER,
    utc_hour INTEGER,
    stable_prefix_hash TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_token_usage_user_dialog_key
    ON ${TOKEN_USAGE_INDEX_TABLE} (user_id, dialog_id, kv_key DESC);
  CREATE INDEX IF NOT EXISTS idx_token_usage_user_key
    ON ${TOKEN_USAGE_INDEX_TABLE} (user_id, kv_key DESC);
  CREATE INDEX IF NOT EXISTS idx_token_usage_user_ts
    ON ${TOKEN_USAGE_INDEX_TABLE} (user_id, event_ts DESC, kv_key DESC);
  CREATE INDEX IF NOT EXISTS idx_token_usage_utc_hour
    ON ${TOKEN_USAGE_INDEX_TABLE} (utc_date, utc_hour, event_ts);

  CREATE TABLE IF NOT EXISTS ${TOKEN_ACTIVITY_HOURLY_TABLE} (
    utc_date TEXT NOT NULL,
    utc_weekday INTEGER NOT NULL,
    utc_hour INTEGER NOT NULL,
    call_count INTEGER NOT NULL,
    PRIMARY KEY (utc_date, utc_hour)
  ) WITHOUT ROWID;

  CREATE TABLE IF NOT EXISTS ${TOKEN_USAGE_PROJECTION_META_TABLE} (
    table_name TEXT PRIMARY KEY,
    backfilled_at INTEGER NOT NULL
  );
`;

const SELECT_EXISTING_BUCKET_SQL = `
  SELECT utc_date, utc_hour
  FROM ${TOKEN_USAGE_INDEX_TABLE}
  WHERE kv_key = ?
`;

const UPSERT_INDEX_SQL = `
  INSERT OR REPLACE INTO ${TOKEN_USAGE_INDEX_TABLE} (
    kv_key,
    user_id,
    dialog_id,
    agent_id,
    model,
    provider,
    service_tier,
    event_ts,
    utc_date,
    utc_weekday,
    utc_hour,
    stable_prefix_hash
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const DELETE_INDEX_SQL = `
  DELETE FROM ${TOKEN_USAGE_INDEX_TABLE}
  WHERE kv_key = ?
`;

const INCREMENT_HOURLY_SQL = `
  INSERT INTO ${TOKEN_ACTIVITY_HOURLY_TABLE} (utc_date, utc_weekday, utc_hour, call_count)
  VALUES (?, ?, ?, 1)
  ON CONFLICT(utc_date, utc_hour) DO UPDATE SET
    call_count = call_count + 1
`;

const DECREMENT_HOURLY_SQL = `
  UPDATE ${TOKEN_ACTIVITY_HOURLY_TABLE}
  SET call_count = call_count - 1
  WHERE utc_date = ? AND utc_hour = ?
`;

const PRUNE_EMPTY_HOURLY_SQL = `
  DELETE FROM ${TOKEN_ACTIVITY_HOURLY_TABLE}
  WHERE utc_date = ? AND utc_hour = ? AND call_count <= 0
`;

const MARK_BACKFILLED_SQL = `
  INSERT OR REPLACE INTO ${TOKEN_USAGE_PROJECTION_META_TABLE} (table_name, backfilled_at)
  VALUES (?, ?)
`;

const SELECT_BACKFILLED_SQL = `
  SELECT backfilled_at
  FROM ${TOKEN_USAGE_PROJECTION_META_TABLE}
  WHERE table_name = ?
`;

const SELECT_KEYS_BY_USER_DIALOG_SQL = `
  SELECT kv_key
  FROM ${TOKEN_USAGE_INDEX_TABLE}
  WHERE user_id = ? AND dialog_id = ?
  ORDER BY kv_key DESC
  LIMIT ?
`;

const SELECT_TOTAL_INDEXED_SQL = `
  SELECT COUNT(*) AS cnt
  FROM ${TOKEN_USAGE_INDEX_TABLE}
`;

const SELECT_HOURLY_GTE_SQL = `
  SELECT utc_weekday, utc_hour, SUM(call_count) AS total
  FROM ${TOKEN_ACTIVITY_HOURLY_TABLE}
  WHERE utc_date > ? OR (utc_date = ? AND utc_hour >= ?)
  GROUP BY utc_weekday, utc_hour
`;

const SELECT_HOURLY_GT_SQL = `
  SELECT utc_weekday, utc_hour, SUM(call_count) AS total
  FROM ${TOKEN_ACTIVITY_HOURLY_TABLE}
  WHERE utc_date > ? OR (utc_date = ? AND utc_hour > ?)
  GROUP BY utc_weekday, utc_hour
`;

const SELECT_BOUNDARY_HOUR_SQL = `
  SELECT utc_weekday, utc_hour, COUNT(*) AS total
  FROM ${TOKEN_USAGE_INDEX_TABLE}
  WHERE utc_date = ? AND utc_hour = ? AND event_ts >= ?
  GROUP BY utc_weekday, utc_hour
`;

function decrementHourlyBucket(
  db: SqliteProjectionHandle,
  utcDate: string,
  utcHour: number,
): void {
  db.query(DECREMENT_HOURLY_SQL).run(utcDate, utcHour);
  db.query(PRUNE_EMPTY_HOURLY_SQL).run(utcDate, utcHour);
}

function incrementHourlyBucket(
  db: SqliteProjectionHandle,
  utcDate: string,
  utcWeekday: number,
  utcHour: number,
): void {
  db.query(INCREMENT_HOURLY_SQL).run(utcDate, utcWeekday, utcHour);
}

export function createTokenUsageProjection(
  store?: SqliteAuthorityStore,
): TokenUsageProjection {
  const ensureSchema = (db: SqliteProjectionHandle): void => {
    db.exec(SCHEMA_SQL);
  };

  const applyPut = (
    db: SqliteProjectionHandle,
    key: string,
    value: unknown,
  ): boolean => {
    if (!isTokenUsageCandidateKey(key)) return false;

    const existing = db
      .query<ExistingBucketRow>(SELECT_EXISTING_BUCKET_SQL)
      .get(key);
    const hadBucket =
      existing !== null &&
      existing !== undefined &&
      typeof existing.utc_date === "string" &&
      typeof existing.utc_hour === "number";

    const entry = extractTokenUsageRow(key, value);
    if (!entry) {
      if (existing) {
        if (hadBucket) {
          decrementHourlyBucket(db, existing.utc_date!, existing.utc_hour!);
        }
        db.query(DELETE_INDEX_SQL).run(key);
      }
      return false;
    }

    const hasBucket =
      entry.utcDate !== null &&
      entry.utcWeekday !== null &&
      entry.utcHour !== null;

    const sameBucket =
      hadBucket &&
      hasBucket &&
      existing!.utc_date === entry.utcDate &&
      existing!.utc_hour === entry.utcHour;

    if (!sameBucket) {
      if (hadBucket) {
        decrementHourlyBucket(db, existing!.utc_date!, existing!.utc_hour!);
      }
      if (hasBucket) {
        incrementHourlyBucket(
          db,
          entry.utcDate!,
          entry.utcWeekday!,
          entry.utcHour!,
        );
      }
    }

    db.query(UPSERT_INDEX_SQL).run(
      entry.kvKey,
      entry.userId,
      entry.dialogId,
      entry.agentId,
      entry.model,
      entry.provider,
      entry.serviceTier,
      entry.eventTs,
      entry.utcDate,
      entry.utcWeekday,
      entry.utcHour,
      entry.stablePrefixHash,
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
    if (!isTokenUsageCandidateKey(key)) return;
    const existing = db
      .query<ExistingBucketRow>(SELECT_EXISTING_BUCKET_SQL)
      .get(key);
    if (!existing) return;
    if (
      typeof existing.utc_date === "string" &&
      typeof existing.utc_hour === "number"
    ) {
      decrementHourlyBucket(db, existing.utc_date, existing.utc_hour);
    }
    db.query(DELETE_INDEX_SQL).run(key);
  };

  const isBackfilled = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean> => {
    try {
      return await targetStore.runReadOnlyQuery((db) => {
        const row = db
          .query<{ backfilled_at: number }>(SELECT_BACKFILLED_SQL)
          .get(TOKEN_USAGE_INDEX_TABLE);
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
    options?: TokenUsageBackfillOptions,
  ): Promise<TokenUsageBackfillResult> => {
    const batchSize = clampBatchSize(options?.batchSize);
    const range = prefixRange(TOKEN_PREFIX);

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
          db.query(MARK_BACKFILLED_SQL).run(TOKEN_USAGE_INDEX_TABLE, Date.now());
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
          if (!isTokenUsageCandidateKey(key)) continue;
          batchScanned += 1;
          if (applyPut(db, key, value)) {
            batchIndexed += 1;
          }
        }
        if (isFinalBatch) {
          db.query(MARK_BACKFILLED_SQL).run(TOKEN_USAGE_INDEX_TABLE, Date.now());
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
        db.query(MARK_BACKFILLED_SQL).run(TOKEN_USAGE_INDEX_TABLE, Date.now());
      });
    }

    return { scanned, indexed };
  };

  const inFlightBackfills = new WeakMap<
    object,
    Promise<TokenUsageBackfillResult | null>
  >();

  const ensureBackfilled = (
    targetStore: Pick<
      SqliteAuthorityStore,
      "runReadOnlyQuery" | "iterator" | "runWriteTransaction"
    >,
    options?: TokenUsageBackfillOptions,
  ): Promise<TokenUsageBackfillResult | null> => {
    const existing = inFlightBackfills.get(targetStore);
    if (existing) {
      return existing;
    }

    const task = (async (): Promise<TokenUsageBackfillResult | null> => {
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

  const queryKeysByUserAndDialog = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    userId: string,
    dialogId: string,
    limit: number,
  ): Promise<string[]> => {
    const normalizedUserId = asOptionalTrimmedString(userId);
    const normalizedDialogId = asOptionalTrimmedString(dialogId);
    if (!normalizedUserId || !normalizedDialogId || limit <= 0) return [];
    const expectedPrefix = `${TOKEN_PREFIX}${normalizedUserId}-`;
    const clampedLimit = Math.max(1, Math.floor(limit));

    const rows = await targetStore.runReadOnlyQuery((db) =>
      db
        .query<{ kv_key: string }>(SELECT_KEYS_BY_USER_DIALOG_SQL)
        .all(normalizedUserId, normalizedDialogId, clampedLimit),
    );

    const keys: string[] = [];
    for (const row of rows) {
      const kvKey = String(row.kv_key ?? "");
      if (!kvKey.startsWith(expectedPrefix)) continue;
      const suffix = kvKey.slice(expectedPrefix.length);
      if (!VALID_TOKEN_SUFFIX_RE.test(suffix)) continue;
      keys.push(kvKey);
    }
    return keys;
  };

  const queryUsageRecordKeysPage = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    query: TokenUsageRecordKeyQuery,
  ): Promise<TokenUsageKeyWithTs[]> => {
    const normalizedUserId = asOptionalTrimmedString(query.userId);
    if (!normalizedUserId || query.limit <= 0) return [];
    if (
      !Number.isFinite(query.startTime) ||
      !Number.isFinite(query.endTime) ||
      query.startTime > query.endTime
    ) {
      return [];
    }

    const expectedPrefix = `${TOKEN_PREFIX}${normalizedUserId}-`;
    const clauses: string[] = [
      "user_id = ?",
      "event_ts >= ?",
      "event_ts <= ?",
    ];
    const params: unknown[] = [
      normalizedUserId,
      query.startTime,
      query.endTime,
    ];

    if (query.model !== undefined) {
      clauses.push("model = ?");
      params.push(query.model);
    }
    if (query.agentId !== undefined) {
      clauses.push("agent_id = ?");
      params.push(query.agentId);
    }
    if (query.dialogId !== undefined) {
      clauses.push("dialog_id = ?");
      params.push(query.dialogId);
    }
    if (
      query.afterEventTs !== undefined &&
      query.afterKvKey !== undefined &&
      Number.isFinite(query.afterEventTs)
    ) {
      clauses.push("(event_ts < ? OR (event_ts = ? AND kv_key < ?))");
      params.push(query.afterEventTs, query.afterEventTs, query.afterKvKey);
    }

    const clampedLimit = Math.max(1, Math.floor(query.limit));
    params.push(clampedLimit);

    const sql = `
      SELECT kv_key, event_ts
      FROM ${TOKEN_USAGE_INDEX_TABLE}
      WHERE ${clauses.join(" AND ")}
      ORDER BY event_ts DESC, kv_key DESC
      LIMIT ?
    `;

    const rows = await targetStore.runReadOnlyQuery((db) =>
      db.query<{ kv_key: string; event_ts: number }>(sql).all(...params),
    );

    const results: TokenUsageKeyWithTs[] = [];
    for (const row of rows) {
      const kvKey = String(row.kv_key ?? "");
      if (!kvKey.startsWith(expectedPrefix)) continue;
      const suffix = kvKey.slice(expectedPrefix.length);
      if (!VALID_TOKEN_SUFFIX_RE.test(suffix)) continue;
      const eventTs = Number(row.event_ts);
      if (!Number.isFinite(eventTs)) continue;
      results.push({ kvKey, eventTs });
    }
    return results;
  };

  const queryActivityStats = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    cutoff: number,
  ): Promise<TokenActivityRollupResult | null> => {
    if (!Number.isFinite(cutoff)) return null;
    const cutoffBucket = computeUtcBucket(cutoff);
    if (
      cutoffBucket.utcDate === null ||
      cutoffBucket.utcHour === null
    ) {
      return null;
    }

    const isExactHourBoundary = cutoff % 3_600_000 === 0;

    return await targetStore.runReadOnlyQuery((db) => {
      const countRow = db
        .query<{ cnt: number }>(SELECT_TOTAL_INDEXED_SQL)
        .get();
      const totalIndexed = Number(countRow?.cnt ?? 0);

      const hourCounts = new Array<number>(24).fill(0);
      const weekdayCounts: number[][] = Array.from({ length: 7 }, () =>
        new Array<number>(24).fill(0),
      );
      let totalRecords = 0;

      const applyRows = (rows: ActivityBucketRow[]) => {
        for (const row of rows) {
          const weekday = Number(row.utc_weekday);
          const hour = Number(row.utc_hour);
          const count = Number(row.total);
          if (
            !Number.isInteger(weekday) ||
            weekday < 0 ||
            weekday > 6 ||
            !Number.isInteger(hour) ||
            hour < 0 ||
            hour > 23 ||
            !Number.isFinite(count) ||
            count <= 0
          ) {
            continue;
          }
          hourCounts[hour]! += count;
          weekdayCounts[weekday]![hour]! += count;
          totalRecords += count;
        }
      };

      if (isExactHourBoundary) {
        const rows = db
          .query<ActivityBucketRow>(SELECT_HOURLY_GTE_SQL)
          .all(cutoffBucket.utcDate!, cutoffBucket.utcDate!, cutoffBucket.utcHour!);
        applyRows(rows);
      } else {
        const completeRows = db
          .query<ActivityBucketRow>(SELECT_HOURLY_GT_SQL)
          .all(cutoffBucket.utcDate!, cutoffBucket.utcDate!, cutoffBucket.utcHour!);
        applyRows(completeRows);

        const boundaryRows = db
          .query<ActivityBucketRow>(SELECT_BOUNDARY_HOUR_SQL)
          .all(cutoffBucket.utcDate!, cutoffBucket.utcHour!, cutoff);
        applyRows(boundaryRows);
      }

      return {
        hourCounts,
        weekdayCounts,
        totalRecords,
        totalIndexed,
        expiredOrInvalid: Math.max(0, totalIndexed - totalRecords),
      };
    });
  };

  const projection: TokenUsageProjection = {
    name: "token-usage-index",
    tableName: TOKEN_USAGE_INDEX_TABLE,
    hourlyTableName: TOKEN_ACTIVITY_HOURLY_TABLE,
    ensureSchema,
    onPut,
    onDel,
    isBackfilled,
    backfill,
    ensureBackfilled,
    queryKeysByUserAndDialog,
    queryUsageRecordKeysPage,
    queryActivityStats,
  };

  if (store) {
    store.registerWriteProjection(projection);
  }

  return projection;
}

const handleRegistry = new WeakMap<object, TokenUsageProjectionHandle>();

function isOverlayStore(store: unknown): boolean {
  return Boolean(
    store &&
      typeof store === "object" &&
      (store as { isOverlay?: unknown }).isOverlay === true,
  );
}

/**
 * Attaches the token usage secondary index and hourly activity rollup
 * projections to a `SqliteAuthorityStore` (idempotent per store instance) and
 * registers its handle in the WeakMap.
 */
export function attachTokenUsageProjection(
  store: SqliteAuthorityStore,
): TokenUsageProjectionHandle {
  const existing = handleRegistry.get(store);
  if (existing) return existing;

  const projection = createTokenUsageProjection(store);
  const handle: TokenUsageProjectionHandle = { store, projection };
  handleRegistry.set(store, handle);
  const backing = (store as AuthorityStore)[authorityBacking];
  if (backing && typeof backing === "object") {
    handleRegistry.set(backing, handle);
  }
  return handle;
}

/**
 * Forwards an attached token usage projection handle from `target` to a
 * transparent `wrapper` (such as `withDiskSpaceWriteFuse`,
 * `createRoutedAuthorityStore` in non-cutover mode, or `withPublicationBatch`).
 * Intentionally ignores `OverlayAuthorityStore` instances.
 */
export function bindTokenUsageProjectionHandle(
  wrapper: AuthorityStore,
  target: AuthorityStore,
): void {
  if (!wrapper || typeof wrapper !== "object" || isOverlayStore(wrapper)) {
    return;
  }
  const handle = getTokenUsageProjectionHandle(target);
  if (!handle) return;
  handleRegistry.set(wrapper, handle);
}

/**
 * Resolves the attached token usage projection handle for a store or wrapper.
 * Always returns `null` for `OverlayAuthorityStore`, `sysStore`, `level`, and `memory`.
 */
export function getTokenUsageProjectionHandle(
  store: unknown,
): TokenUsageProjectionHandle | null {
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
