// packages/desktop/src/bun/browserTabActivation.ts
//
// 切换标签后的「激活同步」决策（纯函数，可在 bun 里单测）。
//
// 背景（M5）：壳页的 tab-select 只发意图，宿主换 activeId 后**只**推状态，不补
// 全局 browse context；video-playurl 也只在「活动标签再次导航」时注入。于是
// 用户切到一个已经加载好的视频标签时，"对话要转写"读到的是上一个标签的上下文，
// playurl 也不会被补跑。
//
// 决策与副作用分离：这里只回答两件事——
//   1. 全局 BrowseContext 该被**替换**成什么（kind/context），或干脆清空；
//   2. 是否要补跑一次 video-playurl 注入（shouldInjectVideo）。
// 宿主（noloBrowserWindow.ts）负责真正调用 setBrowseContext / clearBrowseContext /
// injectIntoTab。
//
// 语义是**替换**而不是合并（P1）：切换标签意味着"现在看的是另一个页面"，上一个
// 页面的派生字段（playurl / videoTitle / source / textSnippet / playurlError）必须
// 随之消失。mergeBrowseContext 是 `{...existing, ...patch}`（只增不清），用它做激活
// 同步会留下「地址是 B、播放直链和视频标题还是 A」的混合上下文；因此这里返回的
// context 是**完整对象**，宿主必须用 setBrowseContext 整对象写入。
//
// 不变量：
// 1. 非 http(s) 的 url（about:blank、views:// 等）不写进 context；切到这类标签时
//    返回 "clear"，避免上一页的 url/playurl 继续冒充"当前页面"。
// 2. 未知 tabId（切到一个已不存在的标签）返回 "none"：宿主与壳页状态不一致时，
//    宁可不动 context，也不要按一个不存在的标签去清空/覆盖。
// 3. 注入不做"乐观记账去重"（P2）：每次激活都注入。注入可能失败（webview 未建、
//    壳页未 ready、异常被吞），记账=已成功会让失败的那次永远不再重试；脚本注入
//    本身廉价，重复注入只是多跑一次提取，不会破坏状态。

import type { BrowserTab } from "./browserTabs";
import { isPersistableBrowserUrl } from "./browserWindowState";

/**
 * 视频站点判定。宿主与激活同步共用同一份正则（不要各写一份，否则"能注入"和
 * "补跑注入"的判定会漂移）。
 */
export const VIDEO_URL_PATTERN = /bilibili\.com|b23\.tv|douyin\.com|iesdouyin\.com/i;

/**
 * 激活后要写进全局 context 的**完整**内容（不是 patch）。
 * title 永远是 string：拿不到真标题时是 ""，绝不留上一页的标题。
 */
export type TabActivationContext = { url: string; title: string };

export type TabActivationSync = {
  /**
   * replace：整对象替换全局 browse context；
   * clear：清空全局 browse context（切到空白/非 http(s) 标签）；
   * none：不动 context（未知 tabId）。
   */
  kind: "replace" | "clear" | "none";
  /** 仅 kind === "replace" 时非空。 */
  context: TabActivationContext | null;
  /** true：活动标签命中视频模式（该标签的 webview 需要补跑一次 playurl 提取）。 */
  shouldInjectVideo: boolean;
};

const NONE: TabActivationSync = { kind: "none", context: null, shouldInjectVideo: false };
const CLEAR: TabActivationSync = { kind: "clear", context: null, shouldInjectVideo: false };

/**
 * 活动标签（切过去之后那个）的激活同步决策。
 *
 * @param tab 切换后的活动标签；null/undefined（未知 tabId）时返回 "none"。
 */
export function resolveTabActivationSync(
  tab: Pick<BrowserTab, "id" | "url" | "title"> | null | undefined,
): TabActivationSync {
  if (!tab) return NONE;
  const url = typeof tab.url === "string" ? tab.url.trim() : "";
  // 空白标签 / 壳页自身：既不写 context，也不能让上一页的 context 继续留着。
  if (!isPersistableBrowserUrl(url)) return CLEAR;

  const title = typeof tab.title === "string" ? tab.title.trim() : "";
  // 状态机的占位标题（normalizeTitle 用 url 兜底）不是真标题，写 "" 而不是重复 url。
  const realTitle = title && title !== url ? title : "";

  return {
    kind: "replace",
    context: { url, title: realTitle },
    shouldInjectVideo: VIDEO_URL_PATTERN.test(url),
  };
}
