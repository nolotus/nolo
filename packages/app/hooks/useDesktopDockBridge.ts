// Desktop Dock 桥接（渲染层 → 宿主 `nolo-desktop-dock`）。
//
// 只读两个既有真值源，不新增状态：
// - 未读通知数：`app/notifications/notificationStore`（服务端通知记录，单一真值）；
// - 是否还有后台 Agent 在跑：见下方 `progress` 取舍说明。
//
// 只在桌面壳生效；web 侧连订阅都不建立（挂载点用 `getIsDesktopApp()` 做条件渲染），
// 因此 web 完全零副作用。宿主的 channel 是否支持（macOS Dock / Linux / Windows）
// 由宿主自己判断并静默忽略，渲染层不重复判定。

import { useEffect } from "react";

import { useUnreadNotificationCount } from "app/notifications/notificationStore";
import { sendDesktopDockState } from "app/notifications/desktopNotificationBridge";

/** 角标文案：超过 99 显示 `99+`（宿主上限 16 字符，这里保持短文案）。 */
export const formatDockBadge = (unreadCount: number): string | null => {
  if (!Number.isFinite(unreadCount) || unreadCount <= 0) return null;
  return unreadCount > 99 ? "99+" : String(Math.floor(unreadCount));
};

/**
 * Dock 状态同步。
 *
 * `progress` 的取舍：**本 PR 不发 progress**。
 * 后台 Agent 运行的可核验状态源（`chat/web/agentRunStore` 的
 * `AgentRunLifecycleRun`）只有 `status / startedAt / toolCallCount / inFlight`，
 * 拿不到"第几步 / 共几步"这种真实比例。把 0.5 之类常量塞进 `progress` 会让
 * Dock 显示一条永远停在半途的进度条——那是伪造精确度；而"运行中"本身用进度条
 * 也表达不了。按契约（"若只能表达运行中，就不要发 progress，只发 badge"），
 * 这里只发 badge。等真有分母的状态源（例如 run 的总轮数上限 + 当前轮）落地，
 * 再把 `sendDesktopDockState({ progress })` 接上——去重/清空逻辑已经在桥接里备好。
 */
export const useDesktopDockBridge = (): void => {
  const unreadCount = useUnreadNotificationCount();

  useEffect(() => {
    // 同一值不重复发（由桥接层记账）；0 未读 → 显式 `null` 清空角标。
    sendDesktopDockState({ badge: formatDockBadge(unreadCount) });
  }, [unreadCount]);
};
