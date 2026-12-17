/**
 * Domain Storage Plane Abstraction (`sys` vs `state`)
 *
 * Modules declare *which logical storage plane* they own (`"sys"` for Type 1
 * authoritative control/auth/billing/entitlement data; `"state"` for Type 2
 * workspace/dialog/app/content data) and a canonical `namespace`, without
 * knowing anything about physical LevelDB splits, `NOLO_SYS_DB_MODE`,
 * `routedAuthorityStore`, or `SYS_DB_PREFIXES`.
 *
 * Key properties:
 *   1. Zero-coordination routing for new modules:
 *      - `plane: "sys"`   -> canonical prefix `sys:<namespace>:` (auto-routed to `sys.db`)
 *      - `plane: "state"` -> canonical prefix `state:<namespace>:` (auto-routed to `state.db`)
 *   2. Fail-closed backward compatibility for existing keyspaces:
 *      Passing `legacyPrefix` (e.g. `"pro-pass:"`) verifies at creation time
 *      that the prefix actually routes to the declared `plane`, throwing
 *      `DomainStoreRoutingError` immediately on mismatch.
 *   3. Single-plane atomic batches by construction:
 *      `domainStore.batchWrite(...)` can never span both `sys.db` and `state.db`.
 *   4. Cross-plane batch helper (`commitCrossPlaneBatchWrite`):
 *      Centralizes mixed-plane batch partitioning inside `database-engine` so
 *      business services never import `routedAuthorityStore` internals.
 */

import {
  authorityBacking,
  type AuthorityBatchOperation,
  type AuthorityIteratorOptions,
  type AuthorityStore,
} from "./authorityStoreTypes";
import { isRoutedAuthorityStore, isSysDbKey } from "./routedAuthorityStore";
import { iterateIteratorBatched, type NextvCapableIterator } from "./batchedIterator";
import { prefixRange } from "core/db/keys";
import { hasForbiddenKeyChars, isValidCanonicalSegment } from "./prefixCapabilityGuard";

export type StoragePlane = "sys" | "state";

export type DomainBackingStore = {
  get: (key: string) => Promise<any>;
  put: (key: string, value: unknown) => Promise<any>;
  del?: (key: string) => Promise<any>;
  batchWrite?: (ops: AuthorityBatchOperation[]) => Promise<any>;
  iterator?: (options?: AuthorityIteratorOptions) => AsyncIterable<[string, any]>;
};

export type DomainBatchOperation<T = unknown> =
  | { type: "put"; key: string; value: T }
  | { type: "del"; key: string };

export type DomainScanOptions = {
  reverse?: boolean;
  limit?: number;
  values?: boolean;
  fillCache?: boolean;
};

export interface OpenDomainStoreOptions {
  /** Logical storage plane: `"sys"` (Type 1 control/billing/auth) or `"state"` (Type 2 workspace/content). */
  plane: StoragePlane;
  /** Canonical namespace segment (`[A-Za-z0-9_-]{1,128}`), e.g. `"pro-pass"`, `"app-quotas"`. */
  namespace: string;
  /**
   * Optional pre-existing persisted prefix (e.g. `"pro-pass:"`) for zero-migration
   * compatibility. Validated fail-closed against `plane` at creation time.
   */
  legacyPrefix?: string;
  /**
   * Backing store (or lazy getter). Pass a memory/test store in unit tests, or
   * the server authority store in runtime services.
   */
  store: DomainBackingStore | (() => DomainBackingStore);
}

export interface DomainStore<T = unknown> {
  readonly plane: StoragePlane;
  readonly namespace: string;
  readonly prefix: string;
  /** Build and validate the full physical key for a domain sub-key. */
  key(subKey: string): string;
  /** Read a domain record, returning `null` when absent (rethrows real I/O errors). */
  get<V = T>(subKey: string): Promise<V | null>;
  /** Read a domain record, preserving underlying not-found rejection semantics. */
  getStrict<V = T>(subKey: string): Promise<V>;
  put<V = T>(subKey: string, value: V): Promise<void>;
  del(subKey: string): Promise<void>;
  /** Single-plane atomic batch write (sub-keys are automatically namespaced). */
  batchWrite(ops: readonly DomainBatchOperation<T>[]): Promise<void>;
  /** Prefix scan strictly bounded to this domain namespace; yields `[subKey, value]`. */
  scan<V = T>(
    subPrefix?: string,
    options?: DomainScanOptions,
  ): AsyncIterableIterator<[string, V]>;
}

export class DomainStoreRoutingError extends Error {
  readonly code = "DOMAIN_STORE_ROUTING_MISMATCH" as const;
  readonly plane: StoragePlane;
  readonly prefix: string;

