/**
 * Pure TypeScript read-only LevelDB → SQLite migrator (zero native dependencies).
 *
 * Why pure TS: CLI binaries ship without `classic-level` native `.node` addons,
 * yet users upgrading from any older LevelDB-backed CLI version (even months or
 * years later, skipping intermediate releases) must seamlessly keep their local
 * dialogs, agents, memories, and settings.
 *
 * Reads LevelDB's stable on-disk format directly:
 *   CURRENT → MANIFEST-NNNNNN → active .ldb/.sst SSTables (with Snappy) + .log WAL
 * Resolves the highest sequence number per user key (honoring tombstones),
 * writes all surviving entries into a temporary 8192-page WITHOUT ROWID + NLZ1
 * SQLite database under an exclusive `${sqliteDbPath}.lock`, atomically renames
 * it into place, and cleans stale WAL/SHM sidecars post-rename. The original
 * LevelDB directory is left untouched as a backup.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { acquireExclusiveLock, releaseExclusiveLock } from "./sqliteAuthorityStore";
import {
  compressNlz1IfBeneficial,
  DEFAULT_NLZ1_MIN_BYTES,
  isNlz1Blob,
} from "./zstdCodec";

const LOG_BLOCK_SIZE = 32768;
const LOG_HEADER_SIZE = 7;
const SSTABLE_FOOTER_SIZE = 48;
const SSTABLE_MAGIC_LO = 0x8b80fb57;
const SSTABLE_MAGIC_HI = 0xdb477524;
const MIGRATION_BATCH_SIZE = 1000;
const MIGRATOR_PAGE_SIZE = 8192;

const CREATE_KV_STORE_WITHOUT_ROWID_SQL = `
  CREATE TABLE IF NOT EXISTS kv_store (
    key TEXT PRIMARY KEY NOT NULL,
    value BLOB NOT NULL
  ) WITHOUT ROWID
`;

const textDecoder = new TextDecoder("utf-8");
const fatalTextDecoder = new TextDecoder("utf-8", { fatal: true });

function readVarint32(buf: Uint8Array, offset: number): [number, number] {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++]!;
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [result >>> 0, pos];
    shift += 7;
    if (shift >= 35) throw new Error("Corrupted LevelDB varint32");
  }
  throw new Error("Truncated LevelDB varint32");
}

function readVarint64(buf: Uint8Array, offset: number): [bigint, number] {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++]!;
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [result, pos];
    shift += 7n;
    if (shift >= 70n) throw new Error("Corrupted LevelDB varint64");
  }
  throw new Error("Truncated LevelDB varint64");
}

function readLengthPrefixedSlice(buf: Uint8Array, offset: number): [Uint8Array, number] {
  const [len, next] = readVarint32(buf, offset);
  const end = next + len;
  if (end > buf.length) throw new Error("Truncated LevelDB length-prefixed slice");
  return [buf.subarray(next, end), end];
}

function readUint32LE(buf: Uint8Array, offset: number): number {
  return (
    (buf[offset]! |
      (buf[offset + 1]! << 8) |
      (buf[offset + 2]! << 16) |
      (buf[offset + 3]! << 24)) >>>
    0
  );
}

function readUint64LE(buf: Uint8Array, offset: number): bigint {
  const lo = BigInt(readUint32LE(buf, offset));
  const hi = BigInt(readUint32LE(buf, offset + 4));
  return lo | (hi << 32n);
}

/** Pure JS Snappy decompressor (RFC/Snappy framing-free raw block format used by LevelDB). */
export function uncompressSnappy(input: Uint8Array): Uint8Array {
  const [uncompressedLen, startPos] = readVarint32(input, 0);
  const out = new Uint8Array(uncompressedLen);
  let inPos = startPos;
  let outPos = 0;

  while (inPos < input.length) {
    const tag = input[inPos++]!;
    const tagType = tag & 0x03;
    if (tagType === 0) {
      // Literal
      let len = (tag >>> 2) + 1;
      if (len > 60) {
        const extraBytes = len - 60;
        if (inPos + extraBytes > input.length) {
          throw new Error("Corrupted Snappy literal length");
        }
        len = 0;
        for (let i = 0; i < extraBytes; i++) {
          len |= input[inPos++]! << (i * 8);
        }
        len = (len >>> 0) + 1;
      }
      if (len <= 0 || inPos + len > input.length || outPos + len > uncompressedLen) {
        throw new Error("Corrupted Snappy literal");
      }
      out.set(input.subarray(inPos, inPos + len), outPos);
      inPos += len;
      outPos += len;
    } else {
      let length: number;
      let offset: number;
      if (tagType === 1) {
        if (inPos >= input.length) {
          throw new Error("Truncated Snappy copy1");
        }
        length = ((tag >>> 2) & 0x07) + 4;
        offset = ((tag & 0xe0) << 3) | input[inPos++]!;
      } else if (tagType === 2) {
        if (inPos + 2 > input.length) {
          throw new Error("Truncated Snappy copy2");
        }
        length = (tag >>> 2) + 1;
        offset = input[inPos++]! | (input[inPos++]! << 8);
      } else {
        if (inPos + 4 > input.length) {
          throw new Error("Truncated Snappy copy4");
        }
        length = (tag >>> 2) + 1;
        offset = readUint32LE(input, inPos);
        inPos += 4;
      }
      if (offset === 0 || offset > outPos || outPos + length > uncompressedLen) {
        throw new Error("Corrupted Snappy copy");
      }
      // Byte-by-byte copy handles overlapping RLE copies (offset < length).
      for (let i = 0; i < length; i++) {
        out[outPos] = out[outPos - offset]!;
        outPos++;
      }
    }
  }

  if (outPos !== uncompressedLen) {
    throw new Error(`Snappy length mismatch: expected ${uncompressedLen}, got ${outPos}`);
  }
  return out;
}

