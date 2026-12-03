import type { AuthorityBatchOperation, AuthorityStore } from "./authorityStoreTypes";
import { MAX_AUTHORITY_BATCH_GET_KEYS } from "./authorityStoreTypes";
import {
  getRecordTimestamp,
  getTombstoneTimestamp,
  isRestoredAfterTombstone,
  isTombstoneRecord,
  shouldReplaceWithNextRecord,
} from "database/tombstones";
import {
  isValidKeySegment,
  legacySpaceKey,
  legacySpaceMemberKey,
  normalizeSpaceIdSegment,
  normalizeSpaceRole,
  spCatKey,
  spItemKey,
  spMemKey,
  spMetaKey,
  usrSpKey,
  type SpaceScanEntry,
} from "./spaceStoreReader";

type StoreRecord = Record<string, unknown> | null;

const STRUCTURAL_META_FIELDS = new Set([
  "id",
  "categories",
  "contents",
  "members",
  "deleted",
  "_deleted",
  "isDeleted",
]);
const MAX_ATTEMPTS = 10;
const DEFAULT_ATTEMPTS = 3;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isNotFoundError = (error: unknown): boolean => {
  const candidate = error as { code?: string; notFound?: boolean; message?: string } | null;
  return (
    candidate?.code === "LEVEL_NOT_FOUND" ||
    candidate?.code === "NOT_FOUND" ||
    candidate?.notFound === true ||
    candidate?.message === "NotFound" ||
    candidate?.message === "Key not found"
  );
};

/** Deletion markers older writers used without a canonical `deletedAt`. Never treated as live. */
const hasAmbiguousDeletionMarker = (record: unknown): boolean => {
  if (!isRecord(record) || isTombstoneRecord(record)) return false;
  return Boolean(record.deleted || record._deleted || record.isDeleted);
};

const isDeletedRecord = (record: unknown): boolean =>
  isTombstoneRecord(record) || hasAmbiguousDeletionMarker(record);

const positiveTimestamp = (value: unknown): number => {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
};

/** Deletion time: the record's own `deletedAt`, else the record timestamp, else the fallback. */
const deletionTime = (record: unknown, fallback: number): number => {
  const tomb = getTombstoneTimestamp(record);
  return tomb > 0 ? tomb : fallback;
};

/**
 * Reads an aligned snapshot. `storedNull` marks keys whose payload is JSON `null` or not an
 * object: `compareAndBatch` cannot express "expect stored null" (null means absent), so those
 * keys are never written and never reported as a conflict loop.
 */
interface Snapshot {
  values: Map<string, StoreRecord>;
  storedNull: Set<string>;
}

async function readSnapshot(
  store: Pick<AuthorityStore, "get"> & Partial<Pick<AuthorityStore, "batchGet">>,
  keys: readonly string[],
): Promise<Snapshot> {
  const values = new Map<string, StoreRecord>();
  const storedNull = new Set<string>();
  const record = (key: string, raw: unknown) => {
    if (raw === null || raw === undefined) storedNull.add(key);
    else if (isRecord(raw)) values.set(key, raw);
    else storedNull.add(key);
  };

  if (typeof store.batchGet === "function" && keys.length > 1) {
    for (let offset = 0; offset < keys.length; offset += MAX_AUTHORITY_BATCH_GET_KEYS) {
      const chunk = keys.slice(offset, offset + MAX_AUTHORITY_BATCH_GET_KEYS);
      const items = await store.batchGet(chunk);
      for (let index = 0; index < chunk.length; index++) {
        const item = items[index];
        if (!item) {
          values.set(chunk[index], null);
          continue;
        }
        if (!item.ok) {
          values.set(chunk[index], null);
          continue;
        }
        record(chunk[index], item.value);
      }
    }
    return { values, storedNull };
  }

  for (const key of keys) {
    try {
      record(key, await store.get(key));
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      values.set(key, null);
    }
  }
  return { values, storedNull };
}

type CandidateKind = "meta" | "cat" | "item" | "mem" | "usr";

interface Candidate {
  key: string;
  kind: CandidateKind;
  id: string;
  value: Record<string, unknown>;
}

interface MemberPlan {
  userId: string;
  /** Membership derived from the legacy Space + its `space-member-*` row. */
  base: Record<string, unknown>;
  /** The member row is deleted but carries no timestamp: it cannot be ordered, so it is not written. */
  skip: boolean;
}

