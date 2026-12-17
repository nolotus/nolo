import {
  getBrowseContext,
  getCapability,
  setBrowseContext,
  clearBrowseContext,
  mergeBrowseContext,
} from "core/browseContextStore";
import {
  BLANK_TAB_URL,
  addBrowserTab,
  closeBrowserTab,
  createBrowserTabsState,
  getActiveBrowserTab,
  isActiveBrowserTab,
  selectBrowserTab,
  selectBrowserTabAt,
  updateBrowserTab,
  type BrowserTabsState,
} from "./browserTabs";
import {
  BROWSER_SHELL_ERROR_TITLE,
  BROWSER_SHELL_READY_TIMEOUT_MS,
  BROWSER_SHELL_RELOAD_GRACE_MS,
  buildBrowserShellErrorUrl,
  buildBrowserShellUrl,
  loadBrowserShellHtml,
  resolveBrowserShellHtmlPath,
  resolveBrowserShellSourceHtmlPaths,
} from "./browserShellPage";
import {
  VIDEO_URL_PATTERN,
  resolveTabActivationSync,
} from "./browserTabActivation";
import {
  isPersistableBrowserUrl,
  resolveInitialBrowserFrame,
  resolveInitialBrowserUrl,
  saveBrowserWindowFrame,
  saveLastBrowserUrl,
} from "./browserWindowState";
import { resolveDesktopBrowserOpenPlan } from "./desktopAccountActionGuard";
import type { DesktopWindowFrame } from "./desktopWindowState";
import {
  createNoloBrowserRpc,
  type NoloBrowserHostAdapter,
} from "./noloBrowserRpc";

type BrowserWindowLike = {
  close: () => void;
  show: () => void;
  on: (name: string, handler: (event: unknown) => void) => void;
  getFrame?: () => DesktopWindowFrame;
  webview: {
    executeJavascript: (js: string) => void;
    on: (
      name: "did-navigate" | "did-navigate-in-page" | "host-message" | "dom-ready",
      handler: (event: unknown) => void,
    ) => void;
    loadURL?: (url: string) => void;
  };
};

/** 壳页 → 宿主的意图（见 src/views/browser/index.html 的 sendIntent）。 */
type BrowserShellIntent = {
  kind?: string;
  tabId?: string;
  url?: string;
  title?: string;
  index?: number;
};

/** 壳页转发的标签页 host-message。 */
type BrowserTabMessage = {
  type?: string;
  url?: string;
  title?: string;
  textSnippet?: string;
  playurl?: string | null;
  source?: string;
  error?: string | { code?: string; message?: string; details?: unknown };
  requestId?: string;
  ok?: boolean;
  result?: unknown;
};



