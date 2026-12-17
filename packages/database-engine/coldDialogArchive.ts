/**
 * Carrier 5 — Per-Dialog Immutable Cold Archive (`.jsonl.gz` + `.sha256`)
 *
 * Shards archived `dialog-<dialogId>-msg-*` records by `dialogId` rather than by
 * calendar month so transparent read-through for any historical conversation only
 * touches that single dialog's compressed segment(s) (~5–50 KiB) instead of
 * scanning a multi-hundred-MiB monthly blob.
 *
 * Safety invariants:
 *   1. Append-only: never overwrites an existing `<dialogId>.<runStamp>.jsonl.gz`.
 *   2. Fail-closed verification: every write is staged to a temp file, read back
 *      from disk, SHA-256 verified, bounded-gunzipped, and checked for exact
 *      line-count + key-order parity before atomic rename to its final path.
 *   3. Zero DB mutations: this module only touches archive files on disk.
 */

import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { isShadowModeEnabled } from "core/shadowModeGuard";

export interface ColdDialogArchiveCacheStats {
  entries: number;
  bytes: number;
  maxBytes: number;
  maxEntryBytes: number;
  hits: number;
  misses: number;
  evictions: number;
}

const DEFAULT_COLD_ARCHIVE_CACHE_MAX_BYTES = 16 * 1024 * 1024; // 16 MiB
const DEFAULT_COLD_ARCHIVE_CACHE_MAX_ENTRY_BYTES = 4 * 1024 * 1024; // 4 MiB

interface ColdArchiveCacheEntry {
  fingerprint: string;
  records: ColdDialogArchiveRecord[];
  approxBytes: number;
}

const coldArchiveLru = new Map<string, ColdArchiveCacheEntry>();
let coldArchiveLruBytes = 0;
let coldArchiveLruHits = 0;
let coldArchiveLruMisses = 0;
let coldArchiveLruEvictions = 0;
let coldArchiveCacheMaxBytes = DEFAULT_COLD_ARCHIVE_CACHE_MAX_BYTES;
let coldArchiveCacheMaxEntryBytes = DEFAULT_COLD_ARCHIVE_CACHE_MAX_ENTRY_BYTES;

function makeColdArchiveCacheKey(archiveRoot: string, safeId: string): string {
  return `${path.resolve(archiveRoot)}\0${safeId}`;
}

function buildSegmentsFingerprint(segments: string[]): string | null {
  const parts: string[] = [];
  for (const segmentPath of segments) {
    try {
      const gzStat = statSync(segmentPath);
      const shaStat = statSync(`${segmentPath}.sha256`);
      parts.push(
        `${path.basename(segmentPath)}:${gzStat.size}:${gzStat.mtimeMs}:${shaStat.size}:${shaStat.mtimeMs}`,
      );
    } catch {
      return null;
    }
  }
  return parts.join("|");
}

function cloneArchiveRecords(
  records: ReadonlyArray<ColdDialogArchiveRecord>,
): ColdDialogArchiveRecord[] {
  return records.map((rec) => ({
    key: rec.key,
    value:
      rec.value !== null && typeof rec.value === "object" && !Array.isArray(rec.value)
        ? { ...(rec.value as Record<string, unknown>) }
        : rec.value,
  }));
}

export function invalidateColdDialogArchiveCache(
  archiveRoot: string,
  dialogId: string,
): void {
  const safeId = sanitizeDialogIdForArchive(dialogId);
  const key = makeColdArchiveCacheKey(archiveRoot, safeId);
  const existing = coldArchiveLru.get(key);
  if (existing) {
    coldArchiveLru.delete(key);
    coldArchiveLruBytes -= existing.approxBytes;
  }
}

export function clearColdDialogArchiveCache(): void {
  coldArchiveLru.clear();
  coldArchiveLruBytes = 0;
  coldArchiveLruHits = 0;
  coldArchiveLruMisses = 0;
  coldArchiveLruEvictions = 0;
}

export function getColdDialogArchiveCacheStats(): ColdDialogArchiveCacheStats {
  return {
    entries: coldArchiveLru.size,
    bytes: coldArchiveLruBytes,
    maxBytes: coldArchiveCacheMaxBytes,
    maxEntryBytes: coldArchiveCacheMaxEntryBytes,
    hits: coldArchiveLruHits,
    misses: coldArchiveLruMisses,
    evictions: coldArchiveLruEvictions,
  };
}

