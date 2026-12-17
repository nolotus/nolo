import { prefixRange } from "core/db/keys";
import type {
  SqliteAuthorityStore,
  SqliteProjectionHandle,
  SqliteWriteDeleteOptions,
  SqliteWriteProjection,
} from "./sqliteAuthorityStore";

const TABLE_PREFIX_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const DEFAULT_TABLE_PREFIX = "fts_kv";
const DEFAULT_SEARCH_LIMIT = 20;
const MAX_SEARCH_LIMIT = 100_000;
const DEFAULT_TITLE_WEIGHT = 4.0;
const DEFAULT_BODY_WEIGHT = 1.0;
const DEFAULT_BACKFILL_BATCH_SIZE = 200;
const MAX_BACKFILL_BATCH_SIZE = 1_000;
const MAX_SINGLE_QUERY_SCOPES = 500;
const SCOPE_BATCH_SIZE = 450;
const MAX_QUERY_TOKENS = 32;

export interface Fts5Document {
  scope: string;
  title: string;
  body: string;
  updatedAt?: number;
}

export type Fts5DocumentExtractor = (key: string, value: unknown) => Fts5Document | null;

export interface Fts5SearchOptions {
  scope?: string;
  scopes?: readonly string[];
  limit?: number;
  titleWeight?: number;
  bodyWeight?: number;
}

export interface Fts5SearchHit {
  key: string;
  scope: string;
  title: string;
  updatedAt: number;
  score: number;
}

export interface Fts5BackfillOptions {
  prefix?: string;
  keyPrefix?: string;
  batchSize?: number;
}

export interface Fts5BackfillResult {
  scanned: number;
  indexed: number;
  removed: number;
}

export interface SqliteFts5ProjectionOptions {
  name?: string;
  tablePrefix?: string;
  extractDocument: Fts5DocumentExtractor;
}

export interface SqliteFts5Projection extends SqliteWriteProjection {
  readonly tablePrefix: string;
  isBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean>;
  search(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    query: string,
    options?: Fts5SearchOptions,
  ): Promise<Fts5SearchHit[]>;
  backfill(
    store: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    options?: Fts5BackfillOptions,
  ): Promise<Fts5BackfillResult>;
  ensureBackfilled(
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery" | "iterator" | "runWriteTransaction">,
    options?: Fts5BackfillOptions,
  ): Promise<Fts5BackfillResult | null>;
  deleteByScope(db: SqliteProjectionHandle, scope: string): number;
}

type SearchRow = {
  key: string;
  scope: string;
  title: string;
  updated_at: number;
  score: number;
};

function validateTablePrefix(tablePrefix: string): string {
  if (!TABLE_PREFIX_REGEX.test(tablePrefix)) {
    throw new Error(
      `Invalid FTS5 tablePrefix "${tablePrefix}": must match ${TABLE_PREFIX_REGEX.source}`,
    );
  }
  return tablePrefix;
}

function clampSearchLimit(limit: number | undefined): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    return DEFAULT_SEARCH_LIMIT;
  }
  return Math.min(MAX_SEARCH_LIMIT, Math.max(1, Math.floor(limit)));
}

function resolveWeight(weight: number | undefined, fallback: number): number {
  if (typeof weight !== "number" || !Number.isFinite(weight) || weight < 0) {
    return fallback;
  }
  return weight;
}

function clampBatchSize(batchSize: number | undefined): number {
  if (typeof batchSize !== "number" || !Number.isFinite(batchSize)) {
    return DEFAULT_BACKFILL_BATCH_SIZE;
  }
  return Math.min(MAX_BACKFILL_BATCH_SIZE, Math.max(1, Math.floor(batchSize)));
}