interface BackfillPlan {
  spaceId: string;
  legacyTs: number;
  /** The legacy Space is deleted (canonical `deletedAt` or a legacy loose marker). */
  deleted: boolean;
  /** Legacy Space carries no usable timestamp: nothing can be ordered, so nothing is written. */
  undated: boolean;
  staticCandidates: Candidate[];
  members: MemberPlan[];
  sourceKeys: string[];
  sourceValues: Map<string, StoreRecord>;
}

function buildMetaCandidate(
  spaceId: string,
  legacy: Record<string, unknown>,
  legacyTs: number,
  deleted: boolean,
): Candidate {
  if (deleted) {
    const tombTs = deletionTime(legacy, legacyTs);
    return {
      key: spMetaKey(spaceId),
      kind: "meta",
      id: spaceId,
      value: {
        spaceId,
        ...(typeof legacy.name === "string" ? { name: legacy.name } : {}),
        ...(typeof legacy.ownerId === "string" ? { ownerId: legacy.ownerId } : {}),
        deletedAt: tombTs,
        updatedAt: Math.max(legacyTs, tombTs),
      },
    };
  }

  const body: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(legacy)) {
    if (STRUCTURAL_META_FIELDS.has(field)) continue;
    if (field === "deletedAt") continue;
    if ((field === "createdAt" || field === "updatedAt") && !positiveTimestamp(value)) continue;
    body[field] = value;
  }
  return {
    key: spMetaKey(spaceId),
    kind: "meta",
    id: spaceId,
    value: { ...body, spaceId, updatedAt: legacyTs },
  };
}

function buildChildCandidate(
  kind: "cat" | "item",
  spaceId: string,
  id: string,
  raw: unknown,
  legacyTs: number,
): Candidate | null {
  if (!isRecord(raw)) {
    const ts = legacyTs;
    const key = kind === "cat" ? spCatKey(spaceId, id) : spItemKey(spaceId, id);
    return { key, kind, id, value: { spaceId, ...(kind === "cat" ? { catId: id } : { contentKey: id }), deletedAt: ts, updatedAt: ts } };
  }
  const entryTs = getRecordTimestamp(raw) || legacyTs;
  const key = kind === "cat" ? spCatKey(spaceId, id) : spItemKey(spaceId, id);
  const identity = kind === "cat" ? { catId: id } : { contentKey: id };
  if (isDeletedRecord(raw)) {
    const tombTs = deletionTime(raw, entryTs);
    return {
      key,
      kind,
      id,
      value: { spaceId, ...identity, deletedAt: tombTs, updatedAt: Math.max(entryTs, tombTs) },
    };
  }
  return {
    key,
    kind,
    id,
    value: { ...raw, spaceId, ...identity, updatedAt: entryTs },
  };
}

function legacyMemberIds(legacy: Record<string, unknown>): string[] {
  const ids = new Set<string>();
  if (typeof legacy.ownerId === "string" && legacy.ownerId) ids.add(legacy.ownerId);
  if (Array.isArray(legacy.members)) {
    for (const member of legacy.members) {
      if (typeof member === "string" && member) ids.add(member);
    }
  }
  return [...ids];
}

function buildMemberBase(
  spaceId: string,
  userId: string,
  legacy: Record<string, unknown>,
  legacyTs: number,
  legacyMember: StoreRecord,
): { base: Record<string, unknown>; skip: boolean } {
  const isOwner = userId === legacy.ownerId;
  const role = isOwner ? "owner" : normalizeSpaceRole(legacyMember?.role) ?? "member";
  // A member deletion is dated by that member row, never by the Space's own updatedAt.
  if (!isOwner && isDeletedRecord(legacyMember)) {
    const tombTs = deletionTime(legacyMember, 0);
    if (tombTs <= 0) {
      return { base: { spaceId, userId, role }, skip: true };
    }
    return { base: { spaceId, userId, deletedAt: tombTs, updatedAt: tombTs }, skip: false };
  }
  if (isOwner && isDeletedRecord(legacyMember)) {
    // The owner cannot be revoked from their own Space: a deleted owner row is inconsistent and
    // is reported by the audit instead of being rewritten either way.
    return { base: { spaceId, userId, role }, skip: true };
  }
  const liveTs = Math.max(legacyTs, getRecordTimestamp(legacyMember) || 0);
  const base: Record<string, unknown> = {};
  if (isRecord(legacyMember)) {
    for (const [field, value] of Object.entries(legacyMember)) {
      if (field === "deletedAt" || field === "deleted" || field === "_deleted" || field === "isDeleted") continue;
      if (field === "updatedAt" && !positiveTimestamp(value)) continue;
      base[field] = value;
    }
  }
  return { base: { ...base, spaceId, userId, role, updatedAt: liveTs }, skip: false };
}

