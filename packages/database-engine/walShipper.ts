// packages/database-engine/walShipper.ts
//
// A2-Thin Phase 4A (3C + 4B): Async self-contained Fat WAL shipper & standby
// disaster-recovery replay engine over S3 / R2 / local-fs object storage.
//
// Design properties:
// - Zero hot-path write latency: runs asynchronously on a configurable cadence
//   (default 3s RPO), reading thin `chg:usr:*` / `chg:sp:*` pointers and
//   hydrating full record payloads into gzipped NDJSON segments.
// - Integrity & security: every segment carries a sha256 digest and exact byteSize
//   of its compressed payload, uses bounded `node:zlib` gunzipSync (`maxOutputLength`)
//   to prevent gzip-bomb OOM, validates strict regex object keys & stream ownership,
//   never ships auth secrets / `usr:*:sp:*` / `file-*` / derived indexes, and
//   rejects corrupted or forged payloads fail-closed on replay.
// - Standby replay safety: applies records with tombstone-safe LWW, resets
//   transient `agent-automation-*` `runStatus: "running"` to `"idle"`,
//   atomically rebuilds/cleans `agent-automation-owner-idx-*` without
//   polluting `chg:*`, advances `sys:wal-shipped:*` atomically alongside
//   replayed `chg:*` pointers (preventing standby re-shipping loops), and
//   notifies the in-memory scheduler wake index.

import { gunzipSync } from "node:zlib";
import {
  notifyAutomationRecordChanged,
  validateOptionalAutomationOwnerAgentKey,
} from "core/automationScheduleInvalidation";
import {
  buildAgentAutomationOwnerIndexValue,
  createAgentAutomationOwnerIndexKey,
  isAgentAutomationKey,
  isAgentAutomationOwnerIndexKey,
} from "core/db/keys";
import { isLevelNotFoundError } from "core/db/levelNotFoundError";
import { isAuthorityHomeKey } from "core/db/authorityHomeWriteGuard";
import { isTombstoneRecord, shouldAcceptTombstoneSafeLww } from "core/db/tombstones";
import {
  BLOB_SHA256_HEX,
  isBlobNotFoundError,
  normalizeManagedPrefix,
  type BlobStorageAdapter,
} from "./blobStorageAdapter";
import { batchGetOptionalMap, readIteratorWindow, type NextvCapableIterator } from "./batchedIterator";
import { isSysDbKey } from "./routedAuthorityStore";
import {
  changeStreamPrefix,
  isKeyAllowedInStream,
  isValidStreamSegment,
  MAX_TRACKED_CHANGE_STREAMS,
  padChangeSeq,
  registerTenantChangeCommittedListener,
  scanTenantChanges,
  withAtomicTenantChangeOps,
  type ChangeLogOp,
  type ChangeLogStore,
  type ChangeLogStreamKind,
} from "./tenantChangeLog";

const WAL_SCHEMA_VERSION = 1 as const;
export const DEFAULT_WAL_OBJECT_PREFIX = "nolo-wal/v1/";
export const DEFAULT_WAL_SHIP_INTERVAL_MS = 3_000;
const DEFAULT_WAL_RECONCILE_INTERVAL_MS = 60_000;
const MAX_WAL_SEGMENT_RECORDS = 500;
const MAX_WAL_MANIFEST_SEGMENTS = 2_000;
export const MAX_WAL_SEGMENT_COMPRESSED_BYTES = 16 * 1024 * 1024; // 16 MiB compressed cap
export const MAX_WAL_SEGMENT_UNCOMPRESSED_BYTES = 32 * 1024 * 1024; // 32 MiB bounded gunzip cap

const SAFE_SEGMENT_REL_KEY_RE = /^ep-\d+\/seg-\d{12}-\d{12}\.ndjson\.gz$/;

export interface WalBatchOp {
  type: "put" | "del";
  key: string;
  value?: unknown;
}

export interface WalLevelStore extends ChangeLogStore {
  batchWrite(ops: readonly WalBatchOp[]): Promise<void>;
}

export interface WalObjectStore {
  put(
    key: string,
    data: Uint8Array | Buffer,
    options?: { contentType?: string; ifMatchEtag?: string; ifNoneMatch?: string },
  ): Promise<unknown>;
  read(key: string): Promise<Buffer>;
  readWithMeta?(key: string): Promise<{ data: Buffer; etag?: string }>;
}

export interface WalRecordEntry {
  seq: number;
  epoch: number;
  key: string;
  op: ChangeLogOp;
  ts: number;
  value: Record<string, unknown>;
}

export interface WalSegmentDescriptor {
  schemaVersion: 1;
  objectKey: string;
  streamKind: ChangeLogStreamKind;
  streamId: string;
  epoch: number;
  fromSeq: number;
  toSeq: number;
  recordCount: number;
  sha256: string;
  byteSize: number;
  shippedAt: number;
  nodeId: string;
}

export interface WalCheckpointDescriptor {
  schemaVersion: 1;
  objectKey: string;
  streamKind: ChangeLogStreamKind;
  streamId: string;
  epoch: number;
  upToSeq: number;
  recordCount: number;
  sha256: string;
  byteSize: number;
  createdAt: number;
  nodeId: string;
}

export interface WalStreamManifest {
  schemaVersion: 1;
  streamKind: ChangeLogStreamKind;
  streamId: string;
  latestEpoch: number;
  latestSeq: number;
  updatedAt: number;
  nodeId: string;
  manifestVersion?: number;
  checkpoint?: WalCheckpointDescriptor;
  segments: WalSegmentDescriptor[];
}

export interface WalCursorState {
  epoch: number;
  seq: number;
  updatedAt: number;
}

export interface ShipStreamWalResult {
  shipped: boolean;
  recordCount: number;
  fromSeq: number;
  toSeq: number;
  epoch: number;
  segmentKey?: string;
  hasMore?: boolean;
}

export interface ReplayStreamWalResult {
  replayedSegments: number;
  importedCount: number;
  skippedCount: number;
  latestSeq: number;
  epoch: number;
}

export class WalIntegrityError extends Error {
  readonly code = "WAL_INTEGRITY_ERROR";
  constructor(message: string) {
    super(message);
    this.name = "WalIntegrityError";
  }
}

export class WalAuthorizationError extends Error {
  readonly code = "WAL_FORBIDDEN";
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = "WalAuthorizationError";
  }
}

