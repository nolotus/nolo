// packages/desktop/src/bun/desktopMenuMode.ts
//
// 桌面端原生应用菜单的三种模式（纯函数，便于单测）：
// - "full"       有可用的原生菜单，装 File/Edit/View 完整菜单（macOS）
// - "clear-only" 原生菜单不可用但清空是安全的（Windows）
// - "suppressed" Linux 上连 setApplicationMenu 都不调用（见下面的实测口径）
//
// 单独抽出来是因为原来靠 `indexOf` 断言源码里的分支顺序，守卫被去掉也照样
// 通过（假绿）；真正的判据是「平台 → 模式」这一层行为。
//
// Linux 噪音的**实测口径（不要写成"已消除"）**：
// - `Application menus are not supported on Linux` 一行里，只有
//   `ApplicationMenu.setApplicationMenu` 触发的那 1 条是**我们能控的**；
//   "suppressed" 让 Linux 不再调用它，因此不再产生这一条。
// - 剩余 **2 条/窗口**在原生创建窗口时打印（`creating BrowserWindow` 之后立刻
//   出现），来自 Electrobun 原生 wrapper 在 Linux 上的行为，属上游限制，我们的
//   代码无法消除：单窗口启动 2 条，再开一个 Nolo Browser 窗口变 4 条。
//   历史对照：合并前（无本机制）单窗口 3 条。

export type DesktopMenuMode = "full" | "clear-only" | "suppressed";

export const resolveDesktopMenuMode = (platform: string): DesktopMenuMode => {
  if (platform === "linux") return "suppressed";
  if (platform === "win32") return "clear-only";
  return "full";
};