export function setColdDialogArchiveCacheLimits(limits?: {
  maxBytes?: number;
  maxEntryBytes?: number;
}): void {
  coldArchiveCacheMaxBytes =
    limits?.maxBytes !== undefined && Number.isFinite(limits.maxBytes) && limits.maxBytes >= 0
      ? Math.floor(limits.maxBytes)
      : DEFAULT_COLD_ARCHIVE_CACHE_MAX_BYTES;
  coldArchiveCacheMaxEntryBytes =
    limits?.maxEntryBytes !== undefined &&
    Number.isFinite(limits.maxEntryBytes) &&
    limits.maxEntryBytes >= 0
      ? Math.floor(limits.maxEntryBytes)
      : DEFAULT_COLD_ARCHIVE_CACHE_MAX_ENTRY_BYTES;
  while (coldArchiveLruBytes > coldArchiveCacheMaxBytes && coldArchiveLru.size > 0) {
    const oldestKey = coldArchiveLru.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = coldArchiveLru.get(oldestKey);
    coldArchiveLru.delete(oldestKey);
    if (evicted) {
      coldArchiveLruBytes -= evicted.approxBytes;
      coldArchiveLruEvictions += 1;
    }
  }
}

function putColdArchiveCacheEntry(
  cacheKey: string,
  entry: ColdArchiveCacheEntry,
): void {
  if (
    coldArchiveCacheMaxBytes <= 0 ||
    entry.approxBytes > coldArchiveCacheMaxEntryBytes ||
    entry.approxBytes > coldArchiveCacheMaxBytes
  ) {
    return;
  }
  const existing = coldArchiveLru.get(cacheKey);
  if (existing) {
    coldArchiveLru.delete(cacheKey);
    coldArchiveLruBytes -= existing.approxBytes;
  }
  while (
    coldArchiveLruBytes + entry.approxBytes > coldArchiveCacheMaxBytes &&
    coldArchiveLru.size > 0
  ) {
    const oldestKey = coldArchiveLru.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = coldArchiveLru.get(oldestKey);
    coldArchiveLru.delete(oldestKey);
    if (evicted) {
      coldArchiveLruBytes -= evicted.approxBytes;
      coldArchiveLruEvictions += 1;
    }
  }
  coldArchiveLru.set(cacheKey, entry);
  coldArchiveLruBytes += entry.approxBytes;
}

export interface ColdDialogArchiveRecord {
  key: string;
  value: unknown;
}

export interface WriteDialogColdArchiveInput {
  archiveRoot: string;
  dialogId: string;
  runStamp: string;
  entries: ReadonlyArray<ColdDialogArchiveRecord>;
  maxUncompressedBytes?: number;
}

export interface WrittenDialogColdArchiveSegment {
  dialogId: string;
  filePath: string;
  sha256Path: string;
  recordCount: number;
  rawBytes: number;
  gzipBytes: number;
  sha256: string;
}

export interface ColdDialogArchiveParityResult {
  ok: boolean;
  dialogId: string;
  expectedCount: number;
  archiveCount: number;
  matchedCount: number;
  missingKeys: string[];
  mismatchedKeys: string[];
}

export interface DeleteColdDialogArchiveOptions {
  archiveRootDir?: string;
  env?: Record<string, string | undefined>;
  /**
   * Explicitly allows deleting segments under shadow mode ONLY when targeting
   * an isolated `archiveRootDir` override (never allows deleting the default or
   * env-configured shared production archive directory under shadow mode).
   */
  allowInShadowMode?: boolean;
}

export interface DeleteColdDialogArchiveResult {
  dialogId: string;
  deletedSegments: number;
  deletedFiles: number;
  skippedByShadowMode: boolean;
}

const SAFE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const SAFE_RUN_STAMP_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

export const DEFAULT_COLD_DIALOG_RETENTION_DAYS = 90;
export const MIN_COLD_DIALOG_RETENTION_DAYS = 7;
export const MAX_COLD_DIALOG_RETENTION_DAYS = 365;
export const MAX_COLD_DIALOG_ARCHIVE_UNCOMPRESSED_BYTES = 32 * 1024 * 1024; // 32 MiB bounded gunzip cap

function clampColdDialogRetentionDays(days: number): number {
  const wholeDays = Math.trunc(days);
  return Math.min(
    MAX_COLD_DIALOG_RETENTION_DAYS,
    Math.max(MIN_COLD_DIALOG_RETENTION_DAYS, wholeDays),
  );
}

