import { Mutex } from "core/boundedMap";
import { dialogRunIndexOps } from "./activeDialogRunIndex";
import { authorityBacking, MAX_AUTHORITY_BATCH_GET_KEYS, type AuthorityBatchOperation, type AuthorityStore } from "./authorityStoreTypes";

const backingLocks = new WeakMap<object, Mutex>();
const legacyAppRevisions = new WeakMap<object, number>();
const isLegacyAppKey = (key: string) => key.startsWith("app-");
const absent = Symbol("absent authority key");
const wrappers = new WeakSet<AuthorityStore>();

/**
 * Preserve native atomic operations; the mutex fallback only coordinates local
 * backings whose mutations all go through this wrapper family.
 */
export function withPublicationBatch(store: AuthorityStore): AuthorityStore {
  if (wrappers.has(store)) return store;
  const backing = store[authorityBacking] ?? store;
  let lock = backingLocks.get(backing);
  if (!lock) backingLocks.set(backing, lock = new Mutex());
  const revision = () => legacyAppRevisions.get(backing) ?? 0;
  const invalidate = () => legacyAppRevisions.set(backing, revision() + 1);
  const observe = async <T>(affectsLegacyApps: boolean, write: () => Promise<T>) => {
    if (!affectsLegacyApps) return write();
    try { return await write(); }
    finally { invalidate(); }
  };
  const writeBatch = (target: Pick<AuthorityStore, "batchWrite">, ops: AuthorityBatchOperation[]) =>
    observe(ops.some(op => isLegacyAppKey(op.key)), () =>
      target.batchWrite(ops.flatMap((op) => [op, ...dialogRunIndexOps(op)])));
  const batchWrite = (ops: AuthorityBatchOperation[]) => writeBatch(store, ops);
  const put = (key: string, value: unknown) => observe(isLegacyAppKey(key), () => {
    const op = { type: "put", key, value } as const;
    const indexOps = dialogRunIndexOps(op);
    return indexOps.length ? store.batchWrite([op, ...indexOps]) : store.put(key, value);
  });
  const del = (key: string) => observe(isLegacyAppKey(key), () => {
    const op = { type: "del", key } as const;
    const indexOps = dialogRunIndexOps(op);
    return indexOps.length ? store.batchWrite([op, ...indexOps]) : store.del(key);
  });
  const forwardedBatchGet = store.batchGet ? (keys: string[]) => store.batchGet!(keys) : undefined;
  const wrapped: AuthorityStore = {
    get location() { return store.location; },
    get status() { return store.status; },
    get legacyAppRevision() { return revision(); },
    open: () => store.open(),
    close: () => lock.runExclusive(() => observe(true, () => store.close())),
    get: ((key: string) => store.get(key)) as AuthorityStore["get"],
    ...(forwardedBatchGet ? { batchGet: forwardedBatchGet } : {}),
    ...(store.conditionalPut ? {
      conditionalPut: (key, expectedRevision, value) => lock.runExclusive(() =>
        observe(isLegacyAppKey(key), () => store.conditionalPut!(key, expectedRevision, value))),
    } : {}),
    ...(store.conditionalDelete ? {
      conditionalDelete: (key, expectedRevision) => lock.runExclusive(() =>
        observe(isLegacyAppKey(key), () => store.conditionalDelete!(key, expectedRevision))),
    } : {}),
    iterator: (options) => store.iterator(options),
    put: (key, value) => lock.runExclusive(() => put(key, value)),
    del: (key) => lock.runExclusive(() => del(key)),
    batchWrite: (ops) => lock.runExclusive(() => batchWrite(ops)),
    createBatch: () => {
      const batch = store.createBatch();
      let affectsLegacyApps = false;
      const stage = (op: AuthorityBatchOperation) => {
        affectsLegacyApps ||= isLegacyAppKey(op.key);
        for (const entry of [op, ...dialogRunIndexOps(op)]) {
          if (entry.type === "put") batch.put(entry.key, entry.value);
          else batch.del(entry.key);
        }
      };
      return {
        put: (key, value) => stage({ type: "put", key, value }),
        del: (key) => stage({ type: "del", key }),
        write: () => lock.runExclusive(() => observe(affectsLegacyApps, () => batch.write())),
      };
    },
    compareAndBatch: (checks, ops) => lock.runExclusive(async () => {
      if (store.compareAndBatch) {
        return observe(ops.some(op => isLegacyAppKey(op.key)), () =>
          store.compareAndBatch!(checks, ops.flatMap((op) => [op, ...dialogRunIndexOps(op)])));
      }
      // A local backing without native CAS is exclusively written through this
      // wrapper family; Level itself excludes other connections to the DB.
      // Use native batchGet when checking multiple keys to shrink lock hold time.
      if (forwardedBatchGet && checks.length > 1 && checks.length <= MAX_AUTHORITY_BATCH_GET_KEYS) {
        const items = await forwardedBatchGet(checks.map(([key]) => key));
        for (let i = 0; i < checks.length; i++) {
          const [, expected] = checks[i];
          const item = items[i];
          let value: unknown = absent;
          if (item.ok) {
            value = item.value === undefined ? absent : item.value;
          } else if (item.error.code !== "NOT_FOUND" && item.error.code !== "LEVEL_NOT_FOUND") {
            throw new Error(item.error.message);
          }
          if (expected === null ? value !== absent : value === absent || JSON.stringify(value) !== JSON.stringify(expected)) return false;
        }
      } else {
        for (const [key, expected] of checks) {
          let value: unknown = absent;
          try { value = await store.get(key); }
          catch (error) {
            const e = error as { notFound?: boolean; code?: string; message?: string } | null;
            if (!e?.notFound && e?.code !== "LEVEL_NOT_FOUND" && e?.code !== "NOT_FOUND" && e?.message !== "NotFound") throw error;
          }
          // abstract-level may return undefined for a missing key; JSON null is data.
          if (value === undefined) value = absent;
          if (expected === null ? value !== absent : value === absent || JSON.stringify(value) !== JSON.stringify(expected)) return false;
        }
      }
      await batchWrite(ops);
      return true;
    }),
    runPublicationBatch: (task) => lock.runExclusive(() => {
      if (store.runPublicationBatch) {
        return store.runPublicationBatch((guarded) => task({
          get: guarded.get.bind(guarded),
          ...(guarded.batchGet ? { batchGet: guarded.batchGet.bind(guarded) } : {}),
          batchWrite: (ops) => writeBatch(guarded, ops),
        }));
      }
      return task({ get: wrapped.get, batchGet: forwardedBatchGet, batchWrite });
    }),
  };
  wrappers.add(wrapped);
  return wrapped;
}