export class WalManifestConflictError extends Error {
  readonly code = "WAL_MANIFEST_CONFLICT";
  readonly status = 409;
  constructor(message: string) {
    super(message);
    this.name = "WalManifestConflictError";
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

function decodeWalUtf8(raw: Buffer, objectKey: string): string {
  try {
    return textDecoder.decode(raw);
  } catch (err) {
    throw new WalIntegrityError(
      `Invalid UTF-8 payload in WAL object ${objectKey}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function partitionWalBatchOps(ops: readonly WalBatchOp[]): {
  stateOps: WalBatchOp[];
  sysOps: WalBatchOp[];
} {
  const stateOps: WalBatchOp[] = [];
  const sysOps: WalBatchOp[] = [];
  for (const op of ops) {
    if (isSysDbKey(op.key)) {
      sysOps.push(op);
    } else {
      stateOps.push(op);
    }
  }
  return { stateOps, sysOps };
}

/**
 * Writes WAL batch operations with crash-safe store partitioning under Wave 19
 * `RoutedAuthorityStore` (`state.db` vs `sys.db`).
 *
 * - Single-store batches issue a single `store.batchWrite()` with zero extra overhead.
 * - Mixed batches write `state.db` FIRST and `sys.db` SECOND so a crash between
 *   batches leaves `sys:wal-*` cursors unadvanced for idempotent re-replay.
 */
async function writePartitionedWalBatch(
  store: Pick<WalLevelStore, "batchWrite">,
  ops: readonly WalBatchOp[],
): Promise<void> {
  if (ops.length === 0) return;
  const { stateOps, sysOps } = partitionWalBatchOps(ops);
  if (stateOps.length > 0) {
    await store.batchWrite(stateOps);
  }
  if (sysOps.length > 0) {
    await store.batchWrite(sysOps);
  }
}

function sha256Hex(data: Uint8Array): string {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(data);
  return hasher.digest("hex");
}

/**
 * Resolves the managed object prefix for WAL segments & manifests.
 * When backed by an S3/R2 `BlobStorageAdapter` that enforces its own `objectPrefix`
 * (e.g. `"nolo-blobs/"`), nests WAL cleanly under `${objectPrefix}wal/v1/` unless
 * `explicitPrefix` is explicitly provided.
 */
export function resolveDefaultWalObjectPrefix(
  adapter?: Pick<BlobStorageAdapter, "describe"> | null,
  explicitPrefix?: string | null,
): string {
  if (typeof explicitPrefix === "string" && explicitPrefix.trim()) {
    return normalizeManagedPrefix(explicitPrefix.trim());
  }
  const adapterPrefix = adapter?.describe().objectPrefix;
  if (typeof adapterPrefix === "string" && adapterPrefix.trim()) {
    return normalizeManagedPrefix(`${normalizeManagedPrefix(adapterPrefix)}wal/v1/`);
  }
  return normalizeManagedPrefix(DEFAULT_WAL_OBJECT_PREFIX);
}

export function createWalObjectStoreFromBlobAdapter(
  adapter: Pick<BlobStorageAdapter, "put" | "read" | "readWithMeta">,
): WalObjectStore {
  return {
    put: (key, data, options) => adapter.put(key, data, options),
    read: (key) => adapter.read(key),
    ...(adapter.readWithMeta ? { readWithMeta: (key: string) => adapter.readWithMeta!(key) } : {}),
  };
}

export function walShippedCursorKey(kind: ChangeLogStreamKind, id: string): string {
  if (!isValidStreamSegment(id)) throw new Error(`Invalid WAL stream id: ${id}`);
  return `sys:wal-shipped:${kind}:${id}`;
}

export function walReplayedCursorKey(kind: ChangeLogStreamKind, id: string): string {
  if (!isValidStreamSegment(id)) throw new Error(`Invalid WAL stream id: ${id}`);
  return `sys:wal-replayed:${kind}:${id}`;
}

export function walManifestObjectKey(
  prefix: string,
  kind: ChangeLogStreamKind,
  id: string,
): string {
  const normalized = normalizeManagedPrefix(prefix);
  if (!isValidStreamSegment(id)) throw new Error(`Invalid WAL stream id: ${id}`);
  return `${normalized}${kind}/${id}/manifest.json`;
}

export function walSegmentObjectKey(
  prefix: string,
  kind: ChangeLogStreamKind,
  id: string,
  epoch: number,
  fromSeq: number,
  toSeq: number,
): string {
  const normalized = normalizeManagedPrefix(prefix);
  if (!isValidStreamSegment(id)) throw new Error(`Invalid WAL stream id: ${id}`);
  if (!Number.isInteger(epoch) || epoch < 0) throw new Error(`Invalid WAL epoch: ${epoch}`);
  return `${normalized}${kind}/${id}/ep-${epoch}/seg-${padChangeSeq(fromSeq)}-${padChangeSeq(toSeq)}.ndjson.gz`;
}

const SAFE_CHECKPOINT_REL_KEY_RE = /^ep-\d+-s\d{12}-[0-9a-f]{12}\.ndjson\.gz$/;

function walCheckpointObjectKey(
  prefix: string,
  kind: ChangeLogStreamKind,
  id: string,
  epoch: number,
  upToSeq: number,
  sha256HexDigest: string,
): string {
  const normalized = normalizeManagedPrefix(prefix);
  if (!isValidStreamSegment(id)) throw new Error(`Invalid WAL stream id: ${id}`);
  if (!Number.isInteger(epoch) || epoch < 1) throw new Error(`Invalid WAL epoch: ${epoch}`);
  if (!/^[0-9a-f]{12,}$/.test(sha256HexDigest)) throw new Error("Invalid checkpoint sha256 digest");
  return `${normalized}${kind}/${id}/checkpoints/ep-${epoch}-s${padChangeSeq(upToSeq)}-${sha256HexDigest.slice(0, 12)}.ndjson.gz`;
}

function validateCheckpointDescriptor(
  cp: unknown,
  objectPrefix: string,
  kind: ChangeLogStreamKind,
  id: string,
): WalCheckpointDescriptor {
  if (!isPlainObject(cp)) {
    throw new WalIntegrityError("Invalid WAL checkpoint descriptor.");
  }
  if (
    cp.schemaVersion !== WAL_SCHEMA_VERSION ||
    cp.streamKind !== kind ||
    cp.streamId !== id
  ) {
    throw new WalIntegrityError("WAL checkpoint descriptor stream/schema mismatch.");
  }
  const objectKey = typeof cp.objectKey === "string" ? cp.objectKey : "";
  const expectedPrefix = `${objectPrefix}${kind}/${id}/checkpoints/`;
  const relKey = objectKey.startsWith(expectedPrefix) ? objectKey.slice(expectedPrefix.length) : "";
  if (!relKey || !SAFE_CHECKPOINT_REL_KEY_RE.test(relKey)) {
    throw new WalIntegrityError(`WAL checkpoint objectKey outside stream scope: ${objectKey}`);
  }
  const epoch = typeof cp.epoch === "number" && Number.isSafeInteger(cp.epoch) && cp.epoch >= 1 ? cp.epoch : 0;
  const upToSeq = typeof cp.upToSeq === "number" && Number.isSafeInteger(cp.upToSeq) && cp.upToSeq >= 1 ? cp.upToSeq : 0;
  const byteSize = typeof cp.byteSize === "number" && Number.isSafeInteger(cp.byteSize) && cp.byteSize > 0 ? cp.byteSize : -1;
  const recordCount = typeof cp.recordCount === "number" && Number.isSafeInteger(cp.recordCount) && cp.recordCount >= 0 ? cp.recordCount : -1;
  const sha256 = typeof cp.sha256 === "string" && /^[0-9a-f]{64}$/.test(cp.sha256) ? cp.sha256 : "";
  if (!epoch || !upToSeq || byteSize <= 0 || byteSize > MAX_WAL_SEGMENT_COMPRESSED_BYTES || recordCount < 0 || !sha256) {
    throw new WalIntegrityError(`Malformed WAL checkpoint metadata for ${objectKey}`);
  }
  return {
    schemaVersion: WAL_SCHEMA_VERSION,
    objectKey,
    streamKind: kind,
    streamId: id,
    epoch,
    upToSeq,
    recordCount,
    sha256,
    byteSize,
    createdAt: typeof cp.createdAt === "number" ? cp.createdAt : 0,
    nodeId: typeof cp.nodeId === "string" ? cp.nodeId : "unknown",
  };
}

/**
 * Strict fail-closed filter determining which keys may be shipped into or
 * replayed from a Fat WAL segment.
 * Excludes secrets (`user:*`, `google-auth:*`), derived indexes (`agent-automation-owner-idx-*`,
 * `usr:*:sp:*`), server-managed blob metadata (`file-*`, recovered via content-verified blob
 * import so `file-id-*` indexes and refcounts stay consistent), `authority_home`, `chg:*`,
 * `sys:*`, and `dialog-*-msg-*`.
 */
export function isShippableWalRecordKey(
  key: string,
  kind: ChangeLogStreamKind,
  id: string,
): boolean {
  if (!key || key.length > 320 || !isValidStreamSegment(id)) return false;
  if (kind === "user" && id === "local") return false;
  if (
    key.startsWith("chg:") ||
    key.startsWith("sys:") ||
    key.startsWith("user:") ||
    key.startsWith("google-auth:") ||
    key.startsWith("token-stats-") ||
    key.startsWith("agent-pub-") ||
    key.startsWith("agent-system-") ||
    key.startsWith("agent-thread-") ||
    key.startsWith("agent-threadidx-") ||
    key.startsWith("usr:") ||
    key.startsWith("file-") ||
    isAgentAutomationOwnerIndexKey(key) ||
    isAuthorityHomeKey(key)
  ) {
    return false;
  }
  if (key.startsWith("dialog-") && key.includes("-msg-")) {
    return false;
  }
  return isKeyAllowedInStream(key, kind, id);
}

function recordMatchesStreamOwner(
  rec: Record<string, unknown>,
  kind: ChangeLogStreamKind,
  id: string,
): boolean {
  if (kind === "user") {
    const owners = [rec.userId, rec.ownerId, rec.tenantId].filter(
      (v): v is string => typeof v === "string" && v.trim().length > 0,
    );
    if (owners.length > 0 && !owners.includes(id)) return false;
    return true;
  }
  // Space stream: if `spaceId` is present on the record, it must match `id`
  if (typeof rec.spaceId === "string" && rec.spaceId.trim() && rec.spaceId.trim() !== id) {
    return false;
  }
  return true;
}

function validateReplayedAutomationPayload(
  key: string,
  value: Record<string, unknown>,
  userId: string,
): boolean {
  const keyPrefix = `agent-automation-${userId}-`;
  if (!key.startsWith(keyPrefix)) return false;
  const keyAutomationId = key.slice(keyPrefix.length);
  if (!keyAutomationId) return false;

  const rawId = typeof value.id === "string" ? value.id.trim() : "";
  const rawDbKey = typeof value.dbKey === "string" ? value.dbKey.trim() : "";
  const rawCreatedBy = typeof value.createdBy === "string" ? value.createdBy.trim() : "";
  if ((rawId && rawId !== keyAutomationId) || (rawDbKey && rawDbKey !== key) || (rawCreatedBy && rawCreatedBy !== userId)) {
    return false;
  }
  if (!isTombstoneRecord(value)) {
    const ownerCheck = validateOptionalAutomationOwnerAgentKey({
      ownerAgentKey: value.ownerAgentKey,
      ownerUserId: userId,
    });
    if (!ownerCheck.ok) return false;
  }
  return true;
}

async function readOptionalWalCursor(
  store: Pick<WalLevelStore, "get">,
  key: string,
): Promise<WalCursorState> {
  try {
    const raw = await store.get(key);
    if (
      isPlainObject(raw) &&
      typeof raw.epoch === "number" &&
      Number.isInteger(raw.epoch) &&
      raw.epoch >= 0 &&
      typeof raw.seq === "number" &&
      Number.isInteger(raw.seq) &&
      raw.seq >= 0
    ) {
      return {
        epoch: raw.epoch,
        seq: raw.seq,
        updatedAt: typeof raw.updatedAt === "number" ? raw.updatedAt : 0,
      };
    }
    return { epoch: 0, seq: 0, updatedAt: 0 };
  } catch (err) {
    if (isLevelNotFoundError(err)) return { epoch: 0, seq: 0, updatedAt: 0 };
    throw err;
  }
}

async function readOptionalManifest(
  objectStore: WalObjectStore,
  manifestKey: string,
  expectedKind: ChangeLogStreamKind,
  expectedId: string,
): Promise<WalStreamManifest | null> {
  let buf: Buffer;
  try {
    buf = await objectStore.read(manifestKey);
  } catch (err) {
    if (isBlobNotFoundError(err)) return null;
    throw err;
  }
  return parseValidatedManifestBuffer(buf, manifestKey, expectedKind, expectedId);
}

function isPreconditionFailedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as Record<string, unknown>;
  const status = e.status ?? e.statusCode ?? (e.$metadata as any)?.httpStatusCode;
  if (status === 412) return true;
  const code = String(e.code ?? e.name ?? "");
  return code === "PreconditionFailed" || code === "ConditionalCheckFailed" || code === "WAL_MANIFEST_CONFLICT";
}

function parseValidatedManifestBuffer(
  buf: Buffer,
  manifestKey: string,
  kind: ChangeLogStreamKind,
  id: string,
): WalStreamManifest {
  const text = decodeWalUtf8(buf, manifestKey);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new WalIntegrityError(`Corrupted WAL manifest JSON at ${manifestKey}`);
  }
  if (
    !isPlainObject(parsed) ||
    parsed.schemaVersion !== WAL_SCHEMA_VERSION ||
    parsed.streamKind !== kind ||
    parsed.streamId !== id ||
    !Array.isArray(parsed.segments) ||
    typeof parsed.latestEpoch !== "number" ||
    !Number.isSafeInteger(parsed.latestEpoch) ||
    parsed.latestEpoch < 1 ||
    typeof parsed.latestSeq !== "number" ||
    !Number.isSafeInteger(parsed.latestSeq) ||
    parsed.latestSeq < 0 ||
    (parsed.manifestVersion !== undefined &&
      (typeof parsed.manifestVersion !== "number" ||
        !Number.isSafeInteger(parsed.manifestVersion) ||
        parsed.manifestVersion < 0))
  ) {
    throw new WalIntegrityError(`Invalid WAL manifest structure at ${manifestKey}`);
  }
  return parsed as unknown as WalStreamManifest;
}

async function readOptionalManifestWithMeta(
  objectStore: WalObjectStore,
  manifestKey: string,
  kind: ChangeLogStreamKind,
  id: string,
): Promise<{ manifest: WalStreamManifest | null; etag?: string }> {
  let buf: Buffer;
  let etag: string | undefined;
  try {
    if (objectStore.readWithMeta) {
      const res = await objectStore.readWithMeta(manifestKey);
      buf = res.data;
      etag = res.etag;
    } else {
      buf = await objectStore.read(manifestKey);
    }
  } catch (err) {
    if (isBlobNotFoundError(err)) return { manifest: null };
    throw err;
  }
  return { manifest: parseValidatedManifestBuffer(buf, manifestKey, kind, id), etag };
}

function assertManifestWriteFencing(
  existingManifest: WalStreamManifest | null,
  incomingEpoch: number,
  nodeId: string,
): void {
  if (!existingManifest) return;
  if (existingManifest.latestEpoch > incomingEpoch) {
    throw new WalManifestConflictError(
      `Fenced stale WAL write: manifest epoch ${existingManifest.latestEpoch} > local epoch ${incomingEpoch}`,
    );
  }
  if (existingManifest.latestEpoch === incomingEpoch && existingManifest.nodeId !== nodeId) {
    throw new WalManifestConflictError(
      `Fenced same-epoch dual-writer WAL write: manifest owned by ${existingManifest.nodeId}, rejected ${nodeId} at epoch ${incomingEpoch}`,
    );
  }
}

async function buildBaseCheckpointFromSegments(
  objectStore: WalObjectStore,
  params: {
    objectPrefix: string;
    kind: ChangeLogStreamKind;
    id: string;
    priorCheckpoint?: WalCheckpointDescriptor;
    segmentsToFold: WalSegmentDescriptor[];
    nodeId: string;
    now: number;
  },
): Promise<WalCheckpointDescriptor> {
  const { objectPrefix, kind, id, priorCheckpoint, segmentsToFold, nodeId, now } = params;
  const merged = new Map<string, { record: Record<string, unknown>; epoch: number; seq: number; op: ChangeLogOp; ts: number }>();

  const ingestObject = async (
    objectKey: string,
    expectedSize: number,
    expectedSha: string,
    expectedRecordCount: number,
  ) => {
    const gz = await objectStore.read(objectKey);
    if (gz.byteLength > MAX_WAL_SEGMENT_COMPRESSED_BYTES || gz.byteLength !== expectedSize) {
      throw new WalIntegrityError(`Checkpoint source size mismatch for ${objectKey}`);
    }
    if (sha256Hex(gz) !== expectedSha) {
      throw new WalIntegrityError(`Checkpoint source sha256 mismatch for ${objectKey}`);
    }
    let raw: Buffer;
    try {
      raw = gunzipSync(gz, { maxOutputLength: MAX_WAL_SEGMENT_UNCOMPRESSED_BYTES });
    } catch (err) {
      throw new WalIntegrityError(
        `Checkpoint source decompression failed for ${objectKey}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    let parsedLineCount = 0;
    for (const rawLine of decodeWalUtf8(raw, objectKey).split("\n")) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      parsedLineCount += 1;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new WalIntegrityError(`Corrupted NDJSON line in ${objectKey}`);
      }
      if (!isPlainObject(parsed) || typeof parsed.key !== "string" || !isPlainObject(parsed.value)) {
        throw new WalIntegrityError(`Invalid WAL entry in ${objectKey}`);
      }
      if (!isShippableWalRecordKey(parsed.key, kind, id)) continue;
      if (!recordMatchesStreamOwner(parsed.value, kind, id)) {
        throw new WalIntegrityError(`Cross-tenant record owner mismatch for ${parsed.key} in ${objectKey}`);
      }
      if (
        kind === "user" &&
        isAgentAutomationKey(parsed.key) &&
        !isAgentAutomationOwnerIndexKey(parsed.key) &&
        !validateReplayedAutomationPayload(parsed.key, parsed.value, id)
      ) {
        throw new WalIntegrityError(`Forged automation payload for ${parsed.key} in ${objectKey}`);
      }
      const prev = merged.get(parsed.key);
      if (!prev || shouldAcceptTombstoneSafeLww(prev.record, parsed.value)) {
        merged.set(parsed.key, {
          record: parsed.value,
          epoch: typeof parsed.epoch === "number" ? parsed.epoch : 1,
          seq: typeof parsed.seq === "number" ? parsed.seq : 0,
          op: parsed.op === "tombstone" ? "tombstone" : "put",
          ts: typeof parsed.ts === "number" ? parsed.ts : now,
        });
      }
    }
    if (parsedLineCount !== expectedRecordCount) {
      throw new WalIntegrityError(
        `Checkpoint source recordCount mismatch for ${objectKey}: expected ${expectedRecordCount}, got ${parsedLineCount}`,
      );
    }
  };

  let maxEpoch = 0;
  let maxSeq = 0;

  if (priorCheckpoint) {
    const validCp = validateCheckpointDescriptor(priorCheckpoint, objectPrefix, kind, id);
    await ingestObject(validCp.objectKey, validCp.byteSize, validCp.sha256, validCp.recordCount);
    maxEpoch = validCp.epoch;
    maxSeq = validCp.upToSeq;
  }

  const ordered = [...segmentsToFold].sort((a, b) =>
    a.epoch !== b.epoch ? a.epoch - b.epoch : a.fromSeq !== b.fromSeq ? a.fromSeq - b.fromSeq : a.toSeq - b.toSeq,
  );
  for (const seg of ordered) {
    const validSeg = validateSegmentDescriptor(seg, objectPrefix, kind, id);
    await ingestObject(validSeg.objectKey, validSeg.byteSize, validSeg.sha256, validSeg.recordCount);
    if (validSeg.epoch > maxEpoch || (validSeg.epoch === maxEpoch && validSeg.toSeq > maxSeq)) {
      maxEpoch = validSeg.epoch;
      maxSeq = validSeg.toSeq;
    }
  }

  const lines: string[] = [];
  let totalUncompressed = 0;
  for (const [key, item] of merged.entries()) {
    const entry: WalRecordEntry = {
      seq: item.seq,
      epoch: item.epoch,
      key,
      op: item.op,
      ts: item.ts,
      value: item.record,
    };
    const line = JSON.stringify(entry);
    totalUncompressed += Buffer.byteLength(line, "utf8") + 1;
    if (totalUncompressed > MAX_WAL_SEGMENT_UNCOMPRESSED_BYTES) {
      throw new WalIntegrityError(
        `WAL base checkpoint exceeds ${MAX_WAL_SEGMENT_UNCOMPRESSED_BYTES} bytes uncompressed limit.`,
      );
    }
    lines.push(line);
  }

  const ndjsonBytes = textEncoder.encode(lines.length > 0 ? `${lines.join("\n")}\n` : "");
  const gzBytes = Bun.gzipSync(ndjsonBytes);
  if (gzBytes.byteLength > MAX_WAL_SEGMENT_COMPRESSED_BYTES) {
    throw new WalIntegrityError(
      `WAL base checkpoint exceeds ${MAX_WAL_SEGMENT_COMPRESSED_BYTES} bytes compressed limit.`,
    );
  }
  const cpSha = sha256Hex(gzBytes);
  const cpKey = walCheckpointObjectKey(objectPrefix, kind, id, Math.max(1, maxEpoch), Math.max(1, maxSeq), cpSha);
  await objectStore.put(cpKey, gzBytes, { contentType: "application/gzip" });

  return {
    schemaVersion: WAL_SCHEMA_VERSION,
    objectKey: cpKey,
    streamKind: kind,
    streamId: id,
    epoch: Math.max(1, maxEpoch),
    upToSeq: Math.max(1, maxSeq),
    recordCount: lines.length,
    sha256: cpSha,
    byteSize: gzBytes.byteLength,
    createdAt: now,
    nodeId,
  };
}

export async function discoverChangeStreams(
  store: Pick<ChangeLogStore, "iterator">,
  maxStreams = 4096,
): Promise<Array<{ kind: ChangeLogStreamKind; id: string }>> {
  const streams: Array<{ kind: ChangeLogStreamKind; id: string }> = [];
  const kinds: Array<{ kind: ChangeLogStreamKind; prefix: string }> = [
    { kind: "user", prefix: "chg:usr:" },
    { kind: "space", prefix: "chg:sp:" },
  ];

  for (const { kind, prefix } of kinds) {
    let cursor = prefix;
    const end = `${prefix}\uffff`;
    while (streams.length < maxStreams) {
      let foundKey = null as string | null;
      await readIteratorWindow(
        store.iterator({ gt: cursor, lte: end, limit: 1, values: false, fillCache: false }) as NextvCapableIterator,
        {
          batchSize: 1,
          maxEntries: 1,
          onBatch: (chunk) => {
            if (chunk[0]) foundKey = String(chunk[0][0]);
            return false;
          },
        },
      );
      if (!foundKey) break;
      const rest = foundKey.slice(prefix.length);
      const colonIdx = rest.indexOf(":");
      if (colonIdx <= 0) {
        cursor = foundKey;
        continue;
      }
      const id = rest.slice(0, colonIdx);
      if (isValidStreamSegment(id) && !(kind === "user" && id === "local")) {
        streams.push({ kind, id });
      }
      cursor = `${prefix}${id}:\uffff`;
    }
  }
  return streams;
}

/**
 * Ships up to `maxRecords` unshipped change-log entries for a single `(kind, id)`
 * stream into a gzipped, sha256-verified Fat WAL segment in `objectStore`.
 */
export async function shipStreamWalOnce(
  store: WalLevelStore,
  objectStore: WalObjectStore,
  options: {
    kind: ChangeLogStreamKind;
    id: string;
    nodeId: string;
    objectPrefix?: string;
    maxRecords?: number;
    maxUncompressedBytes?: number;
    maxManifestSegments?: number;
    now?: number;
  },
): Promise<ShipStreamWalResult> {
  const { kind, id, nodeId } = options;
  if (!isValidStreamSegment(id) || (kind === "user" && id === "local")) {
    throw new Error(`Invalid WAL stream target: ${kind}:${id}`);
  }
  const objectPrefix = normalizeManagedPrefix(options.objectPrefix ?? DEFAULT_WAL_OBJECT_PREFIX);
  const maxRecords = Math.max(
    1,
    Math.min(MAX_WAL_SEGMENT_RECORDS, Math.floor(options.maxRecords ?? MAX_WAL_SEGMENT_RECORDS)),
  );
  const now = options.now ?? Date.now();
  const cursorKey = walShippedCursorKey(kind, id);
  const cursor = await readOptionalWalCursor(store, cursorKey);

  // Pass includeValues: false so we never hydrate each record twice
  let scan = await scanTenantChanges(store, {
    kind,
    id,
    afterSeq: cursor.seq,
    epoch: cursor.epoch > 0 ? cursor.epoch : undefined,
    limit: maxRecords,
    includeValues: false,
  });

  const epochChanged = cursor.epoch > 0 && scan.epoch !== cursor.epoch;
  if (epochChanged) {
    scan = await scanTenantChanges(store, {
      kind,
      id,
      afterSeq: 0,
      epoch: scan.epoch,
      limit: maxRecords,
      includeValues: false,
    });
  }

  const targetSeq = scan.latestSeq;
  const cursorNeedsAdvance = epochChanged || targetSeq > cursor.seq;

  if (scan.entries.length === 0) {
    if (cursorNeedsAdvance && targetSeq > 0) {
      await store.batchWrite([
        { type: "put", key: cursorKey, value: { epoch: scan.epoch, seq: targetSeq, updatedAt: now } },
      ]);
    }
    return {
      shipped: false,
      recordCount: 0,
      fromSeq: cursor.seq,
      toSeq: targetSeq,
      epoch: scan.epoch,
      hasMore: scan.hasMore,
    };
  }

  const maxUncompressedBytes = Math.max(
    1,
    Math.min(
      MAX_WAL_SEGMENT_UNCOMPRESSED_BYTES,
      Math.floor(options.maxUncompressedBytes ?? MAX_WAL_SEGMENT_UNCOMPRESSED_BYTES),
    ),
  );
  const fromSeq = scan.entries[0]!.seq;
  let toSeq = Math.max(scan.entries[scan.entries.length - 1]!.seq, targetSeq);
  let hasMore = scan.hasMore;
  const shippableEntries = scan.entries.filter((entry) => isShippableWalRecordKey(entry.key, kind, id));
  const fetchedValues = await batchGetOptionalMap(
    store,
    shippableEntries.map((entry) => entry.key),
  );
  const lines: string[] = [];
  let totalUncompressedBytes = 0;
  let lastIncludedSeq = fromSeq;

  for (const entry of shippableEntries) {
    const rawValue = fetchedValues.has(entry.key) ? fetchedValues.get(entry.key) : null;

    let materialized: Record<string, unknown> | null = null;
    if (isPlainObject(rawValue)) {
      materialized = rawValue;
    } else if (entry.op === "tombstone") {
      materialized = {
        deleted: true,
        deletedAt: entry.ts,
        updatedAt: entry.ts,
      };
    }

    if (!materialized) continue;
    const walLine: WalRecordEntry = {
      seq: entry.seq,
      epoch: scan.epoch,
      key: entry.key,
      op: entry.op,
      ts: entry.ts,
      value: materialized,
    };
    const serializedLine = JSON.stringify(walLine);
    const lineBytes = Buffer.byteLength(serializedLine, "utf8") + 1;
    if (lineBytes > maxUncompressedBytes) {
      throw new WalIntegrityError(
        `Single WAL record for ${entry.key} (${lineBytes} bytes) exceeds ${maxUncompressedBytes} bytes uncompressed segment limit.`,
      );
    }
    if (lines.length > 0 && totalUncompressedBytes + lineBytes > maxUncompressedBytes) {
      toSeq = lastIncludedSeq;
      hasMore = true;
      break;
    }
    lines.push(serializedLine);
    totalUncompressedBytes += lineBytes;
    lastIncludedSeq = entry.seq;
  }

  if (lines.length === 0) {
    await store.batchWrite([
      { type: "put", key: cursorKey, value: { epoch: scan.epoch, seq: toSeq, updatedAt: now } },
    ]);
    return {
      shipped: false,
      recordCount: 0,
      fromSeq,
      toSeq,
      epoch: scan.epoch,
      hasMore: scan.hasMore,
    };
  }

  const manifestKey = walManifestObjectKey(objectPrefix, kind, id);
  const { manifest: existingManifest, etag: manifestEtag } = await readOptionalManifestWithMeta(
    objectStore,
    manifestKey,
    kind,
    id,
  );
  assertManifestWriteFencing(existingManifest, scan.epoch, nodeId);

  const ndjsonBytes = textEncoder.encode(`${lines.join("\n")}\n`);
  const gzBytes = Bun.gzipSync(ndjsonBytes);
  if (gzBytes.byteLength > MAX_WAL_SEGMENT_COMPRESSED_BYTES) {
    throw new WalIntegrityError(
      `WAL segment exceeds ${MAX_WAL_SEGMENT_COMPRESSED_BYTES} bytes compressed limit (${gzBytes.byteLength} bytes).`,
    );
  }
  const digest = sha256Hex(gzBytes);
  const segKey = walSegmentObjectKey(objectPrefix, kind, id, scan.epoch, fromSeq, toSeq);

  await objectStore.put(segKey, gzBytes, { contentType: "application/gzip" });

  const descriptor: WalSegmentDescriptor = {
    schemaVersion: WAL_SCHEMA_VERSION,
    objectKey: segKey,
    streamKind: kind,
    streamId: id,
    epoch: scan.epoch,
    fromSeq,
    toSeq,
    recordCount: lines.length,
    sha256: digest,
    byteSize: gzBytes.byteLength,
    shippedAt: now,
    nodeId,
  };

  const prevSegments = existingManifest
    ? existingManifest.segments.filter((s) => s.objectKey !== segKey)
    : [];
  prevSegments.push(descriptor);
  prevSegments.sort((a, b) =>
    a.epoch !== b.epoch ? a.epoch - b.epoch : a.fromSeq !== b.fromSeq ? a.fromSeq - b.fromSeq : a.toSeq - b.toSeq,
  );

  const rawMax = options.maxManifestSegments;
  const maxSegments =
    typeof rawMax === "number" && Number.isFinite(rawMax) && rawMax >= 1
      ? Math.min(MAX_WAL_MANIFEST_SEGMENTS, Math.floor(rawMax))
      : MAX_WAL_MANIFEST_SEGMENTS;
  let nextCheckpoint = existingManifest?.checkpoint;
  let boundedSegments = prevSegments;

  if (prevSegments.length > maxSegments) {
    const foldCount = prevSegments.length - maxSegments;
    const segmentsToFold = prevSegments.slice(0, foldCount);
    nextCheckpoint = await buildBaseCheckpointFromSegments(objectStore, {
      objectPrefix,
      kind,
      id,
      priorCheckpoint: existingManifest?.checkpoint,
      segmentsToFold,
      nodeId,
      now,
    });
    boundedSegments = prevSegments.slice(foldCount);
  }

  const nextManifest: WalStreamManifest = {
    schemaVersion: WAL_SCHEMA_VERSION,
    streamKind: kind,
    streamId: id,
    latestEpoch: scan.epoch,
    latestSeq:
      existingManifest && existingManifest.latestEpoch === scan.epoch
        ? Math.max(existingManifest.latestSeq, toSeq)
        : toSeq,
    updatedAt: now,
    nodeId,
    manifestVersion: (existingManifest?.manifestVersion ?? 0) + 1,
    ...(nextCheckpoint ? { checkpoint: nextCheckpoint } : {}),
    segments: boundedSegments,
  };

  try {
    await objectStore.put(manifestKey, Buffer.from(JSON.stringify(nextManifest), "utf8"), {
      contentType: "application/json",
      ...(manifestEtag ? { ifMatchEtag: manifestEtag } : !existingManifest ? { ifNoneMatch: "*" } : {}),
    });
  } catch (err) {
    if (isPreconditionFailedError(err)) {
      throw new WalManifestConflictError(
        `Conditional manifest write failed for ${manifestKey}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    throw err;
  }

  await store.batchWrite([
    { type: "put", key: cursorKey, value: { epoch: scan.epoch, seq: toSeq, updatedAt: now } },
  ]);

  return {
    shipped: true,
    recordCount: lines.length,
    fromSeq,
    toSeq,
    epoch: scan.epoch,
    segmentKey: segKey,
    hasMore,
  };
}

function isSafeSegmentObjectKey(
  objectKey: string,
  normalizedPrefix: string,
  kind: ChangeLogStreamKind,
  id: string,
): boolean {
  const expectedPrefix = `${normalizedPrefix}${kind}/${id}/`;
  if (!objectKey.startsWith(expectedPrefix)) return false;
  const rel = objectKey.slice(expectedPrefix.length);
  return SAFE_SEGMENT_REL_KEY_RE.test(rel);
}

function validateSegmentDescriptor(
  seg: unknown,
  normalizedPrefix: string,
  kind: ChangeLogStreamKind,
  id: string,
): WalSegmentDescriptor {
  if (!isPlainObject(seg)) {
    throw new WalIntegrityError("Invalid WAL segment descriptor entry");
  }
  if (
    seg.schemaVersion !== WAL_SCHEMA_VERSION ||
    seg.streamKind !== kind ||
    seg.streamId !== id ||
    typeof seg.objectKey !== "string" ||
    !isSafeSegmentObjectKey(seg.objectKey, normalizedPrefix, kind, id)
  ) {
    throw new WalIntegrityError(`Unsafe or mismatched WAL segment descriptor: ${String(seg.objectKey ?? "")}`);
  }
  if (
    typeof seg.epoch !== "number" ||
    !Number.isSafeInteger(seg.epoch) ||
    seg.epoch < 0 ||
    typeof seg.fromSeq !== "number" ||
    !Number.isSafeInteger(seg.fromSeq) ||
    seg.fromSeq < 1 ||
    typeof seg.toSeq !== "number" ||
    !Number.isSafeInteger(seg.toSeq) ||
    seg.toSeq < seg.fromSeq
  ) {
    throw new WalIntegrityError(`Invalid WAL segment sequence bounds for ${seg.objectKey}`);
  }
  if (
    typeof seg.byteSize !== "number" ||
    !Number.isSafeInteger(seg.byteSize) ||
    seg.byteSize <= 0 ||
    seg.byteSize > MAX_WAL_SEGMENT_COMPRESSED_BYTES
  ) {
    throw new WalIntegrityError(`Invalid WAL segment byteSize for ${seg.objectKey}`);
  }
  if (
    typeof seg.recordCount !== "number" ||
    !Number.isSafeInteger(seg.recordCount) ||
    seg.recordCount < 0
  ) {
    throw new WalIntegrityError(`Invalid WAL segment recordCount for ${seg.objectKey}`);
  }
  if (typeof seg.sha256 !== "string" || !BLOB_SHA256_HEX.test(seg.sha256)) {
    throw new WalIntegrityError(`Invalid WAL segment sha256 metadata for ${seg.objectKey}`);
  }
  return seg as unknown as WalSegmentDescriptor;
}

/**
 * Replays unapplied Fat WAL segments for `(kind, id)` from `objectStore` into `store`.
 * Enforces sha256 + byteSize integrity, bounded `zlib.gunzipSync` (`maxOutputLength`),
 * strict stream & payload ownership, tombstone-safe LWW, automation running-lock reset
 * + atomic owner-index rebuild, `chg:*` emission + atomic `sys:wal-shipped:*` advance
 * (preventing standby re-ship loops), and `notifyAutomationRecordChanged`.
 */
export async function replayStreamWalFromStore(
  store: WalLevelStore,
  objectStore: WalObjectStore,
  options: {
    kind: ChangeLogStreamKind;
    id: string;
    objectPrefix?: string;
    now?: number;
    /**
     * Optional pre-commit authorization hook (used for fresh-standby Space WAL recovery
     * to verify the caller is owner/admin in the integrity-checked WAL stream before
     * committing any bytes to LevelDB).
     */
    authorizeStagedRecords?: (staged: ReadonlyMap<string, Record<string, unknown>>) => boolean;
  },
): Promise<ReplayStreamWalResult> {
  const { kind, id } = options;
  if (!isValidStreamSegment(id) || (kind === "user" && id === "local")) {
    throw new Error(`Invalid WAL replay target: ${kind}:${id}`);
  }
  const objectPrefix = normalizeManagedPrefix(options.objectPrefix ?? DEFAULT_WAL_OBJECT_PREFIX);
  const now = options.now ?? Date.now();
  const manifestKey = walManifestObjectKey(objectPrefix, kind, id);
  const manifest = await readOptionalManifest(objectStore, manifestKey, kind, id);
  if (!manifest || (manifest.segments.length === 0 && !manifest.checkpoint)) {
    return { replayedSegments: 0, importedCount: 0, skippedCount: 0, latestSeq: 0, epoch: 0 };
  }

  const cursorKey = walReplayedCursorKey(kind, id);
  const shippedCursorKey = walShippedCursorKey(kind, id);
  const cursor = await readOptionalWalCursor(store, cursorKey);

  const pendingSegments: WalSegmentDescriptor[] = [];
  let effectiveMinEpoch = cursor.epoch;
  let effectiveMinSeq = cursor.seq;

  if (manifest.checkpoint) {
    const validCp = validateCheckpointDescriptor(manifest.checkpoint, objectPrefix, kind, id);
    const cpNewerThanCursor =
      validCp.epoch > cursor.epoch ||
      (validCp.epoch === cursor.epoch && validCp.upToSeq > cursor.seq);
    if (cpNewerThanCursor) {
      pendingSegments.push({
        schemaVersion: WAL_SCHEMA_VERSION,
        objectKey: validCp.objectKey,
        streamKind: kind,
        streamId: id,
        epoch: validCp.epoch,
        fromSeq: 1,
        toSeq: validCp.upToSeq,
        recordCount: validCp.recordCount,
        sha256: validCp.sha256,
        byteSize: validCp.byteSize,
        shippedAt: validCp.createdAt,
        nodeId: validCp.nodeId,
      });
      effectiveMinEpoch = validCp.epoch;
      effectiveMinSeq = validCp.upToSeq;
    }
  }

  const validatedSegments = manifest.segments.map((seg) =>
    validateSegmentDescriptor(seg, objectPrefix, kind, id),
  );
  const tailSegments = validatedSegments
    .filter(
      (seg) =>
        seg.epoch > effectiveMinEpoch ||
        (seg.epoch === effectiveMinEpoch && seg.toSeq > effectiveMinSeq),
    )
    .sort((a, b) =>
      a.epoch !== b.epoch ? a.epoch - b.epoch : a.fromSeq !== b.fromSeq ? a.fromSeq - b.fromSeq : a.toSeq - b.toSeq,
    );
  pendingSegments.push(...tailSegments);

  // If pre-commit authorization is required (e.g. fresh standby Space DR), verify across
  // all staged records before committing any segment so an unauthorized caller cannot
  // partially write to LevelDB.
  const preparedSegments: Array<{
    seg: WalSegmentDescriptor;
    staged: Map<string, Record<string, unknown>>;
    persistedBaseline: Map<string, unknown>;
    skippedInSegment: number;
  }> = [];

  const runningStaged = new Map<string, Record<string, unknown>>();

  for (const seg of pendingSegments) {
    const gzBytes = await objectStore.read(seg.objectKey);
    if (gzBytes.byteLength > MAX_WAL_SEGMENT_COMPRESSED_BYTES || gzBytes.byteLength !== seg.byteSize) {
      throw new WalIntegrityError(
        `WAL segment size mismatch for ${seg.objectKey}: expected ${seg.byteSize}, got ${gzBytes.byteLength}`,
      );
    }
    const actualSha = sha256Hex(gzBytes);
    if (actualSha !== seg.sha256) {
      throw new WalIntegrityError(
        `WAL segment integrity mismatch for ${seg.objectKey}: expected ${seg.sha256}, got ${actualSha}`,
      );
    }

    let rawBytes: Buffer;
    try {
      rawBytes = gunzipSync(gzBytes, { maxOutputLength: MAX_WAL_SEGMENT_UNCOMPRESSED_BYTES });
    } catch (err) {
      throw new WalIntegrityError(
        `WAL segment decompression failed or exceeded ${MAX_WAL_SEGMENT_UNCOMPRESSED_BYTES} bytes for ${seg.objectKey}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const text = decodeWalUtf8(rawBytes, seg.objectKey);
    const staged = new Map<string, Record<string, unknown>>();
    const persistedBaseline = new Map<string, unknown>();
    let skippedInSegment = 0;

    // Pass 1: fail-closed NDJSON parse & ownership/payload validation before any DB read,
    // collecting unique keys that need a baseline lookup from LevelDB.
    const validEntries: Array<{ key: string; value: Record<string, unknown> }> = [];
    const keysToFetchSet = new Set<string>();
    let parsedLineCount = 0;
    for (const rawLine of text.split("\n")) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      parsedLineCount += 1;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new WalIntegrityError(`Corrupted NDJSON line in WAL segment ${seg.objectKey}`);
      }
      if (!isPlainObject(parsed) || typeof parsed.key !== "string" || !isPlainObject(parsed.value)) {
        throw new WalIntegrityError(`Invalid WAL record entry in segment ${seg.objectKey}`);
      }
      if (!isShippableWalRecordKey(parsed.key, kind, id)) {
        skippedInSegment += 1;
        continue;
      }
      if (!recordMatchesStreamOwner(parsed.value, kind, id)) {
        throw new WalIntegrityError(`Cross-tenant record owner mismatch for ${parsed.key} in ${seg.objectKey}`);
      }
      if (
        kind === "user" &&
        isAgentAutomationKey(parsed.key) &&
        !isAgentAutomationOwnerIndexKey(parsed.key) &&
        !validateReplayedAutomationPayload(parsed.key, parsed.value, id)
      ) {
        throw new WalIntegrityError(`Forged automation payload for ${parsed.key} in ${seg.objectKey}`);
      }
      validEntries.push({ key: parsed.key, value: parsed.value });
      if (!runningStaged.has(parsed.key)) {
        keysToFetchSet.add(parsed.key);
      }
    }
    if (parsedLineCount !== seg.recordCount) {
      throw new WalIntegrityError(
        `WAL segment recordCount mismatch for ${seg.objectKey}: expected ${seg.recordCount}, got ${parsedLineCount}`,
      );
    }

    // Batch-fetch all missing baselines for this segment in one native LevelDB getMany() call.
    const fetchedBaselines = await batchGetOptionalMap(store, Array.from(keysToFetchSet));

    // Pass 2: apply tombstone-safe LWW & automation running-lock reset in segment order.
    for (const entry of validEntries) {
      let baseline: unknown = null;
      if (staged.has(entry.key)) {
        baseline = staged.get(entry.key);
      } else if (runningStaged.has(entry.key)) {
        baseline = runningStaged.get(entry.key);
        persistedBaseline.set(entry.key, baseline);
      } else {
        baseline = fetchedBaselines.has(entry.key) ? fetchedBaselines.get(entry.key) : null;
        persistedBaseline.set(entry.key, baseline);
      }

      if (!shouldAcceptTombstoneSafeLww(baseline, entry.value)) {
        skippedInSegment += 1;
        continue;
      }

      let nextValue = entry.value;
      if (
        kind === "user" &&
        isAgentAutomationKey(entry.key) &&
        !isAgentAutomationOwnerIndexKey(entry.key) &&
        !isTombstoneRecord(nextValue) &&
        nextValue.runStatus === "running"
      ) {
        nextValue = { ...nextValue, runStatus: "idle" };
      }

      staged.set(entry.key, nextValue);
      runningStaged.set(entry.key, nextValue);
    }

    preparedSegments.push({ seg, staged, persistedBaseline, skippedInSegment });
  }

  if (options.authorizeStagedRecords) {
    const allowed = options.authorizeStagedRecords(runningStaged);
    if (!allowed) {
      throw new WalAuthorizationError("Caller is not authorized as owner/admin in this Space WAL.");
    }
  }

  let replayedSegments = 0;
  let importedCount = 0;
  let skippedCount = 0;
  let latestEpoch = cursor.epoch;
  let latestSeq = cursor.seq;

  for (const { seg, staged, persistedBaseline, skippedInSegment } of preparedSegments) {
    skippedCount += skippedInSegment;

    const ops: WalBatchOp[] = Array.from(staged.entries()).map(([key, value]) => ({
      type: "put",
      key,
      value,
    }));
    const extraIndexOps: WalBatchOp[] = [];
    const replayedAutomationKeys: string[] = [];

    if (kind === "user") {
      const autoPrefix = `agent-automation-${id}-`;
      for (const [key, value] of staged.entries()) {
        if (!isAgentAutomationKey(key) || isAgentAutomationOwnerIndexKey(key)) continue;
        if (!key.startsWith(autoPrefix)) continue;
        const automationId = key.slice(autoPrefix.length);
        if (!automationId) continue;

        replayedAutomationKeys.push(key);
        const prevRaw = persistedBaseline.get(key);
        const prevRec = isPlainObject(prevRaw) && !isTombstoneRecord(prevRaw) ? prevRaw : null;
        const prevOwnerCheck =
          prevRec && prevRec.ownerAgentKey !== undefined && prevRec.ownerAgentKey !== null
            ? validateOptionalAutomationOwnerAgentKey({
                ownerAgentKey: prevRec.ownerAgentKey,
                ownerUserId: id,
              })
            : { ok: false as const };
        const prevOwner =
          prevOwnerCheck.ok && prevOwnerCheck.ownerAgentKey ? prevOwnerCheck.ownerAgentKey : "";

        const nextOwnerCheck = !isTombstoneRecord(value)
          ? validateOptionalAutomationOwnerAgentKey({
              ownerAgentKey: value.ownerAgentKey,
              ownerUserId: id,
            })
          : { ok: false as const };
        const nextOwner =
          nextOwnerCheck.ok && nextOwnerCheck.ownerAgentKey ? nextOwnerCheck.ownerAgentKey : "";

        if (prevOwner && prevOwner !== nextOwner) {
          extraIndexOps.push({
            type: "del",
            key: createAgentAutomationOwnerIndexKey(id, prevOwner, automationId),
          });
        }
        if (nextOwner) {
          extraIndexOps.push({
            type: "put",
            key: createAgentAutomationOwnerIndexKey(id, nextOwner, automationId),
            value: buildAgentAutomationOwnerIndexValue({
              userId: id,
              ownerAgentKey: nextOwner,
              automationId,
              automationKey: key,
            }),
          });
        }
      }
    }

    const nextEpoch = seg.epoch > latestEpoch ? seg.epoch : latestEpoch;
    const nextSeq = seg.epoch > latestEpoch ? seg.toSeq : Math.max(latestSeq, seg.toSeq);
    const nextCursorOp: WalBatchOp = {
      type: "put",
      key: cursorKey,
      value: { epoch: nextEpoch, seq: nextSeq, updatedAt: now },
    };

    if (ops.length > 0) {
      await withAtomicTenantChangeOps(
        store,
        ops.map((op) => ({
          key: op.key,
          op: op.type === "del" || isTombstoneRecord(op.value) ? "tombstone" : "put",
          ts: now,
          ...(kind === "user" ? { ownerUserId: id } : {}),
        })),
        async (changeOps) => {
          // Advance sys:wal-shipped:* past the locally emitted chg:* seqs so a standby
          // node running WalShipper will not immediately re-ship replayed records back
          // over the primary node's WAL segments.
          const extraShipCursorOps: WalBatchOp[] = [];
          const streamPrefix = changeStreamPrefix(kind, id);
          let maxLocalSeq = 0;
          let maxLocalEpoch = 0;
          for (const chgOp of changeOps as Array<{ key?: string; value?: { e?: number; s?: number } }>) {
            if (
              typeof chgOp.key === "string" &&
              chgOp.key.startsWith(streamPrefix) &&
              chgOp.value &&
              typeof chgOp.value.s === "number" &&
              typeof chgOp.value.e === "number" &&
              chgOp.value.s >= maxLocalSeq
            ) {
              maxLocalSeq = chgOp.value.s;
              maxLocalEpoch = chgOp.value.e;
            }
          }
          if (maxLocalSeq > 0 && maxLocalEpoch > 0) {
            const existingShipped = await readOptionalWalCursor(store, shippedCursorKey);
            if (
              maxLocalEpoch > existingShipped.epoch ||
              (maxLocalEpoch === existingShipped.epoch && maxLocalSeq > existingShipped.seq)
            ) {
              extraShipCursorOps.push({
                type: "put",
                key: shippedCursorKey,
                value: { epoch: maxLocalEpoch, seq: maxLocalSeq, updatedAt: now },
              });
            }
          }

          // Wave 19C cutover/dual-write safety: RoutedAuthorityStore forbids mixing
          // state.db and sys.db keys in a single atomic batchWrite(). Partition using
          // the canonical `isSysDbKey` classifier and commit state.db FIRST (domain
          // ops, derived indexes, `chg:*`), then commit sys.db cursors (`sys:wal-*`)
          // while still inside `withAtomicTenantChangeOps` so `sys:wal-shipped:*` is
          // persisted BEFORE the stream lock releases and `notifyTenantChangeCommitted`
          // wakes any listening `WalShipper`.
          const { stateOps, sysOps } = partitionWalBatchOps([
            ...ops,
            ...extraIndexOps,
            ...(changeOps as WalBatchOp[]),
            ...extraShipCursorOps,
            nextCursorOp,
          ]);
          if (stateOps.length > 0) {
            await store.batchWrite(stateOps);
          }
          if (sysOps.length > 0) {
            await store.batchWrite(sysOps);
          }
        },
        { now },
      );
      for (const autoKey of replayedAutomationKeys) {
        notifyAutomationRecordChanged(autoKey);
      }
    } else {
      // Idempotent recovery: if a prior crash happened after state.db committed
      // replayed records + local `chg:*` but before `sys:wal-shipped:*` / `sys:wal-replayed:*`
      // landed in sys.db, LWW skips all ops here. Re-align `sys:wal-shipped:*` with
      // the local `chg:*` head so standby never re-ships already-replayed records.
      const cursorOps: WalBatchOp[] = [nextCursorOp];
      const streamPrefix = changeStreamPrefix(kind, id);
      let latestLocalHead: { epoch: number; seq: number } | null = null;
      const it = store.iterator({
        gte: streamPrefix,
        lt: `${streamPrefix}\uffff`,
        reverse: true,
        limit: 1,
      });
      try {
        for await (const [, rawVal] of it) {
          const val = rawVal as { e?: unknown; s?: unknown } | null;
          if (val && typeof val.e === "number" && typeof val.s === "number" && val.s > 0 && val.e > 0) {
            latestLocalHead = { epoch: val.e, seq: val.s };
          }
        }
      } finally {
        await (it as { close?: () => Promise<void> }).close?.();
      }
      if (latestLocalHead) {
        const existingShipped = await readOptionalWalCursor(store, shippedCursorKey);
        if (
          latestLocalHead.epoch > existingShipped.epoch ||
          (latestLocalHead.epoch === existingShipped.epoch && latestLocalHead.seq > existingShipped.seq)
        ) {
          cursorOps.push({
            type: "put",
            key: shippedCursorKey,
            value: { epoch: latestLocalHead.epoch, seq: latestLocalHead.seq, updatedAt: now },
          });
        }
      }
      await writePartitionedWalBatch(store, cursorOps);
    }

    importedCount += ops.length;
    replayedSegments += 1;
    latestEpoch = nextEpoch;
    latestSeq = nextSeq;
  }

  return {
    replayedSegments,
    importedCount,
    skippedCount,
    latestSeq,
    epoch: latestEpoch,
  };
}

export interface WalShipperOptions {
  store: WalLevelStore;
  objectStore: WalObjectStore;
  nodeId: string;
  objectPrefix?: string;
  intervalMs?: number;
  /** Interval (ms) between periodic full-discovery reconciliation sweeps (default 60s). */
  reconcileIntervalMs?: number;
  maxRecordsPerStream?: number;
  onError?: (err: unknown, stream?: { kind: ChangeLogStreamKind; id: string }) => void;
}

/**
 * Periodic async Fat WAL shipper. Never blocks live writes; ships newly appended
 * `chg:usr:*` and `chg:sp:*` segments on a bounded cadence with re-entrancy protection.
 *
 * When started, subscribes to `tenantChangeLog` commit hints so idle 3-second ticks
 * perform zero LevelDB I/O (`O(dirty_streams)` instead of `O(total_streams)`), while
 * running a full discovery sweep on boot and periodically for reconciliation.
 */
export class WalShipper {
  private timer: ReturnType<typeof setInterval> | null = null;
  private unsubscribeCommits: (() => void) | null = null;
  private isFlushing = false;
  private needsFullDiscovery = true;
  private lastFullDiscoveryAt = 0;
  private readonly dirtyStreams = new Map<string, { kind: ChangeLogStreamKind; id: string }>();
  private readonly intervalMs: number;
  private readonly reconcileIntervalMs: number;

