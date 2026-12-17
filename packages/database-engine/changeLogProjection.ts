import { prefixRange } from "core/db/keys";
import type { AuthorityStore } from "./authorityStoreTypes";
import { clampProjectionBatchSize, createProjectionHandleRegistry } from "./projectionHandleRegistry";
import type {
  SqliteAuthorityStore,
  SqliteProjectionHandle,
  SqliteWriteProjection,
} from "./sqliteAuthorityStore";
import type { ChangeLogOp, ChangeLogPointer, ChangeLogStreamKind } from "./tenantChangeLog";

export const CHANGE_LOG_ENTRIES_TABLE = "change_log_entries";
export const CHANGE_LOG_PROJECTION_META_TABLE = "change_log_projection_meta";
export const CHANGE_LOG_PROJECTION_SCHEMA_VERSION = 1;

const SEQ_WIDTH = 12;
const SEQ_RE = /^\d{12}$/;
const DEFAULT_BACKFILL_BATCH_SIZE = 500;
const MAX_BACKFILL_BATCH_SIZE = 2_000;

export type ChangeLogShortStreamKind = "usr" | "sp";

export interface ChangeLogParsedKey {
  streamKind: ChangeLogShortStreamKind;
  streamId: string;
  seq: number;
}

export interface ChangeLogExtractedRow {
  streamKind: ChangeLogShortStreamKind;
  streamId: string;
  seq: number;
  targetKey: string | null;
  op: ChangeLogOp | null;
  epoch: number;
  ptrSeq: number | null;
  ts: number;
  valid: boolean;
}

export interface ChangeLogProjectedEntry {
  seq: number;
  valid: boolean;
  pointer: ChangeLogPointer | null;
}

export interface ChangeLogLatestHeadRow {
  seq: number;
  ptrSeq: number | null;
  epoch: number;
  valid: boolean;
}

export interface ChangeLogBackfillOptions {
  batchSize?: number;
}

export interface ChangeLogBackfillResult {
  scanned: number;
  indexed: number;
}

export interface ChangeLogProjection extends SqliteWriteProjection {
  readonly tableName: string;
  isBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean>;
  backfill(
    store: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    options?: ChangeLogBackfillOptions,
  ): Promise<ChangeLogBackfillResult>;
  ensureBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery" | "iterator" | "runWriteTransaction">,
    options?: ChangeLogBackfillOptions,
  ): Promise<ChangeLogBackfillResult | null>;
  queryEntriesAfterSeq(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    kind: ChangeLogStreamKind,
    streamId: string,
    afterSeq: number,
    limit: number,
  ): Promise<ChangeLogProjectedEntry[]>;
  getLatestSeq(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    kind: ChangeLogStreamKind,
    streamId: string,
  ): Promise<number>;
  getLatestEntry(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    kind: ChangeLogStreamKind,
    streamId: string,
  ): Promise<ChangeLogLatestHeadRow | null>;
}

export interface ChangeLogProjectionHandle {
  readonly store: SqliteAuthorityStore;
  readonly projection: ChangeLogProjection;
}

type ProjectedEntrySqlRow = {
  seq: number;
  target_key: string | null;
  op: string | null;
  epoch: number;
  ptr_seq: number | null;
  ts: number;
  valid: number;
};

type LatestHeadSqlRow = {
  seq: number;
  ptr_seq: number | null;
  epoch: number;
  valid: number;
};

export function toShortStreamKind(kind: ChangeLogStreamKind): ChangeLogShortStreamKind {
  return kind === "user" ? "usr" : "sp";
}

export function isChangeLogCandidateKey(key: string): boolean {
  return key.startsWith("chg:usr:") || key.startsWith("chg:sp:");
}

/**
 * Parses a canonical change-log KV key (`chg:usr:{userId}:{12-digit-seq}` or
 * `chg:sp:{spaceId}:{12-digit-seq}`). Uses `lastIndexOf(":")` so any streamId
 * segment (even if containing colons in custom/legacy fixtures) is split safely.
 */
export function parseChangeLogKey(key: string): ChangeLogParsedKey | null {
  let streamKind: ChangeLogShortStreamKind;
  let rest: string;
  if (key.startsWith("chg:usr:")) {
    streamKind = "usr";
    rest = key.slice("chg:usr:".length);
  } else if (key.startsWith("chg:sp:")) {
    streamKind = "sp";
    rest = key.slice("chg:sp:".length);
  } else {
    return null;
  }

  const lastColon = rest.lastIndexOf(":");
  if (lastColon <= 0) return null;

  const streamId = rest.slice(0, lastColon);
  const rawSeq = rest.slice(lastColon + 1);
  if (rawSeq.length !== SEQ_WIDTH || !SEQ_RE.test(rawSeq)) return null;

  const seq = Number(rawSeq);
  if (!Number.isSafeInteger(seq) || seq < 0) return null;

  return { streamKind, streamId, seq };
}

