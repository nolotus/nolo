// packages/desktop/src/bun/browserTabs.ts
//
// Nolo Browser 的标签状态机（纯函数）。
//
// 为什么状态机在宿主侧而不是壳页里：壳页（views://browser/index.html）是纯视图，
// 只负责渲染状态、发意图。所有"新建/切换/关闭/更新"的转移都由这里决定，因此
// 转移语义可以在 bun 里直接单测，不需要启动 CEF/WebView。
//
// 不变量（每个导出的转移函数都保持）：
// 1. tabs 永远非空：关闭最后一个标签会重置为一个空白标签（不关闭窗口，见
//    closeBrowserTab 注释），所以 activeId 永远是某个真实 tab 的 id。
// 2. 每个 tab 的 url 与 title 独立保存：切换标签只是换 activeId，不改写任何
//    tab 的 url/title，所以"切换标签不丢 URL"是结构上的保证。
// 3. 未知 tabId / 越界索引一律返回原 state（no-op），不抛异常。

export const BLANK_TAB_URL = "about:blank";
export const NEW_TAB_TITLE = "New Tab";
const MAX_TAB_TITLE_LENGTH = 120;
const MAX_TAB_URL_LENGTH = 32_768;
/** Soft cap on concurrently open Nolo Browser tabs to bound WebView memory usage. */
export const DEFAULT_MAX_BROWSER_TABS = 20;
/** Hard upper cap on concurrently open Nolo Browser tabs to prevent unbounded WebView memory growth. */
export const MAX_ALLOWED_BROWSER_TABS = 50;

export type BrowserTab = {
  id: string;
  url: string;
  title: string;
};

export type BrowserTabsState = {
  tabs: BrowserTab[];
  activeId: string;
};

function normalizeUrl(url: string | undefined | null): string {
  const trimmed = typeof url === "string" ? url.trim() : "";
  if (trimmed.length === 0) return BLANK_TAB_URL;
  return trimmed.length > MAX_TAB_URL_LENGTH
    ? trimmed.slice(0, MAX_TAB_URL_LENGTH)
    : trimmed;
}

function normalizeTitle(
  title: string | undefined | null,
  url: string,
): string {
  const trimmed = typeof title === "string" ? title.trim() : "";
  if (trimmed) return trimmed.slice(0, MAX_TAB_TITLE_LENGTH);
  // url === about:blank 时不把 "about:blank" 当标题显示
  if (url !== BLANK_TAB_URL) return url.slice(0, MAX_TAB_TITLE_LENGTH);
  return NEW_TAB_TITLE;
}

/**
 * 下一个 tab id：单调递增（取现有 `tab-<n>` 的最大 n + 1），不复用已关闭的 id，
 * 这样壳页里按 id 建立的 webview 元素不会跟旧元素撞车。
 */
export function nextBrowserTabId(tabs: readonly BrowserTab[]): string {
  let max = 0;
  for (const tab of tabs) {
    const match = /^tab-(\d+)$/.exec(tab.id);
    if (!match) continue;
    const value = Number.parseInt(match[1] ?? "", 10);
    if (Number.isFinite(value) && value > max) max = value;
  }
  return `tab-${max + 1}`;
}

export function createBrowserTabsState(
  initialUrl?: string | null,
): BrowserTabsState {
  const url = normalizeUrl(initialUrl);
  const tab: BrowserTab = { id: "tab-1", url, title: normalizeTitle(null, url) };
  return { tabs: [tab], activeId: tab.id };
}

export function addBrowserTab(
  state: BrowserTabsState,
  options: {
    url?: string | null;
    title?: string | null;
    id?: string;
    maxTabs?: number;
  } = {},
): BrowserTabsState {
  const url = normalizeUrl(options.url);
  // Compute monotonic id BEFORE any cap eviction so evicted ids are never reused.
  const id = options.id ?? nextBrowserTabId(state.tabs);
  if (state.tabs.some((tab) => tab.id === id)) return state;
  const tab: BrowserTab = {
    id,
    url,
    title: normalizeTitle(options.title ?? null, url),
  };
  const maxTabs =
    typeof options.maxTabs === "number" && Number.isInteger(options.maxTabs) && options.maxTabs >= 1
      ? Math.min(options.maxTabs, MAX_ALLOWED_BROWSER_TABS)
      : DEFAULT_MAX_BROWSER_TABS;
  let existing = state.tabs;
  if (existing.length >= maxTabs) {
    const evictCount = existing.length - maxTabs + 1;
    const evictedIds = new Set<string>();
    for (const candidate of existing) {
      if (evictedIds.size >= evictCount) break;
      if (candidate.id !== state.activeId) {
        evictedIds.add(candidate.id);
      }
    }
    // Only evict activeId as a last resort (e.g. maxTabs === 1).
    for (const candidate of existing) {
      if (evictedIds.size >= evictCount) break;
      evictedIds.add(candidate.id);
    }
    existing = existing.filter((candidate) => !evictedIds.has(candidate.id));
  }
  return { tabs: [...existing, tab], activeId: tab.id };
}

