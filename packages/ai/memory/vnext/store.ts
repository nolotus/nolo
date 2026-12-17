import { batchGetValues, readIteratorWindow, type NextvCapableIterator } from "database-engine/batchedIterator";
import { isLevelNotFoundError } from "database/levelNotFoundError";
import { BoundedLruMap } from "core/boundedMap";
import type {
  MemoryEntityVNext,
  MemoryEvidenceVNext,
  MemoryRelationVNext,
  MemoryStateVNext,
} from "./types";

/**
 * Injective segment encoding for composite storage keys.
 *
 * `encodeURIComponent` alone is NOT enough here: it does not escape `-`, and
 * `-` is this store's key separator. With plain `encodeURIComponent`, the
 * segments ("user", "1-state") and ("user-1", "state") both produced the key
 * `mem2-e-user-1-state`, which (1) silently overwrote/read across owners,
 * (2) leaked `list*` prefix scans across owners, and (3) let index entries
 * overwrite each other. Re-escaping `-` to `%2D` restores injectivity: `%` is
 * escaped to `%25` by encodeURIComponent, so `%2D` in the output can only come
 * from a literal `-` input — every encoded segment is injective AND contains no
 * `-`, so joining segments back with `-` is injective again.
 */
const enc = (value: string): string =>
  encodeURIComponent(value).replace(/-/g, "%2D");
const rangeOf = (prefix: string) => ({ gte: prefix, lte: `${prefix}\uffff` });

const entityKey = (ownerId: string, id: string) => `mem2-e-${enc(ownerId)}-${enc(id)}`;
const entityOwnerPrefix = (ownerId: string) => `mem2-e-${enc(ownerId)}-`;

const stateKey = (ownerId: string, id: string) => `mem2-s-${enc(ownerId)}-${enc(id)}`;
const stateEntityIndexKey = (ownerId: string, entityId: string, stateId: string) =>
  `mem2-si-${enc(ownerId)}-${enc(entityId)}-${enc(stateId)}`;
const stateEntityIndexPrefix = (ownerId: string, entityId: string) =>
  `mem2-si-${enc(ownerId)}-${enc(entityId)}-`;

const evidenceKey = (ownerId: string, id: string) => `mem2-v-${enc(ownerId)}-${enc(id)}`;

const relationKey = (ownerId: string, id: string) => `mem2-r-${enc(ownerId)}-${enc(id)}`;
const relationFromIndexKey = (ownerId: string, from: string, relationId: string) =>
  `mem2-rf-${enc(ownerId)}-${enc(from)}-${enc(relationId)}`;
const relationToIndexKey = (ownerId: string, to: string, relationId: string) =>
  `mem2-rt-${enc(ownerId)}-${enc(to)}-${enc(relationId)}`;
const relationFromIndexPrefix = (ownerId: string, from: string) =>
  `mem2-rf-${enc(ownerId)}-${enc(from)}-`;
const relationToIndexPrefix = (ownerId: string, to: string) =>
  `mem2-rt-${enc(ownerId)}-${enc(to)}-`;

const MEMORY_SCAN_BATCH_SIZE = 256;

const readIndexed = async <T>(db: any, prefix: string, strict = false): Promise<T[]> => {
  const refs: string[] = [];
  await readIteratorWindow(db.iterator({ ...rangeOf(prefix), reverse: false, fillCache: false }), {
    batchSize: MEMORY_SCAN_BATCH_SIZE,
    onBatch: (entries) => {
      for (let i = 0; i < entries.length; i++) {
        const value = entries[i][1] as { key?: unknown } | undefined;
        if (typeof value?.key === "string") refs.push(value.key);
      }
    },
  });
  if (refs.length === 0) return [];
  if (typeof db.batchGet === "function") {
    const items = await batchGetValues(db, refs);
    const rows: T[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item?.ok) {
        if (item.value) rows.push(item.value as T);
      } else if (strict) {
        const itemError = item && !item.ok ? item.error : undefined;
        const err = new Error(itemError?.message || `Missing indexed memory row: ${refs[i]}`) as Error & {
          code?: string;
        };
        if (itemError?.code) err.code = itemError.code;
        throw err;
      }
    }
    return rows;
  }
  const rows = await Promise.all(refs.map((key) => db.get(key).catch((error: unknown) => {
    if (strict) throw error; // A present index must point at a readable row.
    return null;
  })));
  return rows.filter((row): row is T => !!row);
};

