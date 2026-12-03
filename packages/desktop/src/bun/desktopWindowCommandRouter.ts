// packages/desktop/src/bun/desktopWindowCommandRouter.ts
//
// 渲染层（webview，不可信）发来的窗口命令 → 宿主动作的准入判定。
// 纯函数，不碰 BrowserWindow / electrobun：index.ts 只负责把 apply 结果落到
// 窗口上，单测可以直接锁准入行为。

export const DESKTOP_WINDOW_COMMANDS = [
  "navigate-back",
  "navigate-forward",
  "reload",
  "zoom-in",
  "zoom-out",
  "zoom-reset",
] as const;

export type DesktopWindowCommandAction = (typeof DESKTOP_WINDOW_COMMANDS)[number];

const ALLOWED_DESKTOP_WINDOW_COMMANDS: ReadonlySet<string> = new Set(
  DESKTOP_WINDOW_COMMANDS,
);

export type DesktopWindowCommandDecision =
  | { kind: "apply"; action: DesktopWindowCommandAction }
  | { kind: "drop"; reason: string };

/** detail 里 action 只当日志文案用，截断避免不可信长串刷日志。 */
const MAX_LOGGED_ACTION_CHARS = 64;

export const resolveDesktopWindowCommandDecision = (
  detail: unknown,
): DesktopWindowCommandDecision => {
  if (typeof detail !== "object" || detail === null) {
    return { kind: "drop", reason: "detail is not an object" };
  }
  const action = (detail as { action?: unknown }).action;
  if (typeof action !== "string") {
    return { kind: "drop", reason: "action is not a string" };
  }
  if (!ALLOWED_DESKTOP_WINDOW_COMMANDS.has(action)) {
    return {
      kind: "drop",
      reason: `unsupported action: ${JSON.stringify(action.slice(0, MAX_LOGGED_ACTION_CHARS))}`,
    };
  }
  return { kind: "apply", action: action as DesktopWindowCommandAction };
};
