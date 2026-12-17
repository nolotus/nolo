import { useSyncExternalStore } from "react";

import type {
  NotificationActionLink,
  NotificationFilterCategory,
  NotificationKind,
  NotificationMetricChip,
  NotificationRecord,
  NotificationsBatchAction,
} from "app/notifications/model";

// Module store for notifications — peeled out of Redux.
// Mirrors packages/app/appInspector/appInspectorStore.ts:
//   - listeners Set + version counter
//   - notify/bump with try/catch around each listener
//   - hooks call useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
//     (third arg required for SSR; App/layout consumers render on server)
export type AppNotification = {
  id: string;
  kind: NotificationKind;
  title: string;
  message?: string;
  summary?: string;
  category?: NotificationFilterCategory;
  metrics?: NotificationMetricChip[];
  subjectKey?: string;
  actions?: NotificationActionLink[];
  createdAt: number;
  updatedAt: number;
  read: boolean;
  archived?: boolean;
  href?: string;
  dialogId?: string;
  spaceId?: string;
  record: NotificationRecord;
};

const MAX_NOTIFICATION_ITEMS = 100;

export interface NotificationStoreState {
  ownerUserId: string | null;
  items: AppNotification[];
  archivedItems: AppNotification[];
  /** true after the first successful hydrate; prevents duplicate remote fetches
   *  when multiple components mount useUserNotifications. */
  hydrated: boolean;
  archivedHydrated: boolean;
}

const createInitialState = (): NotificationStoreState => ({
  ownerUserId: null,
  items: [],
  archivedItems: [],
  hydrated: false,
  archivedHydrated: false,
});

const hasTimestamp = (value: unknown): boolean =>
  (typeof value === "number" && Number.isFinite(value)) ||
  (typeof value === "string" && value.trim().length > 0);

const isDeletedItem = (item: AppNotification): boolean =>
  hasTimestamp(item.record.deletedAt);

const isArchivedItem = (item: AppNotification): boolean =>
  Boolean(item.archived) || hasTimestamp(item.record.archivedAt);

const sortItems = (items: AppNotification[]): AppNotification[] =>
  [...items].sort((left, right) => {
    if (right.createdAt !== left.createdAt) {
      return right.createdAt - left.createdAt;
    }
    return right.updatedAt - left.updatedAt;
  });

const dedupeItems = (items: AppNotification[]): AppNotification[] => {
  const nextMap = new Map<string, AppNotification>();
  for (const item of items) {
    const existing = nextMap.get(item.id);
    if (!existing || item.updatedAt >= existing.updatedAt) {
      nextMap.set(item.id, item);
    }
  }
  return Array.from(nextMap.values());
};

const listeners = new Set<() => void>();
let version = 0;

let state: NotificationStoreState = createInitialState();

const notify = (): void => {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* subscriber errors must not break mutators */
    }
  }
};

const bump = (): void => {
  version += 1;
  notify();
};

const withReadMarked = (
  item: AppNotification,
  readAt: number
): AppNotification => ({
  ...item,
  read: true,
  updatedAt: Math.max(item.updatedAt, readAt),
  record: {
    ...item.record,
    readAt,
    updatedAt: Math.max(item.record.updatedAt, readAt),
  },
});

const withUnreadMarked = (
  item: AppNotification,
  now: number
): AppNotification => {
  const nextRecord: NotificationRecord = {
    ...item.record,
    updatedAt: Math.max(item.record.updatedAt, now),
  };
  delete nextRecord.readAt;
  return {
    ...item,
    read: false,
    updatedAt: Math.max(item.updatedAt, now),
    record: nextRecord,
  };
};

const withArchivedMarked = (
  item: AppNotification,
  now: number
): AppNotification => {
  const readAt = typeof item.record.readAt === "number" ? item.record.readAt : now;
  const archivedAt =
    typeof item.record.archivedAt === "number" ? item.record.archivedAt : now;
  return {
    ...item,
    read: true,
    archived: true,
    updatedAt: Math.max(item.updatedAt, now),
    record: {
      ...item.record,
      readAt,
      archivedAt,
      updatedAt: Math.max(item.record.updatedAt, now),
    },
  };
};

