import { useSyncExternalStore } from "react";
import {
  getEmptySessionTombstones,
  getSessionTombstones,
  subscribeSessionTombstones,
  subscribeUserDataUpdated,
} from "database/userDataEvents";
import { buildRoutableContentPath, normalizeAppRouteId } from "create/space/contentKeyUtils";
import { buildAppDetailPath } from "app/constants/appEditor";
import {
  USER_SHORTCUTS_MAX_ITEMS,
  USER_SHORTCUTS_PATH,
  isValidShortcutPath,
  normalizeUserShortcuts,
  type UserShortcut,
  type UserShortcutIcon,
} from "core/userShortcuts";

export type QuickFavorite = UserShortcut;

export interface QuickFavoriteSyncContext {
  owner: string;
  serverOrigin?: string | null;
  token?: string | null;
  fetchImpl?: typeof fetch;
}

const storageKey = (owner: string) => `nolo:navigation-quick-favorites:v1:${encodeURIComponent(owner)}`;
const listeners = new Set<() => void>();
const observedOwners = new Set<string>();

let syncContext: QuickFavoriteSyncContext | null = null;
const hydratedKeys = new Set<string>();
const inFlightHydrations = new Map<string, Promise<QuickFavorite[]>>();

function resolveShortcutsEndpoint(serverOrigin?: string | null): string {
  const trimmed = typeof serverOrigin === "string" ? serverOrigin.trim().replace(/\/+$/, "") : "";
  return trimmed ? `${trimmed}${USER_SHORTCUTS_PATH}` : USER_SHORTCUTS_PATH;
}

function buildAuthHeaders(token?: string | null, includeJsonContentType = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers["Content-Type"] = "application/json";
  }
  if (typeof token === "string" && token.trim().length > 0) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

function pushQuickFavoritesToServer(owner: string, items: QuickFavorite[]): Promise<void> {
  if (!syncContext || syncContext.owner !== owner) return Promise.resolve();
  const fetchFn = syncContext.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
  if (!fetchFn) return Promise.resolve();
  const url = resolveShortcutsEndpoint(syncContext.serverOrigin);
  return fetchFn(url, {
    method: "PUT",
    credentials: "include",
    headers: buildAuthHeaders(syncContext.token, true),
    body: JSON.stringify({ items: items.slice(0, USER_SHORTCUTS_MAX_ITEMS) }),
  })
    .then(() => undefined)
    .catch(() => undefined);
}

/**
 * Configures active server sync context for write-through mutations.
 * Pass `null` on logout to stop syncing.
 */
export function configureQuickFavoriteSync(ctx: QuickFavoriteSyncContext | null): void {
  syncContext = ctx && ctx.owner ? { ...ctx } : null;
}

/**
 * Hydrates shortcuts for `owner` from GET /api/v1/users/me/shortcuts.
 * - Keeps localStorage as instant local cache.
 * - If server returns non-empty shortcuts, updates localStorage & notifies Rail.
 * - If server is empty but local cache has shortcuts, pushes local shortcuts once.
 */
export async function hydrateQuickFavoritesFromServer(
  ctx: QuickFavoriteSyncContext & { force?: boolean },
): Promise<QuickFavorite[]> {
  if (!ctx.owner || typeof window === "undefined") return [];
  configureQuickFavoriteSync(ctx);
  const url = resolveShortcutsEndpoint(ctx.serverOrigin);
  const cacheKey = `${ctx.owner}|${url}`;
  if (!ctx.force && hydratedKeys.has(cacheKey)) {
    return readQuickFavorites(ctx.owner);
  }
  const existing = inFlightHydrations.get(cacheKey);
  if (existing) return existing;

  const fetchFn = ctx.fetchImpl ?? (typeof fetch === "function" ? fetch : null);
  if (!fetchFn) return readQuickFavorites(ctx.owner);

  const task = (async (): Promise<QuickFavorite[]> => {
    try {
      const res = await fetchFn(url, {
        method: "GET",
        credentials: "include",
        headers: buildAuthHeaders(ctx.token, false),
      });
      if (!res.ok) return readQuickFavorites(ctx.owner);
      const data = (await res.json()) as { items?: unknown; updatedAt?: unknown };
      const remoteItems = normalizeUserShortcuts(data?.items);
      const hasServerAuthority = typeof data?.updatedAt === "number" && Number.isFinite(data.updatedAt);
      hydratedKeys.add(cacheKey);

      if (hasServerAuthority || remoteItems.length > 0) {
        writeLocalQuickFavorites(ctx.owner, remoteItems);
        return remoteItems;
      }

      const localItems = readQuickFavorites(ctx.owner);
      if (localItems.length > 0) {
        await pushQuickFavoritesToServer(ctx.owner, localItems);
      }
      return localItems;
    } catch {
      return readQuickFavorites(ctx.owner);
    } finally {
      inFlightHydrations.delete(cacheKey);
    }
  })();

  inFlightHydrations.set(cacheKey, task);
  return task;
}

export function resetQuickFavoriteSyncForTests(): void {
  syncContext = null;
  hydratedKeys.clear();
  inFlightHydrations.clear();
}

function writeLocalQuickFavorites(owner: string, items: QuickFavorite[]): void {
  if (!owner || typeof window === "undefined") return;
  localStorage.setItem(storageKey(owner), JSON.stringify(items.slice(0, USER_SHORTCUTS_MAX_ITEMS)));
  notify();
  window.dispatchEvent(new Event(QUICK_FAVORITE_CHANGED));
}