  constructor(private readonly options: WalShipperOptions) {
    this.intervalMs = Math.max(500, Math.floor(options.intervalMs ?? DEFAULT_WAL_SHIP_INTERVAL_MS));
    this.reconcileIntervalMs = Math.max(
      this.intervalMs,
      Math.floor(options.reconcileIntervalMs ?? DEFAULT_WAL_RECONCILE_INTERVAL_MS),
    );
  }

  private markStreamDirty(kind: ChangeLogStreamKind, id: string): void {
    if (!isValidStreamSegment(id) || (kind === "user" && id === "local")) return;
    if (this.dirtyStreams.size >= MAX_TRACKED_CHANGE_STREAMS) {
      this.needsFullDiscovery = true;
      return;
    }
    this.dirtyStreams.set(`${kind}:${id}`, { kind, id });
  }

  start(): void {
    if (this.timer) return;
    this.needsFullDiscovery = true;
    this.unsubscribeCommits = registerTenantChangeCommittedListener((hint) => {
      this.markStreamDirty(hint.kind, hint.id);
    });
    this.timer = setInterval(() => {
      void this.flushScheduledOnce().catch((err) => {
        this.options.onError?.(err);
      });
    }, this.intervalMs);
    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.unsubscribeCommits) {
      this.unsubscribeCommits();
      this.unsubscribeCommits = null;
    }
    this.dirtyStreams.clear();
  }

