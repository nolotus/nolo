/**
 * Wave 7 — Snapshot-Forked Copy-on-Write Overlay AuthorityStore
 *
 * Enables `alpha` / rehearsal runtimes to read 100% real frozen `main` data
 * (`baseStore`, opened physically read-only from a hard-linked snapshot) while
 * isolating every `put`, `del`, and `batchWrite` strictly into `deltaStore`.
 *
 * Guarantees:
 * - Zero writes, deletes, or mutations ever reach `baseStore`.
 * - Deleted base keys are masked by an internal tombstone sentinel in `deltaStore`.
 * - All write operations (`compareAndBatch`, `put`, `del`, `batchWrite`,
 *   `createBatch().write()`) are serialized through a single linearizable write queue.
 * - `iterator()` performs a UTF-8 key-ordered merge (forward & reverse) honoring
 *   `gt`, `gte`, `lt`, `lte`, `limit`, and `values: false`.
 */

import { isDeepStrictEqual } from "node:util";
import { isLevelNotFoundError } from "core/db/levelNotFoundError";
import type {
  AuthorityBatchGetItem,
  AuthorityBatchOperation,
  AuthorityBatchWriter,
  AuthorityIteratorOptions,
  AuthorityStore,
} from "./authorityStoreTypes";
import { batchGetViaSingleGet } from "./batchedIterator";
import { compareUtf8Keys } from "./compareUtf8Keys";

const OVERLAY_TOMBSTONE_KEY = "__noloOverlayDeleted";
const OVERLAY_TOMBSTONE_SENTINEL = Object.freeze({
  [OVERLAY_TOMBSTONE_KEY]: true as const,
});

function isOverlayTombstone(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as Record<string, unknown>)[OVERLAY_TOMBSTONE_KEY] === true
  );
}

export interface OverlayAuthorityStore extends AuthorityStore {
  readonly isOverlay: true;
  readonly baseStore: AuthorityStore;
  readonly deltaStore: AuthorityStore;
}