function escapeFts5LiteralTerm(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

function normalizeUpdatedAt(updatedAt: number | undefined): number {
  return typeof updatedAt === "number" && Number.isFinite(updatedAt)
    ? Math.floor(updatedAt)
    : Date.now();
}

function resolveEffectiveScopes(
  options: Fts5SearchOptions | undefined,
): readonly string[] | null {
  const hasScope = options?.scope !== undefined;
  const hasScopes = options?.scopes !== undefined;

  if (!hasScope && !hasScopes) {
    return null;
  }

  if (hasScopes) {
    const deduped = Array.from(new Set(options!.scopes));
    if (!hasScope) {
      return deduped;
    }
    const target = options!.scope!;
    return deduped.includes(target) ? [target] : [];
  }

  return [options!.scope!];
}

function compareMergedRows(a: SearchRow, b: SearchRow): number {
  const scoreDiff = Number(a.score) - Number(b.score);
  if (scoreDiff !== 0) return scoreDiff;
  const updatedDiff = Number(b.updated_at) - Number(a.updated_at);
  if (updatedDiff !== 0) return updatedDiff;
  if (a.key < b.key) return -1;
  if (a.key > b.key) return 1;
  return 0;
}

export function createSqliteFts5Projection(
  options: SqliteFts5ProjectionOptions,
): SqliteFts5Projection {
  const tablePrefix = validateTablePrefix(options.tablePrefix ?? DEFAULT_TABLE_PREFIX);
  const name = options.name ?? `fts5:${tablePrefix}`;
  const extractDocument = options.extractDocument;

  const docsTable = `${tablePrefix}_docs`;
  const indexTable = `${tablePrefix}_index`;
  const scopeIndex = `idx_${tablePrefix}_docs_scope`;
  const aiTrigger = `trg_${tablePrefix}_ai`;
  const adTrigger = `trg_${tablePrefix}_ad`;
  const auTrigger = `trg_${tablePrefix}_au`;

  const schemaSql = `
    CREATE TABLE IF NOT EXISTS fts5_projection_meta (
      table_name TEXT PRIMARY KEY,
      backfilled_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ${docsTable} (
      doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
      kv_key TEXT NOT NULL UNIQUE,
      scope TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ${scopeIndex} ON ${docsTable}(scope, updated_at DESC);
    CREATE VIRTUAL TABLE IF NOT EXISTS ${indexTable} USING fts5(
      title,
      body,
      content='${docsTable}',
      content_rowid='doc_id',
      tokenize='trigram'
    );
    CREATE TRIGGER IF NOT EXISTS ${aiTrigger} AFTER INSERT ON ${docsTable} BEGIN
      INSERT INTO ${indexTable}(rowid, title, body) VALUES (new.doc_id, new.title, new.body);
    END;
    CREATE TRIGGER IF NOT EXISTS ${adTrigger} AFTER DELETE ON ${docsTable} BEGIN
      INSERT INTO ${indexTable}(${indexTable}, rowid, title, body) VALUES('delete', old.doc_id, old.title, old.body);
    END;
    CREATE TRIGGER IF NOT EXISTS ${auTrigger} AFTER UPDATE ON ${docsTable} BEGIN
      INSERT INTO ${indexTable}(${indexTable}, rowid, title, body) VALUES('delete', old.doc_id, old.title, old.body);
      INSERT INTO ${indexTable}(rowid, title, body) VALUES (new.doc_id, new.title, new.body);
    END;
  `;

  const upsertSql = `
    INSERT INTO ${docsTable} (kv_key, scope, title, body, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(kv_key) DO UPDATE SET
      scope = excluded.scope,
      title = excluded.title,
      body = excluded.body,
      updated_at = excluded.updated_at
  `;

  const deleteSql = `DELETE FROM ${docsTable} WHERE kv_key = ?`;
  const deleteByScopeSql = `DELETE FROM ${docsTable} WHERE scope = ?`;
  const markBackfilledSql =
    "INSERT OR REPLACE INTO fts5_projection_meta (table_name, backfilled_at) VALUES (?, ?)";
  const selectBackfilledSql =
    "SELECT backfilled_at FROM fts5_projection_meta WHERE table_name = ?";

  const ensureSchema = (db: SqliteProjectionHandle): void => {
    db.exec(schemaSql);
  };

  const applyPut = (db: SqliteProjectionHandle, key: string, value: unknown): boolean => {
    const doc = extractDocument(key, value);
    if (!doc) {
      db.query(deleteSql).run(key);
      return false;
    }
    db.query(upsertSql).run(
      key,
      String(doc.scope ?? ""),
      String(doc.title ?? ""),
      String(doc.body ?? ""),
      normalizeUpdatedAt(doc.updatedAt),
    );
    return true;
  };

  const onPut = (db: SqliteProjectionHandle, key: string, value: unknown): void => {
    applyPut(db, key, value);
  };

  const onDel = (
    db: SqliteProjectionHandle,
    key: string,
    deleteOptions?: SqliteWriteDeleteOptions,
  ): void => {
    if (deleteOptions?.preserveFts5Index === true) {
      return;
    }
    db.query(deleteSql).run(key);
  };

  const deleteByScope = (db: SqliteProjectionHandle, scope: string): number => {
    if (!scope) return 0;
    const result = db.query(deleteByScopeSql).run(scope) as { changes?: number } | undefined;
    return typeof result?.changes === "number" ? result.changes : 0;
  };

  const isBackfilled = async (
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
  ): Promise<boolean> => {
    try {
      return await store.runReadOnlyQuery((db) => {
        const row = db
          .query<{ backfilled_at: number }>(selectBackfilledSql)
          .get(tablePrefix);
        return row !== null && row !== undefined && Number.isFinite(Number(row.backfilled_at));
      });
    } catch {
      return false;
    }
  };

  const search = async (
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery">,
    query: string,
    searchOptions?: Fts5SearchOptions,
  ): Promise<Fts5SearchHit[]> => {
    const trimmed = typeof query === "string" ? query.trim() : "";
    if (!trimmed) return [];

    const effectiveScopes = resolveEffectiveScopes(searchOptions);
    if (effectiveScopes !== null && effectiveScopes.length === 0) {
      return [];
    }

    const limit = clampSearchLimit(searchOptions?.limit);
    const titleWeight = resolveWeight(searchOptions?.titleWeight, DEFAULT_TITLE_WEIGHT);
    const bodyWeight = resolveWeight(searchOptions?.bodyWeight, DEFAULT_BODY_WEIGHT);

    const rawTokens = trimmed.split(/\s+/).filter((token) => token.length > 0);
    if (rawTokens.length === 0) return [];

    const trigramTokens: string[] = [];
    const shortTokens: string[] = [];
    const seenTrigram = new Set<string>();
    const seenShort = new Set<string>();
    for (const token of rawTokens) {
      if (trigramTokens.length + shortTokens.length >= MAX_QUERY_TOKENS) break;
      if (Array.from(token).length >= 3) {
        if (!seenTrigram.has(token)) {
          seenTrigram.add(token);
          trigramTokens.push(token);
        }
      } else {
        const lower = token.toLowerCase();
        if (!seenShort.has(lower)) {
          seenShort.add(lower);
          shortTokens.push(lower);
        }
      }
    }

    const runSingleBatch = (
      db: SqliteProjectionHandle,
      scopeBatch: readonly string[] | null,
    ): SearchRow[] => {
      if (trigramTokens.length > 0) {
        const matchExpr = trigramTokens.map(escapeFts5LiteralTerm).join(" ");
        const whereClauses: string[] = [`${indexTable} MATCH ?`];
        const params: Array<string | number> = [titleWeight, bodyWeight, matchExpr];

        if (scopeBatch !== null) {
          if (scopeBatch.length === 1) {
            whereClauses.push("d.scope = ?");
            params.push(scopeBatch[0]!);
          } else {
            const placeholders = scopeBatch.map(() => "?").join(", ");
            whereClauses.push(`d.scope IN (${placeholders})`);
            for (const s of scopeBatch) {
              params.push(s);
            }
          }
        }
        for (const shortToken of shortTokens) {
          whereClauses.push("(instr(lower(d.title), ?) > 0 OR instr(lower(d.body), ?) > 0)");
          params.push(shortToken, shortToken);
        }
        params.push(limit);

        const sql = `
          SELECT
            d.kv_key AS key,
            d.scope AS scope,
            d.title AS title,
            d.updated_at AS updated_at,
            bm25(${indexTable}, ?, ?) AS score
          FROM ${indexTable}
          JOIN ${docsTable} d ON d.doc_id = ${indexTable}.rowid
          WHERE ${whereClauses.join(" AND ")}
          ORDER BY score ASC, d.updated_at DESC
          LIMIT ?
        `;
        const stmt = db.prepare<SearchRow>(sql);
        try {
          return stmt.all(...params);
        } finally {
          stmt.finalize?.();
        }
      }

      // Short-query fallback (all tokens are 1-2 chars, below FTS5 trigram minimum length)
      const scoreTerms: string[] = [];
      const scoreParams: Array<string | number> = [];
      const whereClauses: string[] = [];
      const whereParams: Array<string | number> = [];

      for (const shortToken of shortTokens) {
        scoreTerms.push(
          "(CASE WHEN instr(lower(d.title), ?) > 0 THEN ? ELSE 0 END) + (CASE WHEN instr(lower(d.body), ?) > 0 THEN ? ELSE 0 END)",
        );
        scoreParams.push(shortToken, titleWeight, shortToken, bodyWeight);
      }

      if (scopeBatch !== null) {
        if (scopeBatch.length === 1) {
          whereClauses.push("d.scope = ?");
          whereParams.push(scopeBatch[0]!);
        } else {
          const placeholders = scopeBatch.map(() => "?").join(", ");
          whereClauses.push(`d.scope IN (${placeholders})`);
          for (const s of scopeBatch) {
            whereParams.push(s);
          }
        }
      }
      for (const shortToken of shortTokens) {
        whereClauses.push("(instr(lower(d.title), ?) > 0 OR instr(lower(d.body), ?) > 0)");
        whereParams.push(shortToken, shortToken);
      }

      const sql = `
        SELECT
          d.kv_key AS key,
          d.scope AS scope,
          d.title AS title,
          d.updated_at AS updated_at,
          -(${scoreTerms.join(" + ")}) AS score
        FROM ${docsTable} d
        WHERE ${whereClauses.join(" AND ")}
        ORDER BY score ASC, d.updated_at DESC
        LIMIT ?
      `;
      const params = [...scoreParams, ...whereParams, limit];
      const stmt = db.prepare<SearchRow>(sql);
      try {
        return stmt.all(...params);
      } finally {
        stmt.finalize?.();
      }
    };

    const rows = await store.runReadOnlyQuery((db) => {
      if (effectiveScopes === null || effectiveScopes.length <= MAX_SINGLE_QUERY_SCOPES) {
        return runSingleBatch(db, effectiveScopes);
      }
      const merged: SearchRow[] = [];
      for (let offset = 0; offset < effectiveScopes.length; offset += SCOPE_BATCH_SIZE) {
        const chunk = effectiveScopes.slice(offset, offset + SCOPE_BATCH_SIZE);
        const chunkRows = runSingleBatch(db, chunk);
        for (const row of chunkRows) {
          merged.push(row);
        }
      }
      merged.sort(compareMergedRows);
      return merged.slice(0, limit);
    });

    return rows.map((row) => ({
      key: row.key,
      scope: row.scope,
      title: row.title,
      updatedAt: Number(row.updated_at),
      score: Number(row.score),
    }));
  };

  const backfill = async (
    store: Pick<SqliteAuthorityStore, "iterator" | "runWriteTransaction">,
    backfillOptions?: Fts5BackfillOptions,
  ): Promise<Fts5BackfillResult> => {
    const batchSize = clampBatchSize(backfillOptions?.batchSize);
    const rawPrefix = backfillOptions?.prefix ?? backfillOptions?.keyPrefix;
    const range =
      typeof rawPrefix === "string" && rawPrefix.length > 0
        ? prefixRange(rawPrefix)
        : undefined;

    await store.runWriteTransaction((db) => {
      ensureSchema(db);
    });

    let scanned = 0;
    let indexed = 0;
    let removed = 0;
    let lastKey: string | undefined;

    while (true) {
      const iterOptions =
        lastKey === undefined
          ? range
            ? { gte: range.gte, lt: range.lt, limit: batchSize }
            : { limit: batchSize }
          : range
            ? { gt: lastKey, lt: range.lt, limit: batchSize }
            : { gt: lastKey, limit: batchSize };

      const batch: Array<[string, unknown]> = [];
      for await (const entry of store.iterator(iterOptions)) {
        batch.push(entry);
      }
      if (batch.length === 0) break;

      lastKey = batch[batch.length - 1]![0];

      const counts = await store.runWriteTransaction((db) => {
        let batchScanned = 0;
        let batchIndexed = 0;
        let batchRemoved = 0;
        for (const [key, value] of batch) {
          batchScanned += 1;
          if (applyPut(db, key, value)) {
            batchIndexed += 1;
          } else {
            batchRemoved += 1;
          }
        }
        return { batchScanned, batchIndexed, batchRemoved };
      });

      scanned += counts.batchScanned;
      indexed += counts.batchIndexed;
      removed += counts.batchRemoved;

      if (batch.length < batchSize) break;
    }

    await store.runWriteTransaction((db) => {
      db.query(markBackfilledSql).run(tablePrefix, Date.now());
    });

    return { scanned, indexed, removed };
  };

  const inFlightBackfills = new WeakMap<object, Promise<Fts5BackfillResult | null>>();

  const ensureBackfilled = (
    store: Pick<SqliteAuthorityStore, "runReadOnlyQuery" | "iterator" | "runWriteTransaction">,
    backfillOptions?: Fts5BackfillOptions,
  ): Promise<Fts5BackfillResult | null> => {
    const existing = inFlightBackfills.get(store);
    if (existing) {
      return existing;
    }

    const task = (async (): Promise<Fts5BackfillResult | null> => {
      if (await isBackfilled(store)) {
        return null;
      }
      return await backfill(store, backfillOptions);
    })().finally(() => {
      if (inFlightBackfills.get(store) === task) {
        inFlightBackfills.delete(store);
      }
    });

    inFlightBackfills.set(store, task);
    return task;
  };

  return {
    name,
    tablePrefix,
    ensureSchema,
    onPut,
    onDel,
    isBackfilled,
    search,
    backfill,
    ensureBackfilled,
    deleteByScope,
  };
}
