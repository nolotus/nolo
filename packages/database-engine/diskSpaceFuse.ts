/**
 * Wave 3B — Low-Disk Read-Only Fuse for Authoritative Storage (Invariant #2)
 *
 * Protects LevelDB MANIFEST / WAL from disk-full corruption by tripping a
 * fail-closed read-only fuse whenever free disk space drops below either a
 * hard byte floor (default 512 MiB) or free-ratio floor (default 5%).
 *
 * Reads (`get`, `batchGet`, `iterator`) remain 100% available while writes
 * (`put`, `del`, `batchWrite`, `createBatch().write()`) reject with
 * `DiskSpaceReadOnlyError`.
 */

import fs from "node:fs";
import path from "node:path";
import {
  authorityBacking,
  type AuthorityBatchWriter,
  type AuthorityBatchOperation,
  type AuthorityStore,
} from "./authorityStoreTypes";
import { bindDialogMessageFts5Handle } from "./dialogMessageFts5";
import { bindMemoryVNextFts5Handle } from "./memoryVNextFts5";
import { bindDialogUnreadProjectionHandle } from "./dialogUnreadProjection";
import { bindTokenUsageProjectionHandle } from "./tokenUsageProjection";
import { bindNotificationsProjectionHandle } from "./notificationsProjection";
import { bindDialogOwnerProjectionHandle } from "./dialogOwnerProjection";
import { bindAgentThreadProjectionHandle } from "./agentThreadProjection";
import { bindChangeLogProjectionHandle } from "./changeLogProjection";
import { bindTableRowProjectionHandle } from "./tableRowProjection";

export const DEFAULT_MIN_FREE_BYTES = 512 * 1024 * 1024; // 512 MiB
export const DEFAULT_MIN_FREE_RATIO = 0.05; // 5%
export const DEFAULT_DISK_CHECK_INTERVAL_MS = 5_000;

export class DiskSpaceReadOnlyError extends Error {
  readonly code = "DISK_SPACE_READ_ONLY";
  readonly status = 503;
  readonly freeBytes: number;
  readonly freeRatio: number;

  constructor(message: string, details: { freeBytes: number; freeRatio: number }) {
    super(message);
    this.name = "DiskSpaceReadOnlyError";
    this.freeBytes = details.freeBytes;
    this.freeRatio = details.freeRatio;
  }
}

export interface DiskStatSnapshot {
  freeBytes: number;
  totalBytes: number;
  freeRatio: number;
}

export type StatfsProvider = (dirPath: string) => {
  bavail: number;
  blocks: number;
  bsize: number;
};

export interface DiskSpaceFuseOptions {
  targetPath: string;
  minFreeBytes?: number;
  minFreeRatio?: number;
  checkIntervalMs?: number;
  statfsFn?: StatfsProvider;
  now?: () => number;
  disabled?: boolean;
}

export function resolveDiskSpaceFuseThresholds(
  env: Record<string, string | undefined> = process.env,
): { minFreeBytes: number; minFreeRatio: number; disabled: boolean } {
  const disabled = env.NOLO_DB_DISABLE_DISK_FUSE === "1";
  const rawBytesText = env.NOLO_DB_MIN_FREE_BYTES?.trim() ?? "";
  const rawBytes = rawBytesText.length > 0 ? Number(rawBytesText) : Number.NaN;
  const minFreeBytes =
    Number.isFinite(rawBytes) && rawBytes >= 0 ? rawBytes : DEFAULT_MIN_FREE_BYTES;
  const rawRatioText = env.NOLO_DB_MIN_FREE_RATIO?.trim() ?? "";
  const rawRatio = rawRatioText.length > 0 ? Number(rawRatioText) : Number.NaN;
  const minFreeRatio =
    Number.isFinite(rawRatio) && rawRatio >= 0 && rawRatio < 1
      ? rawRatio
      : DEFAULT_MIN_FREE_RATIO;
  return { minFreeBytes, minFreeRatio, disabled };
}

