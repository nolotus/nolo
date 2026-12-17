/**
 * Wave 19A — Prefix-Routed Physical Split AuthorityStore (`sys.db` vs `state.db`)
 *
 * Isolates Type 1 authoritative control/billing/ledger data (`sys.db`) from
 * Type 2 high-churn workspace/dialog content (`state.db`) behind the standard
 * `AuthorityStore` interface with zero caller changes.
 *
 * Rollout state machine (`NOLO_SYS_DB_MODE`):
 *   - `off`        (default): single-store behavior (no `sys.db` opened)
 *   - `dual-write`          : `SYS_DB_PREFIXES` writes go to `state.db` + mirrored
 *                             to `sys.db`; reads stay on `state.db` while online
 *                             `backfill-sys-db-v1` populates & verifies `sys.db`
 *   - `cutover`             : `SYS_DB_PREFIXES` reads & writes route exclusively
 *                             to `sys.db`; `state.db` handles all other keys
 *
 * Hard invariant (Fail-Closed):
 *   A single `batchWrite` or `compareAndBatch` MUST NOT span both `sys.db` and
 *   `state.db`. Mixed batches throw `CrossStoreAtomicBatchError` so split-brain
 *   partial commits are structurally impossible.
 */

import path from "node:path";
import { batchGetViaSingleGet } from "./batchedIterator";
import { compareUtf8Keys } from "./compareUtf8Keys";
import {
  authorityBacking,
  type AuthorityBatchGetItem,
  AuthorityBatchOperation,
  AuthorityBatchWriter,
  AuthorityIteratorOptions,
  AuthorityStore,
} from "./authorityStoreTypes";
import { bindDialogMessageFts5Handle } from "./dialogMessageFts5";
import { bindMemoryVNextFts5Handle } from "./memoryVNextFts5";
import { bindDialogUnreadProjectionHandle } from "./dialogUnreadProjection";
import { bindTokenUsageProjectionHandle } from "./tokenUsageProjection";
import { bindNotificationsProjectionHandle } from "./notificationsProjection";
import { bindDialogOwnerProjectionHandle } from "./dialogOwnerProjection";
import { bindAgentThreadProjectionHandle } from "./agentThreadProjection";
import { bindChangeLogProjectionHandle } from "./changeLogProjection";
import { bindTableRowProjectionHandle } from "./tableRowProjection";

export const SYS_DB_PREFIXES = [
  "user:",
  "user-",
  "usr:",
  "oauth-",
  "sys:",
  "billing-",
  "ledger-",
  "tx-",
  "revenue-",
  "provider-",
  "token-",
  "email:",
  "abuse:",
  "pro-pass:",
] as const;

export type SysDbMode = "off" | "dual-write" | "cutover";

export class CrossStoreAtomicBatchError extends Error {
  readonly code = "CROSS_STORE_ATOMIC_BATCH_FORBIDDEN";
  readonly sysSampleKey: string;
  readonly stateSampleKey: string;

  constructor(sysSampleKey: string, stateSampleKey: string) {
    super(
      `CROSS_STORE_ATOMIC_BATCH_FORBIDDEN: single atomic batch cannot span sys.db ("${sysSampleKey}") and state.db ("${stateSampleKey}")`,
    );
    this.name = "CrossStoreAtomicBatchError";
    this.sysSampleKey = sysSampleKey;
    this.stateSampleKey = stateSampleKey;
  }
}