async function planBackfill(
  store: Pick<AuthorityStore, "get">,
  spaceId: string,
): Promise<BackfillPlan | null> {
  let legacy: unknown;
  try {
    legacy = await store.get(legacySpaceKey(spaceId));
  } catch (error) {
    if (!isNotFoundError(error)) throw error;
    legacy = null;
  }
  if (!isRecord(legacy)) return null;

  const legacyTs = getRecordTimestamp(legacy) || getTombstoneTimestamp(legacy);
  const deleted = isTombstoneRecord(legacy);
  const sourceValues = new Map<string, StoreRecord>();
  const sourceKeys: string[] = [legacySpaceKey(spaceId)];
  sourceValues.set(legacySpaceKey(spaceId), legacy);

  if (legacyTs <= 0) {
    return {
      spaceId,
      legacyTs: 0,
      deleted,
      undated: true,
      staticCandidates: [],
      members: [],
      sourceKeys,
      sourceValues,
    };
  }

  const staticCandidates: Candidate[] = [buildMetaCandidate(spaceId, legacy, legacyTs, deleted)];
  if (!deleted) {
    if (isRecord(legacy.categories)) {
      for (const [catId, rawCat] of Object.entries(legacy.categories)) {
        if (!catId) continue;
        const candidate = buildChildCandidate("cat", spaceId, catId, rawCat, legacyTs);
        if (candidate) staticCandidates.push(candidate);
      }
    }
    if (isRecord(legacy.contents)) {
      for (const [contentKey, rawItem] of Object.entries(legacy.contents)) {
        if (!contentKey) continue;
        const candidate = buildChildCandidate("item", spaceId, contentKey, rawItem, legacyTs);
        if (candidate) staticCandidates.push(candidate);
      }
    }
  }

  const members: MemberPlan[] = [];
  if (!deleted) {
    for (const userId of legacyMemberIds(legacy)) {
      const memberKey = legacySpaceMemberKey(userId, spaceId);
      let legacyMember: unknown;
      try {
        legacyMember = await store.get(memberKey);
      } catch (error) {
        if (!isNotFoundError(error)) throw error;
        legacyMember = null;
      }
      sourceKeys.push(memberKey);
      sourceValues.set(memberKey, isRecord(legacyMember) ? legacyMember : null);
      const { base, skip } = buildMemberBase(
        spaceId,
        userId,
        legacy,
        legacyTs,
        isRecord(legacyMember) ? legacyMember : null,
      );
      members.push({ userId, base, skip });
    }
  }

  return {
    spaceId,
    legacyTs,
    deleted,
    undated: false,
    staticCandidates,
    members,
    sourceKeys,
    sourceValues,
  };
}

function memberTargets(spaceId: string, plan: MemberPlan): Candidate[] {
  const identity = { kind: "mem" as const, id: plan.userId };
  return [
    { key: spMemKey(spaceId, plan.userId), ...identity, value: { ...plan.base } },
    { key: usrSpKey(plan.userId, spaceId), kind: "usr", id: plan.userId, value: { ...plan.base } },
  ];
}

/**
 * The effective Space head exactly as `readSpaceProjection` merges them: a tombstone wins unless
 * the other side carries a newer explicit `restoredAt`.
 */
function fineMetaFor(spaceId: string, raw: StoreRecord): StoreRecord {
  if (!raw) return null;
  return normalizeSpaceIdSegment(raw.spaceId) === spaceId ? raw : null;
}

function effectiveSpaceHead(legacy: StoreRecord, fineMeta: StoreRecord): StoreRecord {
  if (!fineMeta) return legacy;
  if (!legacy) return fineMeta;
  return shouldReplaceWithNextRecord(fineMeta, legacy) ? fineMeta : legacy;
}

export interface SpaceBackfillResult {
  spaceId: string;
  dryRun: boolean;
  writtenKeys: number;
  skippedNewerOrEqual: number;
  skippedTombstoned: number;
  skippedAmbiguousDeletion: number;
  skippedStoredNull: number;
  skippedUndatedSource: number;
  /**
   * Membership keys (`sp:*:mem:*`, `usr:*:sp:*`) are never written: they are report-only until the
   * four-source truth model (legacy list, `space-member-*`, both indexes) is decided. This counts
   * the members that were left to the audit.
   */
  membershipReportOnly: number;
  /** 1 for a clean single-pass commit; >1 means a concurrent write forced a CAS retry. */
  casAttempts: number;
  operations: AuthorityBatchOperation[];
}

