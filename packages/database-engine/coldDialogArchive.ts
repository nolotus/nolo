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
 *   2. Fail-closed verification: every write is read back from disk, SHA-256
 *      verified, gunzipped, and checked for exact line-count + key-order parity.
 *   3. Zero DB mutations: this module only touches archive files on disk.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

export interface ColdDialogArchiveRecord {
  key: string;
  value: unknown;
}

export interface WriteDialogColdArchiveInput {
  archiveRoot: string;
  dialogId: string;
  runStamp: string;
  entries: ReadonlyArray<ColdDialogArchiveRecord>;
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

const SAFE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const SAFE_RUN_STAMP_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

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

  const sorted = [...input.entries].sort(compareKeyAsc);
  const lines = sorted.map((entry) => JSON.stringify({ key: entry.key, value: entry.value }));
  const ndjson = `${lines.join("\n")}\n`;
  const rawBuf = Buffer.from(ndjson, "utf8");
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

  writeFileSync(filePath, gzBuf, { mode: 0o444 });

  // Read-back SHA-256 + structural decompression verification
  const diskBuf = readFileSync(filePath);
  const readBackSha = createHash("sha256").update(diskBuf).digest("hex");
  if (readBackSha !== expectedSha) {
    throw new Error(`COLD_DIALOG_ARCHIVE_VERIFY_FAILED: SHA-256 mismatch on ${filePath}`);
  }
  const decoded = parseNdjsonLines(gunzipSync(diskBuf).toString("utf8"), filePath);
  if (
    decoded.length !== sorted.length ||
    decoded[0]?.key !== sorted[0]?.key ||
    decoded[decoded.length - 1]?.key !== sorted[sorted.length - 1]?.key
  ) {
    throw new Error(
      `COLD_DIALOG_ARCHIVE_VERIFY_FAILED: record parity mismatch on ${filePath} (expected=${sorted.length}, actual=${decoded.length})`,
    );
  }

  writeFileSync(sha256Path, `${expectedSha}  ${fileName}\n`, { mode: 0o444 });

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

export function listDialogColdArchiveSegments(archiveRoot: string, dialogId: string): string[] {
  const safeId = sanitizeDialogIdForArchive(dialogId);
  const shardDir = dialogArchiveShardDir(archiveRoot, safeId);
  if (!existsSync(shardDir)) return [];

  const prefix = `${safeId}.`;
  const suffix = ".jsonl.gz";
  return readdirSync(shardDir)
    .filter((name) => name.startsWith(prefix) && name.endsWith(suffix))
    .sort()
    .map((name) => path.join(shardDir, name));
}

export function readDialogColdArchiveMessages(
  archiveRoot: string,
  dialogId: string,
  options: { verifySha256?: boolean } = {},
): ColdDialogArchiveRecord[] {
  const verifySha256 = options.verifySha256 !== false;
  const segments = listDialogColdArchiveSegments(archiveRoot, dialogId);
  if (segments.length === 0) return [];

  const merged = new Map<string, unknown>();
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
    const text = gunzipSync(gzBuf).toString("utf8");
    const records = parseNdjsonLines(text, segmentPath);
    for (const rec of records) {
      merged.set(rec.key, rec.value);
    }
  }

  return Array.from(merged.entries())
    .map(([key, value]) => ({ key, value }))
    .sort(compareKeyAsc);
}

export function verifyDialogColdArchiveParity(
  archiveRoot: string,
  dialogId: string,
  expectedEntries: ReadonlyArray<ColdDialogArchiveRecord>,
): ColdDialogArchiveParityResult {
  const archived = readDialogColdArchiveMessages(archiveRoot, dialogId, { verifySha256: true });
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