const withUnarchivedMarked = (
  item: AppNotification,
  now: number
): AppNotification => {
  const nextRecord: NotificationRecord = {
    ...item.record,
    updatedAt: Math.max(item.record.updatedAt, now),
  };
  delete nextRecord.archivedAt;
  return {
    ...item,
    archived: false,
    updatedAt: Math.max(item.updatedAt, now),
    record: nextRecord,
  };
};

// --- Mutators (plain functions — NOT Redux actions) ---

export function clearNotificationStore(): void {
  state = createInitialState();
  bump();
}

export function getNotificationStoreOwnerUserId(): string | null {
  return state.ownerUserId;
}

export function replaceNotifications(
  items: AppNotification[],
  ownerUserId?: string | null,
): void {
  const nextOwner = ownerUserId !== undefined ? ownerUserId : state.ownerUserId;
  const ownerChanged = ownerUserId !== undefined && ownerUserId !== state.ownerUserId;
  const activeOnly = items.filter((item) => !isDeletedItem(item) && !isArchivedItem(item));
  state = {
    ownerUserId: nextOwner,
    items: sortItems(dedupeItems(activeOnly)).slice(0, MAX_NOTIFICATION_ITEMS),
    archivedItems: ownerChanged ? [] : state.archivedItems,
    hydrated: true,
    archivedHydrated: ownerChanged ? false : state.archivedHydrated,
  };
  bump();
}

export function replaceArchivedNotifications(
  items: AppNotification[],
  ownerUserId?: string | null,
): void {
  const nextOwner = ownerUserId !== undefined ? ownerUserId : state.ownerUserId;
  const archivedOnly = items
    .filter((item) => !isDeletedItem(item) && isArchivedItem(item))
    .map((item) => ({ ...item, archived: true }));
  state = {
    ...state,
    ownerUserId: nextOwner,
    archivedItems: sortItems(dedupeItems(archivedOnly)).slice(0, MAX_NOTIFICATION_ITEMS),
    archivedHydrated: true,
  };
  bump();
}

export function addNotification(
  item: AppNotification,
  options?: { authoritative?: boolean },
): void {
  const nextActive = state.items.filter((entry) => entry.id !== item.id);
  const nextArchived = state.archivedItems.filter((entry) => entry.id !== item.id);

  if (isDeletedItem(item)) {
    state = {
      ...state,
      items: sortItems(nextActive),
      archivedItems: sortItems(nextArchived),
    };
    bump();
    return;
  }

  if (isArchivedItem(item)) {
    nextArchived.unshift({ ...item, archived: true, read: true });
    state = {
      ...state,
      items: sortItems(nextActive),
      archivedItems: sortItems(nextArchived).slice(0, MAX_NOTIFICATION_ITEMS),
    };
    bump();
    return;
  }

  const prev = state.items.find((entry) => entry.id === item.id);
  let mergedItem: AppNotification;
  if (!prev) {
    mergedItem = { ...item, archived: false };
  } else if (options?.authoritative && item.updatedAt > prev.updatedAt) {
    mergedItem = { ...item, archived: false };
  } else {
    mergedItem = {
      ...item,
      archived: false,
      read: prev.read || item.read,
      record: {
        ...item.record,
        readAt:
          typeof prev.record.readAt === "number"
            ? prev.record.readAt
            : item.record.readAt,
      },
    };
  }

  nextActive.unshift(mergedItem);
  state = {
    ...state,
    items: sortItems(nextActive).slice(0, MAX_NOTIFICATION_ITEMS),
    archivedItems: sortItems(nextArchived),
  };
  bump();
}

export function markNotificationRead(args: { id: string; readAt: number }): void {
  const idx = state.items.findIndex((entry) => entry.id === args.id);
  if (idx < 0) return;
  const nextItems = state.items.slice();
  nextItems[idx] = withReadMarked(nextItems[idx], args.readAt);
  state = {
    ...state,
    items: sortItems(nextItems),
  };
  bump();
}

export function markAllNotificationsRead(args: { readAt: number }): void {
  if (state.items.length === 0) return;
  state = {
    ...state,
    items: sortItems(state.items.map((item) => withReadMarked(item, args.readAt))),
  };
  bump();
}

