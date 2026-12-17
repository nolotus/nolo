import { existsSync } from "node:fs";
import { createDerivedIndexStore, type DerivedIndexStore } from "./derivedIndexStore";
import { prefixRange } from "core/db/keys";
import { readIteratorWindow, type NextvCapableIterator } from "./batchedIterator";

export interface LevelDbPrefixBucket {
  prefix: string;
  keyCount: number;
  totalBytes: number;
  maxValueBytes: number;
  avgValueBytes: number;
  sampleKey: string;
}

export interface LevelDbOversizedKeyEntry {
  key: string;
  prefix: string;
  valueBytes: number;
  /** Structural field names sorted by descending byte size (never includes raw user content). */
  largestFields?: Array<{ field: string; bytes: number }>;
}

export interface LevelDbPrefixAuditReport {
  schemaVersion: 1;
  generatedAt: string;
  prefixFilter?: string;
  totalKeys: number;
  totalBytes: number;
  elapsedMs: number;
  truncated: boolean;
  buckets: LevelDbPrefixBucket[];
  topKeys?: LevelDbOversizedKeyEntry[];
}

export interface PrefixAuditableStore {
  iterator(options?: Record<string, unknown>): AsyncIterable<[string, unknown]>;
}

const KNOWN_PREFIX_RULES: ReadonlyArray<{ prefix: string; match: (key: string) => boolean }> = [
  { prefix: "active-dialog-run:", match: (k) => k.startsWith("active-dialog-run:") },
  { prefix: "media-authorization-", match: (k) => k.startsWith("media-authorization-") },
  { prefix: "deploy:runtime:", match: (k) => k.startsWith("deploy:runtime:") },
  { prefix: "deploy:", match: (k) => k.startsWith("deploy:") },
  { prefix: "runtime:", match: (k) => k.startsWith("runtime:") },
  { prefix: "dialog-", match: (k) => k.startsWith("dialog-") },
  { prefix: "idx-", match: (k) => k.startsWith("idx-") },
  { prefix: "row-", match: (k) => k.startsWith("row-") },
  { prefix: "table-", match: (k) => k.startsWith("table-") },
  { prefix: "space-", match: (k) => k.startsWith("space-") },
  { prefix: "user-", match: (k) => k.startsWith("user-") },
  { prefix: "security:", match: (k) => k.startsWith("security:") },
  { prefix: "sys:", match: (k) => k.startsWith("sys:") },
];

export function classifyLevelDbKeyPrefix(key: string): string {
  for (const rule of KNOWN_PREFIX_RULES) {
    if (rule.match(key)) return rule.prefix;
  }
  const colonIdx = key.indexOf(":");
  if (colonIdx > 0 && colonIdx <= 24) {
    return key.slice(0, colonIdx + 1);
  }
  const dashIdx = key.indexOf("-");
  if (dashIdx > 0 && dashIdx <= 24) {
    return key.slice(0, dashIdx + 1);
  }
  return "other";
}

function estimateValueBytes(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "string") return Buffer.byteLength(value, "utf8");
  if (value instanceof Uint8Array) return value.byteLength;
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch {
    return 0;
  }
}

/**
 * Extracts strictly structural field-size breakdown (field name + byte count only,
 * zero user text/values) for diagnosing oversized JSON values.
 */
