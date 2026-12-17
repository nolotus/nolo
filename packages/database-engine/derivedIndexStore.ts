/**
 * Wave 3B — Type 5 Physical Carrier: Rebuildable Derived Index Store
 *
 * Stores secondary indexes and projections in an isolated sibling directory
 * (`derived-indexes/`) completely separate from authoritative `state.db`:
 *   - Writes a `.nolo-no-backup` sentinel so primary R2 backups skip it.
 *   - Persists snapshots atomically (`temp + fsync + rename`).
 *   - Self-heals on corruption or `rm -rf`: never crashes startup; marks
 *     `needsRebuild() === true` so callers can deterministically rebuild from
 *     authoritative state.
 */

import fs from "node:fs";
import path from "node:path";
import { resolveServerDbPath } from "./dbPath";

export const DERIVED_INDEX_NO_BACKUP_SENTINEL = ".nolo-no-backup";
const SAFE_NAMESPACE_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface DerivedIndexStore<T> {
  readonly namespace: string;
  readonly filePath: string;
  readonly rootDir: string;
  needsRebuild(): boolean;
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  delete(key: string): boolean;
  entries(): Array<[string, T]>;
  size(): number;
  flush(): void;
  rebuildFrom(entries: Iterable<[string, T]>): void;
  wipe(): void;
}

export function resolveDerivedIndexRootDir(
  env: Record<string, string | undefined> = process.env,
): string {
  const override = env.NOLO_DERIVED_INDEX_DIR?.trim();
  if (override) return path.resolve(override);
  return path.join(path.dirname(resolveServerDbPath()), "derived-indexes");
}

function ensureNoBackupDir(rootDir: string): void {
  fs.mkdirSync(rootDir, { recursive: true });
  const sentinel = path.join(rootDir, DERIVED_INDEX_NO_BACKUP_SENTINEL);
  if (!fs.existsSync(sentinel)) {
    fs.writeFileSync(
      sentinel,
      "Type 5 Derived Index directory — excluded from authoritative primary backups; safe to rm -rf and rebuild.\n",
      "utf8",
    );
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`,
  );
  const payload = JSON.stringify(data);
  let renamed = false;
  try {
    const fd = fs.openSync(tmpPath, "w");
    try {
      fs.writeSync(fd, payload, 0, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, filePath);
    renamed = true;
  } finally {
    if (!renamed) {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // Best-effort cleanup of orphan temp file on write/rename failure.
      }
    }
  }
}

export function createDerivedIndexStore<T>(options: {
  namespace: string;
  rootDir?: string;
}): DerivedIndexStore<T> {
  if (!SAFE_NAMESPACE_RE.test(options.namespace)) {
    throw new Error(
      `Invalid derived index namespace "${options.namespace}": must match ${SAFE_NAMESPACE_RE.source}`,
    );
  }

  const rootDir = options.rootDir
    ? path.resolve(options.rootDir)
    : resolveDerivedIndexRootDir();
  ensureNoBackupDir(rootDir);

  const filePath = path.join(rootDir, `${options.namespace}.index.json`);
  const map = new Map<string, T>();
  let rebuildNeeded = false;

  // Hydrate from disk; self-heal on missing or corrupt snapshot.
  if (fs.existsSync(filePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (
        parsed &&
        typeof parsed === "object" &&
        parsed.version === 1 &&
        parsed.namespace === options.namespace &&
        Array.isArray(parsed.entries)
      ) {
        for (const pair of parsed.entries) {
          if (Array.isArray(pair) && typeof pair[0] === "string") {
            map.set(pair[0], pair[1] as T);
          }
        }
      } else {
        rebuildNeeded = true;
      }
    } catch {
      rebuildNeeded = true;
    }
  } else {
    rebuildNeeded = true;
  }

  const flush = () => {
    ensureNoBackupDir(rootDir);
    atomicWriteJson(filePath, {
      version: 1,
      namespace: options.namespace,
      updatedAt: new Date().toISOString(),
      entries: Array.from(map.entries()),
    });
  };

  return {
    namespace: options.namespace,
    filePath,
    rootDir,
    needsRebuild: () => rebuildNeeded,
    get: (key: string) => map.get(key),
    set(key: string, value: T) {
      map.set(key, value);
    },
    delete: (key: string) => map.delete(key),
    entries: () => Array.from(map.entries()),
    size: () => map.size,
    flush,
    rebuildFrom(entries: Iterable<[string, T]>) {
      map.clear();
      for (const [k, v] of entries) {
        map.set(k, v);
      }
      flush();
      rebuildNeeded = false;
    },
    wipe() {
      map.clear();
      rebuildNeeded = true;
      fs.rmSync(filePath, { force: true });
    },
  };
}