/** Read logical records from a LevelDB log file (MANIFEST or *.log WAL). */
function readLogRecords(data: Uint8Array): Uint8Array[] {
  const records: Uint8Array[] = [];
  let offset = 0;
  let fragments: Uint8Array[] = [];

  while (offset < data.length) {
    const blockRem = LOG_BLOCK_SIZE - (offset % LOG_BLOCK_SIZE);
    if (blockRem < LOG_HEADER_SIZE) {
      offset += blockRem;
      continue;
    }
    if (offset + LOG_HEADER_SIZE > data.length) break;

    const length = data[offset + 4]! | (data[offset + 5]! << 8);
    const type = data[offset + 6]!;
    if (type === 0) {
      fragments = [];
      if (length === 0) {
        // Zero-padded trailer at end of block or preallocated log.
        offset += blockRem;
        continue;
      }
      throw new Error("Corrupted LevelDB log record type 0 with non-zero length");
    }
    const payloadStart = offset + LOG_HEADER_SIZE;
    const payloadEnd = payloadStart + length;
    if (payloadEnd > data.length || payloadEnd > offset + blockRem) {
      throw new Error("Corrupted LevelDB log record exceeds block or file bounds");
    }

    const payload = data.subarray(payloadStart, payloadEnd);
    offset = payloadEnd;

    if (type === 1) {
      // FULL
      fragments = [];
      records.push(payload);
    } else if (type === 2) {
      // FIRST
      fragments = [payload];
    } else if (type === 3) {
      // MIDDLE
      if (fragments.length > 0) fragments.push(payload);
    } else if (type === 4) {
      // LAST
      if (fragments.length > 0) {
        fragments.push(payload);
        const total = fragments.reduce((acc, f) => acc + f.length, 0);
        const merged = new Uint8Array(total);
        let pos = 0;
        for (const f of fragments) {
          merged.set(f, pos);
          pos += f.length;
        }
        records.push(merged);
        fragments = [];
      }
    }
  }

  return records;
}

type ManifestState = {
  logNumber: bigint;
  prevLogNumber: bigint;
  activeFiles: Set<bigint>;
};

function parseManifest(manifestData: Uint8Array): ManifestState {
  let logNumber = 0n;
  let prevLogNumber = 0n;
  const activeFiles = new Set<bigint>();

  for (const record of readLogRecords(manifestData)) {
    let pos = 0;
    while (pos < record.length) {
      const [tag, afterTag] = readVarint32(record, pos);
      pos = afterTag;
      switch (tag) {
        case 1: {
          // Comparator
          const [, next] = readLengthPrefixedSlice(record, pos);
          pos = next;
          break;
        }
        case 2: {
          // LogNumber
          const [val, next] = readVarint64(record, pos);
          logNumber = val;
          pos = next;
          break;
        }
        case 3:
        case 4: {
          // NextFileNumber / LastSequence
          const [, next] = readVarint64(record, pos);
          pos = next;
          break;
        }
        case 5: {
          // CompactPointer: level + internal key
          const [, afterLevel] = readVarint32(record, pos);
          const [, next] = readLengthPrefixedSlice(record, afterLevel);
          pos = next;
          break;
        }
        case 6: {
          // DeletedFile: level + fileNumber
          const [, afterLevel] = readVarint32(record, pos);
          const [fileNum, next] = readVarint64(record, afterLevel);
          activeFiles.delete(fileNum);
          pos = next;
          break;
        }
        case 7: {
          // NewFile: level + fileNumber + fileSize + smallest + largest
          const [, afterLevel] = readVarint32(record, pos);
          const [fileNum, afterNum] = readVarint64(record, afterLevel);
          const [, afterSize] = readVarint64(record, afterNum);
          const [, afterSmallest] = readLengthPrefixedSlice(record, afterSize);
          const [, next] = readLengthPrefixedSlice(record, afterSmallest);
          activeFiles.add(fileNum);
          pos = next;
          break;
        }
        case 9: {
          // PrevLogNumber
          const [val, next] = readVarint64(record, pos);
          prevLogNumber = val;
          pos = next;
          break;
        }
        default:
          // Unknown/future tag: stop parsing this record safely.
          pos = record.length;
          break;
      }
    }
  }

  return { logNumber, prevLogNumber, activeFiles };
}