function resolveMaxUncompressedBytes(overrideBytes?: number): number {
  if (
    typeof overrideBytes === "number" &&
    Number.isFinite(overrideBytes) &&
    overrideBytes > 0
  ) {
    return Math.trunc(overrideBytes);
  }
  return MAX_COLD_DIALOG_ARCHIVE_UNCOMPRESSED_BYTES;
}

function decompressArchiveSegment(
  gzBuf: Buffer,
  filePath: string,
  maxOutputLength: number,
): string {
  try {
    return gunzipSync(gzBuf, { maxOutputLength }).toString("utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    const message = error instanceof Error ? error.message : String(error);
    if (code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength/i.test(message)) {
      throw new Error(
        `COLD_DIALOG_ARCHIVE_TOO_LARGE: decompressed segment ${filePath} exceeds ${maxOutputLength} bytes limit`,
      );
    }
    throw new Error(
      `COLD_DIALOG_ARCHIVE_DECOMPRESS_FAILED: failed to decompress ${filePath}: ${message}`,
    );
  }
}

/**
 * Resolves the whole-dialog idle retention threshold (in days) shared by both
 * archive and prune passes so they never drift.
 *
 * Precedence: explicit `overrideDays` > `env.NOLO_COLD_DIALOG_RETENTION_DAYS` > 90d default.
 * Both explicit `overrideDays` and env values are clamped to integer days in [7, 365]
 * (invalid/non-positive values fall through/default to 90d) so a typo can never freeze
 * active conversations.
 */
export function resolveColdDialogRetentionDays(
  overrideDays?: number,
  env: Record<string, string | undefined> = process.env,
): number {
  if (typeof overrideDays === "number" && Number.isFinite(overrideDays) && overrideDays > 0) {
    return clampColdDialogRetentionDays(overrideDays);
  }
  const raw = env.NOLO_COLD_DIALOG_RETENTION_DAYS?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return DEFAULT_COLD_DIALOG_RETENTION_DAYS;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_COLD_DIALOG_RETENTION_DAYS;
  }
  return clampColdDialogRetentionDays(parsed);
}

export function sanitizeDialogIdForArchive(dialogId: string): string {
  const trimmed = typeof dialogId === "string" ? dialogId.trim() : "";
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("..") ||
    !SAFE_ID_PATTERN.test(trimmed)
  ) {
    throw new Error(`COLD_DIALOG_ARCHIVE_INVALID_ID: unsafe dialogId "${dialogId}"`);
  }
  return trimmed;
}

export function sanitizeRunStampForArchive(runStamp: string): string {
  const trimmed = typeof runStamp === "string" ? runStamp.trim() : "";
  if (!trimmed || trimmed.includes("..") || !SAFE_RUN_STAMP_PATTERN.test(trimmed)) {
    throw new Error(`COLD_DIALOG_ARCHIVE_INVALID_STAMP: unsafe runStamp "${runStamp}"`);
  }
  return trimmed;
}

export function resolveColdDialogArchiveRoot(overrideDir?: string): string {
  if (overrideDir && overrideDir.trim()) return path.resolve(overrideDir.trim());
  const envDir = process.env.NOLO_COLD_DIALOG_ARCHIVE_DIR?.trim();
  if (envDir) return path.resolve(envDir);
  const dbPath = process.env.NOLO_DB_PATH?.trim();
  if (dbPath) return path.join(path.dirname(path.resolve(dbPath)), "cold-dialog-archives");
  return path.resolve(process.cwd(), "data", "cold-dialog-archives");
}

export function dialogArchiveShardDir(archiveRoot: string, dialogId: string): string {
  const safeId = sanitizeDialogIdForArchive(dialogId);
  const shard2 = safeId.slice(0, 2).toLowerCase().padEnd(2, "_");
  return path.join(path.resolve(archiveRoot), "dialog-msg", shard2);
}

function compareKeyAsc(a: ColdDialogArchiveRecord, b: ColdDialogArchiveRecord): number {
  if (a.key < b.key) return -1;
  if (a.key > b.key) return 1;
  return 0;
}

