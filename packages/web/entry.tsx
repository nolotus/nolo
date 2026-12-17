import { DbEntityStoreContext, getDbEntityStore } from "database/storeDbEntity";
import { RuntimeServerContext, getRuntimeServerStore } from "app/settings/storeRuntimeServer";
// web/entry.tsx
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { UserPreferencesContext } from "app/settings/userPreferencesStore";
import { getUserPreferencesStore } from "app/settings/storeUserPreferences";
import React from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { Provider } from "core/plainStoreReact";
import { RouterProvider } from "app/routing";
import { syncWebAuthTokenCookie, webTokenManager, readBootstrappedAuthState } from "identity/cloudBootstrap";
import App from "app/web/App";
import { createAppStore } from "app/store";
import {
  readStoredThemeName,
  resolveThemeModePreload,
  SYSTEM_DARK_MEDIA_QUERY,
} from "app/theme/themeModeBootstrap";
import { applyAgentThemeToElement } from "app/theme/agentTheme.stylex";
import { getDb } from "database/client/db";
import { detectSite, loadRoutes, type SiteId } from "app/web/siteRoutes";
import i18n from "app/i18n/client";
import { clientLocaleScope } from "app/i18n/clientLocaleGate";
import { loadClientLanguage } from "app/i18n/clientResources";
import { readStoredLanguage } from "app/i18n/languagePreference";
import { getIsDesktopUiPreview, isProduction } from "app/utils/env";
import { resolveClientHydrateServer } from "app/settings/serverBootstrap";
import { isCloudEdition } from "identity";
import { toast } from "app/utils/toast";
import { registerDatabaseActionToast } from "database/actions/actionToast";

registerDatabaseActionToast({
  success: (message) => toast.success(message),
  error: (message) => toast.error(message),
});
import { setSSRCommunityShares } from "share/shareStore";
import { setSSRPublicAgents } from "ai/agent/publicAgentsSSRStore";
import { installChunkLoadRecovery } from "./chunkLoadRecovery";
// 样式清单单一真值（Bun 拆分壳 packages/web/bun/entry.tsx 共用同一份）。
import "./entryStyles";

declare global {
  interface Window {
    // RootState shape is declared in app/store; keep partial for SSR hydrate.
    __SITE_ID__?: SiteId;
    __SSR_LANG__?: string;
    __NOLO_EDITION__?: "cloud" | "local";
  }
}

installChunkLoadRecovery();

// Edition 契约验证：SSR 注入的 edition 必须与客户端 bundle 的 isCloudEdition 一致。
// 不一致说明 SSR 和客户端用了不同的 --conditions=nolo-cloud，
// 会导致路由表不匹配 → hydrate mismatch → 白屏。
// 及早抛错比静默白屏更容易诊断。
{
  const ssrEdition = window.__NOLO_EDITION__;
  const clientEdition = isCloudEdition ? "cloud" : "local";
  if (ssrEdition && ssrEdition !== clientEdition) {
    throw new Error(
      `[nolo] Edition mismatch: SSR rendered with "${ssrEdition}" but client bundle is "${clientEdition}". ` +
        `This means SSR and client used different --conditions=nolo-cloud. ` +
        `Check that the server is started with --conditions=nolo-cloud and the client bundle is built with the same condition.`
    );
  }
}

const serverPreloadedState = (window.__PRELOADED_STATE__ ?? {}) as Record<string, any>;

// share 已剥叶为 module store + ALS：SSR 注入的 `share` 字段由客户端 boot 时
// 写入 shareStore 客户端单例，之后从 Redux preloadedState 里剔除，避免
// 把已剥叶的 slice 喂回 configureStore（reducer 已无 share key）。
const shareBoot = serverPreloadedState?.share?.communityShares;
if (shareBoot && Array.isArray(shareBoot.data)) {
  setSSRCommunityShares({
    data: shareBoot.data,
    nextCursor: shareBoot.nextCursor,
  });
}