export const putMemoryEntityVNext = async (db: any, entity: MemoryEntityVNext): Promise<void> => {
  await db.put(entityKey(entity.ownerId, entity.id), entity);
  invalidateMemoryVNextCatalogCache(db, entity.ownerId);
};

export const getMemoryEntityVNext = async (
  db: any,
  ownerId: string,
  entityId: string
): Promise<MemoryEntityVNext | null> =>
  db
    .get(entityKey(ownerId, entityId))
    .then((value: MemoryEntityVNext | undefined) => value ?? null)
    .catch((error: unknown) => {
      if (isLevelNotFoundError(error)) return null;
      throw error;
    });

export const listMemoryEntitiesVNext = async (
  db: any,
  ownerId: string
): Promise<MemoryEntityVNext[]> => {
  const rows: MemoryEntityVNext[] = [];
  await readIteratorWindow(
    db.iterator({ ...rangeOf(entityOwnerPrefix(ownerId)), reverse: false, fillCache: false }),
    {
      batchSize: MEMORY_SCAN_BATCH_SIZE,
      onBatch: (entries) => {
        for (let i = 0; i < entries.length; i++) {
          const value = entries[i][1] as MemoryEntityVNext | undefined;
          if (value) rows.push(value);
        }
      },
    }
  );
  return rows;
};

const listMemoryStatesForOwnerVNext = async (
  db: any,
  ownerId: string
): Promise<MemoryStateVNext[]> => {
  const rows: MemoryStateVNext[] = [];
  await readIteratorWindow(
    db.iterator({ ...rangeOf(`mem2-s-${enc(ownerId)}-`), reverse: false, fillCache: false }),
    {
      batchSize: MEMORY_SCAN_BATCH_SIZE,
      onBatch: (entries) => {
        for (let i = 0; i < entries.length; i++) {
          const state = entries[i][1] as MemoryStateVNext | undefined;
          if (state && state.ownerId === ownerId) rows.push(state);
        }
      },
    }
  );
  return rows;
};

/**
 * One owner's full vNext catalog (all Entities and their States, current and
 * retired), loaded via two parallel contiguous prefix scans (`mem2-e-*` and
 * `mem2-s-*`) instead of O(entities) index scans + O(states) point lookups.
 * Filters out orphan States whose Entity is absent to preserve index-join semantics.
 */
type CachedVNextCatalog = {
  entities: MemoryEntityVNext[];
  states: MemoryStateVNext[];
};

const MAX_CACHED_CATALOG_OWNERS_PER_DB = 128;
const catalogCacheByDb = new WeakMap<
  object,
  {
    cache: BoundedLruMap<string, CachedVNextCatalog>;
    seq: Map<string, number>;
    inFlight: Map<string, { seq: number; promise: Promise<CachedVNextCatalog> }>;
  }
>();

const AUTHORITY_STORE_BACKING_SYMBOL = Symbol.for("nolo.authorityStore.backing");

export function resolveCanonicalMemoryDbKey(db: any): object | null {
  if (!db || typeof db !== "object") return null;
  const backing = db[AUTHORITY_STORE_BACKING_SYMBOL];
  return backing && typeof backing === "object" ? backing : db;
}

export function createMemoryDbBatch(db: any) {
  return typeof db?.createBatch === "function" ? db.createBatch() : db.batch();
}

function getCatalogCacheState(db: any) {
  const key = resolveCanonicalMemoryDbKey(db);
  if (!key) return null;
  let state = catalogCacheByDb.get(key);
  if (!state) {
    state = {
      cache: new BoundedLruMap<string, CachedVNextCatalog>({
        maxEntries: MAX_CACHED_CATALOG_OWNERS_PER_DB,
      }),
      seq: new Map<string, number>(),
      inFlight: new Map<string, { seq: number; promise: Promise<CachedVNextCatalog> }>(),
    };
    catalogCacheByDb.set(key, state);
  }
  return state;
}

/**
 * Write-through invalidation for the per-owner vNext catalog cache.
 * Increments a monotonic per-owner sequence number so concurrent in-flight
 * loads that started before a write cannot repopulate stale snapshots (TOCTOU guard).
 */
