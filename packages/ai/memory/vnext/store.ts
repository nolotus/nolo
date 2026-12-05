import { batchGetValues } from "database-engine/batchedIterator";
import { isLevelNotFoundError } from "database/levelNotFoundError";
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

const readIndexed = async <T>(db: any, prefix: string, strict = false): Promise<T[]> => {
  const refs: string[] = [];
  for await (const [, value] of db.iterator({ ...rangeOf(prefix), reverse: false })) {
    if (typeof value?.key === "string") refs.push(value.key);
  }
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
};

export const getMemoryEntityVNext = async (
  db: any,
  ownerId: string,
  entityId: string
): Promise<MemoryEntityVNext | null> =>
  db.get(entityKey(ownerId, entityId)).catch((error: unknown) => {
    if (isLevelNotFoundError(error)) return null;
    throw error;
  });

export const listMemoryEntitiesVNext = async (
  db: any,
  ownerId: string
): Promise<MemoryEntityVNext[]> => {
  const rows: MemoryEntityVNext[] = [];
  for await (const [, value] of db.iterator({
    ...rangeOf(entityOwnerPrefix(ownerId)),
    reverse: false,
  })) {
    if (value) rows.push(value);
  }
  return rows;
};

const listMemoryStatesForOwnerVNext = async (
  db: any,
  ownerId: string
): Promise<MemoryStateVNext[]> => {
  const rows: MemoryStateVNext[] = [];
  for await (const [, state] of db.iterator({
    ...rangeOf(`mem2-s-${enc(ownerId)}-`),
    reverse: false,
  })) {
    if (state && state.ownerId === ownerId) rows.push(state);
  }
  return rows;
};

/**
 * One owner's full vNext catalog (all Entities and their States, current and
 * retired), loaded via two parallel contiguous prefix scans (`mem2-e-*` and
 * `mem2-s-*`) instead of O(entities) index scans + O(states) point lookups.
 * Filters out orphan States whose Entity is absent to preserve index-join semantics.
 */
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
  for (const evidenceId of state.evidenceIds) {
    const ev = await getMemoryEvidenceVNext(db, state.ownerId, evidenceId);
    if (!ev) {
      throw new Error(
        `memory state ${state.id} references missing evidence ${evidenceId} (owner ${state.ownerId})`
      );
    }
  }
  const batch = db.batch();
  _appendStateBatch(batch, state);
  await batch.write();
};

export const getMemoryStateVNext = async (
  db: any,
  ownerId: string,
  stateId: string
): Promise<MemoryStateVNext | null> =>
  db.get(stateKey(ownerId, stateId)).catch((error: unknown) => {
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
  for await (const [, state] of db.iterator(rangeOf(`mem2-s-${enc(ownerId)}-`))) {
    if (state?.ownerId === ownerId) yield state;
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
  db.get(evidenceKey(ownerId, evidenceId)).catch(() => null);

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
    return await db.get(evidenceKey(ownerId, evidenceId));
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
  const batch = db.batch();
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
  const evidence: MemoryEvidenceVNext[] = [];
  const prefix = `mem2-v-${enc(ownerId)}-`;
  let scanned = 0;
  for await (const [, value] of db.iterator({ ...rangeOf(prefix), reverse: false })) {
    if (++scanned > limit) return { evidence, truncated: true };
    if (value?.nativeCapture && value.id !== excludeId) evidence.push(value);
  }
  return { evidence, truncated: false };
};
