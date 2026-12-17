import { parseDialogMessageKey } from "core/db/dialogKey";
import { isTombstoneRecord } from "core/db/tombstones";
import { authorityBacking, type AuthorityStore } from "./authorityStoreTypes";
import type { SqliteAuthorityStore } from "./sqliteAuthorityStore";
import {
  createSqliteFts5Projection,
  type Fts5Document,
  type SqliteFts5Projection,
} from "./sqliteFts5Projection";

export const DIALOG_MESSAGE_FTS5_TABLE = "dialog_messages_fts";

export interface DialogMessageFts5Handle {
  readonly store: SqliteAuthorityStore;
  readonly projection: SqliteFts5Projection;
}

/**
 * Pure helper mirroring `dialogMessageContentToText` semantics without importing
 * from `ai/*` so `database-engine` stays strictly at the storage layer.
 */
function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

export function extractDialogMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text?: unknown }).text ?? "");
        }
        return safeJsonStringify(part);
      })
      .join("\n");
  }
  if (content == null) return "";
  return safeJsonStringify(content);
}

function resolveMessageTimestamp(rec: Record<string, unknown>): number | undefined {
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

export function createDialogMessageFts5Projection(
  store: SqliteAuthorityStore,
): SqliteFts5Projection {
  const projection = createSqliteFts5Projection({
    name: "dialog-messages-fts5",
    tablePrefix: DIALOG_MESSAGE_FTS5_TABLE,
    extractDocument: (key: string, value: unknown): Fts5Document | null => {
      const parsed = parseDialogMessageKey(key);
      if (!parsed) return null;
      if (!value || typeof value !== "object") return null;
      const rec = value as Record<string, unknown>;
      if (isTombstoneRecord(rec)) return null;
      const text = extractDialogMessageText(rec.content);
      if (!text || text.trim().length === 0) return null;
      return {
        scope: parsed.dialogId,
        title: "",
        body: text,
        updatedAt: resolveMessageTimestamp(rec),
      };
    },
  });

  store.registerWriteProjection(projection);
  return projection;
}

const handleRegistry = new WeakMap<object, DialogMessageFts5Handle>();

function isOverlayStore(store: unknown): boolean {
  return Boolean(
    store &&
      typeof store === "object" &&
      (store as { isOverlay?: unknown }).isOverlay === true,
  );
}

/**
 * Attaches the dialog message FTS5 projection to a `SqliteAuthorityStore`
 * (idempotent per store instance) and registers its handle in the WeakMap.
 */
export function attachDialogMessageFts5Projection(
  store: SqliteAuthorityStore,
): DialogMessageFts5Handle {
  const existing = handleRegistry.get(store);
  if (existing) return existing;

  const projection = createDialogMessageFts5Projection(store);
  const handle: DialogMessageFts5Handle = { store, projection };
  handleRegistry.set(store, handle);
  const backing = (store as AuthorityStore)[authorityBacking];
  if (backing && typeof backing === "object") {
    handleRegistry.set(backing, handle);
  }
  return handle;
}

/**
 * Forwards an attached FTS5 handle from `target` to a transparent `wrapper`
 * (such as `withDiskSpaceWriteFuse` or `createRoutedAuthorityStore`).
 * Intentionally ignores `OverlayAuthorityStore` instances.
 */
export function bindDialogMessageFts5Handle(
  wrapper: AuthorityStore,
  target: AuthorityStore,
): void {
  if (!wrapper || typeof wrapper !== "object" || isOverlayStore(wrapper)) {
    return;
  }
  const handle = getDialogMessageFts5Handle(target);
  if (!handle) return;
  handleRegistry.set(wrapper, handle);
}

const LEGACY_AUTHORITY_BACKING = Symbol.for("nolo.authorityStore.backing");

/**
 * Resolves the attached dialog message FTS5 handle for a store or wrapper.
 * Always returns `null` for `OverlayAuthorityStore` (and for non-SQLite stores).
 */
export function getDialogMessageFts5Handle(
  store: unknown,
): DialogMessageFts5Handle | null {
  const visited = new Set<object>();
  let current: unknown = store;
  while (current && typeof current === "object") {
    if (visited.has(current) || isOverlayStore(current)) return null;
    visited.add(current);
    const direct = handleRegistry.get(current);
    if (direct) return direct;
    current =
      (current as AuthorityStore)[authorityBacking] ??
      (current as Record<symbol, unknown>)[LEGACY_AUTHORITY_BACKING];
  }
  return null;
}

/**
 * Deletes all FTS5 document rows for a `dialogId` scope (including pruned cold
 * message rows that no longer exist in `kv_store`). No-op for non-SQLite or
 * closed stores.
 */
export async function deleteDialogMessageFts5ByScope(
  store: unknown,
  dialogId: string,
): Promise<void> {
  if (!dialogId) return;
  const handle = getDialogMessageFts5Handle(store);
  if (!handle) return;
  if (handle.store.status !== undefined && handle.store.status !== "open") {
    return;
  }
  if (typeof handle.store.runWriteTransaction !== "function") return;
  await handle.store.runWriteTransaction((db) => {
    handle.projection.deleteByScope(db, dialogId);
  });
}