  /**
   * Event-driven tick used by the background timer:
   * - Runs full discovery on first tick or when `reconcileIntervalMs` has elapsed.
   * - Otherwise ships only streams dirtied since the last tick (0 LevelDB ops when idle).
   */
  async flushScheduledOnce(now = Date.now()): Promise<{
    streamsChecked: number;
    segmentsShipped: number;
    recordsShipped: number;
  }> {
    if (this.isFlushing) {
      return { streamsChecked: 0, segmentsShipped: 0, recordsShipped: 0 };
    }
    const reconcileDue =
      this.needsFullDiscovery || now - this.lastFullDiscoveryAt >= this.reconcileIntervalMs;
    if (reconcileDue) {
      return this.flushAllOnce(now);
    }
    if (this.dirtyStreams.size === 0) {
      return { streamsChecked: 0, segmentsShipped: 0, recordsShipped: 0 };
    }
    const batch = Array.from(this.dirtyStreams.values());
    this.dirtyStreams.clear();
    return this.shipStreams(batch);
  }

  async flushAllOnce(now = Date.now()): Promise<{
    streamsChecked: number;
    segmentsShipped: number;
    recordsShipped: number;
  }> {
    if (this.isFlushing) {
      return { streamsChecked: 0, segmentsShipped: 0, recordsShipped: 0 };
    }
    this.dirtyStreams.clear();
    this.needsFullDiscovery = false;
    this.lastFullDiscoveryAt = now;
    this.isFlushing = true;
    try {
      const streams = await discoverChangeStreams(this.options.store);
      return await this.shipStreamsLocked(streams);
    } catch (err) {
      this.needsFullDiscovery = true;
      throw err;
    } finally {
      this.isFlushing = false;
    }
  }