function parseNdjsonLines(text: string, filePath: string): ColdDialogArchiveRecord[] {
  const records: ColdDialogArchiveRecord[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new Error(
        `COLD_DIALOG_ARCHIVE_PARSE_ERROR: invalid JSON on line ${i + 1} of ${filePath}: ${String(error)}`,
      );
    }
    if (!parsed || typeof parsed !== "object" || typeof (parsed as any).key !== "string") {
      throw new Error(
        `COLD_DIALOG_ARCHIVE_PARSE_ERROR: missing string key on line ${i + 1} of ${filePath}`,
      );
    }
    records.push({
      key: (parsed as { key: string }).key,
      value: (parsed as { value: unknown }).value,
    });
  }
  return records;
}

export function writeDialogColdArchiveSegment(
  input: WriteDialogColdArchiveInput,
): WrittenDialogColdArchiveSegment {
  const safeId = sanitizeDialogIdForArchive(input.dialogId);
  const safeStamp = sanitizeRunStampForArchive(input.runStamp);
  if (input.entries.length === 0) {
    throw new Error(`COLD_DIALOG_ARCHIVE_EMPTY: refusing to write empty segment for "${safeId}"`);
  }

  const maxOutputLength = resolveMaxUncompressedBytes(input.maxUncompressedBytes);
  const sorted = [...input.entries].sort(compareKeyAsc);
  const lines = sorted.map((entry) => JSON.stringify({ key: entry.key, value: entry.value }));
  const ndjson = `${lines.join("\n")}\n`;
  const rawBuf = Buffer.from(ndjson, "utf8");
  if (rawBuf.byteLength > maxOutputLength) {
    throw new Error(
      `COLD_DIALOG_ARCHIVE_TOO_LARGE: raw segment for "${safeId}" (${rawBuf.byteLength} bytes) exceeds ${maxOutputLength} bytes limit`,
    );
  }
  const gzBuf = gzipSync(rawBuf, { level: 6 });
  const expectedSha = createHash("sha256").update(gzBuf).digest("hex");

  const shardDir = dialogArchiveShardDir(input.archiveRoot, safeId);
  mkdirSync(shardDir, { recursive: true });

  const fileName = `${safeId}.${safeStamp}.jsonl.gz`;
  const filePath = path.join(shardDir, fileName);
  const sha256Path = `${filePath}.sha256`;

  if (existsSync(filePath)) {
    throw new Error(
      `COLD_DIALOG_ARCHIVE_EXISTS: refusing to overwrite append-only archive ${filePath}`,
    );
  }

  const tmpSuffix = `.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString("hex")}`;
  const tmpFilePath = `${filePath}${tmpSuffix}`;
  const tmpSha256Path = `${sha256Path}${tmpSuffix}`;
  let sha256Published = false;

  try {
    writeFileSync(tmpFilePath, gzBuf, { mode: 0o600 });

    // Read-back SHA-256 + bounded structural decompression verification on staged file
    const diskBuf = readFileSync(tmpFilePath);
    const readBackSha = createHash("sha256").update(diskBuf).digest("hex");
    if (readBackSha !== expectedSha) {
      throw new Error(`COLD_DIALOG_ARCHIVE_VERIFY_FAILED: SHA-256 mismatch on ${tmpFilePath}`);
    }
    const decoded = parseNdjsonLines(
      decompressArchiveSegment(diskBuf, tmpFilePath, maxOutputLength),
      tmpFilePath,
    );
    if (
      decoded.length !== sorted.length ||
      decoded[0]?.key !== sorted[0]?.key ||
      decoded[decoded.length - 1]?.key !== sorted[sorted.length - 1]?.key
    ) {
      throw new Error(
        `COLD_DIALOG_ARCHIVE_VERIFY_FAILED: record parity mismatch on ${tmpFilePath} (expected=${sorted.length}, actual=${decoded.length})`,
      );
    }

    writeFileSync(tmpSha256Path, `${expectedSha}  ${fileName}\n`, { mode: 0o600 });
    chmodSync(tmpFilePath, 0o444);
    chmodSync(tmpSha256Path, 0o444);

    // Publish companion .sha256 before .jsonl.gz so readers (which discover only
    // *.jsonl.gz) never observe a segment missing its checksum, and retries are
    // never blocked by an orphan read-only .jsonl.gz.
    renameSync(tmpSha256Path, sha256Path);
    sha256Published = true;
    renameSync(tmpFilePath, filePath);
  } catch (error) {
    try {
      rmSync(tmpFilePath, { force: true });
    } catch {}
    try {
      rmSync(tmpSha256Path, { force: true });
    } catch {}
    if (sha256Published && !existsSync(filePath)) {
      try {
        rmSync(sha256Path, { force: true });
      } catch {}
    }
    throw error;
  }

  invalidateColdDialogArchiveCache(input.archiveRoot, safeId);

  return {
    dialogId: safeId,
    filePath,
    sha256Path,
    recordCount: sorted.length,
    rawBytes: rawBuf.byteLength,
    gzipBytes: gzBuf.byteLength,
    sha256: expectedSha,
  };
}

