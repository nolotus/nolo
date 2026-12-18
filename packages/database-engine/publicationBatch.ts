import { Mutex } from "core/boundedMap";
import { isDialogRecordKey } from "core/db/dialogKey";
import {
  ACTIVE_DIALOG_RUN_PREFIX,
  DEPLOYMENT_DIALOG_RUN_PREFIX,
  dialogRunIndexOps,
} from "./activeDialogRunIndex";
import {
  authorityBacking,
  MAX_AUTHORITY_BATCH_GET_KEYS,
  type AuthorityBatchOperation,
  type AuthorityStore,
  type PublicationBatchOptions,
} from "./authorityStoreTypes";
import { bindDialogUnreadProjectionHandle } from "./dialogUnreadProjection";
import { bindTokenUsageProjectionHandle } from "./tokenUsageProjection";
import { bindNotificationsProjectionHandle } from "./notificationsProjection";
import { bindDialogOwnerProjectionHandle } from "./dialogOwnerProjection";
import { bindAgentThreadProjectionHandle } from "./agentThreadProjection";
import { bindChangeLogProjectionHandle } from "./changeLogProjection";
import { bindTableRowProjectionHandle } from "./tableRowProjection";

/** Fixed power-of-2 stripe count for per-backing fine-grained write locking. */
export const PUBLICATION_LOCK_STRIPES = 64;

/** Deterministic FNV-1a 32-bit hash mapped into [0, PUBLICATION_LOCK_STRIPES - 1]. */
export function getPublicationLockStripeIndex(key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) & (PUBLICATION_LOCK_STRIPES - 1);
}

function* expandLockKeys(keys: Iterable<string>): Iterable<string> {
  for (const key of keys) {
    yield key;
    if (isDialogRecordKey(key)) {
      yield ACTIVE_DIALOG_RUN_PREFIX + key;
      yield DEPLOYMENT_DIALOG_RUN_PREFIX + key;
    }
  }
}

interface StripeMask {
  lo: number;
  hi: number;
  singleIndex: number;
  count: number;
}

function computeStripeMask(keys: Iterable<string>): StripeMask {
  let lo = 0;
  let hi = 0;
  let singleIndex = -1;
  let count = 0;
  for (const key of keys) {
    const idx = getPublicationLockStripeIndex(key);
    if (idx < 32) {
      const bit = 1 << idx;
      if ((lo & bit) === 0) {
        lo |= bit;
        singleIndex = idx;
        count += 1;
      }
    } else {
      const bit = 1 << (idx - 32);
      if ((hi & bit) === 0) {
        hi |= bit;
        singleIndex = idx;
        count += 1;
      }
    }
  }
  return { lo, hi, singleIndex, count };
}

function isStripeInMask(key: string, mask: Pick<StripeMask, "lo" | "hi">): boolean {
  const idx = getPublicationLockStripeIndex(key);
  return idx < 32
    ? (mask.lo & (1 << idx)) !== 0
    : (mask.hi & (1 << (idx - 32))) !== 0;
}

/**
 * Deadlock-free striped async lock (64 stripes).
 *
 * Every single-key, multi-key, and full-barrier acquisition locks stripes in
 * strictly ascending index order (0 -> 63), guaranteeing a cycle-free wait-for
 * graph while allowing disjoint keys/tenants to proceed concurrently.
 */
class StripedLock {
  private readonly stripes: Mutex[] = Array.from(
    { length: PUBLICATION_LOCK_STRIPES },
    () => new Mutex(),
  );

  runWithKey<T>(key: string, fn: () => Promise<T>): Promise<T> {
    return this.stripes[getPublicationLockStripeIndex(key)]!.runExclusive(fn);
  }

  runWithKeys<T>(keys: Iterable<string>, fn: () => Promise<T>): Promise<T> {
    return this.runWithMask(computeStripeMask(keys), fn);
  }

  async runWithMask<T>(mask: StripeMask, fn: () => Promise<T>): Promise<T> {
    const { lo, hi, singleIndex, count } = mask;
    if (count === 0) return fn();
    if (count === 1) return this.stripes[singleIndex]!.runExclusive(fn);

    const releases: Array<() => void> = [];
    try {
      for (let i = 0; lo !== 0 && i < 32; i++) {
        if ((lo & (1 << i)) !== 0) {
          releases.push(await this.stripes[i]!.acquire());
        }
      }
      for (let i = 0; hi !== 0 && i < 32; i++) {
        if ((hi & (1 << i)) !== 0) {
          releases.push(await this.stripes[32 + i]!.acquire());
        }
      }
      return await fn();
    } finally {
      for (let i = releases.length - 1; i >= 0; i--) {
        releases[i]!();
      }
    }
  }