export interface SpaceBackfillOptions {
  dryRun?: boolean;
  /**
   * Only for a declared stop-write maintenance window. Required when the store has no atomic
   * `compareAndBatch`; without it the tool refuses an unprotected online migration.
   */
  allowUnprotectedWrite?: boolean;
  /** Bounded CAS retries before failing closed. Clamped to 1..10. Default 3. */
  maxAttempts?: number;
}

function resolveAttempts(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_ATTEMPTS;
  return Math.min(MAX_ATTEMPTS, Math.max(1, Math.floor(value)));
}

/**
 * Safe, repeatable backfill from a legacy monolithic `space-{spaceId}` record to fine-grained
 * `sp:{spaceId}:{meta|cat|item|mem}` + `usr:{userId}:sp:{spaceId}` keys.
 *
 * Guarantees:
 * - Merge decisions reuse `database/tombstones` (`shouldReplaceWithNextRecord`), so a deleted
 *   fine-grained record is only revived by an explicit, newer `restoredAt`.
 * - The CAS checks cover the *sources* (`space-*`, `space-member-*`) as well as every target key:
 *   a concurrent revocation or Space edit aborts the batch instead of committing a stale plan.
 * - Membership is **not** written at all: it is report-only until the owner decides which of the
 *   four membership sources is authoritative. The audit reports every gap and disagreement.
 * - A deleted Space only gets a meta tombstone; its old children are never promoted to live.
 * - Every business meta field (including `description` and unknown future fields) is carried over;
 *   timestamps that are not positive are not copied (a `createdAt: 0` must not overwrite a real one).
 * - Keys holding JSON `null` are never written (CAS cannot express "expect stored null").
 * - Without `compareAndBatch` the tool refuses to write unless a maintenance window is declared.
 * - The legacy record itself is never mutated or deleted.
 */