  constructor(plane: StoragePlane, prefix: string) {
    super(
      `DOMAIN_STORE_ROUTING_MISMATCH: prefix "${prefix}" does not route to declared plane "${plane}"`,
    );
    this.name = "DomainStoreRoutingError";
    this.plane = plane;
    this.prefix = prefix;
  }
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { notFound?: boolean; code?: string };
  return e.notFound === true || e.code === "LEVEL_NOT_FOUND" || e.code === "NOT_FOUND";
}

function resolvePrefix(plane: StoragePlane, namespace: string, legacyPrefix?: string): string {
  if (!isValidCanonicalSegment(namespace)) {
    throw new Error(
      `Invalid DomainStore namespace "${namespace}": must match [A-Za-z0-9_-]{1,128} without delimiters or traversal`,
    );
  }

  if (legacyPrefix !== undefined) {
    if (!legacyPrefix || hasForbiddenKeyChars(legacyPrefix)) {
      throw new Error(`Invalid DomainStore legacyPrefix "${legacyPrefix}"`);
    }
    const routesToSys = isSysDbKey(legacyPrefix);
    if (plane === "sys" && !routesToSys) {
      throw new DomainStoreRoutingError(plane, legacyPrefix);
    }
    if (plane === "state" && routesToSys) {
      throw new DomainStoreRoutingError(plane, legacyPrefix);
    }
    return legacyPrefix;
  }

  const canonicalPrefix = plane === "sys" ? `sys:${namespace}:` : `state:${namespace}:`;
  // Self-check invariant: canonical prefix must always match its declared plane.
  const routesToSys = isSysDbKey(canonicalPrefix);
  if ((plane === "sys") !== routesToSys) {
    throw new DomainStoreRoutingError(plane, canonicalPrefix);
  }
  return canonicalPrefix;
}

function assertValidSubKey(subKey: string, allowEmpty = false): void {
  if (!allowEmpty && !subKey) {
    throw new Error("DomainStore subKey must be a non-empty string");
  }
  if (subKey && hasForbiddenKeyChars(subKey)) {
    throw new Error(`Invalid DomainStore subKey "${subKey}"`);
  }
}

function buildDomainScanRange(domainPrefix: string, subPrefix: string): { gte: string; lt: string } {
  const rangePrefix = `${domainPrefix}${subPrefix}`;
  const lastCodeUnit = rangePrefix.charCodeAt(rangePrefix.length - 1);
  if (lastCodeUnit < 0xd7ff) {
    return prefixRange(rangePrefix);
  }
  if (rangePrefix.length >= 2) {
    const cp = rangePrefix.codePointAt(rangePrefix.length - 2);
    if (cp !== undefined && cp >= 0x10000 && cp < 0x10ffff) {
      return {
        gte: rangePrefix,
        lt: `${rangePrefix.slice(0, -2)}${String.fromCodePoint(cp + 1)}`,
      };
    }
  }
  if (lastCodeUnit >= 0xe000 && lastCodeUnit < 0xffff) {
    return {
      gte: rangePrefix,
      lt: `${rangePrefix.slice(0, -1)}${String.fromCharCode(lastCodeUnit + 1)}`,
    };
  }
  return {
    gte: rangePrefix,
    lt: prefixRange(domainPrefix).lt,
  };
}