function matchesDialogSegmentFile(name: string, safeId: string, suffix: string): boolean {
  const prefix = `${safeId}.`;
  if (!name.startsWith(prefix) || !name.endsWith(suffix)) return false;
  const runStamp = name.slice(prefix.length, name.length - suffix.length);
  return runStamp.length > 0 && !runStamp.includes(".");
}

export function listDialogColdArchiveSegments(archiveRoot: string, dialogId: string): string[] {
  const safeId = sanitizeDialogIdForArchive(dialogId);
  const shardDir = dialogArchiveShardDir(archiveRoot, safeId);
  if (!existsSync(shardDir)) return [];

  const suffix = ".jsonl.gz";
  return readdirSync(shardDir)
    .filter((name) => matchesDialogSegmentFile(name, safeId, suffix))
    .sort()
    .map((name) => path.join(shardDir, name));
}

export function readDialogColdArchiveMessages(
  archiveRoot: string,
  dialogId: string,
  options: { verifySha256?: boolean; bypassCache?: boolean; maxUncompressedBytes?: number } = {},
): ColdDialogArchiveRecord[] {
  const safeId = sanitizeDialogIdForArchive(dialogId);
  const verifySha256 = options.verifySha256 !== false;
  const maxOutputLength = resolveMaxUncompressedBytes(options.maxUncompressedBytes);
  const useCache =
    verifySha256 &&
    options.bypassCache !== true &&
    options.maxUncompressedBytes === undefined &&
    coldArchiveCacheMaxBytes > 0;
  const segments = listDialogColdArchiveSegments(archiveRoot, safeId);
  if (segments.length === 0) {
    invalidateColdDialogArchiveCache(archiveRoot, safeId);
    return [];
  }

  const cacheKey = useCache ? makeColdArchiveCacheKey(archiveRoot, safeId) : "";
  const fingerprint = useCache ? buildSegmentsFingerprint(segments) : null;
  if (useCache && fingerprint !== null) {
    const cached = coldArchiveLru.get(cacheKey);
    if (cached && cached.fingerprint === fingerprint) {
      coldArchiveLru.delete(cacheKey);
      coldArchiveLru.set(cacheKey, cached);
      coldArchiveLruHits += 1;
      return cloneArchiveRecords(cached.records);
    }
    coldArchiveLruMisses += 1;
  }

  const merged = new Map<string, unknown>();
  let totalRawTextBytes = 0;
  for (const segmentPath of segments) {
    const gzBuf = readFileSync(segmentPath);
    if (verifySha256) {
      const shaPath = `${segmentPath}.sha256`;
      if (!existsSync(shaPath)) {
        throw new Error(`COLD_DIALOG_ARCHIVE_CORRUPT: missing companion checksum ${shaPath}`);
      }
      const expectedSha = readFileSync(shaPath, "utf8").trim().split(/\s+/)[0] ?? "";
      const actualSha = createHash("sha256").update(gzBuf).digest("hex");
      if (!expectedSha || actualSha !== expectedSha) {
        throw new Error(
          `COLD_DIALOG_ARCHIVE_CORRUPT: SHA-256 mismatch on ${segmentPath} (expected=${expectedSha}, actual=${actualSha})`,
        );
      }
    }
    const text = decompressArchiveSegment(gzBuf, segmentPath, maxOutputLength);
    totalRawTextBytes += Buffer.byteLength(text, "utf8");
    const records = parseNdjsonLines(text, segmentPath);
    for (const rec of records) {
      merged.set(rec.key, rec.value);
    }
  }

  const sorted = Array.from(merged.entries())
    .map(([key, value]) => ({ key, value }))
    .sort(compareKeyAsc);

  if (useCache && fingerprint !== null) {
    putColdArchiveCacheEntry(cacheKey, {
      fingerprint,
      records: sorted,
      approxBytes: Math.max(256, totalRawTextBytes * 2),
    });
  }

  return cloneArchiveRecords(sorted);
}