export function createOverlayAuthorityStore(
  baseStore: AuthorityStore,
  deltaStore: AuthorityStore,
): OverlayAuthorityStore {
  let writeQueue: Promise<void> = Promise.resolve();
  const enqueueWrite = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = writeQueue.then(fn);
    writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const readOptional = async (key: string): Promise<unknown> => {
    try {
      const val = await deltaStore.get<unknown>(key);
      if (val !== undefined) {
        return isOverlayTombstone(val) ? undefined : val;
      }
    } catch (err) {
      if (!isLevelNotFoundError(err)) throw err;
    }
    try {
      return await baseStore.get<unknown>(key);
    } catch (err) {
      if (isLevelNotFoundError(err)) return undefined;
      throw err;
    }
  };

  return {
    isOverlay: true,
    baseStore,
    deltaStore,

    get capabilities() {
      return deltaStore.capabilities;
    },

    get location() {
      return `overlay(${baseStore.location ?? "base"} -> ${deltaStore.location ?? "delta"})`;
    },

    get status() {
      return deltaStore.status === "open" && baseStore.status === "open"
        ? "open"
        : deltaStore.status ?? baseStore.status;
    },

    async open() {
      await baseStore.open();
      try {
        await deltaStore.open();
      } catch (err) {
        try {
          await baseStore.close();
        } catch {
          // Best-effort rollback of baseStore on deltaStore open failure
        }
        throw err;
      }
    },

    async close() {
      let deltaErr: unknown;
      try {
        await deltaStore.close();
      } catch (err) {
        deltaErr = err;
      } finally {
        await baseStore.close();
      }
      if (deltaErr !== undefined) throw deltaErr;
    },

    async get<T>(key: string): Promise<T> {
      return (await readOptional(key)) as T;
    },

    async batchGet(keys: string[]): Promise<AuthorityBatchGetItem[]> {
      if (keys.length === 0) return [];
      const deltaItems =
        typeof deltaStore.batchGet === "function"
          ? await deltaStore.batchGet(keys)
          : await batchGetViaSingleGet((k) => deltaStore.get(k), keys);
      const missingIndices: number[] = [];
      const missingKeys: string[] = [];
      const out: AuthorityBatchGetItem[] = new Array(keys.length);
      for (let i = 0; i < keys.length; i++) {
        const item = deltaItems[i];
        if (item && item.ok && item.value !== undefined) {
          if (isOverlayTombstone(item.value)) {
            out[i] = { ok: false, error: { code: "NOT_FOUND", message: `Key not found in overlay store: ${keys[i]}` } };
          } else {
            out[i] = item;
          }
        } else if (item && !item.ok && item.error.code !== "NOT_FOUND" && item.error.code !== "LEVEL_NOT_FOUND") {
          out[i] = item;
        } else {
          missingIndices.push(i);
          missingKeys.push(keys[i]!);
        }
      }
      if (missingKeys.length > 0) {
        const baseItems =
          typeof baseStore.batchGet === "function"
            ? await baseStore.batchGet(missingKeys)
            : await batchGetViaSingleGet((k) => baseStore.get(k), missingKeys);
        for (let j = 0; j < missingIndices.length; j++) {
          out[missingIndices[j]!] = baseItems[j] ?? {
            ok: false,
            error: { code: "NOT_FOUND", message: `Key not found: ${missingKeys[j]}` },
          };
        }
      }
      return out;
    },

    async compareAndBatch(
      checks: ReadonlyArray<readonly [key: string, expected: object | null]>,
      operations: AuthorityBatchOperation[],
    ): Promise<boolean> {
      const checksSnapshot = checks.slice();
      const mapped: AuthorityBatchOperation[] = operations.map((op) =>
        op.type === "del"
          ? { type: "put", key: op.key, value: OVERLAY_TOMBSTONE_SENTINEL }
          : op,
      );
      return enqueueWrite(async () => {
        for (const [key, expected] of checksSnapshot) {
          const actual = await readOptional(key);
          if (expected === null) {
            if (actual !== undefined) return false;
          } else {
            if (actual === undefined || !isDeepStrictEqual(actual, expected)) return false;
          }
        }
        if (mapped.length > 0) {
          await deltaStore.batchWrite(mapped);
        }
        return true;
      });
    },

    async put(key: string, value: unknown): Promise<void> {
      return enqueueWrite(async () => {
        await deltaStore.put(key, value);
      });
    },

    async del(key: string): Promise<void> {
      return enqueueWrite(async () => {
        await deltaStore.put(key, OVERLAY_TOMBSTONE_SENTINEL);
      });
    },

    async batchWrite(operations: AuthorityBatchOperation[]): Promise<void> {
      const mapped: AuthorityBatchOperation[] = operations.map((op) =>
        op.type === "del"
          ? { type: "put", key: op.key, value: OVERLAY_TOMBSTONE_SENTINEL }
          : op,
      );
      return enqueueWrite(async () => {
        await deltaStore.batchWrite(mapped);
      });
    },

    createBatch(): AuthorityBatchWriter {
      const ops: AuthorityBatchOperation[] = [];
      return {
        put(key: string, value: unknown) {
          ops.push({ type: "put", key, value });
        },
        del(key: string) {
          ops.push({ type: "put", key, value: OVERLAY_TOMBSTONE_SENTINEL });
        },
        async write() {
          const snapshot = ops.slice();
          if (snapshot.length === 0) return;
          return enqueueWrite(async () => {
            await deltaStore.batchWrite(snapshot);
          });
        },
      };
    },

    async *iterator(
      options: AuthorityIteratorOptions = {},
    ): AsyncIterableIterator<[string, unknown]> {
      const { limit, reverse = false, values = true } = options;
      const maxItems =
        typeof limit === "number" && Number.isFinite(limit) ? Math.max(0, limit) : Infinity;
      if (maxItems === 0) return;

      // Always fetch delta values so tombstones can be detected even when caller passes values: false.
      const subOpts: AuthorityIteratorOptions = {
        ...(options.gt !== undefined ? { gt: options.gt } : {}),
        ...(options.gte !== undefined ? { gte: options.gte } : {}),
        ...(options.lt !== undefined ? { lt: options.lt } : {}),
        ...(options.lte !== undefined ? { lte: options.lte } : {}),
        ...(options.fillCache !== undefined ? { fillCache: options.fillCache } : {}),
        ...(options.highWaterMarkBytes !== undefined
          ? { highWaterMarkBytes: options.highWaterMarkBytes }
          : {}),
        reverse,
        values: true,
      };

      const baseIter = baseStore.iterator({ ...subOpts, values })[Symbol.asyncIterator]();
      let deltaIter: AsyncIterator<[string, unknown]> | undefined;

      const cmp = (a: string, b: string) =>
        reverse ? compareUtf8Keys(b, a) : compareUtf8Keys(a, b);

      try {
        deltaIter = deltaStore.iterator(subOpts)[Symbol.asyncIterator]();
        let baseNext = await baseIter.next();
        let deltaNext = await deltaIter.next();
        let yielded = 0;

        while (yielded < maxItems && (!baseNext.done || !deltaNext.done)) {
          if (deltaNext.done) {
            const [bk, bv] = baseNext.value;
            yield [bk, values ? bv : undefined];
            yielded += 1;
            baseNext = await baseIter.next();
            continue;
          }
          if (baseNext.done) {
            const [dk, dv] = deltaNext.value;
            deltaNext = await deltaIter.next();
            if (!isOverlayTombstone(dv)) {
              yield [dk, values ? dv : undefined];
              yielded += 1;
            }
            continue;
          }

          const [bk, bv] = baseNext.value;
          const [dk, dv] = deltaNext.value;
          const order = cmp(dk, bk);

          if (order === 0) {
            // Same key: delta wins (override or tombstone-hide base).
            baseNext = await baseIter.next();
            deltaNext = await deltaIter.next();
            if (!isOverlayTombstone(dv)) {
              yield [dk, values ? dv : undefined];
              yielded += 1;
            }
          } else if (order < 0) {
            // Delta key comes first.
            deltaNext = await deltaIter.next();
            if (!isOverlayTombstone(dv)) {
              yield [dk, values ? dv : undefined];
              yielded += 1;
            }
          } else {
            // Base key comes first.
            yield [bk, values ? bv : undefined];
            yielded += 1;
            baseNext = await baseIter.next();
          }
        }
      } finally {
        await Promise.allSettled([baseIter.return?.(), deltaIter?.return?.()]);
      }
    },
  };
}
