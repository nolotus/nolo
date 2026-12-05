// 桌面壳「原生通知 / Dock」桥接的**发送侧**（渲染层 → 宿主）。
//
// 宿主接收端已经实现，本文件只消费它的契约，不改宿主：
//   packages/desktop/src/bun/desktopNotificationsAndDock.ts
// 契约（宿主侧语义，勿在此"补充"）：
//  1. `nolo-desktop-notify { title, body?, subtitle?, silent? }` → 原生通知；
//     通知被点击时由宿主自己唤起主窗口，渲染层无需处理。
//  2. `nolo-desktop-dock { badge?, progress? }` → macOS Dock 角标/进度；
//     Linux/Windows 上宿主返回 supported=false 并静默忽略。
// 长度上限（宿主截断）：标题 160、正文 500、badge 16 —— 发送侧不得依赖超长值。
//
// 传输通道是宿主注入的 `window.__electrobunSendToHost`（浏览器里不存在），
// 因此这里所有函数在 web 侧都是 no-op，返回 false。

export const DESKTOP_NOTIFY_MESSAGE_TYPE = "nolo-desktop-notify";
export const DESKTOP_DOCK_MESSAGE_TYPE = "nolo-desktop-dock";

export type DesktopNotifyMessage = {
  type: typeof DESKTOP_NOTIFY_MESSAGE_TYPE;
  title: string;
  body?: string;
  subtitle?: string;
  silent?: boolean;
};

export type DesktopDockMessage = {
  type: typeof DESKTOP_DOCK_MESSAGE_TYPE;
  badge?: string | null;
  progress?: number | null;
};

export type DesktopHostMessage = DesktopNotifyMessage | DesktopDockMessage;

type SendToHost = (message: DesktopHostMessage) => void;

function resolveSendToHost(): SendToHost | null {
  const candidate = (globalThis as { __electrobunSendToHost?: unknown })
    .__electrobunSendToHost;
  return typeof candidate === "function" ? (candidate as SendToHost) : null;
}

function bounded(value: unknown, maxChars: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  // 发送侧预裁一次只是为了少发无用字节；真值仍是宿主截断。
  return trimmed.length > maxChars ? trimmed.slice(0, maxChars) : trimmed;
}

/**
 * 发送一条原生通知。返回 true 表示消息已交给宿主桥接，
 * **不**代表通知已展示（宿主可能不支持 / 被系统静音）。
 */
export function sendDesktopNotify(input: {
  title: string;
  body?: string;
  subtitle?: string;
  silent?: boolean;
}): boolean {
  const title = bounded(input.title, 160);
  if (!title) return false;
  const sendToHost = resolveSendToHost();
  if (!sendToHost) return false;
  const body = bounded(input.body, 500);
  const subtitle = bounded(input.subtitle, 160);
  const message: DesktopNotifyMessage = {
    type: DESKTOP_NOTIFY_MESSAGE_TYPE,
    title,
    ...(body ? { body } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(typeof input.silent === "boolean" ? { silent: input.silent } : {}),
  };
  try {
    sendToHost(message);
    return true;
  } catch (error) {
    console.warn("[desktop] send notify host message failed", error);
    return false;
  }
}

/** `null` / 空串都是"清空角标"的唯一表示（宿主侧同样如此收敛）。 */
export function normalizeDockBadge(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed ? trimmed : null;
}

/** 越界/非法 → `null`（＝清空），不猜一个看起来合理的值。 */
export function normalizeDockProgress(
  value: number | null | undefined,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value));
}

// 轻量记账：同一值不重复发 host-message（Dock 状态每秒都可能被重算，
// 不去重就会变成每秒一条 IPC）。`undefined` 表示"从未发送过"，
// 与"发送过 null（清空）"区分开。
let lastSentBadge: string | null | undefined;
let lastSentProgress: number | null | undefined;

export type DesktopDockState = {
  badge?: string | null;
  progress?: number | null;
};

/**
 * 发送 Dock 状态；只把**变化了的**字段装进消息，全都没变则不发。
 * 返回 true 表示本次真的发了一条 host-message。
 */
export function sendDesktopDockState(state: DesktopDockState): boolean {
  const sendToHost = resolveSendToHost();
  if (!sendToHost) return false;

  const message: DesktopDockMessage = { type: DESKTOP_DOCK_MESSAGE_TYPE };
  let changed = false;
  let nextBadge = lastSentBadge;
  let nextProgress = lastSentProgress;

  if (state.badge !== undefined) {
    const badge = normalizeDockBadge(state.badge);
    if (badge !== lastSentBadge) {
      message.badge = badge;
      nextBadge = badge;
      changed = true;
    }
  }
  if (state.progress !== undefined) {
    const progress = normalizeDockProgress(state.progress);
    if (progress !== lastSentProgress) {
      message.progress = progress;
      nextProgress = progress;
      changed = true;
    }
  }
  if (!changed) return false;

  try {
    sendToHost(message);
  } catch (error) {
    console.warn("[desktop] send dock host message failed", error);
    return false;
  }
  // 只在真的发出去之后记账：桥接不在（或抛错）时值仍算"未发送"，
  // 之后宿主可用的那次不会被误跳过。
  lastSentBadge = nextBadge;
  lastSentProgress = nextProgress;
  return true;
}

/** 单元测试专用：清空记账，避免用例之间互相污染。 */
export function resetDesktopDockBridgeForTests(): void {
  lastSentBadge = undefined;
  lastSentProgress = undefined;
}