export const invalidateMemoryVNextCatalogCache = (db: any, ownerId: string): void => {
  const state = getCatalogCacheState(db);
  if (!state || !ownerId) return;
  state.seq.set(ownerId, (state.seq.get(ownerId) ?? 0) + 1);
  state.cache.delete(ownerId);
  state.inFlight.delete(ownerId);
};

export const loadMemoryVNextCatalog = async (
  db: any,
  ownerId: string
): Promise<{ entities: MemoryEntityVNext[]; states: MemoryStateVNext[] }> => {
  const [entities, rawStates] = await Promise.all([
    listMemoryEntitiesVNext(db, ownerId),
    listMemoryStatesForOwnerVNext(db, ownerId),
  ]);
  if (entities.length === 0 || rawStates.length === 0) {
    return { entities, states: [] };
  }
  const entityIds = new Set(entities.map((entity) => entity.id));
  const states = rawStates.filter((state) => entityIds.has(state.entityId));
  return { entities, states };
};

/**
 * Bounded per-(db, ownerId) write-through cached catalog loader for hot foreground
 * recall paths. Returns stable `(entities, states)` array references across calls so
 * `localRecall.ts`'s WeakMap inverted-index cache hits in O(1), with TOCTOU sequence
 * guards preventing stale in-flight reads from repopulating after a write/retire.
 */
export const loadMemoryVNextCatalogCached = async (
  db: any,
  ownerId: string
): Promise<{ entities: MemoryEntityVNext[]; states: MemoryStateVNext[] }> => {
  const cacheState = getCatalogCacheState(db);
  if (!cacheState) return loadMemoryVNextCatalog(db, ownerId);

  const cached = cacheState.cache.get(ownerId);
  if (cached) return cached;

  const startSeq = cacheState.seq.get(ownerId) ?? 0;
  const existing = cacheState.inFlight.get(ownerId);
  if (existing && existing.seq === startSeq) {
    return existing.promise;
  }

  const promise = loadMemoryVNextCatalog(db, ownerId)
    .then((result) => {
      if ((cacheState.seq.get(ownerId) ?? 0) === startSeq) {
        cacheState.cache.set(ownerId, result);
      }
      return result;
    })
    .finally(() => {
      const current = cacheState.inFlight.get(ownerId);
      if (current?.promise === promise) {
        cacheState.inFlight.delete(ownerId);
      }
    });

  cacheState.inFlight.set(ownerId, { seq: startSeq, promise });
  return promise;
};

export const putMemoryStateVNext = async (db: any, state: MemoryStateVNext): Promise<void> => {
  // Referential integrity: a State pointing at a missing Entity could only ever
  // be read back by id — it would be unreachable from recall/inspect with no
  // cleanup path. Fail loudly at the write instead.
  const entity = await getMemoryEntityVNext(db, state.ownerId, state.entityId);
  if (!entity) {
    throw new Error(
      `memory state ${state.id} references missing entity ${state.entityId} (owner ${state.ownerId})`
    );
  }
  // Same fail-loud rule for evidence provenance: a State referencing missing
  // Evidence would silently break the audit trail downstream (inspect filters
  // unresolvable evidence). Every id must resolve under the same owner.
  if (state.evidenceIds.length === 1) {
    const evidenceId = state.evidenceIds[0];
    const ev = await getMemoryEvidenceVNext(db, state.ownerId, evidenceId);
    if (!ev) {
      throw new Error(
        `memory state ${state.id} references missing evidence ${evidenceId} (owner ${state.ownerId})`
      );
    }
  } else if (state.evidenceIds.length > 1) {
    const evKeys = state.evidenceIds.map((evidenceId) => evidenceKey(state.ownerId, evidenceId));
    const items = await batchGetValues(db, evKeys);
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || !item.ok || !item.value) {
        throw new Error(
          `memory state ${state.id} references missing evidence ${state.evidenceIds[i]} (owner ${state.ownerId})`
        );
      }
    }
  }
  const batch = createMemoryDbBatch(db);
  _appendStateBatch(batch, state);
  await batch.write();
  invalidateMemoryVNextCatalogCache(db, state.ownerId);
};

export const getMemoryStateVNext = async (
  db: any,
  ownerId: string,
  stateId: string
): Promise<MemoryStateVNext | null> =>
  db
    .get(stateKey(ownerId, stateId))
    .then((value: MemoryStateVNext | undefined) => value ?? null)
    .catch((error: unknown) => {
      if (isLevelNotFoundError(error)) return null;
      throw error;
    });

