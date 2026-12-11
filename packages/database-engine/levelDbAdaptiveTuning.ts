import fs from "node:fs";
import os from "node:os";
import type { LevelAuthorityStoreOptions } from "./levelAuthorityStore";

export const MIB = 1024 * 1024;
export const GIB = 1024 * 1024 * 1024;

// ClassicLevel binds cacheSize/writeBufferSize/maxOpenFiles as C++ uint32_t.
// Keep explicit overrides strictly below 4 GiB to avoid silent uint32 wraparound.
const MAX_CACHE_SIZE_BYTES = 3072 * MIB;
const MIN_CACHE_SIZE_BYTES = 1 * MIB;
const MAX_WRITE_BUFFER_BYTES = 512 * MIB;
const MIN_WRITE_BUFFER_BYTES = 1 * MIB;
const MIN_OPEN_FILES = 64;
const MAX_OPEN_FILES = 65_536;

export const PROC_SELF_CGROUP_PATH = "/proc/self/cgroup";
export const CGROUP_V2_ROOT_DIR = "/sys/fs/cgroup";
export const CGROUP_V2_MEMORY_MAX_PATH = "/sys/fs/cgroup/memory.max";
export const CGROUP_V1_MEMORY_LIMIT_PATH = "/sys/fs/cgroup/memory/memory.limit_in_bytes";

export type AdaptiveLevelDbTier = "micro" | "low" | "medium" | "high" | "flagship";

export type AdaptiveLevelDbTuningEnv = {
  NOLO_LEVELDB_CACHE_SIZE_MB?: string | undefined;
  NOLO_LEVELDB_WRITE_BUFFER_MB?: string | undefined;
  NOLO_LEVELDB_MAX_OPEN_FILES?: string | undefined;
};

export interface AdaptiveLevelDbOptions extends LevelAuthorityStoreOptions {
  /** LRU block cache size in bytes. */
  cacheSize: number;
  /** Memtable write buffer size in bytes. */
  writeBufferSize: number;
  /** Max open file descriptors. */
  maxOpenFiles: number;
  /** Selected hardware memory tier. */
  tier: AdaptiveLevelDbTier;
  /** Effective memory budget in bytes (min of host RAM and cgroup limit). */
  effectiveMemoryBytes: number;
}

export interface OverlaySplitLevelDbOptions {
  /** Read-only base LevelDB instance budget (largest share of block cache & FDs, minimal write buffer). */
  base: Required<Pick<LevelAuthorityStoreOptions, "cacheSize" | "writeBufferSize" | "maxOpenFiles">>;
  /** Writable delta LevelDB instance budget (remaining block cache & FDs, primary write buffer). */
  delta: Required<Pick<LevelAuthorityStoreOptions, "cacheSize" | "writeBufferSize" | "maxOpenFiles">>;
}

export type ResolveAdaptiveLevelDbOptionsInput = {
  /** Explicit effective memory in bytes (bypasses host/cgroup probing). */
  totalMemoryBytes?: number;
  /** Environment variables for explicit overrides (defaults to process.env). */
  env?: AdaptiveLevelDbTuningEnv | NodeJS.ProcessEnv;
  /** Injectable host memory provider (defaults to os.totalmem). */
  osTotalMem?: () => number;
  /** Injectable file reader for cgroup & /proc/self/cgroup files (defaults to fs.readFileSync utf8). */
  readCgroupFile?: (filePath: string) => string | null;
};

function defaultReadCgroupFile(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function parseCgroupLimitBytes(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "max") return null;
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

/**
 * Extracts the cgroup v2 relative path from `/proc/self/cgroup` (`0::/<path>`).
 * Returns null if not present, root (`/`), or malformed.
 */
function parseCgroupV2RelativePath(procSelfCgroup: string | null): string | null {
  if (!procSelfCgroup) return null;
  for (const line of procSelfCgroup.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("0::")) continue;
    const rel = trimmed.slice(3).trim();
    if (!rel || rel === "/" || !rel.startsWith("/") || rel.includes("..")) {
      return null;
    }
    return rel.replace(/\/+$/, "");
  }
  return null;
}

/**
 * Builds candidate cgroup v2 `memory.max` paths from most-specific service cgroup
 * up through ancestor slices to `/sys/fs/cgroup/memory.max`, taking the tightest limit.
 */
