// web/desktopWindowCommands.ts
//
// 桌面壳「窗口内快捷键 → 宿主命令」的纯判定（不依赖 React / DOM，便于单测）。
//
// 为什么需要它：Linux 打包版没有原生应用菜单（见
// packages/desktop/src/bun/index.ts 的 setupDesktopNavigationMenu），
// 缩放 / 前进后退 / 刷新在 Linux（以及 Windows 的等价场景）没有菜单入口，
// 只能靠页面聚焦时的 keydown。这里只输出命令名，真正的窗口操作留在宿主侧，
// 且宿主对命令名走白名单校验（webview 是不可信输入源）。

export type DesktopWindowCommandPlatform = "darwin" | "other";

export type DesktopWindowCommandAction =
  | "navigate-back"
  | "navigate-forward"
  | "reload"
  | "zoom-in"
  | "zoom-out"
  | "zoom-reset";

/** 渲染层 → 宿主的 host-message 类型。 */
export const DESKTOP_WINDOW_COMMAND_MESSAGE_TYPE = "nolo-desktop-window-command";

export type DesktopWindowCommandKeyEvent = {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  defaultPrevented?: boolean;
};

export type DesktopWindowCommandOptions = {
  platform?: DesktopWindowCommandPlatform;
  /**
   * 焦点在输入框 / 可编辑区。
   * Alt+Left / Alt+Right 在文本里是「按词移动光标」，不能让快捷键抢走；
   * 缩放与刷新在浏览器里与焦点无关，保持一贯行为。
   */
  editableTarget?: boolean;
};

/** 从 navigator 形状判断是否 macOS 键位（Cmd 而非 Ctrl）。 */
export const resolveDesktopWindowPlatform = (
  source: { platform?: string; userAgent?: string } | null | undefined = globalThis
    .navigator,
): DesktopWindowCommandPlatform => {
  const haystack = `${source?.platform ?? ""} ${source?.userAgent ?? ""}`;
  return /Mac|iPhone|iPad|iPod/i.test(haystack) ? "darwin" : "other";
};

/**
 * 是否安装窗口内 keydown 快捷键。
 *
 * macOS 有原生应用菜单，宿主 (setupDesktopNavigationMenu) 已经在菜单里注册了
 * 同样的 accelerator（CommandOrControl+=/-/0/R、Cmd+[ / Cmd+]）。渲染层再装
 * 一份时，AppKit 的 key equivalent 与 webview keydown 是否都会到达不可靠，
 * 两者同时命中会让缩放跳两档、reload 执行两次，所以 darwin 不安装。
 *
 * 如果将来 macOS 也改成没有原生菜单（删掉那个菜单），这里必须一并放开
 * darwin，否则 mac 上会失去这组快捷键。
 */
export const shouldInstallDesktopWindowCommands = (
  platform: DesktopWindowCommandPlatform,
): boolean => platform !== "darwin";

/**
 * 把一次 keydown 映射成桌面窗口命令；不命中返回 null。
 *
 * 映射：
 * - Cmd/Ctrl + `=` / `+` → zoom-in
 * - Cmd/Ctrl + `-` / `_` → zoom-out
 * - Cmd/Ctrl + `0`       → zoom-reset
 * - Cmd/Ctrl + `R`       → reload
 * - macOS：Cmd + `[` / Cmd + `]`；其它平台：Alt + Left / Alt + Right
 *   → navigate-back / navigate-forward
 */
export const resolveDesktopWindowCommand = (
  event: DesktopWindowCommandKeyEvent,
  options: DesktopWindowCommandOptions = {},
): DesktopWindowCommandAction | null => {
  if (event.defaultPrevented) return null;
  const platform = options.platform ?? resolveDesktopWindowPlatform();
  const key = event.key;
  if (!key) return null;

  const meta = event.metaKey === true;
  const ctrl = event.ctrlKey === true;
  const alt = event.altKey === true;

  // Cmd 是 macOS 的「命令」修饰键，Ctrl 不是（Ctrl+方向键在 mac 上是 App
  // 自己的导航键位）；Windows/Linux 反之。要求两侧不相交，避免 AltGr
  // （Ctrl+Alt）之类的组合被误判成命令。
  const commandModifier = platform === "darwin" ? meta && !ctrl : ctrl && !meta;

  if (commandModifier && !alt) {
    if (key === "=" || key === "+") return "zoom-in";
    if (key === "-" || key === "_") return "zoom-out";
    if (key === "0") return "zoom-reset";
    if (key === "r" || key === "R") return "reload";
    if (platform === "darwin") {
      if (key === "[") return "navigate-back";
      if (key === "]") return "navigate-forward";
    }
  }

  if (platform !== "darwin" && alt && !meta && !ctrl) {
    if (key === "ArrowLeft" || key === "Left") {
      return options.editableTarget ? null : "navigate-back";
    }
    if (key === "ArrowRight" || key === "Right") {
      return options.editableTarget ? null : "navigate-forward";
    }
  }

  return null;
};