export function verifyDialogColdArchiveParity(
  archiveRoot: string,
  dialogId: string,
  expectedEntries: ReadonlyArray<ColdDialogArchiveRecord>,
): ColdDialogArchiveParityResult {
  const archived = readDialogColdArchiveMessages(archiveRoot, dialogId, {
    verifySha256: true,
    bypassCache: true,
  });
  const archiveByKey = new Map<string, string>();
  for (const rec of archived) {
    archiveByKey.set(rec.key, JSON.stringify(rec.value));
  }

  const missingKeys: string[] = [];
  const mismatchedKeys: string[] = [];
  let matchedCount = 0;

  for (const expected of expectedEntries) {
    const actualJson = archiveByKey.get(expected.key);
    if (actualJson === undefined) {
      missingKeys.push(expected.key);
      continue;
    }
    const expectedJson = JSON.stringify(expected.value);
    if (actualJson !== expectedJson) {
      mismatchedKeys.push(expected.key);
      continue;
    }
    matchedCount += 1;
  }

  return {
    ok: missingKeys.length === 0 && mismatchedKeys.length === 0,
    dialogId,
    expectedCount: expectedEntries.length,
    archiveCount: archived.length,
    matchedCount,
    missingKeys,
    mismatchedKeys,
  };
}

function safeUnlinkArchiveFile(filePath: string): boolean {
  try {
    unlinkSync(filePath);
    return true;
  } catch (err: any) {
    if (err?.code === "ENOENT") return false;
    if (err?.code === "EACCES" || err?.code === "EPERM") {
      try {
        chmodSync(filePath, 0o600);
        unlinkSync(filePath);
        return true;
      } catch (retryErr: any) {
        if (retryErr?.code === "ENOENT") return false;
        throw retryErr;
      }
    }
    throw err;
  }
}

/**
 * Privacy-compliance deletion for Carrier 5 per-dialog cold archive segments.
 *
 * Safety invariants:
 *   1. Strict `dialogId` validation + shard containment check (no path traversal).
 *   2. Shadow-mode hard gate: refuses to delete shared production archive files
 *      when `isShadowModeEnabled()` is true (fail-safe no-op unless targeting an
 *      explicit isolated `archiveRootDir` with `allowInShadowMode: true`).
 *   3. Idempotent: removes `<dialogId>.*.jsonl.gz` and companion `.sha256` files,
 *      returning deletion counts without failing if files/dirs are already absent.
 */
export function deleteColdDialogArchiveSegments(
  dialogId: string,
  options: DeleteColdDialogArchiveOptions = {},
): DeleteColdDialogArchiveResult {
  const safeId = sanitizeDialogIdForArchive(dialogId);
  const env = options.env ?? process.env;
  const hasExplicitArchiveRoot = Boolean(
    options.archiveRootDir && options.archiveRootDir.trim(),
  );

  if (
    isShadowModeEnabled(env) &&
    !(options.allowInShadowMode === true && hasExplicitArchiveRoot)
  ) {
    return {
      dialogId: safeId,
      deletedSegments: 0,
      deletedFiles: 0,
      skippedByShadowMode: true,
    };
  }

  const archiveRoot = resolveColdDialogArchiveRoot(options.archiveRootDir);
  const shardDir = dialogArchiveShardDir(archiveRoot, safeId);
  if (!existsSync(shardDir)) {
    return {
      dialogId: safeId,
      deletedSegments: 0,
      deletedFiles: 0,
      skippedByShadowMode: false,
    };
  }

  const resolvedShardDir = path.resolve(shardDir);
  const gzSuffix = ".jsonl.gz";
  const shaSuffix = ".jsonl.gz.sha256";

  const entries = readdirSync(resolvedShardDir);
  let deletedSegments = 0;
  let deletedFiles = 0;

  for (const name of entries) {
    const isSegment = matchesDialogSegmentFile(name, safeId, gzSuffix);
    const isChecksum = matchesDialogSegmentFile(name, safeId, shaSuffix);
    if (!isSegment && !isChecksum) continue;

    const targetPath = path.resolve(resolvedShardDir, name);
    if (!targetPath.startsWith(`${resolvedShardDir}${path.sep}`)) continue;

    if (safeUnlinkArchiveFile(targetPath)) {
      deletedFiles += 1;
      if (isSegment) deletedSegments += 1;
    }
  }

  invalidateColdDialogArchiveCache(archiveRoot, safeId);

  return {
    dialogId: safeId,
    deletedSegments,
    deletedFiles,
    skippedByShadowMode: false,
  };
}
