import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import path from "node:path";
import {
  authorityBacking,
  type AuthorityBatchOperation,
  type AuthorityBatchWriter,
  type AuthorityStore,
} from "./authorityStoreTypes";

export interface MigrationDeltaEntry {
  seq: number;
  ts: number;
  ops: AuthorityBatchOperation[];
}

/**
 * Lightweight opt-in write tap for Stage 3 zero/micro-downtime LevelDB -> SQLite cutover.
 *
 * Wraps an AuthorityStore and appends committed mutations (`put`, `del`, `batchWrite`,
 * `createBatch().write`, and successful `compareAndBatch`) as JSONL lines to `tapLogPath`.
 *
 * Strictly zero-overhead when not enabled (`NOLO_MIGRATION_DELTA_TAP_PATH` unset).
 */
export function wrapWithMigrationDeltaTap(
  store: AuthorityStore,
  tapLogPath: string,
): AuthorityStore {
  const resolvedTapPath = path.resolve(tapLogPath);
  let fd: number | null = null;
  let seq = 0;

  const ensureFd = (): number => {
    if (fd !== null) return fd;
    mkdirSync(path.dirname(resolvedTapPath), { recursive: true });
    fd = openSync(resolvedTapPath, "a", 0o600);
    return fd;
  };

  const appendOps = (ops: AuthorityBatchOperation[]) => {
    if (ops.length === 0) return;
    seq += 1;
    const entry: MigrationDeltaEntry = {
      seq,
      ts: Date.now(),
      ops,
    };
    const line = `${JSON.stringify(entry)}\n`;
    writeSync(ensureFd(), line);
  };

  const wrapped: AuthorityStore = {
    [authorityBacking]: store[authorityBacking] ?? store,
    get capabilities() {
      return store.capabilities;
    },
    get location() {
      return store.location;
    },
    get status() {
      return store.status;
    },
    get legacyAppRevision() {
      return store.legacyAppRevision;
    },
    async open() {
      await store.open();
      ensureFd();
    },
    async close() {
      try {
        await store.close();
      } finally {
        if (fd !== null) {
          try {
            closeSync(fd);
          } catch {
            // Best-effort fd close
          }
          fd = null;
        }
      }
    },
    get: <T = any>(key: string) => store.get<T>(key),
    ...(store.batchGet ? { batchGet: (keys: string[]) => store.batchGet!(keys) } : {}),
    iterator: (opts) => store.iterator(opts),
    async put(key, value) {
      await store.put(key, value);
      appendOps([{ type: "put", key, value }]);
    },
    async del(key) {
      await store.del(key);
      appendOps([{ type: "del", key }]);
    },
    async batchWrite(ops) {
      await store.batchWrite(ops);
      appendOps(ops);
    },
    createBatch(): AuthorityBatchWriter {
      const inner = store.createBatch();
      const buffered: AuthorityBatchOperation[] = [];
      return {
        put(key, value) {
          buffered.push({ type: "put", key, value });
          inner.put(key, value);
        },
        del(key) {
          buffered.push({ type: "del", key });
          inner.del(key);
        },
        async write() {
          const ops = buffered.splice(0, buffered.length);
          await inner.write();
          appendOps(ops);
        },
      };
    },
    ...(store.compareAndBatch
      ? {
          async compareAndBatch(checks, ops) {
            const committed = await store.compareAndBatch!(checks, ops);
            if (committed) {
              appendOps(ops);
            }
            return committed;
          },
        }
      : {}),
    ...(store.runPublicationBatch
      ? {
          runPublicationBatch: <T>(
            fn: (s: Pick<AuthorityStore, "get" | "batchGet" | "batchWrite">) => Promise<T>,
          ) =>
            store.runPublicationBatch!((innerGuarded) =>
              fn({
                get: <T = any>(key: string) => innerGuarded.get<T>(key),
                ...(innerGuarded.batchGet
                  ? { batchGet: (keys: string[]) => innerGuarded.batchGet!(keys) }
                  : {}),
                async batchWrite(ops) {
                  await innerGuarded.batchWrite(ops);
                  appendOps(ops);
                },
              }),
            ),
        }
      : {}),
  };

  return wrapped;
}