// pubAgents（Wave5）已剥叶为 module store + ALS：SSR 注入的 `agent.pubAgents`
// 字段由客户端 boot 时写入 publicAgentsSSRStore 客户端单例，之后从 Redux
// preloadedState 里剔除 `agent`（今天 agent preload 只携带 pubAgents），
// 避免把已剥叶的 slice key 喂回 configureStore。
const pubAgentsBoot = serverPreloadedState?.agent?.pubAgents;
if (pubAgentsBoot && Array.isArray(pubAgentsBoot.data)) {
  setSSRPublicAgents(pubAgentsBoot.data);
}
const {
  share: _omitShare,
  agent: _omitAgent,
  runtimeServer: runtimeServerBoot,
  settings: legacySettingsBoot,
  ...serverPreloadedWithoutShare
} = serverPreloadedState;

function consumeDevLoginParams() {
  if (isProduction) return {};
  if (!["127.0.0.1", "localhost", "nolotus.local"].includes(window.location.hostname)) {
    return {};
  }

  const params = new URLSearchParams(window.location.search);
  const devAuthToken = params.get("devAuthToken")?.trim();
  const devCurrentServer = params.get("devCurrentServer")?.trim();
  let changed = false;

  if (devAuthToken) {
    try {
      const existing = JSON.parse(window.localStorage.getItem("tokens") || "[]");
      const tokens = Array.isArray(existing)
        ? existing.filter((token): token is string => typeof token === "string" && token !== devAuthToken)
        : [];
      tokens.unshift(devAuthToken);
      window.localStorage.setItem("tokens", JSON.stringify(tokens));
      syncWebAuthTokenCookie(tokens);
      params.delete("devAuthToken");
      changed = true;
    } catch {
      // Ignore dev bootstrap failures; the normal login flow remains available.
    }
  }

  let normalizedDevCurrentServer: string | undefined;
  if (devCurrentServer) {
    try {
      const parsed = new URL(devCurrentServer);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        normalizedDevCurrentServer = parsed.origin;
      }
    } catch {
      // Ignore malformed dev server hints.
    }
    params.delete("devCurrentServer");
    changed = true;
  }

  // 本地开发环境：如果没有显式指定 devCurrentServer，自动使用当前 origin。
  // 否则 currentServer 会保持默认的远程集群地址（如 us.nolo.chat），
  // 导致登录/注册请求发往远程而非本地服务器，本地用户数据找不到。
  if (!normalizedDevCurrentServer) {
    normalizedDevCurrentServer = window.location.origin;
  }

  if (changed) {
    const nextSearch = params.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`
    );
  }

  return { currentServer: normalizedDevCurrentServer };
}

function getSafeLocalStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const devLoginSettings = consumeDevLoginParams();
const safeLocalStorage = getSafeLocalStorage();
let bootstrappedAuthState: ReturnType<typeof readBootstrappedAuthState> = null;
if (safeLocalStorage) {
  try {
    bootstrappedAuthState = readBootstrappedAuthState(safeLocalStorage);
  } catch {
    bootstrappedAuthState = null;
  }
}
syncWebAuthTokenCookie(
  bootstrappedAuthState?.currentToken ? [bootstrappedAuthState.currentToken] : []
);

// 同步读主题 mode，消除 hydration 覆盖首屏主题的闪烁
const themeModePreload = resolveThemeModePreload({
  storage: safeLocalStorage,
  systemPrefersDark: window.matchMedia?.(SYSTEM_DARK_MEDIA_QUERY)?.matches ?? false,
});

// 同步读主题名，但仅尊重显式选择或非旧默认值，避免历史 neutral 持续覆盖新默认主题。
const storedThemeName = readStoredThemeName(safeLocalStorage);

if (safeLocalStorage) {
  try {
    const rawStoredThemeName = safeLocalStorage.getItem("nolo-theme-name");
    const themeExplicit = safeLocalStorage.getItem("nolo-theme-name-explicit") === "1";
    if (!storedThemeName && rawStoredThemeName === "neutral" && !themeExplicit) {
      safeLocalStorage.removeItem("nolo-theme-name");
    }
  } catch {
    // ignore localStorage access failures
  }
}

// 提前同步 HTML 根节点的 StyleX 主题 class，保证 pre-React 零闪烁
applyAgentThemeToElement(
  document.documentElement,
  storedThemeName,
  themeModePreload.isDark
);

// 只有 SSR 白名单正式站点（nolo.chat / us.nolo.chat）才在 hydrate 前把
// currentServer 覆盖为运行时 origin —— 与 SSR render.tsx 的注入闸门共用同一真值
// （serverBootstrap.resolveClientHydrateServer），保证 hydrate 帧与 SSR HTML
// 逐字节一致。
// 非白名单 host（localhost 开发 / 局域网 / 自建域名）保持 SSR 下发的默认值，
// 与改动前一致；运行时 origin 由 App.tsx 的 mount effect 在挂载后经
// runtime server owner 的 addHostToCurrentServer(runtimeOrigin) 纠正。
const cloudBootstrapServer = resolveClientHydrateServer({
  hostname: window.location.hostname,
  origin: window.location.origin,
});
const preloadedRuntimeServer = {
  ...runtimeServerBoot,
  ...(cloudBootstrapServer ? { currentServer: cloudBootstrapServer } : {}),
  ...devLoginSettings,
};
const hostname = window.location.hostname;
// SSR injects the negotiated language (query > persisted cookie >
// accept-language). The localStorage mirror is only a fallback for contexts
// where the SSR language is absent; reading it ahead of hydration when SSR did
// inject one would reintroduce a hydration mismatch.
const requestedLng =
  window.__SSR_LANG__ ||
  readStoredLanguage(safeLocalStorage) ||
  window.navigator.language;
const desktopSearchParams = new URLSearchParams(window.location.search);
// Desktop mode must survive location.reload(): the ?noloDesktop=1 query param
// is stripped from the URL after first boot (below), so a reload would lose
// desktop mode if we only looked at the param. The embedded desktop server
// injects window.__NOLO_DESKTOP__ into every SSR response, so prefer that;
// the query param remains as a fallback for web previews of the desktop shell.
const isDesktopShell =
  (window as Window & { __NOLO_DESKTOP__?: boolean }).__NOLO_DESKTOP__ === true ||
  desktopSearchParams.get("noloDesktop") === "1";

type DesktopDiagnosticPayload = Record<string, unknown>;

const serializeDesktopDiagnosticValue = (value: unknown): unknown => {
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      stack: value.stack,
    };
  }
  if (typeof value === "object" && value !== null) {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return String(value);
    }
  }
  return value;
};

if (isDesktopShell) {
  document.documentElement.dataset.noloDesktop = "1";
  // Query-param previews must behave like the real shell: getIsDesktopApp()
  // reads this global, which only the embedded desktop server injects.
  (window as Window & { __NOLO_DESKTOP__?: boolean }).__NOLO_DESKTOP__ = true;

  // Desktop bridge for server-side handlers (e.g. /api/desktop/preview/open)
  // to open the LOCAL PREVIEW SPLIT's iframe at a given URL inside this window.
  // Assigned here so packages/desktop/src/bun can reach it via webview.executeJavascript.
  void import("app/appInspector/appInspectorStore")
    .then((m) => {
      (window as any).__noloSetDesktopPreview = (open: boolean, url?: string | null) => {
        m.setPreview(open, typeof url === "string" ? url : url ?? undefined);
      };
    })
    .catch(() => {
      // non-fatal at boot
    });

  // Desktop "click-to-preview": clicking any cross-origin http(s) link opens it
  // in the LocalPreviewSplit iframe instead of navigating away or launching an
  // external browser.
  void import("app/layout/linkPreviewInterceptor")
    .then((m) => {
      m.installLinkPreviewInterceptor();
    })
    .catch(() => {
      // non-fatal at boot
    });

  // 劫持 console 桥接到 Electrobun 主进程
  const sendToHost = (window as any).__electrobunSendToHost;
  const sendDesktopDiagnostic = (event: string, payload: DesktopDiagnosticPayload = {}) => {
    if (typeof sendToHost !== "function") {
      return;
    }
    try {
      sendToHost({
        type: "nolo-desktop-diagnostic",
        event,
        payload: serializeDesktopDiagnosticValue(payload),
      });
    } catch {
      // ignore send error
    }
  };

  let lastInputDiagnosticAt = 0;
  let lastDesktopInputBreadcrumb: DesktopDiagnosticPayload | null = null;
  const readInputValueLength = (target: EventTarget | null) => {
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    ) {
      return target.value.length;
    }
    return undefined;
  };
  const createInputBreadcrumb = (event: Event): DesktopDiagnosticPayload => {
    const target = event.target instanceof Element ? event.target : document.activeElement;
    const inputEvent =
      typeof InputEvent !== "undefined" && event instanceof InputEvent ? event : null;
    return {
      eventType: event.type,
      inputType: inputEvent?.inputType,
      isComposing: inputEvent?.isComposing,
      inputValueLength: readInputValueLength(event.target),
      activeElementTag: target?.tagName?.toLowerCase() ?? null,
      activeElementRole: target?.getAttribute?.("role") ?? null,
      path: window.location.pathname,
      hash: window.location.hash,
      timestamp: Date.now(),
    };
  };
  const sendInputDiagnostic = (event: Event, force = false) => {
    lastDesktopInputBreadcrumb = createInputBreadcrumb(event);
    const now = Date.now();
    if (!force && now - lastInputDiagnosticAt < 500) {
      return;
    }
    lastInputDiagnosticAt = now;
    sendDesktopDiagnostic("renderer-input", lastDesktopInputBreadcrumb);
  };
  const installDesktopInputDiagnostics = () => {
    document.addEventListener("beforeinput", (event) => sendInputDiagnostic(event), true);
    document.addEventListener("input", (event) => sendInputDiagnostic(event), true);
    document.addEventListener("compositionstart", (event) => sendInputDiagnostic(event, true), true);
    document.addEventListener("compositionend", (event) => sendInputDiagnostic(event, true), true);
  };
  window.addEventListener("error", (event) => {
    sendDesktopDiagnostic("renderer-error", {
      message: event.message,
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
      error: serializeDesktopDiagnosticValue(event.error),
      lastInputBreadcrumb: lastDesktopInputBreadcrumb,
    });
  });
  window.addEventListener("unhandledrejection", (event) => {
    sendDesktopDiagnostic("renderer-unhandledrejection", {
      reason: serializeDesktopDiagnosticValue(event.reason),
      lastInputBreadcrumb: lastDesktopInputBreadcrumb,
    });
  });
  installDesktopInputDiagnostics();

  // 窗口内快捷键：缩放 / 刷新 / 前进后退。
  // Linux 打包版没有原生应用菜单（宿主侧 setupDesktopNavigationMenu 直接返回），
  // Windows 也只有空菜单，所以这组命令只能由页面内 keydown 触发。
  // 刻意不注册任何系统级热键：只在页面聚焦时生效，不抢其它应用的按键。
  // macOS 由原生菜单的 accelerator 承担，这里不安装（避免重复执行，见
  // shouldInstallDesktopWindowCommands）。命令名由宿主侧白名单校验。
  void Promise.all([
    import("./desktopWindowCommands"),
    import("create/space/epub/epubKeyboard"),
  ])
    .then(([windowCommands, epubKeyboard]) => {
      const platform = windowCommands.resolveDesktopWindowPlatform();
      if (!windowCommands.shouldInstallDesktopWindowCommands(platform)) return;
      window.addEventListener("keydown", (event) => {
        const action = windowCommands.resolveDesktopWindowCommand(event, {
          platform,
          editableTarget: epubKeyboard.isEditableTarget(event.target),
        });
        if (!action) return;
        if (typeof sendToHost !== "function") return;
        // 只有真的能交给宿主才吞键，避免预览态里白吃掉原生行为。
        event.preventDefault();
        try {
          sendToHost({ type: windowCommands.DESKTOP_WINDOW_COMMAND_MESSAGE_TYPE, action });
        } catch {
          // ignore send error
        }
      });
    })
    .catch(() => {
      // non-fatal at boot
    });

  if (typeof sendToHost === "function") {
    const originalConsole = {
      log: console.log,
      warn: console.warn,
      error: console.error,
      debug: console.debug,
    };
    // Native marshal (sendToHost) is expensive on macOS 26 + electrobun and
    // high-frequency console forwarding can destabilize the webview bridge.
    // Batch console messages per microtask and flush once, drastically cutting
    // the number of native ScriptMessage round-trips.
    let pending: { level: string; args: any[] }[] = [];
    let flushScheduled = false;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    const MAX_ARG_CHARS = 2000;
    const serializeArg = (arg: unknown): unknown => {
      if (arg instanceof Error) {
        return { message: arg.message, stack: arg.stack, name: arg.name };
      }
      if (typeof arg === "object" && arg !== null) {
        try {
          const json = JSON.stringify(arg);
          if (json.length > MAX_ARG_CHARS) {
            return json.slice(0, MAX_ARG_CHARS) + "…[truncated]";
          }
          return json;
        } catch {
          return String(arg).slice(0, MAX_ARG_CHARS);
        }
      }
      if (typeof arg === "string" && arg.length > MAX_ARG_CHARS) {
        return arg.slice(0, MAX_ARG_CHARS) + "…[truncated]";
      }
      return arg;
    };
    const flush = () => {
      flushScheduled = false;
      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (pending.length === 0) return;
      const batch = pending;
      pending = [];
      try {
        sendToHost({
          type: "nolo-desktop-console-batch",
          messages: batch,
        });
      } catch {
        // ignore send error
      }
    };
    const scheduleFlush = () => {
      if (flushScheduled) return;
      flushScheduled = true;
      // Flush on next macrotask so many console calls within one tick coalesce.
      flushTimer = setTimeout(flush, 50);
    };
    window.addEventListener("pagehide", flush);
    const wrapConsole = (level: string) => {
      return (...args: any[]) => {
        (originalConsole as any)[level].apply(console, args);
        try {
          if (level === "debug" && safeLocalStorage?.getItem("debugDesktopConsole") !== "1") {
            return;
          }
          if (pending.length < 50) {
            pending.push({ level, args: args.map(serializeArg) });
            scheduleFlush();
          }
        } catch {
          // ignore
        }
      };
    };
    console.log = wrapConsole("log");
    console.warn = wrapConsole("warn");
    console.error = wrapConsole("error");
    console.debug = wrapConsole("debug");
  }


  // Titlebar mode arrives via query param on first boot only; persist it so a
  // reload (param already stripped) keeps the same shell chrome offsets.
  let titlebarMode = desktopSearchParams.get("noloDesktopTitlebar");
  if (!titlebarMode) {
    try {
      titlebarMode = window.sessionStorage.getItem("noloDesktopTitlebar");
    } catch {
      // ignore sessionStorage access failures
    }
  }
  let strippedDesktopParams = false;
  if (titlebarMode) {
    document.documentElement.dataset.noloDesktopTitlebar = titlebarMode;
    if (desktopSearchParams.has("noloDesktopTitlebar")) {
      desktopSearchParams.delete("noloDesktopTitlebar");
      strippedDesktopParams = true;
    }
    try {
      window.sessionStorage.setItem("noloDesktopTitlebar", titlebarMode);
    } catch {
      // ignore sessionStorage access failures
    }
  }
  if (desktopSearchParams.has("noloDesktop")) {
    desktopSearchParams.delete("noloDesktop");
    strippedDesktopParams = true;
  }
  if (strippedDesktopParams) {
    const nextSearch = desktopSearchParams.toString();
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
    window.history.replaceState(window.history.state, "", nextUrl);
  }
}

// 创建浏览器端 store
const browserStore = createAppStore({
  dbInstance: getDb(),
  tokenManager: webTokenManager,
  preloadedState: { ...serverPreloadedWithoutShare, settings: legacySettingsBoot },
  preloadedRuntimeServer,
});
// Cloud web only: local/desktop bootstrap adapters return null. These tokens
// restore UI identity, not trust/permissions; server validation is unchanged.
// React hydration still reads Core.getServerSnapshot(), the logged-out SSR view.
if (bootstrappedAuthState) {
  browserStore.accountSessionRuntime?.core.initializeFromTokens(
    bootstrappedAuthState.tokens
  );
}
delete window.__PRELOADED_STATE__;

const domNode = document.getElementById("root") as HTMLElement;

(async () => {
  // 与 SSR 保持一致：优先使用服务端注入的 siteId；没有则自行判定
  const siteId: SiteId = window.__SITE_ID__ || detectSite(hostname);

  // locale 与路由并行加载：两条线同时开始，且必须二者全部完成后才 hydrate
  //（Promise.all 是完成屏障）。lng 取 loadClientLanguage 的最终返回值——请求语言
  // 包不可用时它会回退（de/es → EN，既有语言 → zh-CN）并返回回退后的语言；任一
  // promise reject 都会让整条启动链 reject → 不 hydrate（错误传播，不用半完成状态
  // 渲染）。
  const historyState = window.history.state;
  const routeState = historyState?.__noloRouter === true ? historyState.usr : historyState;
  const scope = clientLocaleScope({
    pathname: window.location.pathname,
    cloud: isCloudEdition,
    defaultSite: siteId === "default",
    desktopShell: isDesktopShell || getIsDesktopUiPreview(),
    signedIn: Boolean(bootstrappedAuthState),
    overlay: Boolean(routeState?.backgroundLocation),
  });
  const [lng, initialRoutes] = await Promise.all([
    loadClientLanguage(i18n, requestedLng, scope),
    loadRoutes(siteId, undefined),
  ]);

  const AppRoot = () => (
    <React.StrictMode>
      <Provider store={browserStore}>
        <DbEntityStoreContext.Provider value={getDbEntityStore(browserStore) ?? null}>
          <RuntimeServerContext.Provider value={getRuntimeServerStore(browserStore)!}>
            <UserPreferencesContext.Provider value={getUserPreferencesStore(browserStore.getState)}>
              <RouterProvider>
                <App hostname={hostname} manageClientLocales desktopShell={isDesktopShell} guestLocaleEligible={siteId === "default"} initialRoutes={initialRoutes} />
              </RouterProvider>
            </UserPreferencesContext.Provider>
          </RuntimeServerContext.Provider>
        </DbEntityStoreContext.Provider>
      </Provider>
    </React.StrictMode>
  );

  // SSR 用 window.__SSR_LANG__ 渲染 HTML；若客户端因语言包不可用回退到别的语言，
  // 最终语言与 SSR 语言分叉，hydrateRoot 会整树 mismatch。此时改为客户端渲染
  //（createRoot），用最终语言重画，避免 hydration 报错与「URL 语言 ≠ 界面语言」。
  // 不 reload、不重试：回退语言是已确认契约，直接渲染即可。
  const ssrLang = window.__SSR_LANG__;
  const languageDiverged = typeof ssrLang === "string" && lng !== ssrLang;

  if (domNode.hasChildNodes() && !languageDiverged) {
    hydrateRoot(domNode, <AppRoot />);
  } else {
    createRoot(domNode).render(<AppRoot />);
  }

})();