function resolveCgroupV2LimitBytes(
  readFile: (filePath: string) => string | null,
): number | null {
  const candidates: string[] = [];
  const relPath = parseCgroupV2RelativePath(readFile(PROC_SELF_CGROUP_PATH));
  if (relPath) {
    let current = relPath;
    while (current && current !== "/") {
      candidates.push(`${CGROUP_V2_ROOT_DIR}${current}/memory.max`);
      const lastSlash = current.lastIndexOf("/");
      current = lastSlash > 0 ? current.slice(0, lastSlash) : "";
    }
  }
  candidates.push(CGROUP_V2_MEMORY_MAX_PATH);

  let tightest: number | null = null;
  for (const filePath of candidates) {
    const limit = parseCgroupLimitBytes(readFile(filePath));
    if (limit !== null && (tightest === null || limit < tightest)) {
      tightest = limit;
    }
  }
  return tightest;
}

/**
 * Probes effective available physical memory in bytes:
 * `min(os.totalmem(), cgroupMemoryLimit)` when running inside a memory-limited
 * container or systemd service (`MemoryMax`).
 */
export function detectEffectiveMemoryBytes(options?: {
  osTotalMem?: () => number;
  readCgroupFile?: (filePath: string) => string | null;
}): number {
  const hostMem = (options?.osTotalMem ?? os.totalmem)();
  const safeHostMem = Number.isFinite(hostMem) && hostMem > 0 ? hostMem : 512 * MIB;
  const readFile = options?.readCgroupFile ?? defaultReadCgroupFile;

  const cgroupV2 = resolveCgroupV2LimitBytes(readFile);
  const cgroupLimit =
    cgroupV2 !== null
      ? cgroupV2
      : parseCgroupLimitBytes(readFile(CGROUP_V1_MEMORY_LIMIT_PATH));

  if (cgroupLimit !== null && cgroupLimit < safeHostMem) {
    return cgroupLimit;
  }
  return safeHostMem;
}