export function isSysDbKey(key: string): boolean {
  for (const prefix of SYS_DB_PREFIXES) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

export function resolveSysDbMode(
  env: Record<string, string | undefined> = process.env,
): SysDbMode {
  const raw = env.NOLO_SYS_DB_MODE?.trim().toLowerCase();
  if (!raw || raw === "off" || raw === "false" || raw === "0") return "off";
  if (raw === "dual-write" || raw === "dual_write") return "dual-write";
  if (raw === "cutover") return "cutover";
  throw new Error(
    `Invalid NOLO_SYS_DB_MODE="${env.NOLO_SYS_DB_MODE}" (expected "off", "dual-write", or "cutover")`,
  );
}

export function resolveSysDbPath(
  stateDbPath: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const explicit = env.NOLO_SYS_DB_PATH?.trim();
  if (explicit) return path.resolve(explicit);
  return path.join(path.dirname(path.resolve(stateDbPath)), "sys-leveldb");
}

function classifySingleStoreTarget(keys: Iterable<string>): "empty" | "sys" | "state" {
  let firstSys: string | null = null;
  let firstState: string | null = null;
  for (const key of keys) {
    if (isSysDbKey(key)) {
      if (firstSys === null) firstSys = key;
    } else {
      if (firstState === null) firstState = key;
    }
    if (firstSys !== null && firstState !== null) {
      throw new CrossStoreAtomicBatchError(firstSys, firstState);
    }
  }
  if (firstSys !== null) return "sys";
  if (firstState !== null) return "state";
  return "empty";
}

/**
 * Checks whether an iterator range `[lower, upper]` can be satisfied exclusively
 * by a single physical store (avoiding cross-store k-way merge overhead on hot
 * prefix scans such as `dialog-`..`dialog-\uffff` or `ledger-`..`ledger-\uffff`).
 */
function resolveSingleStoreIteratorTarget(
  options?: AuthorityIteratorOptions,
): "sys" | "state" | "both" {
  const lower = options?.gte ?? options?.gt;
  const upper = options?.lte ?? options?.lt;
  if (!lower || !upper) return "both";

  // Find shared prefix between lower and upper bounds
  let commonLen = 0;
  const maxLen = Math.min(lower.length, upper.length);
  while (commonLen < maxLen && lower.charCodeAt(commonLen) === upper.charCodeAt(commonLen)) {
    commonLen += 1;
  }
  const shared = lower.slice(0, commonLen);
  if (!shared) return "both";

  // If the shared prefix already starts with a sys prefix, every key in range is sys.
  if (isSysDbKey(shared)) return "sys";

  // If NO sys prefix could possibly start with `shared` AND `shared` doesn't start with any sys prefix,
  // then no key in range can ever match SYS_DB_PREFIXES -> strictly state.db!
  const couldMatchSys = SYS_DB_PREFIXES.some((p) => p.startsWith(shared));
  if (!couldMatchSys) return "state";

  return "both";
}

const absentCheckValue = Symbol("absent authority check value");

async function verifyStoreChecks(
  target: AuthorityStore,
  checks: ReadonlyArray<readonly [key: string, expected: object | null]>,
): Promise<boolean> {
  for (const [key, expected] of checks) {
    let value: unknown = absentCheckValue;
    try {
      value = await target.get(key);
    } catch (error) {
      const e = error as { notFound?: boolean; code?: string } | null;
      if (!e?.notFound && e?.code !== "LEVEL_NOT_FOUND" && e?.code !== "NOT_FOUND") throw error;
    }
    if (value === undefined) value = absentCheckValue;
    if (expected === null ? value !== absentCheckValue : value === absentCheckValue || JSON.stringify(value) !== JSON.stringify(expected)) {
      return false;
    }
  }
  return true;
}

export interface RoutedAuthorityStore extends AuthorityStore {
  readonly routedSysDb: true;
  readonly routingMode: Exclude<SysDbMode, "off">;
  readonly stateStore: AuthorityStore;
  readonly sysStore: AuthorityStore;
}

export function isRoutedAuthorityStore(store: unknown): store is RoutedAuthorityStore {
  return Boolean(
    store &&
      typeof store === "object" &&
      (store as RoutedAuthorityStore).routedSysDb === true &&
      (store as RoutedAuthorityStore).stateStore &&
      (store as RoutedAuthorityStore).sysStore,
  );
}

export function createRoutedAuthorityStore(options: {
  stateStore: AuthorityStore;
  sysStore: AuthorityStore;
  mode: Exclude<SysDbMode, "off">;
}): RoutedAuthorityStore {
  const { stateStore, sysStore, mode } = options;

  const store: RoutedAuthorityStore = {
    get [authorityBacking]() {
      return store;
    },
    routedSysDb: true,
    routingMode: mode,
    stateStore,
    sysStore,
    get capabilities() {
      if (!stateStore.capabilities || !sysStore.capabilities) return undefined;
      return {
        durable: stateStore.capabilities.durable && sysStore.capabilities.durable,
        atomicBatch: stateStore.capabilities.atomicBatch && sysStore.capabilities.atomicBatch,
      };
    },
    get location() {
      return stateStore.location;
    },
    get status() {
      return stateStore.status === "open" && sysStore.status === "open"
        ? "open"
        : stateStore.status === "closed" || sysStore.status === "closed"
          ? "closed"
          : stateStore.status ?? sysStore.status;
    },
    get legacyAppRevision() {
      return stateStore.legacyAppRevision;
    },

    async open() {
      await stateStore.open();
      try {
        await sysStore.open();
      } catch (err) {
        try {
          await stateStore.close();
        } catch {
          // Best-effort rollback of stateStore lock on partial open failure
        }
        throw err;
      }
    },

    async close() {
      const results = await Promise.allSettled([sysStore.close(), stateStore.close()]);
      const firstRejected = results.find(
        (r): r is PromiseRejectedResult => r.status === "rejected",
      );
      if (firstRejected) {
        throw firstRejected.reason;
      }
    },

    async get<T = any>(key: string): Promise<T> {
      if (mode === "cutover" && isSysDbKey(key)) {
        return sysStore.get<T>(key);
      }
      return stateStore.get<T>(key);
    },

    async put(key: string, value: unknown): Promise<void> {
      if (!isSysDbKey(key)) {
        return stateStore.put(key, value);
      }
      if (mode === "cutover") {
        return sysStore.put(key, value);
      }
      await stateStore.put(key, value);
      await sysStore.put(key, value);
    },

    async del(key: string): Promise<void> {
      if (!isSysDbKey(key)) {
        return stateStore.del(key);
      }
      if (mode === "cutover") {
        return sysStore.del(key);
      }
      await stateStore.del(key);
      await sysStore.del(key);
    },

    async batchWrite(ops: AuthorityBatchOperation[]): Promise<void> {
      if (ops.length === 0) return;
      const target = classifySingleStoreTarget(ops.map((op) => op.key));
      if (target === "empty") return;
      if (target === "state") {
        return stateStore.batchWrite(ops);
      }
      if (mode === "cutover") {
        return sysStore.batchWrite(ops);
      }
      await stateStore.batchWrite(ops);
      await sysStore.batchWrite(ops);
    },

    createBatch(): AuthorityBatchWriter {
      const staged: AuthorityBatchOperation[] = [];
      return {
        put(key: string, value: unknown) {
          staged.push({ type: "put", key, value });
        },
        del(key: string) {
          staged.push({ type: "del", key });
        },
        async write() {
          await store.batchWrite(staged);
        },
      };
    },

    async batchGet(keys: string[]): Promise<AuthorityBatchGetItem[]> {
      if (keys.length === 0) return [];
      const fallbackBatchGet = (
        target: AuthorityStore,
        subKeys: string[],
      ): Promise<AuthorityBatchGetItem[]> =>
        typeof target.batchGet === "function"
          ? target.batchGet(subKeys)
          : batchGetViaSingleGet((k) => target.get(k), subKeys);

      if (mode === "dual-write") {
        return fallbackBatchGet(stateStore, keys);
      }

      const sysIdx: number[] = [];
      const sysKeys: string[] = [];
      const stateIdx: number[] = [];
      const stateKeys: string[] = [];
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i]!;
        if (isSysDbKey(k)) {
          sysIdx.push(i);
          sysKeys.push(k);
        } else {
          stateIdx.push(i);
          stateKeys.push(k);
        }
      }

      const results = new Array<AuthorityBatchGetItem>(keys.length);
      const [sysRes, stateRes] = await Promise.all([
        sysKeys.length > 0 ? fallbackBatchGet(sysStore, sysKeys) : Promise.resolve([]),
        stateKeys.length > 0 ? fallbackBatchGet(stateStore, stateKeys) : Promise.resolve([]),
      ]);
      for (let i = 0; i < sysIdx.length; i += 1) results[sysIdx[i]!] = sysRes[i]!;
      for (let i = 0; i < stateIdx.length; i += 1) results[stateIdx[i]!] = stateRes[i]!;
      return results;
    },

    ...(typeof stateStore.compareAndBatch === "function" && typeof sysStore.compareAndBatch === "function"
      ? {
          async compareAndBatch(
            checks: ReadonlyArray<readonly [key: string, expected: object | null]>,
            ops: AuthorityBatchOperation[],
          ): Promise<boolean> {
            const opsTarget = classifySingleStoreTarget(ops.map((op) => op.key));
            if (checks.length === 0 && opsTarget === "empty") return true;

            if (mode === "dual-write") {
              const committed = await stateStore.compareAndBatch!(checks, ops);
              if (committed && opsTarget === "sys" && ops.length > 0) {
                await sysStore.batchWrite(ops);
              }
              return committed;
            }

            const sysChecks = checks.filter(([key]) => isSysDbKey(key));
            const stateChecks = checks.filter(([key]) => !isSysDbKey(key));

            if (opsTarget === "state") {
              if (sysChecks.length > 0 && !(await verifyStoreChecks(sysStore, sysChecks))) return false;
              return stateStore.compareAndBatch!(stateChecks, ops);
            }
            if (opsTarget === "sys") {
              if (stateChecks.length > 0 && !(await verifyStoreChecks(stateStore, stateChecks))) return false;
              return sysStore.compareAndBatch!(sysChecks, ops);
            }
            if (sysChecks.length > 0 && !(await verifyStoreChecks(sysStore, sysChecks))) return false;
            if (stateChecks.length > 0 && !(await verifyStoreChecks(stateStore, stateChecks))) return false;
            return true;
          },
        }
      : {}),

    iterator(iterOptions?: AuthorityIteratorOptions): AsyncIterableIterator<[string, unknown]> {
      if (mode === "dual-write") {
        return stateStore.iterator(iterOptions);
      }

      const target = resolveSingleStoreIteratorTarget(iterOptions);
      if (target === "sys") {
        return sysStore.iterator(iterOptions);
      }
      if (target === "state") {
        return stateStore.iterator(iterOptions);
      }

      // Full or ambiguous range in cutover mode: k-way UTF-8 merge across sysStore (sys keys)
      // and stateStore (non-sys keys), preserving reverse and limit semantics.
      const reverse = iterOptions?.reverse === true;
      const limit = iterOptions?.limit;
      const childOptions: AuthorityIteratorOptions | undefined = iterOptions
        ? { ...iterOptions, limit: undefined }
        : undefined;

      async function nextFiltered(
        iter: AsyncIterableIterator<[string, unknown]>,
        wantSys: boolean,
      ): Promise<[string, unknown] | null> {
        while (true) {
          const step = await iter.next();
          if (step.done) return null;
          const entry = step.value;
          if (isSysDbKey(entry[0]) === wantSys) return entry;
        }
      }

      async function* merged(): AsyncIterableIterator<[string, unknown]> {
        if (limit !== undefined && (Number.isNaN(limit) || limit <= 0)) return;
        const sysIter = sysStore.iterator(childOptions);
        let stateIter: AsyncIterableIterator<[string, unknown]> | undefined;
        try {
          stateIter = stateStore.iterator(childOptions);
          let emitted = 0;
          let nextSys = await nextFiltered(sysIter, true);
          let nextState = await nextFiltered(stateIter, false);
          while (nextSys !== null || nextState !== null) {
            if (limit !== undefined && emitted >= limit) break;
            let pickSys: boolean;
            if (nextSys === null) {
              pickSys = false;
            } else if (nextState === null) {
              pickSys = true;
            } else {
              const cmp = compareUtf8Keys(nextSys[0], nextState[0]);
              pickSys = reverse ? cmp > 0 : cmp < 0;
            }

            if (pickSys) {
              yield nextSys!;
              emitted += 1;
              nextSys = await nextFiltered(sysIter, true);
            } else {
              yield nextState!;
              emitted += 1;
              nextState = await nextFiltered(stateIter, false);
            }
          }
        } finally {
          await Promise.allSettled([sysIter.return?.(), stateIter?.return?.()]);
        }
      }

      return merged();
    },

    async compactRange(start: string, end: string): Promise<void> {
      const tasks: Promise<void>[] = [];
      if (typeof stateStore.compactRange === "function") {
        tasks.push(stateStore.compactRange(start, end));
      }
      if (typeof sysStore.compactRange === "function") {
        tasks.push(sysStore.compactRange(start, end));
      }
      await Promise.all(tasks);
    },
  };

  bindDialogMessageFts5Handle(store, stateStore);
  bindMemoryVNextFts5Handle(store, stateStore);
  bindDialogUnreadProjectionHandle(store, stateStore);
  // Neither `notification-` nor `dialog-` is in `SYS_DB_PREFIXES`, so both
  // projections stay bound to `stateStore` across both dual-write and cutover.
  bindNotificationsProjectionHandle(store, stateStore);
  bindDialogOwnerProjectionHandle(store, stateStore);
  bindAgentThreadProjectionHandle(store, stateStore);
  bindChangeLogProjectionHandle(store, stateStore);
  bindTableRowProjectionHandle(store, stateStore);
  if (mode === "cutover") {
    bindTokenUsageProjectionHandle(store, sysStore);
  } else {
    bindTokenUsageProjectionHandle(store, stateStore);
  }
  return store;
}
