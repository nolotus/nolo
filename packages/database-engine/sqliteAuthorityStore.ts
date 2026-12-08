import { Database, type Statement } from "bun:sqlite";
import { MAX_AUTHORITY_BATCH_GET_KEYS } from "./authorityStoreTypes";
import type {
  AuthorityBatchGetItem,
  AuthorityBatchOperation,
  AuthorityBatchWriter,
  AuthorityIteratorOptions,
  AuthorityStore,
} from "./authorityStoreTypes";

type IteratorResult = [string, unknown];

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS kv_store (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  )
`;

const PRAGMAS = [
  "PRAGMA journal_mode = WAL;",
  "PRAGMA synchronous = NORMAL;",
  "PRAGMA busy_timeout = 5000;",
];

export function createSqliteAuthorityStore(dbPath: string): AuthorityStore {
  let db: Database | undefined;
  let isOpen = false;
  let selectValueStmt: Statement<{ value: string }, [string]> | undefined;
  let insertStmt: Statement<unknown, [string, string]> | undefined;
  let deleteStmt: Statement<unknown, [string]> | undefined;

  const ensureTable = () => {
    db!.exec(CREATE_TABLE_SQL);
    for (const pragma of PRAGMAS) {
      db!.exec(pragma);
    }
    selectValueStmt = db!.query("SELECT value FROM kv_store WHERE key = ?");
    insertStmt = db!.query("INSERT OR REPLACE INTO kv_store (key, value) VALUES (?, ?)");
    deleteStmt = db!.query("DELETE FROM kv_store WHERE key = ?");
  };

  const encodeValue = (value: unknown): string => JSON.stringify(value);
  const applyOps = (ops: AuthorityBatchOperation[]) => {
    const insert = insertStmt!;
    const remove = deleteStmt!;
    for (const op of ops) {
      if (op.type === "put") insert.run(op.key, encodeValue(op.value));
      else remove.run(op.key);
    }
  };

  const decodeValue = (value: string): unknown => {
    try {
      return JSON.parse(value);
    } catch {
      console.warn("[SQLite] Corrupted value:", value?.substring?.(0, 60));
      return null;
    }
  };

  return {
    get location() {
      return dbPath;
    },
    get status() {
      return isOpen ? "open" : "closed";
    },
    async open() {
      if (isOpen) return;
      db = new Database(dbPath, { create: true });
      ensureTable();
      isOpen = true;
    },
    async close() {
      if (!isOpen) return;
      selectValueStmt = undefined;
      insertStmt = undefined;
      deleteStmt = undefined;
      if (db) {
        db!.close(false);
        db = undefined;
      }
      isOpen = false;
    },
    async get(key: string): Promise<any> {
      const row = selectValueStmt!.get(key);
      if (!row) {
        const err = new Error("NotFound") as Error & { notFound: true };
        err.notFound = true;
        throw err;
      }
      return decodeValue(row.value);
    },
    async batchGet(keys: string[]): Promise<AuthorityBatchGetItem[]> {
      if (!Array.isArray(keys)) {
        throw new Error("batchGet keys must be an array");
      }
      if (keys.length === 0) return [];
      if (keys.length > MAX_AUTHORITY_BATCH_GET_KEYS) {
        throw new Error(`batchGet exceeds maximum batch size (${MAX_AUTHORITY_BATCH_GET_KEYS})`);
      }

      const uniqueKeys: string[] = [];
      const keyToIdx = new Map<string, number>();
      for (const key of keys) {
        if (typeof key !== "string") {
          throw new Error("batchGet keys must be strings");
        }
        if (!keyToIdx.has(key)) {
          keyToIdx.set(key, uniqueKeys.length);
          uniqueKeys.push(key);
        }
      }

      const select = selectValueStmt!;
      const uniqueItems = db!.transaction(() =>
        uniqueKeys.map((key): AuthorityBatchGetItem => {
          const row = select.get(key);
          if (!row) {
            return { ok: false, error: { code: "NOT_FOUND", message: "Key not found" } };
          }
          return { ok: true, value: decodeValue(row.value) };
        }),
      )();

      return keys.map((k) => uniqueItems[keyToIdx.get(k)!]!);
    },
    async put(key: string, value: unknown) {
      insertStmt!.run(key, encodeValue(value));
    },
    async del(key: string) {
      deleteStmt!.run(key);
    },
    async compareAndBatch(checks, ops) {
      return db!.transaction(() => {
        const select = selectValueStmt!;
        for (const [key, expected] of checks) {
          const row = select.get(key);
          if ((row?.value ?? null) !== (expected === null ? null : encodeValue(expected))) return false;
        }
        applyOps(ops);
        return true;
      }).immediate();
    },
    async batchWrite(ops: AuthorityBatchOperation[]) {
      db!.transaction(() => applyOps(ops))();
    },
    createBatch(): AuthorityBatchWriter {
      const buffered: AuthorityBatchOperation[] = [];
      return {
        put(key, value) { buffered.push({ type: "put", key, value }); },
        del(key) { buffered.push({ type: "del", key }); },
        async write() {
          const ops = buffered.splice(0, buffered.length);
          db!.transaction(() => applyOps(ops))();
        },
      };
    },
    async *iterator(
      options: AuthorityIteratorOptions = {}
    ): AsyncIterableIterator<IteratorResult> {
      const conditions: string[] = [];
      const params: (string | number)[] = [];

      if (options.gt !== undefined) {
        conditions.push("key > ?");
        params.push(options.gt);
      }
      if (options.gte !== undefined) {
        conditions.push("key >= ?");
        params.push(options.gte);
      }
      if (options.lte !== undefined) {
        conditions.push("key <= ?");
        params.push(options.lte);
      }
      if (options.lt !== undefined) {
        conditions.push("key < ?");
        params.push(options.lt);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const orderClause = options.reverse ? "ORDER BY key DESC" : "ORDER BY key ASC";
      const selectClause = options.values === false ? "SELECT key FROM kv_store" : "SELECT key, value FROM kv_store";

      const limited = Number.isSafeInteger(options.limit) && options.limit! >= 0;
      if (limited) params.push(options.limit!);
      const stmt = db!.query(`${selectClause} ${whereClause} ${orderClause}${limited ? " LIMIT ?" : ""}`);
      for (const row of stmt.iterate(...params)) {
        const value = options.values === false ? undefined : decodeValue((row as any).value);
        yield [(row as any).key, value];
      }
    },
  };
}
