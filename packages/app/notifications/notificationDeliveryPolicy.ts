// 新消息通知的投递判定（纯函数，无 React / store / DOM 依赖）。
//
// 为什么单独成模块：这条判定有两个容易漂移的分支（桌面壳 vs web），
// 且桌面壳的"用户不在看"不能用 `document.visibilityState` 单独判——
// CEF/Electrobun 在窗口最小化或被完全遮挡时**未必**把 visibilityState
// 置为 hidden，只靠它会让桌面端"接上了但永远不响"。
//
// 判据：
// - 桌面壳：`visibilityState !== "visible"` **或** `document.hasFocus() === false`
//   任一成立即视为"用户不在看"（最小化/失焦）。两条信号取并集 —— 单一信号
//   误报"在看"时另一条仍可兜住；两条都报"在看"时才安静（与改动前等价，不会更吵）。
// - web：只看 `visibilityState`（与改动前一致；`hasFocus` 不参与，避免把
//   iframe/弹窗焦点抢走当成"用户离开"而误弹系统通知）。
// - 桌面壳走宿主原生通知，不需要 web Notification 权限；web 必须有 `granted`。
// - 同一条消息已通知过 → 一律不投递（调用方的去重真值）。

export type NotificationDeliveryInput = {
  /** 桌面壳（`getIsDesktopApp()`）。 */
  desktop: boolean;
  /** `document.visibilityState`；拿不到时为 `undefined`。 */
  visibilityState: string | undefined;
  /**
   * `document.hasFocus()` 的返回值；`undefined` 表示该运行环境拿不到这个信号
   * （不猜测，退化为只看 visibilityState）。
   */
  hasFocus: boolean | undefined;
  /** `Notification.permission`；仅 web 分支参与判定（桌面壳不需要它）。 */
  permission: string | undefined;
  /** 这条消息是否已经被通知过。 */
  alreadyNotified: boolean;
};

/** `desktop` = 走宿主原生通知；`web` = 走 `new Notification`；`none` = 不通知。 */
export type NotificationDelivery = "desktop" | "web" | "none";

export function resolveNotificationDelivery(
  input: NotificationDeliveryInput,
): NotificationDelivery {
  if (input.alreadyNotified) return "none";

  // 页面"不在前台"：与改动前的 web 语义逐字一致（`=== "visible"` 才算在前台，
  // 因此 `hidden` 与罕见的 `prerender` 都算离开）。
  const pageLeft = input.visibilityState !== "visible";

  if (input.desktop) {
    return pageLeft || input.hasFocus === false ? "desktop" : "none";
  }

  return pageLeft && input.permission === "granted" ? "web" : "none";
}