function readBlockHandle(buf: Uint8Array, offset: number): { offset: number; size: number; next: number } {
  const [blockOffset, afterOffset] = readVarint64(buf, offset);
  const [blockSize, next] = readVarint64(buf, afterOffset);
  return { offset: Number(blockOffset), size: Number(blockSize), next };
}

function readSstableBlock(fileData: Uint8Array, offset: number, size: number): Uint8Array {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(size) ||
    offset < 0 ||
    size < 0 ||
    offset + size + 5 > fileData.length
  ) {
    throw new Error(`Corrupted LevelDB SSTable block bounds (offset=${offset}, size=${size}, fileLen=${fileData.length})`);
  }
  const raw = fileData.subarray(offset, offset + size);
  const compressionType = fileData[offset + size]!;
  if (compressionType === 0) return raw;
  if (compressionType === 1) return uncompressSnappy(raw);
  throw new Error(`Unsupported LevelDB SSTable compression type: ${compressionType}`);
}

function iterateBlockEntries(block: Uint8Array): Array<{ key: Uint8Array; value: Uint8Array }> {
  if (block.length < 4) {
    throw new Error("Corrupted LevelDB SSTable block: shorter than restart count");
  }
  const numRestarts = readUint32LE(block, block.length - 4);
  const restartBytes = (numRestarts + 1) * 4;
  if (!Number.isSafeInteger(restartBytes) || restartBytes > block.length) {
    throw new Error("Corrupted LevelDB SSTable block: invalid restart count");
  }
  const limit = block.length - restartBytes;

  const entries: Array<{ key: Uint8Array; value: Uint8Array }> = [];
  let pos = 0;
  let prevKey = new Uint8Array(0);

  while (pos < limit) {
    const [shared, p1] = readVarint32(block, pos);
    const [nonShared, p2] = readVarint32(block, p1);
    const [valueLen, p3] = readVarint32(block, p2);
    const keyEnd = p3 + nonShared;
    const valEnd = keyEnd + valueLen;
    if (p3 > limit || keyEnd > limit || valEnd > limit) {
      throw new Error("Corrupted LevelDB SSTable block entry bounds");
    }
    if (shared > prevKey.length) {
      throw new Error("Corrupted LevelDB SSTable shared key prefix length");
    }
    const keyDelta = block.subarray(p3, keyEnd);
    const value = block.subarray(keyEnd, valEnd);
    pos = valEnd;

    const fullKey = new Uint8Array(shared + nonShared);
    if (shared > 0) fullKey.set(prevKey.subarray(0, shared), 0);
    fullKey.set(keyDelta, shared);
    prevKey = fullKey;
    entries.push({ key: fullKey, value });
  }

  return entries;
}

type VersionedEntry = {
  seq: bigint;
  type: number; // 1 = Value, 0 = Deletion
  value?: string;
};

function recordVersionedEntry(
  merged: Map<string, VersionedEntry>,
  userKeyBytes: Uint8Array,
  seq: bigint,
  type: number,
  valueBytes?: Uint8Array,
) {
  const key = textDecoder.decode(userKeyBytes);
  const existing = merged.get(key);
  if (existing && existing.seq >= seq) return;
  merged.set(key, {
    seq,
    type,
    value: type === 1 && valueBytes ? textDecoder.decode(valueBytes) : undefined,
  });
}

function readSstableIntoMap(fileData: Uint8Array, merged: Map<string, VersionedEntry>) {
  if (fileData.length < SSTABLE_FOOTER_SIZE) return;
  const footerStart = fileData.length - SSTABLE_FOOTER_SIZE;
  const magicLo = readUint32LE(fileData, fileData.length - 8);
  const magicHi = readUint32LE(fileData, fileData.length - 4);
  if (magicLo !== SSTABLE_MAGIC_LO || magicHi !== SSTABLE_MAGIC_HI) {
    throw new Error("Invalid LevelDB SSTable magic bytes");
  }

  const metaHandle = readBlockHandle(fileData, footerStart);
  const indexHandle = readBlockHandle(fileData, metaHandle.next);
  const indexBlock = readSstableBlock(fileData, indexHandle.offset, indexHandle.size);

  for (const indexEntry of iterateBlockEntries(indexBlock)) {
    const dataHandle = readBlockHandle(indexEntry.value, 0);
    const dataBlock = readSstableBlock(fileData, dataHandle.offset, dataHandle.size);
    for (const entry of iterateBlockEntries(dataBlock)) {
      if (entry.key.length < 8) continue;
      const userKey = entry.key.subarray(0, entry.key.length - 8);
      const tag = readUint64LE(entry.key, entry.key.length - 8);
      const type = Number(tag & 0xffn);
      const seq = tag >> 8n;
      recordVersionedEntry(merged, userKey, seq, type, entry.value);
    }
  }
}