  private async shipStreams(
    streams: ReadonlyArray<{ kind: ChangeLogStreamKind; id: string }>,
  ): Promise<{ streamsChecked: number; segmentsShipped: number; recordsShipped: number }> {
    this.isFlushing = true;
    try {
      return await this.shipStreamsLocked(streams);
    } finally {
      this.isFlushing = false;
    }
  }

  private async shipStreamsLocked(
    streams: ReadonlyArray<{ kind: ChangeLogStreamKind; id: string }>,
  ): Promise<{ streamsChecked: number; segmentsShipped: number; recordsShipped: number }> {
    const maxRecords = Math.max(
      1,
      Math.min(MAX_WAL_SEGMENT_RECORDS, Math.floor(this.options.maxRecordsPerStream ?? MAX_WAL_SEGMENT_RECORDS)),
    );
    let streamsChecked = 0;
    let segmentsShipped = 0;
    let recordsShipped = 0;
    for (const stream of streams) {
      streamsChecked += 1;
      try {
        const res = await shipStreamWalOnce(this.options.store, this.options.objectStore, {
          kind: stream.kind,
          id: stream.id,
          nodeId: this.options.nodeId,
          objectPrefix: this.options.objectPrefix,
          maxRecords,
        });
        if (res.shipped) {
          segmentsShipped += 1;
          recordsShipped += res.recordCount;
        }
        // If this stream still has unshipped pages beyond maxRecords, keep it queued for the next tick.
        if (res.hasMore) {
          this.markStreamDirty(stream.kind, stream.id);
        }
      } catch (err) {
        // Do not tight-loop retry a fenced stream; surface via onError until authority/epoch changes.
        if (!(err instanceof WalManifestConflictError)) {
          this.markStreamDirty(stream.kind, stream.id);
        }
        this.options.onError?.(err, stream);
      }
    }
    return { streamsChecked, segmentsShipped, recordsShipped };
  }
}