function parseChangeLogPointerValue(raw: unknown): ChangeLogPointer | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  if (
    typeof rec.k !== "string" ||
    !rec.k ||
    (rec.op !== "put" && rec.op !== "tombstone") ||
    typeof rec.s !== "number" ||
    !Number.isSafeInteger(rec.s) ||
    rec.s <= 0
  ) {
    return null;
  }
  return {
    k: rec.k,
    op: rec.op,
    e: typeof rec.e === "number" && Number.isSafeInteger(rec.e) && rec.e >= 1 ? rec.e : 1,
    s: rec.s,
    t: typeof rec.t === "number" && Number.isFinite(rec.t) ? rec.t : 0,
  };
}

/**
 * Pure extractor for `change_log_entries`.
 * Preserves malformed/legacy entries with `valid = false` so `limit`, `hasMore`,
 * and `latestSeq` pagination stay 100% identical to the KV iterator scan.
 */
export function extractChangeLogRow(
  key: string,
  value: unknown,
): ChangeLogExtractedRow | null {
  const parsedKey = parseChangeLogKey(key);
  if (!parsedKey) return null;

  const ptr = parseChangeLogPointerValue(value);
  if (!ptr) {
    return {
      streamKind: parsedKey.streamKind,
      streamId: parsedKey.streamId,
      seq: parsedKey.seq,
      targetKey: null,
      op: null,
      epoch: 1,
      ptrSeq: null,
      ts: 0,
      valid: false,
    };
  }

  return {
    streamKind: parsedKey.streamKind,
    streamId: parsedKey.streamId,
    seq: parsedKey.seq,
    targetKey: ptr.k,
    op: ptr.op,
    epoch: ptr.e,
    ptrSeq: ptr.s,
    ts: ptr.t,
    valid: true,
  };
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS ${CHANGE_LOG_ENTRIES_TABLE} (
    stream_kind TEXT NOT NULL,
    stream_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    target_key TEXT,
    op TEXT,
    epoch INTEGER NOT NULL DEFAULT 1,
    ptr_seq INTEGER,
    ts INTEGER NOT NULL DEFAULT 0,
    valid INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (stream_kind, stream_id, seq)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS ${CHANGE_LOG_PROJECTION_META_TABLE} (
    table_name TEXT PRIMARY KEY,
    schema_version INTEGER NOT NULL,
    backfilled_at INTEGER NOT NULL
  );
`;

const UPSERT_SQL = `
  INSERT OR REPLACE INTO ${CHANGE_LOG_ENTRIES_TABLE}
    (stream_kind, stream_id, seq, target_key, op, epoch, ptr_seq, ts, valid)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

const BACKFILL_UPSERT_SQL = `
  INSERT OR REPLACE INTO ${CHANGE_LOG_ENTRIES_TABLE}
    (stream_kind, stream_id, seq, target_key, op, epoch, ptr_seq, ts, valid)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
  WHERE EXISTS (SELECT 1 FROM kv_store WHERE key = ?)
`;

const DELETE_SQL = `
  DELETE FROM ${CHANGE_LOG_ENTRIES_TABLE}
  WHERE stream_kind = ? AND stream_id = ? AND seq = ?
`;

const MARK_BACKFILLED_SQL = `
  INSERT OR REPLACE INTO ${CHANGE_LOG_PROJECTION_META_TABLE}
    (table_name, schema_version, backfilled_at)
  VALUES (?, ?, ?)
`;

const SELECT_BACKFILLED_SQL = `
  SELECT backfilled_at
  FROM ${CHANGE_LOG_PROJECTION_META_TABLE}
  WHERE table_name = ? AND schema_version = ?
`;

const SELECT_ENTRIES_AFTER_SEQ_SQL = `
  SELECT seq, target_key, op, epoch, ptr_seq, ts, valid
  FROM ${CHANGE_LOG_ENTRIES_TABLE}
  WHERE stream_kind = ? AND stream_id = ? AND seq > ?
  ORDER BY seq ASC
  LIMIT ?
`;

const SELECT_LATEST_SEQ_SQL = `
  SELECT seq
  FROM ${CHANGE_LOG_ENTRIES_TABLE}
  WHERE stream_kind = ? AND stream_id = ?
  ORDER BY seq DESC
  LIMIT 1
`;

const SELECT_LATEST_ENTRY_SQL = `
  SELECT seq, ptr_seq, epoch, valid
  FROM ${CHANGE_LOG_ENTRIES_TABLE}
  WHERE stream_kind = ? AND stream_id = ?
  ORDER BY seq DESC
  LIMIT 1
`;

export function createChangeLogProjection(
  store?: SqliteAuthorityStore,
): ChangeLogProjection {
  const knownBackfilledStores = new WeakSet<object>();
  const inFlightBackfills = new WeakMap<object, Promise<ChangeLogBackfillResult | null>>();

  const ensureSchema = (db: SqliteProjectionHandle): void => {
    db.exec(SCHEMA_SQL);
  };

  const applyPut = (db: SqliteProjectionHandle, key: string, value: unknown): boolean => {
    if (!isChangeLogCandidateKey(key)) return false;
    const row = extractChangeLogRow(key, value);
    if (!row) return false;
    db.query(UPSERT_SQL).run(
      row.streamKind,
      row.streamId,
      row.seq,
      row.targetKey,
      row.op,
      row.epoch,
      row.ptrSeq,
      row.ts,
      row.valid ? 1 : 0,
    );
    return true;
  };

  const applyBackfillPut = (db: SqliteProjectionHandle, key: string, value: unknown): boolean => {
    if (!isChangeLogCandidateKey(key)) return false;
    const row = extractChangeLogRow(key, value);
    if (!row) return false;
    const res = db.query(BACKFILL_UPSERT_SQL).run(
      row.streamKind,
      row.streamId,
      row.seq,
      row.targetKey,
      row.op,
      row.epoch,
      row.ptrSeq,
      row.ts,
      row.valid ? 1 : 0,
      key,
    ) as { changes?: number } | null | undefined;
    return typeof res?.changes === "number" ? res.changes > 0 : true;
  };

  const onPut = (db: SqliteProjectionHandle, key: string, value: unknown): void => {
    applyPut(db, key, value);
  };

  const onDel = (db: SqliteProjectionHandle, key: string): void => {
    if (!isChangeLogCandidateKey(key)) return;
    const parsed = parseChangeLogKey(key);
    if (!parsed) return;
    db.query(DELETE_SQL).run(parsed.streamKind, parsed.streamId, parsed.seq);
  };

  const isBackfilled = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean> => {
    try {
      return await targetStore.runReadOnlyQuery((db) => {
        const row = db
          .query<{ backfilled_at: number }>(SELECT_BACKFILLED_SQL)
          .get(CHANGE_LOG_ENTRIES_TABLE, CHANGE_LOG_PROJECTION_SCHEMA_VERSION);
        return row !== null && row !== undefined && Number.isFinite(Number(row.backfilled_at));
      });
    } catch {
      return false;
    }
  };

  const backfill = async (
    targetStore: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    options?: ChangeLogBackfillOptions,
  ): Promise<ChangeLogBackfillResult> => {
    const batchSize = clampProjectionBatchSize(
      options?.batchSize,
      DEFAULT_BACKFILL_BATCH_SIZE,
      MAX_BACKFILL_BATCH_SIZE,
    );
    const range = prefixRange("chg:");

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
            CHANGE_LOG_ENTRIES_TABLE,
            CHANGE_LOG_PROJECTION_SCHEMA_VERSION,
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
          if (!isChangeLogCandidateKey(key)) continue;
          batchScanned += 1;
          if (applyBackfillPut(db, key, value)) {
            batchIndexed += 1;
          }
        }
        if (isFinalBatch) {
          db.query(MARK_BACKFILLED_SQL).run(
            CHANGE_LOG_ENTRIES_TABLE,
            CHANGE_LOG_PROJECTION_SCHEMA_VERSION,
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
          CHANGE_LOG_ENTRIES_TABLE,
          CHANGE_LOG_PROJECTION_SCHEMA_VERSION,
          Date.now(),
        );
      });
    }

    knownBackfilledStores.add(targetStore);
    return { scanned, indexed };
  };

  const ensureBackfilled = (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery" | "iterator" | "runWriteTransaction">,
    options?: ChangeLogBackfillOptions,
  ): Promise<ChangeLogBackfillResult | null> => {
    if (knownBackfilledStores.has(targetStore)) {
      return Promise.resolve(null);
    }

    const existing = inFlightBackfills.get(targetStore);
    if (existing) {
      return existing;
    }

    const task = (async (): Promise<ChangeLogBackfillResult | null> => {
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

  const queryEntriesAfterSeq = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    kind: ChangeLogStreamKind,
    streamId: string,
    afterSeq: number,
    limit: number,
  ): Promise<ChangeLogProjectedEntry[]> => {
    if (!Number.isFinite(limit) || limit <= 0) return [];
    const safeLimit = Math.max(1, Math.floor(limit));
    const safeAfterSeq =
      typeof afterSeq === "number" && Number.isSafeInteger(afterSeq) && afterSeq >= 0
        ? afterSeq
        : 0;
    const shortKind = toShortStreamKind(kind);

    const rows = await targetStore.runReadOnlyQuery((db) =>
      db
        .query<ProjectedEntrySqlRow>(SELECT_ENTRIES_AFTER_SEQ_SQL)
        .all(shortKind, streamId, safeAfterSeq, safeLimit),
    );

    const results: ChangeLogProjectedEntry[] = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const seq = Number(row.seq);
      const isValid =
        Number(row.valid) === 1 &&
        typeof row.target_key === "string" &&
        row.target_key.length > 0 &&
        (row.op === "put" || row.op === "tombstone") &&
        typeof row.ptr_seq === "number" &&
        Number.isSafeInteger(row.ptr_seq) &&
        row.ptr_seq > 0;

      if (!isValid) {
        results[i] = { seq, valid: false, pointer: null };
      } else {
        results[i] = {
          seq,
          valid: true,
          pointer: {
            k: row.target_key!,
            op: row.op as ChangeLogOp,
            e:
              typeof row.epoch === "number" && Number.isSafeInteger(row.epoch) && row.epoch >= 1
                ? row.epoch
                : 1,
            s: row.ptr_seq!,
            t: typeof row.ts === "number" && Number.isFinite(row.ts) ? row.ts : 0,
          },
        };
      }
    }
    return results;
  };

  const getLatestSeq = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    kind: ChangeLogStreamKind,
    streamId: string,
  ): Promise<number> => {
    const shortKind = toShortStreamKind(kind);
    const row = await targetStore.runReadOnlyQuery((db) =>
      db.query<{ seq: number }>(SELECT_LATEST_SEQ_SQL).get(shortKind, streamId),
    );
    if (!row) return 0;
    const seq = Number(row.seq);
    return Number.isSafeInteger(seq) && seq >= 0 ? seq : 0;
  };

  const getLatestEntry = async (
    targetStore: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    kind: ChangeLogStreamKind,
    streamId: string,
  ): Promise<ChangeLogLatestHeadRow | null> => {
    const shortKind = toShortStreamKind(kind);
    const row = await targetStore.runReadOnlyQuery((db) =>
      db.query<LatestHeadSqlRow>(SELECT_LATEST_ENTRY_SQL).get(shortKind, streamId),
    );
    if (!row) return null;
    const seq = Number(row.seq);
    const valid = Number(row.valid) === 1;
    const ptrSeq =
      valid && typeof row.ptr_seq === "number" && Number.isSafeInteger(row.ptr_seq) && row.ptr_seq > 0
        ? row.ptr_seq
        : null;
    const epoch =
      valid && typeof row.epoch === "number" && Number.isSafeInteger(row.epoch) && row.epoch >= 1
        ? row.epoch
        : 1;
    return {
      seq: Number.isSafeInteger(seq) && seq >= 0 ? seq : 0,
      ptrSeq,
      epoch,
      valid,
    };
  };

  const projection: ChangeLogProjection = {
    name: "change-log-entries",
    tableName: CHANGE_LOG_ENTRIES_TABLE,
    ensureSchema,
    onPut,
    onDel,
    isBackfilled,
    backfill,
    ensureBackfilled,
    queryEntriesAfterSeq,
    getLatestSeq,
    getLatestEntry,
  };

  if (store) {
    store.registerWriteProjection(projection);
  }

  return projection;
}

const handleRegistry = createProjectionHandleRegistry<ChangeLogProjectionHandle>((store) => ({
  store,
  projection: createChangeLogProjection(store),
}));

export const attachChangeLogProjection = (
  store: SqliteAuthorityStore,
): ChangeLogProjectionHandle => handleRegistry.attach(store);

export const bindChangeLogProjectionHandle = (
  wrapper: AuthorityStore,
  target: AuthorityStore,
): void => handleRegistry.bind(wrapper, target);

export const getChangeLogProjectionHandle = (
  store: unknown,
): ChangeLogProjectionHandle | null => handleRegistry.get(store);