export const listMemoryStatesForEntityVNext = (
  db: any,
  ownerId: string,
  entityId: string,
  options?: { strict?: boolean },
): Promise<MemoryStateVNext[]> =>
  readIndexed<MemoryStateVNext>(db, stateEntityIndexPrefix(ownerId, entityId), options?.strict);

/** Stable owner-key order without scanning Entities or loading Evidence. */
export async function* iterateMemoryStatesForOwnerVNext(
  db: any, ownerId: string,
): AsyncGenerator<MemoryStateVNext> {
  const iter = db.iterator({
    ...rangeOf(`mem2-s-${enc(ownerId)}-`),
    fillCache: false,
  }) as NextvCapableIterator;
  try {
    if (typeof iter.nextv === "function") {
      while (true) {
        const chunk = await iter.nextv(MEMORY_SCAN_BATCH_SIZE);
        if (!chunk || chunk.length === 0) break;
        for (let i = 0; i < chunk.length; i++) {
          const state = chunk[i][1] as MemoryStateVNext | undefined;
          if (state?.ownerId === ownerId) yield state;
        }
      }
      return;
    }
    for await (const [, raw] of iter) {
      const state = raw as MemoryStateVNext | undefined;
      if (state?.ownerId === ownerId) yield state;
    }
  } finally {
    await iter.close?.();
  }
}

/**
 * Supersede primitive: marks a State as retired in place. The record (value,
 * text, provenance) stays fully readable for audit/history — it just stops
 * being current for its facet. Retiring a missing State is a bug: throw.
 */
export const retireMemoryStateVNext = async (
  db: any,
  ownerId: string,
  stateId: string,
  retiredAt: string
): Promise<MemoryStateVNext> => {
  const existing = await getMemoryStateVNext(db, ownerId, stateId);
  if (!existing) {
    throw new Error(`cannot retire missing memory state: ${stateId} (owner ${ownerId})`);
  }
  const retired: MemoryStateVNext = { ...existing, retiredAt };
  await db.put(stateKey(ownerId, stateId), retired);
  invalidateMemoryVNextCatalogCache(db, ownerId);
  return retired;
};

export const putMemoryEvidenceVNext = async (
  db: any,
  evidence: MemoryEvidenceVNext
): Promise<void> => {
  await db.put(evidenceKey(evidence.ownerId, evidence.id), evidence);
};

export const getMemoryEvidenceVNext = async (
  db: any,
  ownerId: string,
  evidenceId: string
): Promise<MemoryEvidenceVNext | null> =>
  db
    .get(evidenceKey(ownerId, evidenceId))
    .then((value: MemoryEvidenceVNext | undefined) => value ?? null)
    .catch(() => null);

/**
 * Strict Evidence read for write paths that must distinguish a missing key from
 * an infrastructure failure. Existing read/recall callers keep the historical
 * null-on-error helper above; migration apply uses this one so a broken store
 * can never be mistaken for "Evidence absent" and overwritten.
 */
export const getMemoryEvidenceVNextStrict = async (
  db: any,
  ownerId: string,
  evidenceId: string
): Promise<MemoryEvidenceVNext | null> => {
  try {
    return (await db.get(evidenceKey(ownerId, evidenceId))) ?? null;
  } catch (error) {
    if (isLevelNotFoundError(error)) return null;
    throw error;
  }
};

export const putMemoryRelationVNext = async (
  db: any,
  relation: MemoryRelationVNext
): Promise<void> => {
  // Referential integrity: relations may reference persisted Entity/State or
  // Evidence ids (same rule the wire contract enforces). An endpoint that
  // resolves to nothing would make the relation unreachable from traversal.
  for (const [side, ref] of [
    ["from", relation.from],
    ["to", relation.to],
  ] as const) {
    const resolved =
      (await getMemoryEntityVNext(db, relation.ownerId, ref)) ??
      (await getMemoryStateVNext(db, relation.ownerId, ref)) ??
      (await getMemoryEvidenceVNext(db, relation.ownerId, ref));
    if (!resolved) {
      throw new Error(
        `memory relation ${relation.id} references missing ${side} ${ref} (owner ${relation.ownerId})`
      );
    }
  }
  const batch = createMemoryDbBatch(db);
  _appendRelationBatch(batch, relation);
  await batch.write();
};