export function applyNotificationBatchLocally(args: {
  action: NotificationsBatchAction;
  notificationIds: string[];
  now: number;
}): NotificationRecord[] {
  const idSet = new Set(args.notificationIds);
  if (idSet.size === 0) return [];

  const updatedRecords: NotificationRecord[] = [];
  let nextActive = state.items.slice();
  let nextArchived = state.archivedItems.slice();

  if (args.action === "read") {
    nextActive = nextActive.map((item) => {
      if (!idSet.has(item.id) || item.read) return item;
      const updated = withReadMarked(item, args.now);
      updatedRecords.push(updated.record);
      return updated;
    });
  } else if (args.action === "unread") {
    nextActive = nextActive.map((item) => {
      if (!idSet.has(item.id) || !item.read) return item;
      const updated = withUnreadMarked(item, args.now);
      updatedRecords.push(updated.record);
      return updated;
    });
  } else if (args.action === "archive") {
    const remainingActive: AppNotification[] = [];
    for (const item of nextActive) {
      if (idSet.has(item.id)) {
        const archived = withArchivedMarked(item, args.now);
        updatedRecords.push(archived.record);
        nextArchived = nextArchived.filter((entry) => entry.id !== item.id);
        nextArchived.unshift(archived);
      } else {
        remainingActive.push(item);
      }
    }
    nextActive = remainingActive;
  } else if (args.action === "unarchive") {
    const remainingArchived: AppNotification[] = [];
    for (const item of nextArchived) {
      if (idSet.has(item.id)) {
        const restored = withUnarchivedMarked(item, args.now);
        updatedRecords.push(restored.record);
        nextActive = nextActive.filter((entry) => entry.id !== item.id);
        nextActive.unshift(restored);
      } else {
        remainingArchived.push(item);
      }
    }
    nextArchived = remainingArchived;
  } else if (args.action === "delete") {
    const collectDeleted = (item: AppNotification) => {
      updatedRecords.push({
        ...item.record,
        deletedAt: args.now,
        updatedAt: Math.max(item.record.updatedAt, args.now),
      });
    };
    nextActive = nextActive.filter((item) => {
      if (idSet.has(item.id)) {
        collectDeleted(item);
        return false;
      }
      return true;
    });
    nextArchived = nextArchived.filter((item) => {
      if (idSet.has(item.id)) {
        collectDeleted(item);
        return false;
      }
      return true;
    });
  }

  state = {
    ...state,
    items: sortItems(nextActive).slice(0, MAX_NOTIFICATION_ITEMS),
    archivedItems: sortItems(nextArchived).slice(0, MAX_NOTIFICATION_ITEMS),
  };
  bump();
  return updatedRecords;
}

export function getNotificationStoreStateSnapshot(): NotificationStoreState {
  return {
    ownerUserId: state.ownerUserId,
    items: state.items.slice(),
    archivedItems: state.archivedItems.slice(),
    hydrated: state.hydrated,
    archivedHydrated: state.archivedHydrated,
  };
}

export function restoreNotificationStoreStateSnapshot(
  snapshot: NotificationStoreState,
): void {
  state = {
    ownerUserId: snapshot.ownerUserId,
    items: snapshot.items.slice(),
    archivedItems: snapshot.archivedItems.slice(),
    hydrated: snapshot.hydrated,
    archivedHydrated: snapshot.archivedHydrated,
  };
  bump();
}

// --- Sync reads (return live arrays/refs — same as reading Redux state) ---

export function getNotifications(): AppNotification[] {
  return sortItems(state.items);
}

export function getArchivedNotifications(): AppNotification[] {
  return sortItems(state.archivedItems);
}

export function getUnreadNotifications(): AppNotification[] {
  return getNotifications().filter((item) => item.read === false);
}

export function getUnreadNotificationCount(): number {
  return getUnreadNotifications().length;
}

export function getNotificationsHydrated(): boolean {
  return state.hydrated;
}

export function getArchivedNotificationsHydrated(): boolean {
  return state.archivedHydrated;
}

// --- useSyncExternalStore ---

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSnapshot(): number {
  return version;
}

export function useNotifications(): AppNotification[] {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return getNotifications();
}

export function useArchivedNotifications(): AppNotification[] {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return getArchivedNotifications();
}

export function useUnreadNotificationCount(): number {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return getUnreadNotificationCount();
}

export function useNotificationsHydrated(): boolean {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return getNotificationsHydrated();
}

export function useArchivedNotificationsHydrated(): boolean {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return getArchivedNotificationsHydrated();
}

export function resetNotificationStoreForTests(): void {
  state = createInitialState();
  bump();
}