export function openDomainStore<T = unknown>(
  options: OpenDomainStoreOptions,
): DomainStore<T> {
  const { plane, namespace, legacyPrefix } = options;
  const prefix = resolvePrefix(plane, namespace, legacyPrefix);
  const resolveBacking = (): DomainBackingStore =>
    typeof options.store === "function" ? options.store() : options.store;

  const buildKey = (subKey: string): string => {
    assertValidSubKey(subKey, false);
    const fullKey = `${prefix}${subKey}`;
    if (hasForbiddenKeyChars(fullKey)) {
      throw new Error(`DomainStore key exceeds bounds or contains forbidden characters: "${fullKey}"`);
    }
    return fullKey;
  };

  return {
    plane,
    namespace,
    prefix,
    key: buildKey,

    async get<V = T>(subKey: string): Promise<V | null> {
      const fullKey = buildKey(subKey);
      try {
        const value = await resolveBacking().get(fullKey);
        return value === undefined ? null : (value as V);
      } catch (error) {
        if (isNotFoundError(error)) return null;
        throw error;
      }
    },

    async getStrict<V = T>(subKey: string): Promise<V> {
      const fullKey = buildKey(subKey);
      return (await resolveBacking().get(fullKey)) as V;
    },

    async put<V = T>(subKey: string, value: V): Promise<void> {
      const fullKey = buildKey(subKey);
      await resolveBacking().put(fullKey, value);
    },

    async del(subKey: string): Promise<void> {
      const fullKey = buildKey(subKey);
      const backing = resolveBacking();
      if (!backing.del) {
        throw new Error(`DomainStore("${namespace}"): backing store does not implement del()`);
      }
      await backing.del(fullKey);
    },

    async batchWrite(ops: readonly DomainBatchOperation<T>[]): Promise<void> {
      if (ops.length === 0) return;
      const backing = resolveBacking();
      if (!backing.batchWrite) {
        throw new Error(`DomainStore("${namespace}"): backing store does not implement batchWrite()`);
      }
      const qualified: AuthorityBatchOperation[] = ops.map((op) =>
        op.type === "put"
          ? { type: "put", key: buildKey(op.key), value: op.value }
          : { type: "del", key: buildKey(op.key) },
      );
      await backing.batchWrite(qualified);
    },

    async *scan<V = T>(
      subPrefix = "",
      scanOptions?: DomainScanOptions,
    ): AsyncIterableIterator<[string, V]> {
      assertValidSubKey(subPrefix, true);
      const backing = resolveBacking();
      if (!backing.iterator) {
        throw new Error(`DomainStore("${namespace}"): backing store does not implement iterator()`);
      }
      const rangePrefix = `${prefix}${subPrefix}`;
      const iterOpts: AuthorityIteratorOptions = {
        ...buildDomainScanRange(prefix, subPrefix),
        ...(scanOptions?.reverse !== undefined ? { reverse: scanOptions.reverse } : {}),
        ...(scanOptions?.limit !== undefined ? { limit: scanOptions.limit } : {}),
        ...(scanOptions?.values !== undefined ? { values: scanOptions.values } : {}),
        ...(scanOptions?.fillCache !== undefined ? { fillCache: scanOptions.fillCache } : {}),
      };
      const batchSize =
        scanOptions?.limit != null && scanOptions.limit > 0
          ? Math.min(256, scanOptions.limit)
          : 256;
      for await (const [fullKey, value] of iterateIteratorBatched(
        backing.iterator(iterOpts) as NextvCapableIterator,
        batchSize,
      )) {
        if (!fullKey.startsWith(rangePrefix)) continue;
        yield [fullKey.slice(prefix.length), value as V];
      }
    },
  };
}

export type CrossPlaneBatchWriter =
  | { batchWrite: (ops: any[]) => Promise<unknown> }
  | { batch: (ops: any[]) => Promise<unknown> };

/**
 * Partition an arbitrary list of raw batch operations into `sys` (Type 1) and
 * `state` (Type 2) planes without exposing `routedAuthorityStore` internals.
 */
export function partitionBatchOpsByPlane<T extends { key: string }>(
  ops: readonly T[],
): { sysOps: T[]; stateOps: T[] } {
  const sysOps: T[] = [];
  const stateOps: T[] = [];
  for (const op of ops) {
    if (isSysDbKey(op.key)) sysOps.push(op);
    else stateOps.push(op);
  }
  return { sysOps, stateOps };
}

/**
 * Commit a batch that may span both `sys` and `state` planes safely.
 *
 * When backed by a physically split `RoutedAuthorityStore` (or `LegacyServerDb`
 * with `.batch()`), splits mixed operations into deterministic per-plane atomic
 * batches (`state-first` by default, committing authoritative records before
 * user-level reverse indexes). Single-plane or unrouted stores commit in a
 * single atomic batch.
 */
export async function commitCrossPlaneBatchWrite<T extends AuthorityBatchOperation>(
  store: CrossPlaneBatchWriter,
  ops: readonly T[],
  options?: { order?: "state-first" | "sys-first"; alwaysPartition?: boolean },
): Promise<void> {
  if (ops.length === 0) return;

  const execBatch = async (batchOps: T[]): Promise<void> => {
    if ("batchWrite" in store && typeof store.batchWrite === "function") {
      await store.batchWrite(batchOps);
      return;
    }
    if ("batch" in store && typeof store.batch === "function") {
      await store.batch(batchOps);
      return;
    }
    throw new Error("commitCrossPlaneBatchWrite: store must implement batchWrite() or batch()");
  };

  const backing = (store as unknown as Record<symbol, unknown> | null)?.[authorityBacking];
  const isRouted =
    options?.alwaysPartition === true ||
    isRoutedAuthorityStore(store) ||
    isRoutedAuthorityStore(backing);

  if (isRouted) {
    const { sysOps, stateOps } = partitionBatchOpsByPlane(ops);
    if (stateOps.length > 0 && sysOps.length > 0) {
      if (options?.order === "sys-first") {
        await execBatch(sysOps);
        await execBatch(stateOps);
      } else {
        await execBatch(stateOps);
        await execBatch(sysOps);
      }
      return;
    }
  }

  await execBatch([...ops]);
}