  async runAllExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const releases: Array<() => void> = [];
    try {
      for (let i = 0; i < PUBLICATION_LOCK_STRIPES; i++) {
        releases.push(await this.stripes[i]!.acquire());
      }
      return await fn();
    } finally {
      for (let i = releases.length - 1; i >= 0; i--) {
        releases[i]!();
      }
    }
  }
}

const backingLocks = new WeakMap<object, StripedLock>();
const legacyAppRevisions = new WeakMap<object, number>();
const isLegacyAppKey = (key: string) => key.startsWith("app-");
const absent = Symbol("absent authority key");
const wrappers = new WeakSet<AuthorityStore>();

/**
 * Preserve native atomic operations; the striped lock fallback coordinates local
 * backings whose mutations all go through this wrapper family without serializing
 * unrelated keys or tenants behind a single global mutex.
 */
export function withPublicationBatch(store: AuthorityStore): AuthorityStore {
  if (wrappers.has(store)) return store;
  const backing = store[authorityBacking] ?? store;
  let lock = backingLocks.get(backing);
  if (!lock) backingLocks.set(backing, lock = new StripedLock());
  const revision = () => legacyAppRevisions.get(backing) ?? 0;
  // Single-threaded synchronous increment: monotonic and race-free across stripes.
  const invalidate = () => legacyAppRevisions.set(backing, revision() + 1);
  const observe = async <T>(affectsLegacyApps: boolean, write: () => Promise<T>) => {
    if (!affectsLegacyApps) return write();
    try { return await write(); }
    finally { invalidate(); }
  };
  const writeExpandedBatch = (
    target: Pick<AuthorityStore, "batchWrite">,
    ops: AuthorityBatchOperation[],
    expandedOps: AuthorityBatchOperation[],
  ) => observe(ops.some((op) => isLegacyAppKey(op.key)), () => target.batchWrite(expandedOps));
  const writeBatch = (target: Pick<AuthorityStore, "batchWrite">, ops: AuthorityBatchOperation[]) =>
    writeExpandedBatch(target, ops, ops.flatMap((op) => [op, ...dialogRunIndexOps(op)]));
  const batchWriteUnchecked = (ops: AuthorityBatchOperation[]) => writeBatch(store, ops);
  const forwardedBatchGet = store.batchGet ? (keys: string[]) => store.batchGet!(keys) : undefined;
  const wrapped: AuthorityStore = {
    [authorityBacking]: backing,
    get capabilities() { return store.capabilities; },
    get location() { return store.location; },
    get status() { return store.status; },
    get legacyAppRevision() { return revision(); },
    open: () => store.open(),
    close: () => lock.runAllExclusive(() => observe(true, () => store.close())),
    get: ((key: string) => store.get(key)) as AuthorityStore["get"],
    ...(forwardedBatchGet ? { batchGet: forwardedBatchGet } : {}),
    ...(store.conditionalPut ? {
      conditionalPut: (key, expectedRevision, value) => lock.runWithKey(key, () =>
        observe(isLegacyAppKey(key), () => store.conditionalPut!(key, expectedRevision, value))),
    } : {}),
    ...(store.conditionalDelete ? {
      conditionalDelete: (key, expectedRevision) => lock.runWithKey(key, () =>
        observe(isLegacyAppKey(key), () => store.conditionalDelete!(key, expectedRevision))),
    } : {}),
    iterator: (options) => store.iterator(options),
    put: (key, value) => {
      const op = { type: "put", key, value } as const;
      const indexOps = dialogRunIndexOps(op);
      const exec = () => observe(isLegacyAppKey(key), () =>
        indexOps.length ? store.batchWrite([op, ...indexOps]) : store.put(key, value));
      return indexOps.length
        ? lock.runWithKeys([key, ...indexOps.map((entry) => entry.key)], exec)
        : lock.runWithKey(key, exec);
    },
    del: (key) => {
      const op = { type: "del", key } as const;
      const indexOps = dialogRunIndexOps(op);
      const exec = () => observe(isLegacyAppKey(key), () =>
        indexOps.length ? store.batchWrite([op, ...indexOps]) : store.del(key));
      return indexOps.length
        ? lock.runWithKeys([key, ...indexOps.map((entry) => entry.key)], exec)
        : lock.runWithKey(key, exec);
    },
    batchWrite: (ops) => {
      const expandedOps = ops.flatMap((op) => [op, ...dialogRunIndexOps(op)]);
      return lock.runWithKeys(
        expandedOps.map((op) => op.key),
        () => writeExpandedBatch(store, ops, expandedOps),
      );
    },
    createBatch: () => {
      const batch = store.createBatch();
      let affectsLegacyApps = false;
      const stagedKeys: string[] = [];
      const stage = (op: AuthorityBatchOperation) => {
        affectsLegacyApps ||= isLegacyAppKey(op.key);
        for (const entry of [op, ...dialogRunIndexOps(op)]) {
          stagedKeys.push(entry.key);
          if (entry.type === "put") batch.put(entry.key, entry.value);
          else batch.del(entry.key);
        }
      };
      return {
        put: (key, value) => stage({ type: "put", key, value }),
        del: (key) => stage({ type: "del", key }),
        write: () => lock.runWithKeys(stagedKeys, () => observe(affectsLegacyApps, () => batch.write())),
      };
    },
    compareAndBatch: (checks, ops) => {
      const expandedOps = ops.flatMap((op) => [op, ...dialogRunIndexOps(op)]);
      const lockKeys: string[] = [];
      for (const [key] of checks) lockKeys.push(key);
      for (const op of expandedOps) lockKeys.push(op.key);
      return lock.runWithKeys(lockKeys, async () => {
        if (store.compareAndBatch) {
          return observe(ops.some((op) => isLegacyAppKey(op.key)), () =>
            store.compareAndBatch!(checks, expandedOps));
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
        await writeExpandedBatch(store, ops, expandedOps);
        return true;
      });
    },
    runPublicationBatch: (task, options?: PublicationBatchOptions) => {
      const lockKeys = options?.lockKeys;
      const scopedMask =
        lockKeys && lockKeys.length > 0 ? computeStripeMask(expandLockKeys(lockKeys)) : null;
      const scopedWriteBatch = (
        target: Pick<AuthorityStore, "batchWrite">,
        ops: AuthorityBatchOperation[],
      ) => {
        const expandedOps = ops.flatMap((op) => [op, ...dialogRunIndexOps(op)]);
        if (scopedMask) {
          for (const op of expandedOps) {
            if (!isStripeInMask(op.key, scopedMask)) {
              throw new Error(`runPublicationBatch write key is outside declared lockKeys: ${op.key}`);
            }
          }
        }
        return writeExpandedBatch(target, ops, expandedOps);
      };
      const run = () => {
        if (store.runPublicationBatch) {
          const wrappedTask = (guarded: Pick<AuthorityStore, "get" | "batchGet" | "batchWrite">) => task({
            get: guarded.get.bind(guarded),
            ...(guarded.batchGet ? { batchGet: guarded.batchGet.bind(guarded) } : {}),
            batchWrite: (ops) => scopedWriteBatch(guarded, ops),
          });
          return options
            ? store.runPublicationBatch(wrappedTask, options)
            : store.runPublicationBatch(wrappedTask);
        }
        return task({
          get: wrapped.get,
          batchGet: forwardedBatchGet,
          batchWrite: scopedMask ? (ops) => scopedWriteBatch(store, ops) : batchWriteUnchecked,
        });
      };
      if (scopedMask) {
        return lock.runWithMask(scopedMask, run);
      }
      return lock.runAllExclusive(run);
    },
    ...(store.compactRange
      ? { compactRange: (start: string, end: string) => store.compactRange!(start, end) }
      : {}),
  };
  bindDialogUnreadProjectionHandle(wrapped, store);
  bindTokenUsageProjectionHandle(wrapped, store);
  bindNotificationsProjectionHandle(wrapped, store);
  bindDialogOwnerProjectionHandle(wrapped, store);
  bindAgentThreadProjectionHandle(wrapped, store);
  bindChangeLogProjectionHandle(wrapped, store);
  bindTableRowProjectionHandle(wrapped, store);
  wrappers.add(wrapped);
  return wrapped;
}