export function selectBrowserTab(
  state: BrowserTabsState,
  tabId: string,
): BrowserTabsState {
  if (!state.tabs.some((tab) => tab.id === tabId)) return state;
  if (state.activeId === tabId) return state;
  return { tabs: state.tabs, activeId: tabId };
}

/** 越界索引（负数、>= length、非整数）一律 no-op。 */
export function selectBrowserTabAt(
  state: BrowserTabsState,
  index: number,
): BrowserTabsState {
  if (!Number.isInteger(index)) return state;
  const tab = state.tabs[index];
  if (!tab) return state;
  return selectBrowserTab(state, tab.id);
}

/**
 * 关闭标签。关闭最后一个标签时**不关闭窗口**，而是把它重置为一个空白标签：
 * 窗口生命周期由宿主（openDesktopBrowser / 用户关窗）决定，壳页不该自杀式关窗，
 * 否则会跟原生窗口按钮、frame 持久化抢同一件事。
 * 关闭活动标签时激活同索引的邻居（末尾则激活前一个）。
 */
export function closeBrowserTab(
  state: BrowserTabsState,
  tabId: string,
): BrowserTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return state;
  if (state.tabs.length === 1) {
    // 空白标签必须换一个**新 id**：壳页按 tabId 精确复用 <electrobun-webview>
    // 元素，若 reset 复用被关闭标签的 id，壳页会继续显示旧元素里的旧页面
    // （地址栏清空但视口没变，"关了等于没关"）。nextBrowserTabId 在移除前
    // 取值，因此新 id 一定不与刚关闭的 tab 撞车。
    const freshId = nextBrowserTabId(state.tabs);
    const blank: BrowserTab = {
      id: freshId,
      url: BLANK_TAB_URL,
      title: NEW_TAB_TITLE,
    };
    return { tabs: [blank], activeId: blank.id };
  }
  const remaining = state.tabs.filter((tab) => tab.id !== tabId);
  if (state.activeId !== tabId) {
    return { tabs: remaining, activeId: state.activeId };
  }
  const nextActive = remaining[Math.min(index, remaining.length - 1)];
  return { tabs: remaining, activeId: nextActive.id };
}

/**
 * 更新某个标签的 url/title。只覆盖 patch 提供的字段；url 变化而没给 title 时，
 * 旧标题会被重置为 url（避免显示上一页的标题）。
 */
export function updateBrowserTab(
  state: BrowserTabsState,
  tabId: string,
  patch: { url?: string | null; title?: string | null },
): BrowserTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return state;
  const current = state.tabs[index];
  const url = patch.url === undefined ? current.url : normalizeUrl(patch.url);
  const title =
    patch.title === undefined
      ? url === current.url
        ? current.title
        : normalizeTitle(null, url)
      : normalizeTitle(patch.title, url);
  if (url === current.url && title === current.title) return state;
  const tabs = state.tabs.slice();
  tabs[index] = { id: current.id, url, title };
  return { tabs, activeId: state.activeId };
}

export function getActiveBrowserTab(
  state: BrowserTabsState,
): BrowserTab | undefined {
  return state.tabs.find((tab) => tab.id === state.activeId);
}

export function getActiveBrowserTabIndex(state: BrowserTabsState): number {
  return state.tabs.findIndex((tab) => tab.id === state.activeId);
}

/**
 * 某个 tab 是否是当前活动标签。宿主用这条判定决定「谁可以写全局浏览上下文」：
 * 只有前台标签的 URL/标题/playurl 才进 BrowseContextStore，后台标签的消息只
 * 更新它自己的 tab 状态（per-tab context 存储是后续项）。
 */
export function isActiveBrowserTab(
  state: BrowserTabsState,
  tabId: string | undefined | null,
): boolean {
  if (!tabId) return false;
  return state.activeId === tabId && state.tabs.some((tab) => tab.id === tabId);
}