export async function backfillLegacySpaceToFineGrained(
  store: Pick<AuthorityStore, "get" | "put" | "batchWrite" | "batchGet" | "compareAndBatch">,
  rawSpaceId: string,
  options: SpaceBackfillOptions = {},
): Promise<SpaceBackfillResult> {
  const spaceId = normalizeSpaceIdSegment(rawSpaceId);
  // A `:` inside the id would collide with the fine-grained key grammar
  // (`space-s:mem` → `sp:s:mem:meta`, i.e. member `meta` of space `s`).
  if (!spaceId || !isValidKeySegment(spaceId)) throw new Error("Invalid spaceId for backfill");
  const dryRun = options.dryRun === true;
  const maxAttempts = resolveAttempts(options.maxAttempts);
  const hasCas = typeof store.compareAndBatch === "function";
  if (!dryRun && !hasCas && options.allowUnprotectedWrite !== true) {
    throw new Error(
      "space_backfill_requires_atomic_write: this store has no compareAndBatch; " +
        "run inside a declared stop-write maintenance window with allowUnprotectedWrite",
    );
  }

  let casAttempts = 0;
  let skippedNewerOrEqual = 0;
  let skippedTombstoned = 0;
  let skippedAmbiguousDeletion = 0;
  let skippedStoredNull = 0;
  let skippedUndatedSource = 0;
  let membershipReportOnly = 0;
  let lastOperations: AuthorityBatchOperation[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    casAttempts = attempt;
    skippedNewerOrEqual = 0;
    skippedTombstoned = 0;
    skippedAmbiguousDeletion = 0;
    skippedStoredNull = 0;
    skippedUndatedSource = 0;
    membershipReportOnly = 0;

    const plan = await planBackfill(store, spaceId);
    if (!plan || plan.undated) {
      if (plan?.undated) skippedUndatedSource = 1;
      return {
        spaceId,
        dryRun,
        writtenKeys: 0,
        skippedNewerOrEqual,
        skippedTombstoned,
        skippedAmbiguousDeletion,
        skippedStoredNull,
        skippedUndatedSource,
        membershipReportOnly,
        casAttempts,
        operations: [],
      };
    }

    const staticKeys = plan.staticCandidates.map((candidate) => candidate.key);
    const memberKeys = plan.members.flatMap((member) =>
      memberTargets(spaceId, member).map((target) => target.key),
    );
    const targetKeys = [...staticKeys, ...memberKeys];
    const snapshot = await readSnapshot(store, targetKeys);

    const operations: AuthorityBatchOperation[] = [];
    const fineMeta = fineMetaFor(spaceId, snapshot.values.get(spMetaKey(spaceId)) ?? null);
    const legacySource = plan.sourceValues.get(legacySpaceKey(spaceId)) ?? null;
    const head = effectiveSpaceHead(legacySource, fineMeta);
    const effectiveDeleted = head !== null && isTombstoneRecord(head);

    const consider = (candidate: Candidate) => {
      if (snapshot.storedNull.has(candidate.key)) {
        skippedStoredNull++;
        return;
      }
      const rawCurrent = snapshot.values.get(candidate.key) ?? null;
      // A meta payload for another Space carries no authority (same rule as the read path).
      const current = candidate.kind === "meta" ? fineMetaFor(spaceId, rawCurrent) : rawCurrent;
      if (current !== null && hasAmbiguousDeletionMarker(current) && !isDeletedRecord(candidate.value)) {
        skippedAmbiguousDeletion++;
        return;
      }
      if (current !== null && !shouldReplaceWithNextRecord(candidate.value, current)) {
        if (isDeletedRecord(current) && !isDeletedRecord(candidate.value)) skippedTombstoned++;
        else skippedNewerOrEqual++;
        return;
      }
      operations.push({ type: "put", key: candidate.key, value: candidate.value });
    };

    for (const candidate of plan.staticCandidates) {
      if (effectiveDeleted && candidate.kind !== "meta") continue;
      consider(candidate);
    }

    // Membership stays report-only: writing it needs an owner decision on which of the four
    // sources is the truth, otherwise a legitimate revocation/restore can be flipped.
    membershipReportOnly = effectiveDeleted ? 0 : plan.members.length;

    lastOperations = operations;
    if (dryRun || operations.length === 0) {
      return {
        spaceId,
        dryRun,
        writtenKeys: 0,
        skippedNewerOrEqual,
        skippedTombstoned,
        skippedAmbiguousDeletion,
        skippedStoredNull,
        skippedUndatedSource,
        membershipReportOnly,
        casAttempts,
        operations,
      };
    }

    if (hasCas) {
      const checks: Array<readonly [string, Record<string, unknown> | null]> = [];
      for (const key of plan.sourceKeys) {
        checks.push([key, plan.sourceValues.get(key) ?? null]);
      }
      for (const key of targetKeys) {
        if (snapshot.storedNull.has(key)) continue;
        checks.push([key, snapshot.values.get(key) ?? null]);
      }
      const committed = await store.compareAndBatch!(checks, operations);
      if (committed) {
        return {
          spaceId,
          dryRun,
          writtenKeys: operations.length,
          skippedNewerOrEqual,
          skippedTombstoned,
          skippedAmbiguousDeletion,
          skippedStoredNull,
          skippedUndatedSource,
          membershipReportOnly,
          casAttempts,
          operations,
        };
      }
      continue;
    }

    await store.batchWrite(operations);
    return {
      spaceId,
      dryRun,
      writtenKeys: operations.length,
      skippedNewerOrEqual,
      skippedTombstoned,
      skippedAmbiguousDeletion,
      skippedStoredNull,
      skippedUndatedSource,
      membershipReportOnly,
      casAttempts,
      operations,
    };
  }

  const error = new Error(
    "space_backfill_concurrent_conflict: the Space changed under every CAS attempt; nothing was written",
  );
  (error as Error & { operations?: AuthorityBatchOperation[] }).operations = lastOperations;
  throw error;
}

export interface SpaceBackfillAuditEntry {
  key: string;
  fields: string[];
}

export interface SpaceBackfillAudit {
  spaceId: string;
  /** Structural parity (meta/cat/item/references); membership is reported separately. */
  structuralOk: boolean;
  /** Structural parity **and** no membership findings. */
  ok: boolean;
  /** No legacy `space-{id}` document exists: there is nothing to compare against. */
  legacySourceMissing: boolean;
  /** The legacy Space is deleted; children are intentionally not required. */
  spaceDeleted: boolean;
  missingMeta: boolean;
  missingCategories: string[];
  missingItems: string[];
  missingMembers: string[];
  missingUserSpaceIndexes: string[];
  /** Legacy body is newer than a fine-grained tombstone with no restore proof: must not be revived. */
  resurrectedTombstones: string[];
  /** The fine-grained record is older than the legacy source (backfill pending). */
  stale: SpaceBackfillAuditEntry[];
  /** Same timestamp, different content: the write order is unrecoverable. */
  equalTimestampConflicts: string[];
  roleMismatches: Array<{ userId: string; legacyRole: string; fineRole: string }>;
  /** Active `sp:{id}:mem:{user}` rows for users the legacy source no longer lists. */
  revokedMemberRows: string[];
  /** `usr:{user}:sp:{id}` exists without a live `sp:{id}:mem:{user}` (one-way index). */
  orphanUserSpaceIndexes: string[];
  /** Item references a category that exists in neither representation. */
  orphanCategoryRefs: string[];
  deletedSpaceWithLiveMeta: boolean;
  tombstonedInFine: boolean;
  /** The Space is deleted but children could not be scanned (no iterator supplied). */
  childScanUnavailable: boolean;
  /** Live child rows still hanging under a deleted Space. */
  activeChildrenUnderDeletedSpace: string[];
  /**
   * Known limitation: `usr:` keys cannot be scanned by Space prefix, so a user that exists only as
   * a `usr:{user}:sp:{id}` row is not discoverable here.
   */
  userOnlyIndexesNotScanned: true;
}

