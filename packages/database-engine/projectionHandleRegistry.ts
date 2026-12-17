import { authorityBacking, type AuthorityStore } from "./authorityStoreTypes";
import type { SqliteAuthorityStore } from "./sqliteAuthorityStore";

export function clampProjectionBatchSize(
  batchSize: number | undefined,
  defaultSize: number,
  maxSize: number,
): number {
  if (typeof batchSize !== "number" || !Number.isFinite(batchSize)) {
    return defaultSize;
  }
  return Math.min(maxSize, Math.max(1, Math.floor(batchSize)));
}

export function isOverlayStore(store: unknown): boolean {
  return Boolean(
    store &&
      typeof store === "object" &&
      (store as { isOverlay?: unknown }).isOverlay === true,
  );
}

export interface ProjectionHandleRegistry<THandle extends object> {
  attach(store: SqliteAuthorityStore): THandle;
  bind(wrapper: AuthorityStore, target: AuthorityStore): void;
  get(store: unknown): THandle | null;
}

/**
 * Shared WeakMap-backed projection handle registry for SQLite secondary-index
 * projections. Preserves transparent wrapper forwarding while intentionally
 * isolating `OverlayAuthorityStore` instances.
 */
export function createProjectionHandleRegistry<THandle extends object>(
  createHandle: (store: SqliteAuthorityStore) => THandle,
): ProjectionHandleRegistry<THandle> {
  const registry = new WeakMap<object, THandle>();

  const get = (store: unknown): THandle | null => {
    if (!store || typeof store !== "object") return null;
    if (isOverlayStore(store)) return null;
    const direct = registry.get(store);
    if (direct) return direct;
    const backing = (store as AuthorityStore)[authorityBacking];
    if (backing && typeof backing === "object" && backing !== store) {
      if (isOverlayStore(backing)) return null;
      return registry.get(backing) ?? null;
    }
    return null;
  };

  return {
    attach(store: SqliteAuthorityStore): THandle {
      const existing = registry.get(store);
      if (existing) return existing;
      const handle = createHandle(store);
      registry.set(store, handle);
      const backing = (store as AuthorityStore)[authorityBacking];
      if (backing && typeof backing === "object") {
        registry.set(backing, handle);
      }
      return handle;
    },

    bind(wrapper: AuthorityStore, target: AuthorityStore): void {
      if (!wrapper || typeof wrapper !== "object" || isOverlayStore(wrapper)) {
        return;
      }
      const handle = get(target);
      if (!handle) return;
      registry.set(wrapper, handle);
    },

    get,
  };
}