function summarizeLargestFields(
  value: unknown,
  maxFields = 5,
): Array<{ field: string; bytes: number }> | undefined {
  let obj: unknown = value;
  if (typeof obj === "string") {
    const trimmed = obj.trim();
    if (!trimmed.startsWith("{")) return undefined;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return undefined;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return undefined;
  const entries = Object.entries(obj as Record<string, unknown>);
  if (entries.length === 0) return undefined;
  return entries
    .map(([field, fieldVal]) => ({
      field: field.slice(0, 64),
      bytes: estimateValueBytes(fieldVal),
    }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, maxFields);
}

export async function auditLevelDbPrefixes(
  store: PrefixAuditableStore,
  options: {
    prefix?: string;
    maxKeys?: number;
    topN?: number;
    now?: () => Date;
  } = {},
): Promise<LevelDbPrefixAuditReport> {
  const startedAt = Date.now();
  const prefixFilter = options.prefix?.trim() || undefined;
  const maxKeys = Math.max(1, options.maxKeys ?? 500_000);
  const topN = Math.min(100, Math.max(0, options.topN ?? 10));
  const nowFn = options.now ?? (() => new Date());

  const acc = new Map<
    string,
    { keyCount: number; totalBytes: number; maxValueBytes: number; sampleKey: string }
  >();
  const topCandidates: Array<{ key: string; prefix: string; valueBytes: number; rawValue: unknown }> =
    [];
  let minTopBytes = 0;

  let totalKeys = 0;
  let totalBytes = 0;
  let truncated = false;

  const iterOptions = prefixFilter
    ? {
        ...(prefixFilter.charCodeAt(prefixFilter.length - 1) < 0xd7ff
          ? prefixRange(prefixFilter)
          : { gte: prefixFilter }),
        fillCache: false,
      }
    : { fillCache: false };

  await readIteratorWindow(store.iterator(iterOptions) as NextvCapableIterator, {
    batchSize: 256,
    maxEntries: maxKeys + 1,
    onBatch: (chunk) => {
      for (let i = 0; i < chunk.length; i++) {
        const [rawKey, rawValue] = chunk[i]!;
        const key = String(rawKey);
        if (prefixFilter && !key.startsWith(prefixFilter)) {
          return false;
        }
        if (totalKeys >= maxKeys) {
          truncated = true;
          return false;
        }
        const keyBytes = Buffer.byteLength(key, "utf8");
        const valueBytes = estimateValueBytes(rawValue);
        const entryBytes = keyBytes + valueBytes;
        const prefix = classifyLevelDbKeyPrefix(key);

        totalKeys += 1;
        totalBytes += entryBytes;

        const existing = acc.get(prefix);
        if (!existing) {
          acc.set(prefix, {
            keyCount: 1,
            totalBytes: entryBytes,
            maxValueBytes: valueBytes,
            sampleKey: key.slice(0, 96),
          });
        } else {
          existing.keyCount += 1;
          existing.totalBytes += entryBytes;
          if (valueBytes > existing.maxValueBytes) {
            existing.maxValueBytes = valueBytes;
          }
        }

        if (topN > 0 && (topCandidates.length < topN || valueBytes > minTopBytes)) {
          topCandidates.push({ key: key.slice(0, 128), prefix, valueBytes, rawValue });
          topCandidates.sort((a, b) => b.valueBytes - a.valueBytes);
          if (topCandidates.length > topN) {
            topCandidates.length = topN;
          }
          minTopBytes = topCandidates[topCandidates.length - 1]?.valueBytes ?? 0;
        }
      }
    },
  });

  const buckets: LevelDbPrefixBucket[] = Array.from(acc.entries())
    .map(([prefix, stats]) => ({
      prefix,
      keyCount: stats.keyCount,
      totalBytes: stats.totalBytes,
      maxValueBytes: stats.maxValueBytes,
      avgValueBytes: Math.round(stats.totalBytes / Math.max(1, stats.keyCount)),
      sampleKey: stats.sampleKey,
    }))
    .sort((a, b) => b.totalBytes - a.totalBytes || b.keyCount - a.keyCount);

  const topKeys: LevelDbOversizedKeyEntry[] | undefined =
    topN > 0
      ? topCandidates.map((c) => {
          const largestFields = summarizeLargestFields(c.rawValue);
          return {
            key: c.key,
            prefix: c.prefix,
            valueBytes: c.valueBytes,
            ...(largestFields ? { largestFields } : {}),
          };
        })
      : undefined;

  return {
    schemaVersion: 1,
    generatedAt: nowFn().toISOString(),
    ...(prefixFilter ? { prefixFilter } : {}),
    totalKeys,
    totalBytes,
    elapsedMs: Date.now() - startedAt,
    truncated,
    buckets,
    ...(topKeys ? { topKeys } : {}),
  };
}

export interface CachedPrefixAuditOptions {
  store: PrefixAuditableStore;
  indexStore?: DerivedIndexStore<LevelDbPrefixAuditReport>;
  prefix?: string;
  topN?: number;
  forceRefresh?: boolean;
  maxAgeMs?: number;
  maxKeys?: number;
  now?: () => Date;
}

const DEFAULT_CACHE_MAX_AGE_MS = 15 * 60_000;

let defaultPrefixAuditIndexStore: DerivedIndexStore<LevelDbPrefixAuditReport> | null = null;

function getDefaultPrefixAuditIndexStore(): DerivedIndexStore<LevelDbPrefixAuditReport> {
  if (!defaultPrefixAuditIndexStore) {
    defaultPrefixAuditIndexStore = createDerivedIndexStore<LevelDbPrefixAuditReport>({
      namespace: "leveldb-prefix-audit",
    });
  }
  return defaultPrefixAuditIndexStore;
}

/**
 * Returns a cached LevelDB prefix byte-breakdown from DerivedIndexStore (.nolo-no-backup),
 * rebuilding automatically when missing, corrupt, expired, or explicitly refreshed.
 * Scoped `?prefix=` queries bypass the full-DB cache and run directly over the targeted key range.
 */
export async function getCachedLevelDbPrefixAudit(
  options: CachedPrefixAuditOptions,
): Promise<{ report: LevelDbPrefixAuditReport; fromCache: boolean }> {
  const prefixFilter = options.prefix?.trim() || undefined;
  const now = (options.now ?? (() => new Date()))();

  if (prefixFilter) {
    const report = await auditLevelDbPrefixes(options.store, {
      prefix: prefixFilter,
      maxKeys: options.maxKeys,
      topN: options.topN,
      now: () => now,
    });
    return { report, fromCache: false };
  }

  const indexStore = options.indexStore ?? getDefaultPrefixAuditIndexStore();
  const maxAgeMs = Math.max(1_000, options.maxAgeMs ?? DEFAULT_CACHE_MAX_AGE_MS);
  const CACHE_KEY = "latest";

  if (!options.forceRefresh && !indexStore.needsRebuild() && existsSync(indexStore.filePath)) {
    const cached = indexStore.get(CACHE_KEY);
    if (cached && cached.schemaVersion === 1 && Array.isArray(cached.buckets)) {
      const ageMs = now.getTime() - Date.parse(cached.generatedAt);
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < maxAgeMs) {
        return { report: cached, fromCache: true };
      }
    }
  }

  const report = await auditLevelDbPrefixes(options.store, {
    maxKeys: options.maxKeys,
    topN: options.topN,
    now: () => now,
  });
  indexStore.rebuildFrom([[CACHE_KEY, report]]);
  return { report, fromCache: false };
}