function readWalLogIntoMap(fileData: Uint8Array, merged: Map<string, VersionedEntry>) {
  for (const record of readLogRecords(fileData)) {
    if (record.length < 12) continue;
    let seq = readUint64LE(record, 0);
    const count = readUint32LE(record, 8);
    let pos = 12;
    for (let i = 0; i < count && pos < record.length; i++) {
      const type = record[pos++]!;
      if (type === 1) {
        const [keyBytes, p1] = readLengthPrefixedSlice(record, pos);
        const [valBytes, p2] = readLengthPrefixedSlice(record, p1);
        pos = p2;
        recordVersionedEntry(merged, keyBytes, seq, 1, valBytes);
      } else if (type === 0) {
        const [keyBytes, p1] = readLengthPrefixedSlice(record, pos);
        pos = p1;
        recordVersionedEntry(merged, keyBytes, seq, 0);
      } else {
        break;
      }
      seq += 1n;
    }
  }
}

/**
 * Read all surviving key/value pairs from a LevelDB directory without any
 * native addon. Values are returned as raw UTF-8 strings (as stored by LevelDB).
 */
export function readAllLevelDbEntries(levelDbDir: string): Map<string, string> {
  const currentPath = path.join(levelDbDir, "CURRENT");
  if (!fs.existsSync(currentPath)) {
    return new Map();
  }
  const manifestName = fs.readFileSync(currentPath, "utf8").trim();
  if (!/^MANIFEST-[0-9]+$/.test(manifestName)) {
    throw new Error(`Corrupted LevelDB CURRENT manifest filename: ${JSON.stringify(manifestName)}`);
  }
  const manifestPath = path.join(levelDbDir, manifestName);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`LevelDB manifest not found: ${manifestPath}`);
  }

  const manifest = parseManifest(fs.readFileSync(manifestPath));
  const merged = new Map<string, VersionedEntry>();

  // 1. Read all active SSTables (.ldb or .sst).
  for (const fileNum of manifest.activeFiles) {
    const padded = fileNum.toString().padStart(6, "0");
    const ldbPath = path.join(levelDbDir, `${padded}.ldb`);
    const sstPath = path.join(levelDbDir, `${padded}.sst`);
    const tablePath = fs.existsSync(ldbPath) ? ldbPath : fs.existsSync(sstPath) ? sstPath : null;
    if (!tablePath) {
      throw new Error(`LevelDB SSTable missing: ${ldbPath}`);
    }
    readSstableIntoMap(fs.readFileSync(tablePath), merged);
  }

  // 2. Read active WAL .log files (fileNumber >= logNumber or === prevLogNumber).
  const logFiles: Array<{ num: bigint; fullPath: string }> = [];
  for (const entry of fs.readdirSync(levelDbDir)) {
    const match = /^(\d+)\.log$/.exec(entry);
    if (!match) continue;
    const num = BigInt(match[1]!);
    if (num >= manifest.logNumber || (manifest.prevLogNumber > 0n && num === manifest.prevLogNumber)) {
      logFiles.push({ num, fullPath: path.join(levelDbDir, entry) });
    }
  }
  logFiles.sort((a, b) => (a.num < b.num ? -1 : a.num > b.num ? 1 : 0));
  for (const lf of logFiles) {
    readWalLogIntoMap(fs.readFileSync(lf.fullPath), merged);
  }

  // 3. Emit only live (non-deleted) entries.
  const live = new Map<string, string>();
  for (const [key, entry] of merged) {
    if (entry.type === 1 && entry.value !== undefined) {
      live.set(key, entry.value);
    }
  }
  return live;
}

export type LevelDbMigrationResult = {
  migrated: boolean;
  repacked?: boolean;
  entryCount: number;
  skippedReason?: "sqlite-already-exists" | "no-legacy-leveldb";
};

export type SqliteRepackResult = {
  repacked: boolean;
  entryCount: number;
};