function resolveExistingProbeAncestor(dirPath: string): string {
  let current = path.resolve(dirPath);
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

function defaultStatfs(dirPath: string): { bavail: number; blocks: number; bsize: number } {
  const probeTarget = resolveExistingProbeAncestor(dirPath);
  const stat = fs.statfsSync(probeTarget);
  return {
    bavail: Number(stat.bavail),
    blocks: Number(stat.blocks),
    bsize: Number(stat.bsize),
  };
}

export function probeDiskSpace(
  targetPath: string,
  statfsFn: StatfsProvider = defaultStatfs,
): DiskStatSnapshot | null {
  try {
    const stat = statfsFn(targetPath);
    if (!Number.isFinite(stat.bavail) || !Number.isFinite(stat.blocks) || !Number.isFinite(stat.bsize)) {
      return null;
    }
    const totalBytes = Math.max(0, stat.blocks * stat.bsize);
    const freeBytes = Math.max(0, stat.bavail * stat.bsize);
    const freeRatio = totalBytes > 0 ? freeBytes / totalBytes : 1;
    return { freeBytes, totalBytes, freeRatio };
  } catch {
    return null;
  }
}

export function withDiskSpaceWriteFuse(
  store: AuthorityStore,
  options: DiskSpaceFuseOptions,
): AuthorityStore {
  if (options.disabled) return store;

  const minFreeBytes =
    typeof options.minFreeBytes === "number" &&
    Number.isFinite(options.minFreeBytes) &&
    options.minFreeBytes >= 0
      ? options.minFreeBytes
      : DEFAULT_MIN_FREE_BYTES;
  const minFreeRatio =
    typeof options.minFreeRatio === "number" &&
    Number.isFinite(options.minFreeRatio) &&
    options.minFreeRatio >= 0 &&
    options.minFreeRatio < 1
      ? options.minFreeRatio
      : DEFAULT_MIN_FREE_RATIO;
  const checkIntervalMs =
    typeof options.checkIntervalMs === "number" &&
    Number.isFinite(options.checkIntervalMs) &&
    options.checkIntervalMs >= 0
      ? options.checkIntervalMs
      : DEFAULT_DISK_CHECK_INTERVAL_MS;
  const statfsFn = options.statfsFn ?? defaultStatfs;
  const nowFn = options.now ?? (() => Date.now());

  let lastCheckedAt = -Infinity;
  let cachedTrippedError: DiskSpaceReadOnlyError | null = null;

  const assertDiskWritable = () => {
    const now = nowFn();
    if (now - lastCheckedAt < checkIntervalMs) {
      if (cachedTrippedError) throw cachedTrippedError;
      return;
    }
    lastCheckedAt = now;
    const snap = probeDiskSpace(options.targetPath, statfsFn);
    if (!snap) {
      cachedTrippedError = null;
      return;
    }
    if (snap.freeBytes < minFreeBytes || snap.freeRatio < minFreeRatio) {
      const freeMiB = (snap.freeBytes / (1024 * 1024)).toFixed(1);
      const freePct = (snap.freeRatio * 100).toFixed(2);
      cachedTrippedError = new DiskSpaceReadOnlyError(
        `Authoritative store switched to read-only: low disk space (${freeMiB} MiB / ${freePct}% free)`,
        { freeBytes: snap.freeBytes, freeRatio: snap.freeRatio },
      );
      throw cachedTrippedError;
    }
    cachedTrippedError = null;
  };

  const wrapped: AuthorityStore = {
    [authorityBacking]: store[authorityBacking] ?? store,
    get capabilities() {
      return store.capabilities;
    },
    get location() {
      return store.location;
    },
    get status() {
      return store.status;
    },
    open: () => store.open(),
    close: () => store.close(),
    get: <T>(key: string) => store.get<T>(key),
    ...(store.batchGet
      ? { batchGet: (keys: string[]) => store.batchGet!(keys) }
      : {}),
    iterator: (iterOptions) => store.iterator(iterOptions),
    ...(store.compactRange
      ? { compactRange: (start: string, end: string) => store.compactRange!(start, end) }
      : {}),

    async put(key: string, value: unknown): Promise<void> {
      assertDiskWritable();
      return store.put(key, value);
    },

    async del(key: string): Promise<void> {
      assertDiskWritable();
      return store.del(key);
    },

    async batchWrite(operations: AuthorityBatchOperation[]): Promise<void> {
      assertDiskWritable();
      return store.batchWrite(operations);
    },
    ...(store.compareAndBatch
      ? {
          async compareAndBatch(
            checks: readonly (readonly [key: string, expected: object | null])[],
            operations: AuthorityBatchOperation[],
          ): Promise<boolean> {
            assertDiskWritable();
            return store.compareAndBatch!(checks, operations);
          },
        }
      : {}),

    createBatch(): AuthorityBatchWriter {
      const inner = store.createBatch();
      return {
        put(key: string, value: unknown) {
          inner.put(key, value);
          return this;
        },
        del(key: string) {
          inner.del(key);
          return this;
        },
        async write(): Promise<void> {
          assertDiskWritable();
          return inner.write();
        },
      };
    },
  };
  bindDialogMessageFts5Handle(wrapped, store);
  bindMemoryVNextFts5Handle(wrapped, store);
  bindDialogUnreadProjectionHandle(wrapped, store);
  bindTokenUsageProjectionHandle(wrapped, store);
  bindNotificationsProjectionHandle(wrapped, store);
  bindDialogOwnerProjectionHandle(wrapped, store);
  bindAgentThreadProjectionHandle(wrapped, store);
  bindChangeLogProjectionHandle(wrapped, store);
  bindTableRowProjectionHandle(wrapped, store);
  return wrapped;
}