function diffAllFields(candidate: Record<string, unknown>, existing: Record<string, unknown>): string[] {
  const fields = new Set([...Object.keys(candidate), ...Object.keys(existing)]);
  const differing: string[] = [];
  for (const field of fields) {
    if (field === "updatedAt" || field === "deletedAt") continue;
    if (JSON.stringify(candidate[field]) !== JSON.stringify(existing[field])) differing.push(field);
  }
  return differing;
}

/**
 * Effective-field audit between the legacy monolith, the fine-grained keys and both index
 * directions. Compares values, roles, deletion status and category references — not key existence.
 *
 * Point-in-time read: a concurrent write between two reads can produce a transient finding.
 */
export async function auditSpaceBackfillParity(
  store: Pick<AuthorityStore, "get"> & Partial<Pick<AuthorityStore, "batchGet" | "iterator">>,
  rawSpaceId: string,
): Promise<SpaceBackfillAudit> {
  const spaceId = normalizeSpaceIdSegment(rawSpaceId);
  if (!spaceId || !isValidKeySegment(spaceId)) throw new Error("Invalid spaceId for parity audit");

  const audit: SpaceBackfillAudit = {
    spaceId,
    structuralOk: true,
    ok: true,
    legacySourceMissing: false,
    spaceDeleted: false,
    missingMeta: false,
    missingCategories: [],
    missingItems: [],
    missingMembers: [],
    missingUserSpaceIndexes: [],
    resurrectedTombstones: [],
    stale: [],
    equalTimestampConflicts: [],
    roleMismatches: [],
    revokedMemberRows: [],
    orphanUserSpaceIndexes: [],
    orphanCategoryRefs: [],
    deletedSpaceWithLiveMeta: false,
    tombstonedInFine: false,
    childScanUnavailable: false,
    activeChildrenUnderDeletedSpace: [],
    userOnlyIndexesNotScanned: true,
  };

  const plan = await planBackfill(store, spaceId);
  if (!plan) {
    audit.legacySourceMissing = true;
    return audit;
  }
  audit.spaceDeleted = plan.deleted;

  const scannedMem = new Map<string, Record<string, unknown>>();
  const fineCatIds = new Set<string>();
  if (typeof store.iterator === "function") {
    const memPrefix = `sp:${spaceId}:mem:`;
    for await (const [rawKey, rawValue] of store.iterator({ gte: memPrefix, lte: `${memPrefix}\uffff` })) {
      const userId = String(rawKey).slice(memPrefix.length);
      if (!userId || !isRecord(rawValue)) continue;
      scannedMem.set(userId, rawValue);
    }
    const catPrefix = `sp:${spaceId}:cat:`;
    for await (const [rawKey, rawValue] of store.iterator({ gte: catPrefix, lte: `${catPrefix}\uffff` })) {
      const catId = String(rawKey).slice(catPrefix.length);
      if (!catId || !isRecord(rawValue) || isTombstoneRecord(rawValue)) continue;
      fineCatIds.add(catId);
    }
  }

  const memberIds = plan.members.map((member) => member.userId);
  const memberKeys = plan.members.flatMap((member) =>
    memberTargets(spaceId, member).map((target) => target.key),
  );
  const auditKeys = [
    ...plan.staticCandidates.map((candidate) => candidate.key),
    ...memberKeys,
  ];
  const snapshot = await readSnapshot(store, auditKeys);
  const fine = (key: string): StoreRecord => snapshot.values.get(key) ?? null;
  const fineMetaRecord = fineMetaFor(spaceId, fine(spMetaKey(spaceId)));
  const legacySourceRecord = plan.sourceValues.get(legacySpaceKey(spaceId)) ?? null;
  const auditHead = effectiveSpaceHead(legacySourceRecord, fineMetaRecord);
  const effectiveDeleted = auditHead !== null && isTombstoneRecord(auditHead);
  audit.spaceDeleted = effectiveDeleted;

  const considerCandidate = (candidate: Candidate, fineValue: StoreRecord, missing?: () => void) => {
    if (fineValue === null) {
      missing?.();
      return;
    }
    if (isDeletedRecord(fineValue) && !isDeletedRecord(candidate.value)) {
      const candidateTs = getRecordTimestamp(candidate.value);
      const tombTs = deletionTime(fineValue, 0);
      if (candidateTs > tombTs && !isRestoredAfterTombstone(candidate.value, fineValue)) {
        audit.resurrectedTombstones.push(candidate.key);
      }
      return;
    }
    if (shouldReplaceWithNextRecord(candidate.value, fineValue)) {
      audit.stale.push({ key: candidate.key, fields: diffAllFields(candidate.value, fineValue) });
      return;
    }
    const fineTs = isDeletedRecord(fineValue)
      ? deletionTime(fineValue, 0)
      : getRecordTimestamp(fineValue);
    const candidateTs = isDeletedRecord(candidate.value)
      ? deletionTime(candidate.value, 0)
      : getRecordTimestamp(candidate.value);
    if (fineTs > 0 && candidateTs > 0 && fineTs === candidateTs) {
      const fields = diffAllFields(candidate.value, fineValue);
      if (fields.length > 0) audit.equalTimestampConflicts.push(candidate.key);
    }
  };

  for (const candidate of plan.staticCandidates) {
    if (effectiveDeleted && candidate.kind !== "meta") continue;
    const rawMetaValue = candidate.kind === "meta" ? fine(candidate.key) : null;
    const existingValue = candidate.kind === "meta" ? fineMetaRecord : fine(candidate.key);
    considerCandidate(candidate, existingValue, () => {
      // Presence is a key-level fact; an invalid (foreign) meta is ignored for merging, not missing —
      // but it must still be replaced, so the dirty payload is reported as a pending write.
      if (candidate.kind === "meta") {
        audit.missingMeta = rawMetaValue === null;
        if (rawMetaValue !== null && existingValue === null) {
          audit.stale.push({ key: candidate.key, fields: ["spaceId"] });
        }
      }
      else if (candidate.kind === "cat") audit.missingCategories.push(candidate.id);
      else if (candidate.kind === "item") audit.missingItems.push(candidate.id);
    });
  }

  if (!effectiveDeleted) {
    for (const member of plan.members) {
      const targets = memberTargets(spaceId, member);
      const existing = targets.map((target) => fine(target.key));
      const [memKey, usrKey] = targets.map((target) => target.key);
      if (existing[0] === null) audit.missingMembers.push(member.userId);
      if (existing[1] === null) audit.missingUserSpaceIndexes.push(member.userId);
      for (let index = 0; index < targets.length; index++) {
        // Compare the legacy-derived membership; the two index halves are never folded into
        // each other, so a one-sided state stays visible.
        considerCandidate({ ...targets[index], value: member.base }, existing[index]);
      }
      const memLive = existing[0] !== null && !isDeletedRecord(existing[0]);
      const usrLive = existing[1] !== null && !isDeletedRecord(existing[1]);
      if (memLive && usrLive) {
        const memRole = normalizeSpaceRole(existing[0]?.role) ?? "";
        const usrRole = normalizeSpaceRole(existing[1]?.role) ?? "";
        if (memRole && usrRole && memRole !== usrRole) {
          audit.roleMismatches.push({ userId: member.userId, legacyRole: memRole, fineRole: usrRole });
        }
      }
      if (memLive && existing[1] !== null && isDeletedRecord(existing[1])) {
        audit.orphanUserSpaceIndexes.push(memKey);
      }
      if (usrLive && existing[0] !== null && isDeletedRecord(existing[0])) {
        audit.orphanUserSpaceIndexes.push(usrKey);
      }
    }

    for (const [userId, fineMem] of scannedMem) {
      if (memberIds.includes(userId)) continue;
      if (isDeletedRecord(fineMem)) continue;
      const fineTs = getRecordTimestamp(fineMem);
      if (fineTs > 0 && fineTs <= plan.legacyTs) {
        audit.revokedMemberRows.push(spMemKey(spaceId, userId));
      }
    }

    const liveCategories = new Set<string>(fineCatIds);
    if (isRecord(plan.sourceValues.get(legacySpaceKey(spaceId))?.categories)) {
      const legacyCats = plan.sourceValues.get(legacySpaceKey(spaceId))!.categories as Record<string, unknown>;
      for (const [catId, rawCat] of Object.entries(legacyCats)) {
        if (isDeletedRecord(rawCat)) continue;
        if (fine(spCatKey(spaceId, catId)) === null) liveCategories.add(catId);
      }
    }
    for (const candidate of plan.staticCandidates) {
      if (candidate.kind !== "item") continue;
      const fineValue = fine(candidate.key);
      const effective = fineValue !== null ? fineValue : candidate.value;
      if (isDeletedRecord(effective)) continue;
      const categoryId = effective.categoryId;
      if (typeof categoryId === "string" && categoryId && !liveCategories.has(categoryId)) {
        audit.orphanCategoryRefs.push(`${candidate.id}->${categoryId}`);
      }
    }
  }

  if (effectiveDeleted && typeof store.iterator === "function") {
    for (const prefix of [`sp:${spaceId}:cat:`, `sp:${spaceId}:item:`]) {
      for await (const [rawKey, rawValue] of store.iterator({ gte: prefix, lte: `${prefix}\uffff` })) {
        if (isRecord(rawValue) && !isDeletedRecord(rawValue)) {
          audit.activeChildrenUnderDeletedSpace.push(String(rawKey));
        }
      }
    }
  }

  const meta = fineMetaRecord;
  const legacy = plan.sourceValues.get(legacySpaceKey(spaceId)) ?? null;
  if (effectiveDeleted && meta !== null && !isDeletedRecord(meta)) {
    audit.deletedSpaceWithLiveMeta = !isRestoredAfterTombstone(meta, legacy);
  }
  if (!effectiveDeleted && meta !== null && isDeletedRecord(meta) &&
    deletionTime(meta, 0) > plan.legacyTs) {
    audit.tombstonedInFine = true;
  }

  const isMemberKey = (key: string) =>
    key.startsWith(`sp:${spaceId}:mem:`) || key.startsWith("usr:");
  audit.childScanUnavailable = effectiveDeleted && typeof store.iterator !== "function";
  const memberOnly = (key: string) => isMemberKey(key);
  audit.structuralOk =
    !audit.missingMeta &&
    !audit.childScanUnavailable &&
    audit.missingCategories.length === 0 &&
    audit.missingItems.length === 0 &&
    audit.stale.every((entry) => isMemberKey(entry.key)) &&
    audit.equalTimestampConflicts.every(isMemberKey) &&
    audit.resurrectedTombstones.every(isMemberKey) &&
    audit.orphanCategoryRefs.length === 0 &&
    audit.activeChildrenUnderDeletedSpace.length === 0 &&
    !audit.deletedSpaceWithLiveMeta;

  const membershipWarnings =
    audit.missingMembers.length > 0 ||
    audit.missingUserSpaceIndexes.length > 0 ||
    audit.roleMismatches.length > 0 ||
    audit.revokedMemberRows.length > 0 ||
    audit.orphanUserSpaceIndexes.length > 0 ||
    audit.stale.some((entry) => memberOnly(entry.key)) ||
    audit.equalTimestampConflicts.some(memberOnly) ||
    audit.resurrectedTombstones.some(memberOnly);

  audit.ok = audit.structuralOk && !membershipWarnings;

  return audit;
}

