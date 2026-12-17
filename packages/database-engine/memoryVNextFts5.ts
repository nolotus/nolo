import { isTombstoneRecord } from "core/db/tombstones";
import { authorityBacking, type AuthorityStore } from "./authorityStoreTypes";
import type { SqliteAuthorityStore } from "./sqliteAuthorityStore";
import {
  createSqliteFts5Projection,
  type Fts5Document,
  type SqliteFts5Projection,
} from "./sqliteFts5Projection";

export const MEMORY_VNEXT_FTS5_TABLE = "memory_vnext_states_fts";
export const MEMORY_VNEXT_STATE_PREFIX = "mem2-s-";

export interface MemoryVNextFts5Handle {
  readonly store: SqliteAuthorityStore;
  readonly projection: SqliteFts5Projection;
}

function resolveStateTimestamp(rec: Record<string, unknown>): number | undefined {
  const raw = rec.updatedAt ?? rec.updated_at ?? rec.createdAt ?? rec.created_at;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}

function isRetiredState(rec: Record<string, unknown>): boolean {
  if (typeof rec.retiredAt === "string" && rec.retiredAt.trim().length > 0) {
    return true;
  }
  if (typeof rec.retiredAt === "number" && Number.isFinite(rec.retiredAt) && rec.retiredAt > 0) {
    return true;
  }
  return false;
}

/**
 * Pure extractor for Memory vNext state records (`mem2-s-*`) without importing
 * from `ai/*` so `database-engine` stays strictly at the storage layer.
 */
export function extractMemoryVNextStateDocument(
  key: string,
  value: unknown,
): Fts5Document | null {
  if (!key.startsWith(MEMORY_VNEXT_STATE_PREFIX)) return null;
  if (!value || typeof value !== "object") return null;
  const rec = value as Record<string, unknown>;
  if (isTombstoneRecord(rec)) return null;
  if (isRetiredState(rec)) return null;

  const ownerId = typeof rec.ownerId === "string" ? rec.ownerId.trim() : "";
  const facet = typeof rec.facet === "string" ? rec.facet.trim() : "";
  const text = typeof rec.text === "string" ? rec.text.trim() : "";
  if (!ownerId || (!facet && !text)) return null;

  return {
    scope: ownerId,
    title: facet,
    body: text,
    updatedAt: resolveStateTimestamp(rec),
  };
}

export function createMemoryVNextFts5Projection(
  store: SqliteAuthorityStore,
): SqliteFts5Projection {
  const projection = createSqliteFts5Projection({
    name: "memory-vnext-states-fts5",
    tablePrefix: MEMORY_VNEXT_FTS5_TABLE,
    extractDocument: extractMemoryVNextStateDocument,
  });

  store.registerWriteProjection(projection);
  return projection;
}

const handleRegistry = new WeakMap<object, MemoryVNextFts5Handle>();

function isOverlayStore(store: unknown): boolean {
  return Boolean(
    store &&
      typeof store === "object" &&
      (store as { isOverlay?: unknown }).isOverlay === true,
  );
}

/**
 * Attaches the Memory vNext state FTS5 projection to a `SqliteAuthorityStore`
 * (idempotent per store instance) and registers its handle in the WeakMap.
 */
export function attachMemoryVNextFts5Projection(
  store: SqliteAuthorityStore,
): MemoryVNextFts5Handle {
  const existing = handleRegistry.get(store);
  if (existing) return existing;

  const projection = createMemoryVNextFts5Projection(store);
  const handle: MemoryVNextFts5Handle = { store, projection };
  handleRegistry.set(store, handle);
  const backing = (store as AuthorityStore)[authorityBacking];
  if (backing && typeof backing === "object") {
    handleRegistry.set(backing, handle);
  }
  return handle;
}

/**
 * Forwards an attached Memory vNext FTS5 handle from `target` to a transparent
 * `wrapper` (such as `withDiskSpaceWriteFuse` or `createRoutedAuthorityStore`).
 * Intentionally ignores `OverlayAuthorityStore` instances.
 */
export function bindMemoryVNextFts5Handle(
  wrapper: AuthorityStore,
  target: AuthorityStore,
): void {
  if (!wrapper || typeof wrapper !== "object" || isOverlayStore(wrapper)) {
    return;
  }
  const handle = getMemoryVNextFts5Handle(target);
  if (!handle) return;
  handleRegistry.set(wrapper, handle);
}

/**
 * Resolves the attached Memory vNext state FTS5 handle for a store or wrapper.
 * Always returns `null` for `OverlayAuthorityStore` (and for non-SQLite stores).
 */
export function getMemoryVNextFts5Handle(
  store: unknown,
): MemoryVNextFts5Handle | null {
  if (!store || typeof store !== "object") return null;
  if (isOverlayStore(store)) return null;
  const direct = handleRegistry.get(store);
  if (direct) return direct;
  const backing = (store as AuthorityStore)[authorityBacking];
  if (backing && typeof backing === "object" && backing !== store) {
    if (isOverlayStore(backing)) return null;
    return handleRegistry.get(backing) ?? null;
  }
  return null;
}
