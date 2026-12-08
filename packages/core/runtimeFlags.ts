import { isLevelNotFoundError } from "database/levelNotFoundError";

/**
 * Zero-I/O hot-reloadable Runtime Feature Flags persisted in LevelDB (`sys:runtime-flags`).
 *
 * Precedence (when reading default `process.env`):
 *   1. Persisted runtime override (`sys:runtime-flags` hydrated in memory)
 *   2. Process environment variable (`process.env[key]`)
 *   3. Code default
 *
 * Security: `sys:*` keys are blocked from all generic DB routes; overrides may only
 * be mutated by authenticated system-admin endpoints (`POST /api/v1/admin/runtime-flags`).
 */

export const RUNTIME_FLAGS_DB_KEY = "sys:runtime-flags";

export const RUNTIME_FLAG_KEYS = [
  "NOLO_MEMORY_VNEXT_PURE_READ",
  // Retired transition flags (PR #801): kept in allowlist for backwards-compatible
  // deserialization of existing `sys:runtime-flags` rows in production LevelDB.
  "NOLO_MEMORY_VNEXT_PRIMARY_READ",
  "NOLO_MEMORY_VNEXT_SHADOW_READ",
  "NOLO_MEMORY_VNEXT_LAZY_PROMOTION",
] as const;

export type RuntimeFlagKey = (typeof RUNTIME_FLAG_KEYS)[number];

const ALLOWED_KEYS = new Set<string>(RUNTIME_FLAG_KEYS);
const ALLOWED_BOOL_VALUES = new Set(["0", "1", "true", "false"]);

export interface RuntimeFlagsRecord {
  version: 1;
  updatedAt: string;
  updatedBy?: string;
  overrides: Partial<Record<RuntimeFlagKey, string>>;
}

export interface RuntimeFlagSnapshotEntry {
  key: RuntimeFlagKey;
  effective: string | undefined;
  override: string | undefined;
  envValue: string | undefined;
  source: "runtime_override" | "env" | "default";
}

const overrides = new Map<RuntimeFlagKey, string>();

export function isRuntimeFlagKey(key: string): key is RuntimeFlagKey {
  return ALLOWED_KEYS.has(key);
}

export function validateRuntimeFlagValue(value: unknown): string {
  if (typeof value !== "string" || !ALLOWED_BOOL_VALUES.has(value)) {
    throw new Error('Invalid runtime flag value: expected "0", "1", "true", or "false".');
  }
  return value;
}

/**
 * Synchronously resolves a runtime flag with zero I/O.
 * When callers pass an explicit custom `env` object (e.g. unit tests),
 * that explicit `env` takes precedence so tests remain fully deterministic.
 */
export function resolveRuntimeFlagValue(
  key: RuntimeFlagKey,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (env === process.env && overrides.has(key)) {
    return overrides.get(key);
  }
  return env[key];
}

export function setRuntimeFlagOverrideInMemory(key: RuntimeFlagKey, value: string): void {
  overrides.set(key, validateRuntimeFlagValue(value));
}

export function clearRuntimeFlagOverrideInMemory(key: RuntimeFlagKey): void {
  overrides.delete(key);
}

export function clearAllRuntimeFlagOverridesInMemory(): void {
  overrides.clear();
}

export function snapshotRuntimeFlags(
  env: Record<string, string | undefined> = process.env,
): RuntimeFlagSnapshotEntry[] {
  return RUNTIME_FLAG_KEYS.map((key) => {
    const override = overrides.get(key);
    const envValue = env[key];
    const source: RuntimeFlagSnapshotEntry["source"] =
      override !== undefined ? "runtime_override" : envValue !== undefined ? "env" : "default";
    return {
      key,
      effective: override ?? envValue,
      override,
      envValue,
      source,
    };
  });
}

export async function hydrateRuntimeFlagsFromDb(db: {
  get: (key: string) => Promise<unknown>;
}): Promise<{ loaded: number }> {
  let raw: unknown;
  try {
    raw = await db.get(RUNTIME_FLAGS_DB_KEY);
  } catch (err) {
    if (isLevelNotFoundError(err)) {
      overrides.clear();
      return { loaded: 0 };
    }
    throw err;
  }

  overrides.clear();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { loaded: 0 };
  }
  const map = (raw as { overrides?: unknown }).overrides;
  if (!map || typeof map !== "object" || Array.isArray(map)) {
    return { loaded: 0 };
  }

  let loaded = 0;
  for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
    if (isRuntimeFlagKey(k) && typeof v === "string" && ALLOWED_BOOL_VALUES.has(v)) {
      overrides.set(k, v);
      loaded++;
    }
  }
  return { loaded };
}

export async function updateRuntimeFlagInDb(
  db: {
    get: (key: string) => Promise<unknown>;
    put: (key: string, value: unknown) => Promise<void>;
  },
  params: {
    key: RuntimeFlagKey;
    value?: string;
    clear?: boolean;
    updatedBy?: string;
    nowIso?: string;
  },
): Promise<{
  record: RuntimeFlagsRecord;
  flags: RuntimeFlagSnapshotEntry[];
}> {
  if (!isRuntimeFlagKey(params.key)) {
    throw new Error(`Unsupported runtime flag key: ${String(params.key)}`);
  }

  const nextOverrides: Partial<Record<RuntimeFlagKey, string>> = {};
  for (const [k, v] of overrides) {
    nextOverrides[k] = v;
  }

  if (params.clear) {
    delete nextOverrides[params.key];
  } else {
    nextOverrides[params.key] = validateRuntimeFlagValue(params.value);
  }

  const record: RuntimeFlagsRecord = {
    version: 1,
    updatedAt: params.nowIso ?? new Date().toISOString(),
    ...(params.updatedBy ? { updatedBy: params.updatedBy } : {}),
    overrides: nextOverrides,
  };

  await db.put(RUNTIME_FLAGS_DB_KEY, record);

  // Commit in-memory cache only after durable LevelDB write succeeds.
  if (params.clear) {
    overrides.delete(params.key);
  } else {
    overrides.set(params.key, nextOverrides[params.key]!);
  }

  return {
    record,
    flags: snapshotRuntimeFlags(),
  };
}