/**
 * Strictly read-only plane-scoped full/range iterator.
 *
 * Unwraps `RoutedAuthorityStore` inside `database-engine` so callers (such as
 * read-only `state.db` capacity audits) never import `routedAuthorityStore`
 * internals. Defaults `fillCache: false` so long scans never evict hot LevelDB
 * LRU cache blocks on memory-constrained single-VPS hosts.
 */
export async function* openPlaneReadOnlyIterator(
  store: Pick<AuthorityStore, "iterator">,
  plane: StoragePlane,
  options?: AuthorityIteratorOptions,
): AsyncIterableIterator<[string, unknown]> {
  const iterOpts: AuthorityIteratorOptions = {
    fillCache: false,
    ...options,
  };
  const backing = (store as unknown as Record<symbol, unknown> | null)?.[authorityBacking];
  const routed = isRoutedAuthorityStore(store)
    ? store
    : isRoutedAuthorityStore(backing)
      ? backing
      : null;

  const batchSize =
    options?.limit != null && options.limit > 0
      ? Math.min(256, options.limit)
      : 256;
  if (routed) {
    const target = plane === "sys" ? routed.sysStore : routed.stateStore;
    for await (const entry of iterateIteratorBatched(
      target.iterator(iterOpts) as NextvCapableIterator,
      batchSize,
    )) {
      yield entry;
    }
    return;
  }

  const wantSys = plane === "sys";
  for await (const entry of iterateIteratorBatched(
    store.iterator(iterOpts) as NextvCapableIterator,
    batchSize,
  )) {
    if (isSysDbKey(entry[0]) === wantSys) {
      yield entry;
    }
  }
}

export interface CrossPlaneMutationInput<
  TSys extends AuthorityBatchOperation = AuthorityBatchOperation,
  TState extends AuthorityBatchOperation = AuthorityBatchOperation,
> {
  sysOps?: readonly TSys[];
  stateOps?: readonly TState[];
  order?: "state-first" | "sys-first";
  onSecondPlaneError?: (
    error: unknown,
    info: { committedPlane: StoragePlane; failedPlane: StoragePlane },
  ) => Promise<void> | void;
}

/**
 * Declarative cross-plane mutation coordinator.
 *
 * Unlike `commitCrossPlaneBatchWrite` (which auto-partitions legacy mixed op arrays),
 * `runCrossPlaneMutation` requires callers to declare `sysOps` and `stateOps` explicitly
 * and validates every key's plane membership up front — even in single-store tests —
 * so misclassified keys fail loudly before any write executes.
 */
export async function runCrossPlaneMutation(
  store: CrossPlaneBatchWriter,
  input: CrossPlaneMutationInput,
): Promise<void> {
  const sysOps = input.sysOps ? [...input.sysOps] : [];
  const stateOps = input.stateOps ? [...input.stateOps] : [];
  if (sysOps.length === 0 && stateOps.length === 0) return;

  for (const op of sysOps) {
    if (!isSysDbKey(op.key)) {
      throw new Error(
        `runCrossPlaneMutation: key "${op.key}" in sysOps does not belong to the sys plane`,
      );
    }
  }
  for (const op of stateOps) {
    if (isSysDbKey(op.key)) {
      throw new Error(
        `runCrossPlaneMutation: key "${op.key}" in stateOps belongs to the sys plane, not state`,
      );
    }
  }

  const execBatch = async (batchOps: AuthorityBatchOperation[]): Promise<void> => {
    if ("batchWrite" in store && typeof store.batchWrite === "function") {
      await store.batchWrite(batchOps);
      return;
    }
    if ("batch" in store && typeof store.batch === "function") {
      await store.batch(batchOps);
      return;
    }
    throw new Error("runCrossPlaneMutation: store must implement batchWrite() or batch()");
  };

  if (sysOps.length === 0) {
    await execBatch(stateOps);
    return;
  }
  if (stateOps.length === 0) {
    await execBatch(sysOps);
    return;
  }

  const order = input.order ?? "state-first";
  const firstPlane: StoragePlane = order === "sys-first" ? "sys" : "state";
  const secondPlane: StoragePlane = order === "sys-first" ? "state" : "sys";
  const firstOps = order === "sys-first" ? sysOps : stateOps;
  const secondOps = order === "sys-first" ? stateOps : sysOps;

  await execBatch(firstOps);
  try {
    await execBatch(secondOps);
  } catch (error) {
    if (input.onSecondPlaneError) {
      await input.onSecondPlaneError(error, {
        committedPlane: firstPlane,
        failedPlane: secondPlane,
      });
    }
    throw error;
  }
}
