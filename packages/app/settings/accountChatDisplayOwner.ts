/** Chat presentation defaults shared by the account preferences store and SSR. */
export const DEFAULT_CHAT_UI_PREFERENCES = Object.freeze({
  showThinking: true,
  showScrollToTopButton: false,
  showScrollToBottomButton: false,
  // 默认关闭以降噪：新建文件仅显示路径，不展示正文和 Diff 切换。
  showNewFileDiff: false,
  // 默认关闭以降噪：tree 保留命令和退出码，输出区显示隐藏提示。
  showShellTreeOutput: false,
});

export type ChatUiPreferences = Readonly<Record<keyof typeof DEFAULT_CHAT_UI_PREFERENCES, boolean>>;
export const CHAT_UI_PREFERENCE_KEYS = Object.keys(DEFAULT_CHAT_UI_PREFERENCES) as (keyof ChatUiPreferences)[];