export const listMemoryRelationsFromVNext = (
  db: any,
  ownerId: string,
  from: string
): Promise<MemoryRelationVNext[]> =>
  readIndexed<MemoryRelationVNext>(db, relationFromIndexPrefix(ownerId, from));

export const listMemoryRelationsToVNext = (
  db: any,
  ownerId: string,
  to: string
): Promise<MemoryRelationVNext[]> =>
  readIndexed<MemoryRelationVNext>(db, relationToIndexPrefix(ownerId, to));

export const __test__ = {
  entityKey,
  stateKey,
  evidenceKey,
  relationKey,
};

// ── Internal batch append helpers ─────────────────────────────────────────
// These append operations to an existing batch WITHOUT calling write().
// Used by applyMutation.ts to build a single atomic batch across a whole
// MemoryInterpreterMutation. The public put* functions above remain the
// single-record write path and call these same helpers internally.

/** @internal Append an entity put to an existing batch. */
export const _appendEntityBatch = (batch: any, entity: MemoryEntityVNext): void => {
  batch.put(entityKey(entity.ownerId, entity.id), entity);
};

/** @internal Append an evidence put to an existing batch. */
export const _appendEvidenceBatch = (batch: any, evidence: MemoryEvidenceVNext): void => {
  batch.put(evidenceKey(evidence.ownerId, evidence.id), evidence);
};

/** @internal Append a state put + entity index entry to an existing batch. */
export const _appendStateBatch = (batch: any, state: MemoryStateVNext): void => {
  const key = stateKey(state.ownerId, state.id);
  batch.put(key, state);
  batch.put(stateEntityIndexKey(state.ownerId, state.entityId, state.id), { key });
};

/**
 * @internal Append a retired-state overwrite to an existing batch.
 *
 * Unlike `retireMemoryStateVNext` (which fails loudly when the target state is
 * missing), this is an unconditional `put` — no existence check, no read-back.
 * Callers MUST therefore guarantee both of:
 *   1. the state was just read from the catalog in this same request (so the
 *      id is known to exist and the record is not stale), and
 *   2. vNext states have no physical-delete path — nothing may `del` a state
 *      key between that catalog read and this batch's `write()`.
 * If either is broken, a batch write can resurrect a deleted record as a
 * "retired" state that recall then ignores but audit/inspect still surfaces.
 * Today neither can happen (grep: no `del(stateKey(...))` anywhere), which is
 * why this stays a plain put instead of a guarded read-modify-write.
 */
export const _appendRetiredStateBatch = (batch: any, state: MemoryStateVNext): void => {
  batch.put(stateKey(state.ownerId, state.id), state);
};

/** @internal Append a relation put + from/to index entries to an existing batch. */
export const _appendRelationBatch = (batch: any, relation: MemoryRelationVNext): void => {
  const key = relationKey(relation.ownerId, relation.id);
  batch.put(key, relation);
  batch.put(relationFromIndexKey(relation.ownerId, relation.from, relation.id), { key });
  batch.put(relationToIndexKey(relation.ownerId, relation.to, relation.id), { key });
};

/** Bounded owner-only Evidence context for native formation, including no_op events.
 * Key order, not recency; truncation is explicit. No legacy reads or mutation.
 */
export const loadNativeCaptureEvidenceContext = async (
  db: any, ownerId: string, excludeId: string, limit = 40,
): Promise<{ evidence: MemoryEvidenceVNext[]; truncated: boolean }> => {
  const safeLimit = Number.isFinite(limit) ? Math.floor(limit) : 0;
  if (safeLimit <= 0) return { evidence: [], truncated: false };
  const evidence: MemoryEvidenceVNext[] = [];
  const prefix = `mem2-v-${enc(ownerId)}-`;
  let scanned = 0;
  let truncated = false;
  await readIteratorWindow(db.iterator({ ...rangeOf(prefix), reverse: false, fillCache: false }), {
    batchSize: Math.min(safeLimit + 1, MEMORY_SCAN_BATCH_SIZE),
    maxEntries: safeLimit + 1,
    onBatch: (entries) => {
      for (let i = 0; i < entries.length; i++) {
        if (++scanned > safeLimit) {
          truncated = true;
          return false;
        }
        const value = entries[i][1] as MemoryEvidenceVNext | undefined;
        if (value?.nativeCapture && value.id !== excludeId) evidence.push(value);
      }
      return true;
    },
  });
  return { evidence, truncated };
};