type StoredSqliteValue = string | Uint8Array;

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function assertLegacyLevelDbNotHeldByLiveOwner(legacyDir: string): void {
  const ownerPath = `${legacyDir}.owner`;
  let raw: string;
  try {
    raw = fs.readFileSync(ownerPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  let ownerPid: number | undefined;
  try {
    const parsed = JSON.parse(raw) as { pid?: unknown };
    if (typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0) {
      ownerPid = parsed.pid;
    }
  } catch {
    return;
  }
  if (ownerPid !== undefined && isProcessAlive(ownerPid)) {
    throw Object.assign(
      new Error(
        `Legacy LevelDB at ${legacyDir} is currently held by live process ${ownerPid} (${ownerPath}); refusing to migrate while open`,
      ),
      { code: "LEVEL_LOCKED", ownerPid, lockPath: ownerPath },
    );
  }
}

/**
 * Normalizes a raw LevelDB string or SQLite TEXT row so it is guaranteed to be valid JSON text:
 * - If `JSON.parse(rawValue)` succeeds, returns `rawValue` unchanged.
 * - Otherwise (legacy raw non-JSON string), wraps via `JSON.stringify(rawValue)`.
 */
export function normalizeLegacyJsonString(rawValue: string): string {
  try {
    JSON.parse(rawValue);
    return rawValue;
  } catch {
    return JSON.stringify(rawValue);
  }
}

function encodeNormalizedJsonForSqlite(
  normalizedJson: string,
  compressMinBytes = DEFAULT_NLZ1_MIN_BYTES,
): StoredSqliteValue {
  if (compressMinBytes > 0 && normalizedJson.length * 3 >= compressMinBytes) {
    const utf8 = Buffer.from(normalizedJson, "utf8");
    const compressed = compressNlz1IfBeneficial(utf8, compressMinBytes);
    if (compressed !== null) {
      return compressed;
    }
  }
  return normalizedJson;
}

/**
 * Encodes a value during LevelDB migration or legacy ROWID SQLite repack:
 * - For `string` inputs (LevelDB raw UTF-8 entries or SQLite `TEXT` rows), normalizes legacy
 *   unquoted strings via `normalizeLegacyJsonString` and applies `NLZ1` Zstd compression >= 512B.
 * - For `Uint8Array` (`BLOB`) inputs during SQLite repack:
 *   - `NLZ1`-prefixed BLOBs are preserved untouched.
 *   - Non-`NLZ1` BLOBs are decoded with `TextDecoder("utf-8", { fatal: true })` and checked via
 *     `JSON.parse`; if either fails (corrupted binary BLOB), the raw `Uint8Array` BLOB is written
 *     back untouched so `sqliteAuthorityStore` continues failing closed with `SQLITE_VALUE_CORRUPTED`.
 */
function encodeMigratedSqliteValue(
  rawOrStored: StoredSqliteValue,
  compressMinBytes = DEFAULT_NLZ1_MIN_BYTES,
): StoredSqliteValue {
  if (typeof rawOrStored === "string") {
    return encodeNormalizedJsonForSqlite(normalizeLegacyJsonString(rawOrStored), compressMinBytes);
  }
  if (isNlz1Blob(rawOrStored)) {
    return rawOrStored;
  }
  let decodedJson: string;
  try {
    decodedJson = fatalTextDecoder.decode(rawOrStored);
    JSON.parse(decodedJson);
  } catch {
    return rawOrStored;
  }
  if (compressMinBytes > 0 && rawOrStored.byteLength >= compressMinBytes) {
    const compressed = compressNlz1IfBeneficial(rawOrStored, compressMinBytes);
    if (compressed !== null) {
      return compressed;
    }
  }
  return decodedJson;
}

type TempSqliteWriter = {
  exec(sql: string): void;
  insertBatch(batch: Array<[string, StoredSqliteValue]>): void;
  close(): void;
};

async function openTempSqliteWriter(tempPath: string): Promise<TempSqliteWriter> {
  if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
    const { Database } = await import("bun:sqlite");
    const db = new Database(tempPath, { create: true });
    // page_size MUST be set before journal_mode and before first CREATE TABLE.
    db.exec(`PRAGMA page_size = ${MIGRATOR_PAGE_SIZE};`);
    db.exec("PRAGMA journal_mode = DELETE;");
    db.exec("PRAGMA synchronous = OFF;");
    db.exec(CREATE_KV_STORE_WITHOUT_ROWID_SQL);
    const insertStmt = db.query("INSERT OR REPLACE INTO kv_store (key, value) VALUES (?, ?)");
    const runBatch = db.transaction((batch: Array<[string, StoredSqliteValue]>) => {
      for (const [k, v] of batch) {
        insertStmt.run(k, v);
      }
    });
    return {
      exec(sql) {
        db.exec(sql);
      },
      insertBatch(batch) {
        runBatch(batch);
      },
      close() {
        db.close(true);
      },
    };
  }

  const nodeSqliteModule = "node:sqlite";
  let DatabaseSync: new (location: string) => {
    exec(sql: string): void;
    prepare(sql: string): { run(...params: (string | number | Uint8Array)[]): unknown };
    close(): void;
  };
  try {
    ({ DatabaseSync } = (await import(nodeSqliteModule)) as {
      DatabaseSync: typeof DatabaseSync;
    });
  } catch (error) {
    throw new Error(
      `Failed to load built-in "node:sqlite" (Node.js >= 22.13.0 or Bun is required; current runtime: ${process.version}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const db = new DatabaseSync(tempPath);
  db.exec(`PRAGMA page_size = ${MIGRATOR_PAGE_SIZE};`);
  db.exec("PRAGMA journal_mode = DELETE;");
  db.exec("PRAGMA synchronous = OFF;");
  db.exec(CREATE_KV_STORE_WITHOUT_ROWID_SQL);
  const insertStmt = db.prepare("INSERT OR REPLACE INTO kv_store (key, value) VALUES (?, ?)");
  return {
    exec(sql) {
      db.exec(sql);
    },
    insertBatch(batch) {
      db.exec("BEGIN");
      try {
        for (const [k, v] of batch) {
          insertStmt.run(k, v);
        }
        db.exec("COMMIT");
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Ignore rollback failure.
        }
        throw error;
      }
    },
    close() {
      db.close();
    },
  };
}

type SourceSqliteReader = {
  getTableSql(tableName: string): string | null;
  forEachKvRow(onRow: (row: { key: string; value: StoredSqliteValue }) => void): void;
  checkpointTruncate(): void;
  close(): void;
};

async function openSourceSqliteReader(sqliteDbPath: string): Promise<SourceSqliteReader> {
  if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") {
    const { Database } = await import("bun:sqlite");
    const db = new Database(sqliteDbPath);
    db.exec("PRAGMA busy_timeout = 5000;");
    return {
      getTableSql(tableName) {
        const row = db
          .query("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
          .get(tableName) as { sql?: string | null } | null | undefined;
        return typeof row?.sql === "string" ? row.sql : null;
      },
      forEachKvRow(onRow) {
        const stmt = db.prepare("SELECT key, value FROM kv_store");
        try {
          for (const row of stmt.iterate() as Iterable<{ key: string; value: StoredSqliteValue }>) {
            onRow(row);
          }
        } finally {
          stmt.finalize();
        }
      },
      checkpointTruncate() {
        try {
          db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        } catch {
          // Best-effort fold of WAL into main file before close.
        }
      },
      close() {
        db.close(false);
      },
    };
  }

  const nodeSqliteModule = "node:sqlite";
  let DatabaseSync: new (location: string) => {
    exec(sql: string): void;
    prepare(sql: string): {
      get(...params: string[]): unknown;
      iterate?: () => Iterable<unknown>;
      all: () => unknown[];
    };
    close(): void;
  };
  try {
    ({ DatabaseSync } = (await import(nodeSqliteModule)) as {
      DatabaseSync: typeof DatabaseSync;
    });
  } catch (error) {
    throw new Error(
      `Failed to load built-in "node:sqlite" (Node.js >= 22.13.0 or Bun is required; current runtime: ${process.version}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const db = new DatabaseSync(sqliteDbPath);
  db.exec("PRAGMA busy_timeout = 5000;");
  return {
    getTableSql(tableName) {
      const row = db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(tableName) as { sql?: string | null } | null | undefined;
      return typeof row?.sql === "string" ? row.sql : null;
    },
    forEachKvRow(onRow) {
      const stmt = db.prepare("SELECT key, value FROM kv_store");
      const rows =
        typeof stmt.iterate === "function"
          ? (stmt.iterate() as Iterable<{ key: string; value: StoredSqliteValue }>)
          : (stmt.all() as Array<{ key: string; value: StoredSqliteValue }>);
      for (const row of rows) {
        onRow(row);
      }
    },
    checkpointTruncate() {
      try {
        db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } catch {
        // Best-effort fold of WAL into main file before close.
      }
    },
    close() {
      db.close();
    },
  };
}

function createTempSqlitePath(sqliteDbPath: string, tag: "migrating" | "repacking"): string {
  return `${sqliteDbPath}.${tag}-${process.pid}-${Date.now()}-${crypto.randomUUID()}`;
}

function cleanupTempSqliteFiles(tempPath: string): void {
  for (const suffix of ["", "-journal", "-wal", "-shm"]) {
    try {
      fs.rmSync(`${tempPath}${suffix}`, { force: true });
    } catch {
      // Ignore cleanup error.
    }
  }
}

function removeStaleSqliteSidecars(sqliteDbPath: string): void {
  for (const suffix of ["-wal", "-shm"]) {
    try {
      fs.rmSync(`${sqliteDbPath}${suffix}`, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
  }
}

export type SqliteRepackHooks = {
  /** Optional rename hook for fault-injection tests (defaults to `fs.renameSync`). */
  renameSyncImpl?: (oldPath: string, newPath: string) => void;
  /** Optional callback invoked while holding `${sqliteDbPath}.lock` mid-repack for lock-holding verification. */
  onMidRepackUnderLock?: (lockPath: string) => void;
};

async function repackLegacyRowidSqliteUnderHeldLock(
  sqliteDbPath: string,
  heldLockPath: string,
  hooks?: SqliteRepackHooks,
): Promise<SqliteRepackResult> {
  if (!fs.existsSync(sqliteDbPath)) {
    return { repacked: false, entryCount: 0 };
  }

  let reader: SourceSqliteReader | undefined;
  let readerClosed = false;
  let writer: TempSqliteWriter | undefined;
  let writerClosed = false;
  const tempPath = createTempSqlitePath(sqliteDbPath, "repacking");
  const doRename = hooks?.renameSyncImpl ?? fs.renameSync;

  try {
    reader = await openSourceSqliteReader(sqliteDbPath);
    const tableSql = reader.getTableSql("kv_store");
    if (!tableSql || /\bWITHOUT\s+ROWID\b/i.test(tableSql)) {
      reader.close();
      readerClosed = true;
      return { repacked: false, entryCount: 0 };
    }

    hooks?.onMidRepackUnderLock?.(heldLockPath);

    writer = await openTempSqliteWriter(tempPath);
    const batch: Array<[string, StoredSqliteValue]> = [];
    let entryCount = 0;

    reader.forEachKvRow((row) => {
      batch.push([row.key, encodeMigratedSqliteValue(row.value)]);
      entryCount += 1;
      if (batch.length >= MIGRATION_BATCH_SIZE) {
        writer!.insertBatch(batch);
        batch.length = 0;
      }
    });
    if (batch.length > 0) {
      writer.insertBatch(batch);
      batch.length = 0;
    }

    writer.close();
    writerClosed = true;

    // Fold any pending -wal frames into sqliteDbPath BEFORE closing reader so even if
    // renameSync fails on Windows EPERM/EBUSY, zero WAL commits can ever be lost.
    reader.checkpointTruncate();
    reader.close();
    readerClosed = true;

    // Atomically replace sqliteDbPath FIRST; remove stale -wal/-shm sidecars ONLY AFTER rename succeeds!
    doRename(tempPath, sqliteDbPath);
    removeStaleSqliteSidecars(sqliteDbPath);
    return { repacked: true, entryCount };
  } catch (error) {
    if (writer && !writerClosed) {
      try {
        writer.close();
      } catch {
        // Ignore close error on rollback.
      }
    }
    if (reader && !readerClosed) {
      try {
        reader.close();
      } catch {
        // Ignore close error on rollback.
      }
    }
    cleanupTempSqliteFiles(tempPath);
    throw error;
  }
}

/**
 * Inspects an existing SQLite authority database and atomically repacks it if `kv_store`
 * was created without `WITHOUT ROWID` (e.g. by early alpha `5722e5963` migrations).
 *
 * - Fast O(1) no-op if `sqliteDbPath` does not exist or `kv_store` already specifies `WITHOUT ROWID`.
 * - Acquires and holds `${sqliteDbPath}.lock` across the entire read/repack + `PRAGMA wal_checkpoint(TRUNCATE)`
 *   + `fs.renameSync` + post-rename sidecar cleanup critical section (`LEVEL_LOCKED` if held by a live writer).
 * - Preserves corrupted non-`NLZ1` binary BLOBs untouched so `sqliteAuthorityStore` stays fail-closed.
 */
export async function repackLegacyRowidSqliteIfNeeded(
  sqliteDbPath: string,
  hooks?: SqliteRepackHooks,
): Promise<SqliteRepackResult> {
  if (!fs.existsSync(sqliteDbPath)) {
    return { repacked: false, entryCount: 0 };
  }
  const heldLockPath = acquireExclusiveLock(sqliteDbPath);
  try {
    return await repackLegacyRowidSqliteUnderHeldLock(sqliteDbPath, heldLockPath, hooks);
  } finally {
    releaseExclusiveLock(heldLockPath);
  }
}

/**
 * One-shot atomic migration from legacy `<dataDir>/leveldb` into `<sqliteDbPath>`,
 * plus automatic in-place repacking of legacy ROWID SQLite files into 8192-page
 * `WITHOUT ROWID` + `NLZ1`-compressed format.
 *
 * - Acquires and holds `${sqliteDbPath}.lock` across the entire migration or repack critical section.
 * - If `<sqliteDbPath>` already exists, runs `repackLegacyRowidSqliteUnderHeldLock`
 *   and returns `skippedReason: "sqlite-already-exists"`.
 * - No-op if sibling `leveldb/CURRENT` does not exist.
 * - Refuses to read if `${legacyDir}.owner` or `${sqliteDbPath}.lock` is held by a live PID.
 * - Writes all live LevelDB entries (JSON-normalized + `NLZ1` Zstd compressed for >= 512B)
 *   into a temp 8192-page `WITHOUT ROWID` SQLite file (DELETE journal mode), closes cleanly,
 *   atomically renames into `<sqliteDbPath>`, and cleans stale `-wal`/`-shm` sidecars post-rename.
 * - Leaves `<dataDir>/leveldb` untouched as a read-only backup.
 */
function isExistingRegularFile(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

async function tryMigrateLegacySqliteSiblingUnderHeldLock(args: {
  legacySqlitePath: string;
  sqliteDbPath: string;
  hasLegacyLevelDir: boolean;
}): Promise<LevelDbMigrationResult | null> {
  const { legacySqlitePath, sqliteDbPath, hasLegacyLevelDir } = args;
  assertLegacyLevelDbNotHeldByLiveOwner(legacySqlitePath);
  const legacyLockPath = acquireExclusiveLock(legacySqlitePath);
  let reader: SourceSqliteReader | undefined;
  let readerClosed = false;
  let writer: TempSqliteWriter | undefined;
  let writerClosed = false;
  const tempPath = createTempSqlitePath(sqliteDbPath, "migrating");
  try {
    reader = await openSourceSqliteReader(legacySqlitePath);
    const tableSql = reader.getTableSql("kv_store");
    if (!tableSql) {
      reader.close();
      readerClosed = true;
      return null;
    }

    writer = await openTempSqliteWriter(tempPath);
    const batch: Array<[string, StoredSqliteValue]> = [];
    let entryCount = 0;
    reader.forEachKvRow((row) => {
      batch.push([row.key, encodeMigratedSqliteValue(row.value)]);
      entryCount += 1;
      if (batch.length >= MIGRATION_BATCH_SIZE) {
        writer!.insertBatch(batch);
        batch.length = 0;
      }
    });
    if (batch.length > 0) {
      writer.insertBatch(batch);
      batch.length = 0;
    }

    writer.close();
    writerClosed = true;
    reader.checkpointTruncate();
    reader.close();
    readerClosed = true;

    // Never let an empty legacy `leveldb.sqlite` shadow a populated `leveldb/CURRENT` directory.
    if (entryCount === 0 && hasLegacyLevelDir) {
      cleanupTempSqliteFiles(tempPath);
      return null;
    }

    // Atomically move temp SQLite file into place FIRST; clear stale sidecars ONLY AFTER rename succeeds.
    fs.renameSync(tempPath, sqliteDbPath);
    removeStaleSqliteSidecars(sqliteDbPath);
    return { migrated: true, entryCount };
  } catch (error) {
    if (writer && !writerClosed) {
      try {
        writer.close();
      } catch {
        // Ignore close error on rollback.
      }
    }
    if (reader && !readerClosed) {
      try {
        reader.close();
      } catch {
        // Ignore close error on rollback.
      }
    }
    cleanupTempSqliteFiles(tempPath);
    throw error;
  } finally {
    releaseExclusiveLock(legacyLockPath);
  }
}

export async function migrateLegacyLevelDbToSqliteIfNeeded(args: {
  sqliteDbPath: string;
  legacyLevelDbDir?: string;
}): Promise<LevelDbMigrationResult> {
  const { sqliteDbPath } = args;
  if (fs.existsSync(sqliteDbPath)) {
    const repack = await repackLegacyRowidSqliteIfNeeded(sqliteDbPath);
    if (repack.repacked) {
      return {
        migrated: false,
        repacked: true,
        entryCount: repack.entryCount,
        skippedReason: "sqlite-already-exists",
      };
    }
    return { migrated: false, entryCount: 0, skippedReason: "sqlite-already-exists" };
  }

  const legacyDir = args.legacyLevelDbDir ?? path.join(path.dirname(sqliteDbPath), "leveldb");
  const legacySqlitePath = `${legacyDir}.sqlite`;
  const hasLegacySqlite =
    path.resolve(legacySqlitePath) !== path.resolve(sqliteDbPath) &&
    isExistingRegularFile(legacySqlitePath);
  const hasLegacyLevelDir = fs.existsSync(path.join(legacyDir, "CURRENT"));
  if (!hasLegacySqlite && !hasLegacyLevelDir) {
    return { migrated: false, entryCount: 0, skippedReason: "no-legacy-leveldb" };
  }

  if (hasLegacySqlite) {
    assertLegacyLevelDbNotHeldByLiveOwner(legacySqlitePath);
  } else if (hasLegacyLevelDir) {
    assertLegacyLevelDbNotHeldByLiveOwner(legacyDir);
  }

  fs.mkdirSync(path.dirname(sqliteDbPath), { recursive: true });
  const heldLockPath = acquireExclusiveLock(sqliteDbPath);
  let writer: TempSqliteWriter | undefined;
  let closed = false;
  const tempPath = createTempSqlitePath(sqliteDbPath, "migrating");

  try {
    // Re-check existence after acquiring exclusive lock to guard concurrent migrators.
    if (fs.existsSync(sqliteDbPath)) {
      const repack = await repackLegacyRowidSqliteUnderHeldLock(sqliteDbPath, heldLockPath);
      if (repack.repacked) {
        return {
          migrated: false,
          repacked: true,
          entryCount: repack.entryCount,
          skippedReason: "sqlite-already-exists",
        };
      }
      return { migrated: false, entryCount: 0, skippedReason: "sqlite-already-exists" };
    }

    if (hasLegacySqlite) {
      const sqliteMigrated = await tryMigrateLegacySqliteSiblingUnderHeldLock({
        legacySqlitePath,
        sqliteDbPath,
        hasLegacyLevelDir,
      });
      if (sqliteMigrated) {
        return sqliteMigrated;
      }
    }

    if (!hasLegacyLevelDir) {
      return { migrated: false, entryCount: 0, skippedReason: "no-legacy-leveldb" };
    }

    assertLegacyLevelDbNotHeldByLiveOwner(legacyDir);
    const entries = readAllLevelDbEntries(legacyDir);

    writer = await openTempSqliteWriter(tempPath);
    if (entries.size > 0) {
      const batch: Array<[string, StoredSqliteValue]> = [];
      for (const [key, rawValue] of entries) {
        batch.push([key, encodeMigratedSqliteValue(rawValue)]);
        if (batch.length >= MIGRATION_BATCH_SIZE) {
          writer.insertBatch(batch);
          batch.length = 0;
        }
      }
      if (batch.length > 0) {
        writer.insertBatch(batch);
      }
    }
    writer.close();
    closed = true;

    // Atomically move temp SQLite file into place FIRST; clear stale sidecars ONLY AFTER rename succeeds.
    fs.renameSync(tempPath, sqliteDbPath);
    removeStaleSqliteSidecars(sqliteDbPath);
    return { migrated: true, entryCount: entries.size };
  } catch (error) {
    if (writer && !closed) {
      try {
        writer.close();
      } catch {
        // Ignore close error on rollback.
      }
    }
    cleanupTempSqliteFiles(tempPath);
    throw error;
  } finally {
    releaseExclusiveLock(heldLockPath);
  }
}