/**
 * True bounded KV iterator pagination for fine-grained `sp:{spaceId}:*` keys once legacy
 * `space-{spaceId}` dual-read is retired. Reads at most `limit + 1` matching entries
 * instead of materializing the entire Space subtree in memory.
 */
export async function scanFineGrainedSpaceBounded(
  store: Pick<AuthorityStore, "iterator">,
  prefix: string,
  options: { since?: number; afterKey?: string | null; limit: number; publicDirectoryOnly?: boolean },
): Promise<{ entries: SpaceScanEntry[]; hasMore: boolean; scannedKeys: number }> {
  const since = options.since ?? 0;
  const entries: SpaceScanEntry[] = [];
  let scannedKeys = 0;
  let hasMore = false;

  const iterOpts = options.afterKey
    ? { gt: options.afterKey, lte: `${prefix}\uffff` }
    : { gte: prefix, lte: `${prefix}\uffff` };

  for await (const [key, value] of store.iterator(iterOpts)) {
    scannedKeys++;
    if (options.publicDirectoryOnly && key.includes(":mem:")) continue;
    const updatedAt = getRecordTimestamp(value);
    if (since > 0 && updatedAt < since) continue;
    if (entries.length >= options.limit) {
      hasMore = true;
      break;
    }
    entries.push({
      key,
      value: value as Record<string, any>,
      updatedAt,
      tombstone: isTombstoneRecord(value),
    });
  }

  return { entries, hasMore, scannedKeys };
}