export function createNoloBrowserController(options: {
  BrowserWindow: new (opts: Record<string, unknown>) => unknown;
  electrobunApi: unknown;
  desktopChannelDir: string;
  /** 安装产物的 Resources 目录（index.ts 的 PACKAGED_RESOURCES_DIR）。 */
  packagedResourcesDir: string;
  onDiag: (phase: string, message: string, extra?: Record<string, unknown> & { level?: "info" | "warn" | "error" }) => void;
}) {
  let browserWindow: BrowserWindowLike | undefined;
  // 壳页资源缺失时开的错误窗（M6）。与 browserWindow 分开记账：错误窗不承载
  // 壳页，不能被当成"浏览器已打开"来接收标签状态；再次点开浏览器时只把它
  // show 出来，并重新尝试加载壳页（资源可能已被重新构建补上）。
  let browserErrorWindow: BrowserWindowLike | undefined;
  // 壳页状态是宿主侧的权威状态（纯函数在 ./browserTabs 里），壳页只是视图。
  let tabsState: BrowserTabsState = createBrowserTabsState(BLANK_TAB_URL);
  // 每个标签上一次注入 video-playurl 脚本的 URL。**只用于诊断日志**：注入不做
  // "上次注入过就跳过"的去重（P2，见 maybeInjectVideoPlayurlScript 注释）。
  const lastInjectedUrlByTab = new Map<string, string>();
  const closedTabUrls: string[] = [];
  const MAX_CLOSED_TAB_HISTORY = 20;
  /**
   * 失败后的"重来一次"入口（P3）。由壳页窗口创建时装配，只在壳页处于失败态时
   * 有效（已就绪时是 no-op，重载已就绪的壳页会清掉用户的标签页）。错误页的
   * retry 按钮与"再次点开浏览器"都走这里。
   */
  let requestShellReload: (() => void) | undefined;
  let shellDomReady = false;
  const shellReadyWaiters: Array<() => void> = [];
  const pendingRpcRequests = new Map<
    string,
    {
      tabId: string;
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const pendingLoadWaiters = new Map<
    string,
    Array<{ resolve: () => void; timer: ReturnType<typeof setTimeout> }>
  >();

  const resolveOpenExternal = () => {
    const electrobunExternal = options.electrobunApi as {
      openExternal?: (url: string) => boolean | Promise<boolean>;
      Utils?: { openExternal?: (url: string) => boolean | Promise<boolean> };
    };
    return typeof electrobunExternal.openExternal === "function"
      ? electrobunExternal.openExternal
      : typeof electrobunExternal.Utils?.openExternal === "function"
        ? electrobunExternal.Utils.openExternal
        : undefined;
  };

  const rejectPendingRpcsForTab = (tabId: string, code: string, message: string) => {
    for (const [reqId, pending] of [...pendingRpcRequests.entries()]) {
      if (pending.tabId !== tabId) continue;
      clearTimeout(pending.timer);
      pendingRpcRequests.delete(reqId);
      const err = new Error(message) as Error & { code?: string };
      err.code = code;
      pending.reject(err);
    }
  };

  const resolveLoadWaitersForTab = (tabId: string) => {
    const waiters = pendingLoadWaiters.get(tabId);
    if (!waiters || waiters.length === 0) return;
    pendingLoadWaiters.delete(tabId);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve();
    }
  };

  const cleanupRemovedTab = (tabId: string, reasonMessage: string) => {
    lastInjectedUrlByTab.delete(tabId);
    rejectPendingRpcsForTab(tabId, "TAB_CLOSED", reasonMessage);
    resolveLoadWaitersForTab(tabId);
  };

  const addTabWithEvictionCleanup = (
    tabOptions: Parameters<typeof addBrowserTab>[1] = {},
  ): BrowserTabsState => {
    const previousIds = tabsState.tabs.map((entry) => entry.id);
    const nextState = addBrowserTab(tabsState, tabOptions);
    const survivingIds = new Set(nextState.tabs.map((entry) => entry.id));
    for (const tabId of previousIds) {
      if (!survivingIds.has(tabId)) {
        cleanupRemovedTab(tabId, "The browser tab was evicted after reaching the tab limit.");
      }
    }
    tabsState = nextState;
    return nextState;
  };

  const waitForTabLoad = (tabId: string, timeoutMs: number): Promise<void> =>
    new Promise((resolve) => {
      const list = pendingLoadWaiters.get(tabId) ?? [];
      const entry = {
        resolve,
        timer: setTimeout(() => {
          const current = pendingLoadWaiters.get(tabId);
          if (current) {
            const next = current.filter((item) => item !== entry);
            if (next.length > 0) pendingLoadWaiters.set(tabId, next);
            else pendingLoadWaiters.delete(tabId);
          }
          resolve();
        }, timeoutMs),
      };
      list.push(entry);
      pendingLoadWaiters.set(tabId, list);
    });

  const waitForShellReady = (timeoutMs = 10000): Promise<boolean> => {
    if (shellDomReady) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const idx = shellReadyWaiters.indexOf(onReady);
        if (idx >= 0) shellReadyWaiters.splice(idx, 1);
        resolve(shellDomReady);
      }, timeoutMs);
      const onReady = () => {
        clearTimeout(timer);
        resolve(shellDomReady);
      };
      shellReadyWaiters.push(onReady);
    });
  };

  /**
   * 壳页加载失败时的错误窗（M6）。内容来自 browserShellPage 的内联错误页常量，
   * 不依赖任何打包资源——资源缺失正是它要显示的场景。
   */
  const openShellErrorWindow = (input: {
    title?: string;
    summary: string;
    detail: string;
    recovery: string;
  }) => {
    const title = input.title ?? BROWSER_SHELL_ERROR_TITLE;
    if (browserErrorWindow) {
      try {
        browserErrorWindow.show();
      } catch {
        // 窗口已销毁：下面重建。
        browserErrorWindow = undefined;
      }
      if (browserErrorWindow) return;
    }
    try {
      const errorUrl = buildBrowserShellErrorUrl(input);
      const created = new options.BrowserWindow({
        title,
        url: errorUrl,
        frame: resolveInitialBrowserFrame(options.desktopChannelDir),
        titleBarStyle: "default",
        // 错误页是纯静态文档：与壳页窗口保持同一套已被真机验证的参数
        // （sandbox: false + navigationRules ["*"]），避免在"资源缺失"这条
        // 本就要靠它兜底的路径上引入未验证的窗口配置。页面本身没有脚本、
        // 没有链接，所有外部输入都已转义。
        sandbox: false,
        navigationRules: JSON.stringify(["*"]),
      }) as BrowserWindowLike;
      browserErrorWindow = created;
      created.on("close", () => {
        if (browserErrorWindow === created) browserErrorWindow = undefined;
      });
      console.error("[desktop] browser shell error window opened", { title });
    } catch (error) {
      // 连错误窗都开不出来：至少把原因写进诊断，不静默。
      console.error("[desktop] failed to open browser shell error window", error);
      options.onDiag("browser:shell-error-window-failed", "failed to open browser shell error window", {
        level: "error",
        reason: String(error),
      });
    }
  };

  /** 把权威状态推给壳页（壳页 applyState 后按 tabId 复用/增删 webview 元素）。 */
  const pushShellState = (win = browserWindow) => {
    if (!win) return;
    try {
      win.webview.executeJavascript(
        `window.__noloBrowserShell && window.__noloBrowserShell.applyState(${JSON.stringify(tabsState)})`,
      );
    } catch (error) {
      console.error("[desktop] browser shell state push failed", error);
    }
  };

  /**
   * 往**指定标签**的 webview 注入脚本。能力包（video-playurl 等）因此是
   * per-webview 而不是 per-window：壳页窗口的 webview 只承载壳页本身，
   * 远程网页在各自的 <electrobun-webview> 里。
   */
  const injectIntoTab = (win: BrowserWindowLike, tabId: string, js: string): boolean => {
    if (!tabId || !js) return false;
    try {
      win.webview.executeJavascript(
        `window.__noloBrowserShell && window.__noloBrowserShell.injectInto(${JSON.stringify(tabId)}, ${JSON.stringify(js)})`,
      );
      return true;
    } catch (error) {
      console.error("[desktop] browser tab injection failed", error);
      return false;
    }
  };

  const openDesktopBrowser = async (targetUrl?: string) => {
    // Both receiver paths validate first; keep a final check at the opening boundary.
    const action = { type: "nolo-desktop-browser-action", action: "open", url: targetUrl };
    // Electrobun 2.x 的主入口只把 openExternal 放在 `Utils` 命名空间下
    // （api/sdks/main/index.ts 导出 Utils；core/Utils.ts 定义 openExternal），
    // 没有顶层同名导出。两种形态都读，避免 SDK 形态变化时静默回退。
    const openExternal = resolveOpenExternal();

    let plan = resolveDesktopBrowserOpenPlan(
      action,
      typeof openExternal === "function" ? "available" : "unavailable",
    );
    if (plan.kind === "reject" || plan.kind === "not-browser-action") {
      console.error("[desktop] browser open rejected", plan);
      return;
    }
    if (plan.kind === "system-browser") {
      try {
        if ((await openExternal!(plan.url)) !== false) return;
        console.error("[desktop] openExternal returned false; falling back to Nolo Browser");
      } catch (error) {
        console.error("[desktop] openExternal failed; falling back to Nolo Browser", error);
      }
      plan = resolveDesktopBrowserOpenPlan(action, "failed");
    }
    if (plan.kind !== "internal-browser") return;
    if (plan.externalFailure) {
      options.onDiag("browser:external-fallback", "System browser unavailable; opening Nolo Browser", {
        level: "error",
        reason: plan.externalFailure,
      });
      console.error(`[desktop] system browser ${plan.externalFailure}; opening Nolo Browser`);
    }

    openInternalBrowserWindow(plan.url);
  };

  const openInternalBrowserWindow = (targetUrl?: string) => {
    const openExternal = resolveOpenExternal();

    if (browserWindow) {
      browserWindow.show();
      // 壳页因超时/失败停在错误页时，再点"浏览器"也要能重来一次；已就绪时 no-op。
      requestShellReload?.();
      if (isPersistableBrowserUrl(targetUrl)) {
        // 已经开着 Nolo Browser 时再来一个 URL：开新标签，而不是把当前标签顶掉。
        addTabWithEvictionCleanup({ url: targetUrl });
        pushShellState();
      }
      return;
    }

    const initialUrl = resolveInitialBrowserUrl(options.desktopChannelDir, targetUrl);
    const initialFrame = resolveInitialBrowserFrame(options.desktopChannelDir);
    tabsState = createBrowserTabsState(initialUrl);
    shellDomReady = false;
    console.log("[desktop] opening browser shell", { url: initialUrl });

    const shellHtmlPath = resolveBrowserShellHtmlPath(options.packagedResourcesDir);
    const shellLoad = loadBrowserShellHtml(options.packagedResourcesDir);
    if (!shellLoad) {
      const attemptedPaths = [shellHtmlPath, ...resolveBrowserShellSourceHtmlPaths()];
      console.error("[desktop] browser shell html missing", { attemptedPaths });
      options.onDiag("browser:shell-missing", "browser shell html not found; showing error page", {
        level: "error",
        reason: "shell-html-missing",
        attemptedPaths,
      });
      // M6：不再静默 return——用户点了"浏览器"必须看到原因与恢复动作。
      openShellErrorWindow({
        summary: "Nolo Browser 的界面资源缺失，无法打开浏览器窗口。",
        detail: `已尝试的路径：\n${attemptedPaths.join("\n")}`,
        recovery: "重新安装 Nolo Desktop；源码运行时先执行 bun run desktop:build:local 重新构建。",
      });
      return;
    }
    const shellHtml = shellLoad.html;
    const shellUrl = buildBrowserShellUrl(shellHtml);
    console.log("[desktop] browser shell html loaded", {
      htmlPath: shellLoad.path,
      htmlOrigin: shellLoad.origin,
      htmlLength: shellHtml.length,
      urlLength: shellUrl.length,
    });

    try {
      const created = new options.BrowserWindow({
        title: "Nolo Browser",
        // 承载方式：data:text/html（壳页 HTML 来自打包资源）。
        url: shellUrl,
        frame: initialFrame,
        titleBarStyle: "default",
        // 壳页需要 <electrobun-webview> 的 RPC（webviewTagInit），所以与旧实现
        // 一样保持 sandbox: false；不可信的远程内容全部跑在标签 webview 里。
        sandbox: false,
        navigationRules: JSON.stringify(["*"]),
      }) as BrowserWindowLike;
      console.log("[desktop] browser shell window created", {
        scheme: "data:text/html",
        urlLength: shellUrl.length,
      });
      browserWindow = created;

      const saveActiveUrl = (url: string) => {
        if (isPersistableBrowserUrl(url)) saveLastBrowserUrl(options.desktopChannelDir, url);
      };

      const mergeBrowserContext = (patch: Parameters<typeof mergeBrowseContext>[1]) => {
        const context = mergeBrowseContext(getBrowseContext("browser"), patch);
        setBrowseContext("browser", context);
        return context;
      };

      const maybeInjectVideoPlayurlScript = (tabId: string, url: string) => {
        if (!tabId || !VIDEO_URL_PATTERN.test(url)) return;
        const pack = getCapability("video-playurl");
        const js = pack?.onNavigate?.(url);
        if (!js) return;
        console.log("[desktop] injecting video-playurl script into tab", tabId, js.length);
        injectIntoTab(created, tabId, js);
        // 记账**只用于诊断**（激活日志里的 previouslyInjectedUrl）。不要用它决定
        // 是否注入：Electrobun 的 executeJavascript 不返回结果，webview 未建 / 壳页
        // 未 ready / 异常被吞时注入其实没生效，把记账当"已成功"会让那次失败永远不再
        // 重试，playurl 就一直缺失（P2）。激活路径每次都注入。
        lastInjectedUrlByTab.set(tabId, url);
      };

      /**
       * 切标签后的「激活同步」（M5）。
       *
       * 壳页的 tab-select 只发意图，宿主换 activeId 之后必须补两件事：
       * 1. 用新活动标签**已知**的 url/title 重写全局 browse context（否则"对话要
       *    转写"仍指向上一个标签）；
       * 2. 若该标签的 URL 命中视频模式且还没注入过 playurl，补跑一次注入。
       *
       * 决策本身是纯函数（./browserTabActivation），这里只做副作用。
       */
      const syncActiveTabActivation = (tabId: string) => {
        const tab = tabsState.tabs.find((entry) => entry.id === tabId) ?? null;
        const plan = resolveTabActivationSync(tab);
        // P1：**整对象替换**，不是 merge。mergeBrowseContext 是 `{...existing, ...patch}`
        // （只增不清），用它做激活同步会把上一个标签的 playurl/videoTitle/source 留下，
        // 得到「地址是 B、播放直链还是 A」的混合上下文。
        if (plan.kind === "replace" && plan.context) {
          setBrowseContext("browser", {
            url: plan.context.url,
            title: plan.context.title,
            capability: "url-tracker",
            capturedAt: Date.now(),
          });
          saveActiveUrl(plan.context.url);
        } else if (plan.kind === "clear") {
          // 切到空白/非 http(s) 标签：清空，避免上一页继续冒充"当前页面"。
          clearBrowseContext("browser");
        }
        if (plan.shouldInjectVideo && tab) {
          maybeInjectVideoPlayurlScript(tabId, tab.url);
        }
        console.log("[desktop] browser tab activation sync", {
          tabId,
          kind: plan.kind,
          url: plan.context?.url,
          injectVideo: plan.shouldInjectVideo,
          // 只作诊断：注入不做"上次注入过就跳过"（P2）。
          previouslyInjectedUrl: lastInjectedUrlByTab.get(tabId),
        });
      };

      /**
       * 处理标签页消息。
       *
       * origin === "tab"：来自远程页面（壳页转发）。**不允许**直接触发宿主动作
       * （系统外开 / 导航）——远程页面能自发 sendToHost，没有用户手势，所以
       * open-external / navigate 只认 "shell" 来源。这是相对历史实现的收窄。
       *
       * 浏览上下文（M4 取舍）：只有**当前活动标签**可以写全局
       * BrowseContextStore。后台标签的导航/标题只更新它自己的 tab 状态，避免
       * 后台标签把前台标签的 context 顶掉。真正的 per-tab context 存储是后续项。
       */
      const handleTabMessage = (
        tabId: string,
        msg: BrowserTabMessage,
        origin: "tab" | "shell",
      ) => {
        const fromActiveTab = isActiveBrowserTab(tabsState, tabId);
        if (msg.type === "nolo-browser-rpc-result" && typeof msg.requestId === "string") {
          const pending = pendingRpcRequests.get(msg.requestId);
          if (!pending || pending.tabId !== tabId) return;
          clearTimeout(pending.timer);
          pendingRpcRequests.delete(msg.requestId);
          if (msg.ok) {
            pending.resolve(msg.result);
          } else {
            const rawErr = msg.error && typeof msg.error === "object" ? msg.error : undefined;
            const err = new Error(
              typeof rawErr?.message === "string"
                ? rawErr.message
                : typeof msg.error === "string"
                  ? msg.error
                  : "Page RPC execution failed.",
            ) as Error & { code?: string; details?: unknown };
            err.code = typeof rawErr?.code === "string" ? rawErr.code : "PAGE_EXECUTION_ERROR";
            if (rawErr?.details !== undefined) err.details = rawErr.details;
            pending.reject(err);
          }
          return;
        }
        if (msg.type === "nolo-browser-context") {
          // 只接受 http(s)：壳页/空白页（about:blank、views://）不该污染浏览上下文。
          if (!isPersistableBrowserUrl(msg.url)) return;
          // 后台标签也要有正确的标题/URL，但只写它自己的 tab 状态。
          const nextState = updateBrowserTab(tabsState, tabId, {
            url: msg.url,
            ...(msg.title ? { title: msg.title } : {}),
          });
          if (nextState !== tabsState) {
            tabsState = nextState;
            pushShellState(created);
          }
          if (!fromActiveTab) return;
          const context = mergeBrowserContext({
            url: msg.url || "",
            title: msg.title || "",
            textSnippet: msg.textSnippet,
            capability: "url-tracker",
          });
          saveActiveUrl(context.url);
          maybeInjectVideoPlayurlScript(tabId, msg.url || "");
        }
        if (msg.type === "nolo-browser-playurl") {
          // 后台标签的 playurl 结果直接丢弃：全局 context 只有一份，写进去会让
          // "对话要转写"指向用户看不到的标签（per-tab 存储是后续项）。
          if (!fromActiveTab) return;
          const context = mergeBrowserContext({
            url: msg.url || "",
            title: msg.title || "",
            capability: "video-playurl",
            playurl: msg.playurl || undefined,
            videoTitle: msg.title || undefined,
            source: msg.source,
            playurlError: typeof msg.error === "string" ? msg.error : undefined,
          });
          console.log("[desktop] playurl extracted", {
            url: context.url,
            source: context.source,
            hasPlayurl: Boolean(context.playurl),
            error: context.playurlError,
          });
        }
        if (
          msg.type === "nolo-browser-navigate" &&
          origin === "shell" &&
          msg.url &&
          isPersistableBrowserUrl(msg.url)
        ) {
          saveActiveUrl(msg.url);
          tabsState = updateBrowserTab(tabsState, tabId, { url: msg.url });
          pushShellState(created);
        }
        if (
          msg.type === "nolo-browser-open-external" &&
          origin === "shell" &&
          msg.url &&
          isPersistableBrowserUrl(msg.url)
        ) {
          openInSystemBrowser(msg.url);
        }
      };

      /**
       * 用系统浏览器打开。注意：这里只做 http(s) + 长度校验
       * （isPersistableBrowserUrl），**不做**账户级
       * nolo-desktop-browser-action 白名单——那条白名单只约束主窗口的
       * browser-action 通道（desktopAccountActionGuard），与浏览器窗口自身
       * 的外开是两条链路。与改造前的实现等价，不是回归；调用方只有壳页的
       * open-external intent（用户点按钮，有手势），远程标签页无法触达这里。
       */
      const openInSystemBrowser = (url: string) => {
        if (!isPersistableBrowserUrl(url)) return;
        try {
          openExternal?.(url);
        } catch (error) {
          console.warn("[desktop] failed to open Nolo Browser URL in system browser", error);
        }
      };

      const handleShellIntent = (intent: BrowserShellIntent) => {
        const kind = intent.kind;
        // 壳页 → 宿主通道的一级证据（打包产物里没有 devtools，只能靠日志确认）。
        console.log("[desktop] browser shell intent", {
          kind,
          tabId: intent.tabId,
          url: intent.url,
        });
        if (kind === "shell-ready") {
          pushShellState(created);
          return;
        }
        if (kind === "retry-shell") {
          // 内置错误页上的"重新加载界面"。错误页是 data:(opaque origin)，它只能
          // 发意图，真正的重载与就绪等待重启都在宿主这边（P3）。
          requestShellReload?.();
          return;
        }
        if (kind === "tab-new") {
          const safeUrl =
            typeof intent.url === "string" && isPersistableBrowserUrl(intent.url)
              ? intent.url
              : undefined;
          addTabWithEvictionCleanup({ url: safeUrl });
          pushShellState(created);
          // addBrowserTab 会把新标签设为活动标签，所以这同样是一次"激活"：
          // 新标签是空白页 → clear，上一页的 context 不会留在"当前页面"上。
          if (tabsState.activeId) syncActiveTabActivation(tabsState.activeId);
          return;
        }
        if (kind === "tab-reopen") {
          const lastClosed = closedTabUrls.pop();
          if (!lastClosed) return;
          addTabWithEvictionCleanup({ url: lastClosed });
          pushShellState(created);
          if (tabsState.activeId) syncActiveTabActivation(tabsState.activeId);
          return;
        }
        if (kind === "tab-select-index" && typeof intent.index === "number") {
          const nextState = selectBrowserTabAt(tabsState, intent.index);
          if (nextState !== tabsState) {
            tabsState = nextState;
            pushShellState(created);
            syncActiveTabActivation(tabsState.activeId);
          }
          return;
        }
        if (kind === "tab-select" && intent.tabId) {
          if (!tabsState.tabs.some((entry) => entry.id === intent.tabId)) return;
          tabsState = selectBrowserTab(tabsState, intent.tabId);
          pushShellState(created);
          // M5：切过去之后补一次激活同步（对"再点一次当前标签"也幂等：
          // context 整对象重写无副作用；注入每次都做，见 P2）。
          syncActiveTabActivation(tabsState.activeId);
          return;
        }
        if (kind === "tab-close" && intent.tabId) {
          const closingTab = tabsState.tabs.find((entry) => entry.id === intent.tabId);
          const wasActive = isActiveBrowserTab(tabsState, intent.tabId);
          if (closingTab && isPersistableBrowserUrl(closingTab.url)) {
            closedTabUrls.push(closingTab.url);
            if (closedTabUrls.length > MAX_CLOSED_TAB_HISTORY) {
              closedTabUrls.shift();
            }
          }
          tabsState = closeBrowserTab(tabsState, intent.tabId);
          cleanupRemovedTab(intent.tabId, "The browser tab was closed.");
          pushShellState(created);
          if (wasActive && tabsState.activeId) {
            syncActiveTabActivation(tabsState.activeId);
          }
          return;
        }
        if (kind === "tab-dom-ready" && intent.tabId) {
          resolveLoadWaitersForTab(intent.tabId);
          return;
        }
        if (kind === "tab-navigated" && intent.tabId && intent.url) {
          const fromActiveTab = isActiveBrowserTab(tabsState, intent.tabId);
          tabsState = updateBrowserTab(tabsState, intent.tabId, {
            url: intent.url,
            ...(intent.title === undefined ? {} : { title: intent.title }),
          });
          // 后台标签的导航不写全局 browse context，也不改窗口的 lastUrl
          // （lastUrl 只代表前台标签，用于下次开窗恢复）。
          if (fromActiveTab && isPersistableBrowserUrl(intent.url)) {
            saveActiveUrl(intent.url);
            mergeBrowserContext({ url: intent.url, capability: "url-tracker" });
            maybeInjectVideoPlayurlScript(intent.tabId, intent.url);
          }
          pushShellState(created);
          return;
        }
        if (kind === "navigate" && intent.tabId && intent.url && isPersistableBrowserUrl(intent.url)) {
          tabsState = updateBrowserTab(tabsState, intent.tabId, { url: intent.url });
          if (isActiveBrowserTab(tabsState, intent.tabId)) saveActiveUrl(intent.url);
          pushShellState(created);
          return;
        }
        if (kind === "open-external" && intent.url) {
          // 壳页按钮点击（有用户手势）→ 系统浏览器。与历史实现一致：这里只做
          // http(s) 协议与长度校验（isPersistableBrowserUrl），**不走**账户级
          // nolo-desktop-browser-action 白名单——那条白名单只约束主窗口的
          // browser-action 通道（desktopAccountActionGuard）。
          openInSystemBrowser(intent.url);
        }
      };

      // 壳页承载方式（data: URL）是否真的活起来，只能靠 dom-ready 判定。
      //
      // 三级处置（P3：10s 一次性判死 + 永久死窗的问题）：
      // 1) 先等 BROWSER_SHELL_READY_TIMEOUT_MS（25s，依据见 browserShellPage）；
      // 2) 超时先**自动重载一次壳页**再给一个短窗口（10s）——把"这次冷启动慢"
      //    与"真的坏了"区分开，前者因此自愈；
      // 3) 仍无 dom-ready 才导航到内置错误页，并且错误页带"重新加载界面"按钮
      //    （intent: retry-shell），再点"浏览器"也会重来一次 → 不再是死窗。
      // loadURL 不可用时只能关窗（没有可用的导航通道），同样留诊断。
      const shellReadiness: {
        domReady: boolean;
        phase: "loading" | "failed";
        reloadedOnce: boolean;
        timer: ReturnType<typeof setTimeout> | undefined;
      } = { domReady: false, phase: "loading", reloadedOnce: false, timer: undefined };

      const clearShellReadyTimer = () => {
        if (shellReadiness.timer !== undefined) {
          clearTimeout(shellReadiness.timer);
          shellReadiness.timer = undefined;
        }
      };

      const canReloadShell = () => typeof created.webview.loadURL === "function";

      /** 重新 loadURL 壳页（data: URL 重放同一份 HTML）。失败返回 false。 */
      const reloadShellUrl = () => {
        if (!canReloadShell()) return false;
        try {
          created.webview.loadURL!(shellUrl);
          return true;
        } catch (error) {
          console.error("[desktop] failed to reload browser shell", error);
          return false;
        }
      };

      /** 放弃壳页：导航到内置错误页（可重试），没有 loadURL 才退回关窗。 */
      const showShellErrorPage = (input: { summary: string; detail: string }) => {
        shellReadiness.phase = "failed";
        const errorUrl = buildBrowserShellErrorUrl({
          summary: input.summary,
          detail: input.detail,
          recovery:
            "点下面的「重新加载界面」再试一次；若仍失败，重新执行 bun run desktop:build:local 后重开窗口，并把这条诊断发回。",
          // 只有在同一个 webview 里导航时才给重试按钮：宿主必须能处理 retry-shell。
          retry: canReloadShell(),
        });
        options.onDiag("browser:shell-timeout", "browser shell did not fire dom-ready", {
          level: "error",
          reason: "shell-dom-ready-timeout",
          recovery: canReloadShell() ? "navigated-to-error-page" : "window-closed",
          reloadedOnce: shellReadiness.reloadedOnce,
        });
        if (canReloadShell()) {
          try {
            created.webview.loadURL!(errorUrl);
            return;
          } catch (error) {
            console.error("[desktop] failed to navigate shell window to error page", error);
          }
        }
        try {
          created.close();
        } catch {}
      };

      const armShellReadyWait = (delayMs: number) => {
        clearShellReadyTimer();
        shellReadiness.timer = setTimeout(() => {
          shellReadiness.timer = undefined;
          if (shellReadiness.domReady || shellReadiness.phase === "failed") return;
          const detail = `承载方式：data:text/html\n壳页：${shellLoad.path}（${shellLoad.origin}）`;
          if (!shellReadiness.reloadedOnce && canReloadShell()) {
            shellReadiness.reloadedOnce = true;
            console.warn("[desktop] browser shell dom-ready timeout; reloading shell once", {
              scheme: "data:text/html",
              urlLength: shellUrl.length,
              waitedMs: delayMs,
            });
            options.onDiag(
              "browser:shell-timeout-reload",
              "browser shell did not fire dom-ready; reloaded shell once",
              {
                level: "warn",
                reason: "shell-dom-ready-timeout",
                waitedMs: delayMs,
                nextWaitMs: BROWSER_SHELL_RELOAD_GRACE_MS,
              },
            );
            if (reloadShellUrl()) {
              armShellReadyWait(BROWSER_SHELL_RELOAD_GRACE_MS);
              return;
            }
          }
          console.error("[desktop] browser shell dom-ready timeout", {
            scheme: "data:text/html",
            urlLength: shellUrl.length,
          });
          showShellErrorPage({
            summary: `浏览器界面在 ${Math.round(BROWSER_SHELL_READY_TIMEOUT_MS / 1000)} 秒内没有就绪（dom-ready 未触发），窗口已切换到错误页。`,
            detail: `${detail}\n${shellReadiness.reloadedOnce ? "已尝试重载壳页后仍无 dom-ready。" : "未能重载壳页（webview 不支持 loadURL）。"}`,
          });
        }, delayMs);
      };

      /**
       * 失败后的重来入口：错误页的 retry 按钮、以及再次点开"浏览器"都会走这里。
       * 已就绪时是 no-op——重载已就绪的壳页会把用户所有标签页清掉。
       */
      requestShellReload = () => {
        if (shellReadiness.phase !== "failed") return;
        console.log("[desktop] browser shell reload requested");
        options.onDiag("browser:shell-retry", "user requested browser shell reload after failure", {
          level: "info",
        });
        if (!reloadShellUrl()) {
          // 连 loadURL 都没有：窗口里只剩错误页，只能由用户关窗。
          console.error("[desktop] browser shell retry unavailable: webview has no loadURL");
          return;
        }
        shellReadiness.phase = "loading";
        shellReadiness.domReady = false;
        // 用户已经手动重试过：再超时就直接回错误页（可再点按钮），不再自动重载循环。
        shellReadiness.reloadedOnce = true;
        armShellReadyWait(BROWSER_SHELL_READY_TIMEOUT_MS);
      };

      armShellReadyWait(BROWSER_SHELL_READY_TIMEOUT_MS);

      created.webview.on("dom-ready", () => {
        // 错误页也会触发 dom-ready：它不是壳页，不能据此标记就绪，更不能把就绪
        // 等待当成成功（否则错误页会把"失败"洗成"就绪"）。
        if (shellReadiness.phase === "failed") return;
        shellReadiness.domReady = true;
        shellDomReady = true;
        clearShellReadyTimer();
        console.log("[desktop] browser shell dom-ready");
        pushShellState(created);
        while (shellReadyWaiters.length > 0) {
          shellReadyWaiters.shift()?.();
        }
      });

      created.webview.on("host-message", (event: unknown) => {
        const detail = (event as { data?: { detail?: unknown } })?.data?.detail;
        if (!detail || typeof detail !== "object") return;
        const message = detail as {
          type?: string;
          intent?: BrowserShellIntent;
          tabId?: string;
          message?: BrowserTabMessage;
        };
        if (message.type === "nolo-browser-intent" && message.intent) {
          handleShellIntent(message.intent);
          return;
        }
        if (message.type === "nolo-browser-relay" && message.message) {
          const active = getActiveBrowserTab(tabsState);
          const tabId = message.tabId || active?.id || "";
          // 远程页面来源：只能回传上下文，不能触发宿主动作。
          handleTabMessage(tabId, message.message, "tab");
          return;
        }
        // 直接来自壳页 webview 的旧形态消息（壳页本身不发，保留以便排查）。
        const active = getActiveBrowserTab(tabsState);
        handleTabMessage(active?.id || "", message as BrowserTabMessage, "shell");
      });

      created.on("close", () => {
        console.log("[desktop] browser window closed");
        clearShellReadyTimer();
        requestShellReload = undefined;
        shellDomReady = false;
        while (shellReadyWaiters.length > 0) {
          shellReadyWaiters.shift()?.();
        }
        for (const [reqId, pending] of [...pendingRpcRequests.entries()]) {
          clearTimeout(pending.timer);
          pendingRpcRequests.delete(reqId);
          const err = new Error("Nolo Browser window was closed.") as Error & { code?: string };
          err.code = "WINDOW_CLOSED";
          pending.reject(err);
        }
        for (const tabId of [...pendingLoadWaiters.keys()]) {
          resolveLoadWaitersForTab(tabId);
        }
        try {
          const frame = created.getFrame?.();
          if (frame) saveBrowserWindowFrame(options.desktopChannelDir, frame);
        } catch {
          // Best-effort frame persistence.
        }
        clearBrowseContext("browser");
        tabsState = createBrowserTabsState(BLANK_TAB_URL);
        lastInjectedUrlByTab.clear();
        if (browserWindow === created) browserWindow = undefined;
      });
    } catch (error) {
      console.error("[desktop] failed to open browser window", error);
      browserWindow = undefined;
    }
  };

  const hostAdapter: NoloBrowserHostAdapter = {
    listTabs: () => tabsState.tabs.slice(),
    getActiveTabId: () => tabsState.activeId,
    isWindowOpen: () => Boolean(browserWindow),
    async openTab({ url, active = true, waitForLoad = false, timeoutMs = 15000 }) {
      const wasOpen = Boolean(browserWindow);
      let tabId = "";
      let loadPromise: Promise<void> | null = null;
      if (!wasOpen) {
        openInternalBrowserWindow(url);
        if (!browserWindow) {
          throw new Error("Failed to open Nolo Browser window.");
        }
        tabId = tabsState.activeId;
        if (waitForLoad && tabId) {
          loadPromise = waitForTabLoad(tabId, timeoutMs);
        }
        await waitForShellReady(Math.min(timeoutMs, 10000));
      } else {
        const previousActive = tabsState.activeId;
        addTabWithEvictionCleanup({ url });
        tabId = tabsState.activeId;
        if (!active && previousActive) {
          tabsState = selectBrowserTab(tabsState, previousActive);
        }
        if (waitForLoad && tabId) {
          loadPromise = waitForTabLoad(tabId, timeoutMs);
        }
        pushShellState();
      }
      if (loadPromise) {
        await loadPromise;
      }
      const tab = tabsState.tabs.find((entry) => entry.id === tabId) ?? tabsState.tabs[0];
      return tab;
    },
    async closeTab(tabId) {
      if (!browserWindow) return false;
      const existed = tabsState.tabs.some((entry) => entry.id === tabId);
      if (!existed) return false;
      tabsState = closeBrowserTab(tabsState, tabId);
      cleanupRemovedTab(tabId, "The browser tab was closed.");
      pushShellState();
      return true;
    },
    async selectTab(tabId) {
      if (!browserWindow) return false;
      const existed = tabsState.tabs.some((entry) => entry.id === tabId);
      if (!existed) return false;
      tabsState = selectBrowserTab(tabsState, tabId);
      pushShellState();
      return true;
    },
    async executeInTab(tabId, script, timeoutMs = 15000) {
      if (!browserWindow) {
        const err = new Error("Nolo Browser window is not open.") as Error & { code?: string };
        err.code = "WINDOW_CLOSED";
        throw err;
      }
      if (!tabsState.tabs.some((entry) => entry.id === tabId)) {
        const err = new Error(`Nolo Browser tab "${tabId}" was not found.`) as Error & { code?: string };
        err.code = "TAB_NOT_FOUND";
        throw err;
      }
      const match = /const __requestId = ("[^"]+")/.exec(script);
      const requestId = match ? JSON.parse(match[1]) : "";
      if (!requestId) {
        throw new Error("Injected RPC script is missing __requestId.");
      }
      const win = browserWindow;
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingRpcRequests.delete(requestId);
          const err = new Error(`Timed out waiting for Nolo Browser tab "${tabId}" response.`) as Error & {
            code?: string;
          };
          err.code = "PAGE_RPC_TIMEOUT";
          reject(err);
        }, timeoutMs);
        pendingRpcRequests.set(requestId, { tabId, resolve, reject, timer });
        if (!injectIntoTab(win, tabId, script)) {
          clearTimeout(timer);
          pendingRpcRequests.delete(requestId);
          const err = new Error(`Failed to inject RPC script into Nolo Browser tab "${tabId}".`) as Error & {
            code?: string;
          };
          err.code = "PAGE_INJECTION_FAILED";
          reject(err);
        }
      });
    },
  };

  const rpcClient = createNoloBrowserRpc({ host: hostAdapter });

  return { openDesktopBrowser, rpcClient, hostAdapter };
}