subscribeUserDataUpdated((detail) => {
  const deletedKey = detail?.deletedDbKey;
  if (!deletedKey || typeof window === "undefined") return;
  for (const owner of observedOwners) {
    const items = readQuickFavorites(owner);
    const kept = items.filter((entry) => entry.key !== deletedKey);
    if (kept.length !== items.length) {
      writeLocalQuickFavorites(owner, kept);
      void pushQuickFavoritesToServer(owner, kept);
    }
  }
});

let version = 0;
const notify = () => { version++; for (const listener of listeners) listener(); };
export const QUICK_FAVORITE_CHANGED = "nolo:navigation-quick-favorites-changed";

export function readQuickFavorites(owner: string): QuickFavorite[] {
  if (!owner || typeof window === "undefined") return [];
  observedOwners.add(owner);
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey(owner)) || "[]");
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    return value.filter((entry): entry is QuickFavorite =>
      !!entry && typeof entry.key === "string" && typeof entry.path === "string" &&
      typeof entry.title === "string" && typeof entry.type === "string" &&
      entry.key.length > 0 && isValidShortcutPath(entry.path)
    ).filter(entry => !seen.has(entry.key) && Boolean(seen.add(entry.key))).slice(0, USER_SHORTCUTS_MAX_ITEMS);
  } catch { return []; }
}

export function setQuickFavorite(owner: string, item: QuickFavorite, active: boolean) {
  if (!owner || typeof window === "undefined") return;
  const items = readQuickFavorites(owner).filter(entry => entry.key !== item.key);
  if (active) {
    items.push(item);
    // readQuickFavorites 已把列表截断到 12 条，若这里再取前 12 条会丢掉刚加入的
    // 新条目（用户点了「加入快捷」却毫无变化）；满额时挤掉最早的一条。
    while (items.length > USER_SHORTCUTS_MAX_ITEMS) items.shift();
  }
  const next = items.slice(0, USER_SHORTCUTS_MAX_ITEMS);
  writeLocalQuickFavorites(owner, next);
  void pushQuickFavoritesToServer(owner, next);
}

export function moveQuickFavorite(owner: string, key: string, direction: -1 | 1): void {
  if (!owner || typeof window === "undefined") return;
  const items = readQuickFavorites(owner);
  const index = items.findIndex(item => item.key === key);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= items.length) return;
  [items[index], items[target]] = [items[target]!, items[index]!];
  writeLocalQuickFavorites(owner, items);
  void pushQuickFavoritesToServer(owner, items);
}

/** Drops quick-rail pointers whose key is no longer in `validKeys` (object
 *  unfavourited or deleted) and returns how many entries were removed.
 *  Nothing is written when the stored list is already clean — every write
 *  notifies subscribers and re-renders the Rail. */
export function pruneQuickFavorites(owner: string, validKeys: Iterable<string>): number {
  if (!owner || typeof window === "undefined") return 0;
  const items = readQuickFavorites(owner);
  if (items.length === 0) return 0;
  const valid = new Set(validKeys);
  const kept = items.filter(entry => valid.has(entry.key));
  const removed = items.length - kept.length;
  if (removed === 0) return 0;
  writeLocalQuickFavorites(owner, kept);
  void pushQuickFavoritesToServer(owner, kept);
  return removed;
}

export function useQuickFavorites(owner: string): QuickFavorite[] {
  useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => version, () => 0,
  );
  const tombstones = useSyncExternalStore(
    subscribeSessionTombstones,
    getSessionTombstones,
    getEmptySessionTombstones,
  );
  const items = readQuickFavorites(owner);
  return tombstones.size === 0 ? items : items.filter((entry) => !tombstones.has(entry.key));
}

const QUICK_SHORTCUT_TYPES = new Set(["agent", "page", "table", "app", "dialog"]);

export function buildQuickShortcutAction(args: {
  owner: string | null | undefined;
  quickFavorites: readonly QuickFavorite[];
  contentKey: string;
  type: string;
  title: string;
  spaceId?: string | null;
  serverOrigin?: string;
  avatarFileId?: string | null;
  icon?: UserShortcutIcon | null;
}) {
  const { owner, quickFavorites, contentKey, type, title, spaceId, serverOrigin, avatarFileId, icon } = args;
  const normalizedType = type.toLowerCase();
  if (!owner || !QUICK_SHORTCUT_TYPES.has(normalizedType)) return undefined;
  const idx = quickFavorites.findIndex((quick) => quick.key === contentKey);
  const active = idx >= 0;
  return {
    active,
    canMoveUp: idx > 0,
    canMoveDown: idx >= 0 && idx < quickFavorites.length - 1,
    onMove: (direction: -1 | 1) => moveQuickFavorite(owner, contentKey, direction),
    onToggle: () => {
      const path =
        normalizedType === "app"
          ? buildAppDetailPath(normalizeAppRouteId(contentKey), undefined, serverOrigin)
          : buildRoutableContentPath({
              contentKey,
              type: normalizedType,
              userId: owner,
              spaceId,
            });
      setQuickFavorite(
        owner,
        {
          key: contentKey,
          type: normalizedType,
          title,
          path,
          ...(avatarFileId ? { avatarFileId } : {}),
          ...(icon ? { icon } : {}),
        },
        !active,
      );
    },
  };
}
