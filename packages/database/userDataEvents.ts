// database/userDataEvents.ts
// 跨端「用户数据已变更」通知中心 + 会话级 Tombstone 注册表。
//
// 设计原则：
// 1. 通知下沉到底层 DB 写操作（removeAction / purgeAction / patchAction），
//    调用方无需各自手工派发 DOM 事件；Web / RN / Node 全部通过 nanostores 生效。
// 2. 维护轻量会话级 `sessionTombstones`（atom<ReadonlySet<string>>）：
//    删除落盘即登记，回收站恢复即移出。所有读侧（useUserData / useOwnedDialogPages /
//    useSharedSpaceDialogPages / useFavoriteSidebarItems / quickFavoriteStore / 空间目录）
//    统一过滤该集合，彻底杜绝异步分页缓存导致的「删除复活」与收藏/快捷残留。
// 3. 浏览器同源多标签页通过 BroadcastChannel 自动同步删除/恢复信号。

import { atom } from "nanostores";

export const USER_DATA_UPDATED_EVENT = "nolo-user-data-updated";
const BROADCAST_CHANNEL_NAME = "nolo-user-data-updated:v1";

/** 一次用户数据变更的载荷（乐观删除 / 恢复 / 乐观字段更新）。 */
export interface UserDataUpdateDetail {
  deletedDbKey?: string;
  restoredDbKey?: string;
  patchedRecord?: { dbKey?: string; changes?: Record<string, unknown> };
}

/** 发射版本号：每次发射 +1，保证 nanostores 一定通知订阅者。 */
export const userDataUpdatedVersion = atom(0);

/** 会话级已删除 key 集合：所有读侧投影的统一删除过滤真源。 */
export const sessionTombstones = atom<ReadonlySet<string>>(new Set<string>());

const EMPTY_TOMBSTONES: ReadonlySet<string> = new Set<string>();
let lastEmittedDetail: UserDataUpdateDetail | undefined;

export function getSessionTombstones(): ReadonlySet<string> {
  return sessionTombstones.get();
}

export function getEmptySessionTombstones(): ReadonlySet<string> {
  return EMPTY_TOMBSTONES;
}

export function isSessionTombstoned(dbKey: string | null | undefined): boolean {
  if (!dbKey) return false;
  return sessionTombstones.get().has(dbKey);
}

export function markSessionTombstone(dbKey: string): void {
  const key = dbKey.trim();
  if (!key) return;
  const current = sessionTombstones.get();
  if (current.has(key)) return;
  const next = new Set(current);
  next.add(key);
  sessionTombstones.set(next);
}

export function unmarkSessionTombstone(dbKey: string): void {
  const key = dbKey.trim();
  if (!key) return;
  const current = sessionTombstones.get();
  if (!current.has(key)) return;
  const next = new Set(current);
  next.delete(key);
  sessionTombstones.set(next);
}

export function clearSessionTombstones(): void {
  if (sessionTombstones.get().size === 0) return;
  sessionTombstones.set(new Set<string>());
}

export function subscribeSessionTombstones(listener: () => void): () => void {
  return sessionTombstones.listen(() => {
    listener();
  });
}

const canDispatchDomEvent = (): boolean =>
  typeof window !== "undefined" &&
  typeof (window as any).dispatchEvent === "function";

let broadcastChannel: BroadcastChannel | null = null;

const getBroadcastChannel = (): BroadcastChannel | null => {
  if (broadcastChannel) return broadcastChannel;
  if (typeof BroadcastChannel !== "function") return null;
  try {
    const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent) => {
      const data = event?.data;
      if (data && typeof data === "object") {
        emitUserDataUpdatedInternal(data as UserDataUpdateDetail, true);
      }
    };
    broadcastChannel = channel;
    return channel;
  } catch {
    return null;
  }
};

function emitUserDataUpdatedInternal(
  detail: UserDataUpdateDetail | undefined,
  fromBroadcast: boolean,
): void {
  if (detail?.deletedDbKey) {
    markSessionTombstone(detail.deletedDbKey);
  }
  if (detail?.restoredDbKey) {
    unmarkSessionTombstone(detail.restoredDbKey);
  }

  lastEmittedDetail = detail;
  userDataUpdatedVersion.set(userDataUpdatedVersion.get() + 1);

  if (!fromBroadcast) {
    const channel = getBroadcastChannel();
    if (channel) {
      try {
        channel.postMessage(detail ?? {});
      } catch {
        // Cross-tab sync is best-effort.
      }
    }
  }

  if (!canDispatchDomEvent()) return;
  try {
    const event =
      detail && typeof CustomEvent === "function"
        ? new CustomEvent(USER_DATA_UPDATED_EVENT, { detail })
        : typeof Event === "function"
          ? new Event(USER_DATA_UPDATED_EVENT)
          : null;
    if (!event) return;
    // 标记：同一次发射已由订阅中心派发过，读取侧不要重复处理。
    (event as any).__noloUserDataLocalEmit = true;
    window.dispatchEvent(event);
  } catch {
    // 兼容通道是 best-effort：DOM 派发失败不得影响同进程通知。
  }
}

/**
 * 通知所有订阅者「用户数据已变更」。
 * 同进程订阅者同步收到通知；自动更新 sessionTombstones；
 * 支持 DOM/BroadcastChannel 的环境额外派发兼容事件与跨标签页同步。
 */
export function emitUserDataUpdated(detail?: UserDataUpdateDetail): void {
  emitUserDataUpdatedInternal(detail, false);
}

/**
 * 订阅用户数据变更（不立即回调）。返回取消订阅函数。
 * 无 DOM 环境（RN / Node）同样生效——这正是修复原生端不刷新的关键。
 */
export function subscribeUserDataUpdated(
  listener: (detail?: UserDataUpdateDetail) => void,
): () => void {
  return userDataUpdatedVersion.listen(() => {
    listener(lastEmittedDetail);
  });
}

/** 读取 DOM 事件携带的 detail（非 CustomEvent 时为 undefined）。 */
export function readUserDataUpdateDetail(
  event: unknown,
): UserDataUpdateDetail | undefined {
  if (!event || typeof event !== "object") return undefined;
  const detail = (event as { detail?: unknown }).detail;
  return detail && typeof detail === "object"
    ? (detail as UserDataUpdateDetail)
    : undefined;
}

/** 该 DOM 事件是否由本模块的同进程发射产生（避免重复处理）。 */
export function isLocalUserDataUpdateEvent(event: unknown): boolean {
  return Boolean(
    event && typeof event === "object" && (event as any).__noloUserDataLocalEmit,
  );
}