function parsePositiveNumberEnv(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function selectTierDefaults(memoryBytes: number): {
  tier: AdaptiveLevelDbTier;
  cacheSize: number;
  writeBufferSize: number;
  maxOpenFiles: number;
} {
  if (memoryBytes <= 768 * MIB) {
    return {
      tier: "micro",
      cacheSize: 16 * MIB,
      writeBufferSize: 4 * MIB,
      maxOpenFiles: 256,
    };
  }
  if (memoryBytes <= 2 * GIB) {
    return {
      tier: "low",
      cacheSize: 48 * MIB,
      writeBufferSize: 8 * MIB,
      maxOpenFiles: 512,
    };
  }
  if (memoryBytes <= 6 * GIB) {
    return {
      tier: "medium",
      cacheSize: 192 * MIB,
      writeBufferSize: 16 * MIB,
      maxOpenFiles: 1024,
    };
  }
  if (memoryBytes <= 16 * GIB) {
    return {
      tier: "high",
      cacheSize: 512 * MIB,
      writeBufferSize: 32 * MIB,
      maxOpenFiles: 2048,
    };
  }
  return {
    tier: "flagship",
    cacheSize: 1024 * MIB,
    writeBufferSize: 64 * MIB,
    maxOpenFiles: 4096,
  };
}

/**
 * Resolves hardware-adaptive LevelDB open options (`cacheSize`, `writeBufferSize`,
 * `maxOpenFiles` — all verified ClassicLevel byte/count options).
 *
 * Precedence:
 * 1. Explicit env overrides (`NOLO_LEVELDB_CACHE_SIZE_MB`,
 *    `NOLO_LEVELDB_WRITE_BUFFER_MB`, `NOLO_LEVELDB_MAX_OPEN_FILES`)
 * 2. Tiered defaults based on `min(os.totalmem(), cgroup limit)` (or `totalMemoryBytes`)
 */
export function resolveAdaptiveLevelDbOptions(
  input: ResolveAdaptiveLevelDbOptionsInput = {},
): AdaptiveLevelDbOptions {
  const effectiveMemoryBytes =
    typeof input.totalMemoryBytes === "number" &&
    Number.isFinite(input.totalMemoryBytes) &&
    input.totalMemoryBytes > 0
      ? input.totalMemoryBytes
      : detectEffectiveMemoryBytes({
          osTotalMem: input.osTotalMem,
          readCgroupFile: input.readCgroupFile,
        });

  const base = selectTierDefaults(effectiveMemoryBytes);
  const env = input.env ?? process.env;

  const cacheMbOverride = parsePositiveNumberEnv(env.NOLO_LEVELDB_CACHE_SIZE_MB);
  const writeBufferMbOverride = parsePositiveNumberEnv(env.NOLO_LEVELDB_WRITE_BUFFER_MB);
  const maxOpenFilesOverride = parsePositiveNumberEnv(env.NOLO_LEVELDB_MAX_OPEN_FILES);

  const cacheSize =
    cacheMbOverride !== null
      ? clamp(Math.round(cacheMbOverride * MIB), MIN_CACHE_SIZE_BYTES, MAX_CACHE_SIZE_BYTES)
      : base.cacheSize;

  const writeBufferSize =
    writeBufferMbOverride !== null
      ? clamp(Math.round(writeBufferMbOverride * MIB), MIN_WRITE_BUFFER_BYTES, MAX_WRITE_BUFFER_BYTES)
      : base.writeBufferSize;

  const maxOpenFiles =
    maxOpenFilesOverride !== null
      ? clamp(Math.floor(maxOpenFilesOverride), MIN_OPEN_FILES, MAX_OPEN_FILES)
      : base.maxOpenFiles;

  return {
    tier: base.tier,
    effectiveMemoryBytes,
    cacheSize,
    writeBufferSize,
    maxOpenFiles,
  };
}

/**
 * Splits a single-instance LevelDB memory/FD budget across an overlay pair
 * (`readOnlyBase` + writable `delta`) so `base + delta` stays within the
 * single-instance budget whenever the budget is large enough to satisfy both
 * instances' safe minimums (`>= 1 MiB` cache/writeBuffer, `>= 64` open files).
 *
 * Allocation policy:
 * - `cacheSize`: 75% base (holds frozen production dataset), 25% delta.
 * - `writeBufferSize`: minimal 1 MiB for read-only base, remainder for writable delta.
 * - `maxOpenFiles`: 75% base, 25% delta.
 */
export function splitAdaptiveLevelDbOptionsForOverlay(
  options: Pick<AdaptiveLevelDbOptions, "cacheSize" | "writeBufferSize" | "maxOpenFiles">,
): OverlaySplitLevelDbOptions {
  const splitPair = (total: number, baseRatio: number, minEach: number): [number, number] => {
    if (total <= minEach * 2) {
      return [minEach, minEach];
    }
    const baseAlloc = clamp(Math.floor(total * baseRatio), minEach, total - minEach);
    const deltaAlloc = total - baseAlloc;
    return [baseAlloc, deltaAlloc];
  };

  const [baseCacheSize, deltaCacheSize] = splitPair(options.cacheSize, 0.75, MIN_CACHE_SIZE_BYTES);
  const baseWriteBufferSize = MIN_WRITE_BUFFER_BYTES;
  const deltaWriteBufferSize = Math.max(
    MIN_WRITE_BUFFER_BYTES,
    options.writeBufferSize - baseWriteBufferSize,
  );
  const [baseMaxOpenFiles, deltaMaxOpenFiles] = splitPair(
    options.maxOpenFiles,
    0.75,
    MIN_OPEN_FILES,
  );

  return {
    base: {
      cacheSize: baseCacheSize,
      writeBufferSize: baseWriteBufferSize,
      maxOpenFiles: baseMaxOpenFiles,
    },
    delta: {
      cacheSize: deltaCacheSize,
      writeBufferSize: deltaWriteBufferSize,
      maxOpenFiles: deltaMaxOpenFiles,
    },
  };
}

export function formatAdaptiveLevelDbSummary(options: AdaptiveLevelDbOptions): string {
  const effectiveMemoryMiB = Math.round(options.effectiveMemoryBytes / MIB);
  const cacheSizeMiB = Math.round(options.cacheSize / MIB);
  const writeBufferMiB = Math.round(options.writeBufferSize / MIB);
  return `tier=${options.tier} effectiveMemoryMiB=${effectiveMemoryMiB} cacheSizeMiB=${cacheSizeMiB} writeBufferMiB=${writeBufferMiB} maxOpenFiles=${options.maxOpenFiles}`;
}
