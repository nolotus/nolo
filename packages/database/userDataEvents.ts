// database/userDataEvents.ts
// 跨端「用户数据已变更」通知中心。
//
// 背景：写入侧（createDialogAction / spaceContentPatch / docStore …）与读取侧
// （useUserData 的刷新订阅）历史上靠浏览器 DOM 事件
// `window.dispatchEvent(new Event("nolo-user-data-updated"))` 通信。RN/Hermes
// 没有 DOM 事件总线（`window.addEventListener` 缺失），于是「新建对话后首页
// 不刷新」「改标题后列表不动」这类 bug 在原生端必然复现。
//
// 这里用仓库已引入的 `nanostores` atom 做同进程订阅中心：
//   - `emitUserDataUpdated(detail?)`：先通知同进程订阅者（Web / RN / Node 全部
//     有效），再看环境是否支持 DOM 事件，兼容派发同名 CustomEvent/Event，
//     让仍然只听 `window.addEventListener` 的既有调用方不回归。
//   - `subscribeUserDataUpdated(listener)`：nanostores `listen`（不立即回调），
//     收到的是本次发射携带的 detail。
//
// 双通道去重：同进程发射的 DOM 事件带上 `__noloUserDataLocalEmit` 标记，
// 读取侧据此跳过自己已经通过订阅中心处理过的同一次发射。

import { atom } from "nanostores";

export const USER_DATA_UPDATED_EVENT = "nolo-user-data-updated";

/** 一次用户数据变更的载荷（乐观删除 / 乐观字段更新）。 */
export interface UserDataUpdateDetail {
  deletedDbKey?: string;
  patchedRecord?: { dbKey?: string; changes?: Record<string, unknown> };
}

/** 发射版本号：每次发射 +1，保证 nanostores 一定通知订阅者。 */
export const userDataUpdatedVersion = atom(0);

let lastEmittedDetail: UserDataUpdateDetail | undefined;

const canDispatchDomEvent = (): boolean =>
  typeof window !== "undefined" &&
  typeof (window as any).dispatchEvent === "function";

/**
 * 通知所有订阅者「用户数据已变更」。
 * 同进程订阅者同步收到通知；支持 DOM 事件的环境额外派发兼容事件。
 */
export function emitUserDataUpdated(detail?: UserDataUpdateDetail): void {
  lastEmittedDetail = detail;
  userDataUpdatedVersion.set(userDataUpdatedVersion.get() + 1);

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
