// 文件路径: render/layout/MainLayout.tsx
import { useIsLoggedIn } from "identity";
import { cloudLazy } from "identity/cloudLazy";
import ChatErrorBoundary from "chat/web/ChatErrorBoundary";
import { useDragResize } from "app/hooks/useDragResize";
import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  lazy,
} from "react";
import { NavLink, Outlet, useLocation } from "app-contracts/routing";
import { zIndex } from "render/styles/zIndex";
import {
  setSidebarWidth,
  useSidebarWidth,
} from "app/settings/localDevicePreferences";
import { DEFAULT_SIDEBAR_WIDTH } from "app/settings/layoutConstants";
import { useViewMode, setViewMode } from "create/space/spaceCurrentStore";
import PageContentErrorBoundary from "./PageContentErrorBoundary";
import PageLoading from "../web/ui/PageLoading";

import RightSidebarContext, {
  RightSidebarOptions,
} from "./RightSidebarContext";
import {
  useRightSidebarPreferredWidth,
  setRightSidebarPreferredWidth,
  DEFAULT_RIGHT_SIDEBAR_WIDTH,
  RIGHT_SIDEBAR_MIN_WIDTH,
} from "app/layout/rightSidebarPreference";
import { useNavigationPlacement } from "app/layout/navigationPlacementPreference";
import { useCompanionPlacement } from "app/layout/companionPlacementPreference";
import {
  resolveCompanionEffectiveWidth,
  pointerXToCompanionWidth,
  resolveCompanionKeyboardDelta,
  MAIN_CONTENT_MIN_WIDTH,
} from "./rightSidebarGeometry";
import { pointerXToNavigationWidth } from "./navigationGeometry";
import { useIsMobile } from "app/hooks/useIsMobile";
import { RechargeCreditWatcher } from "app/pages/RechargeCreditWatcher";
import { useHasMounted } from "app/hooks/useHasMounted";
import {
  resolveRouteShellMode,
  shouldRenderChatSidebar,
  shouldShowTopbarHomeButton,
  shouldFoldExploreContextColumn,
  EXPLORE_COMPACT_CATEGORY_BAR_MAX_WIDTH,
} from "./mainLayoutSidebar";
import { shouldRenderSiteFooter } from "./siteFooterRoutes";
import {
  isAllViewRoutePath,
  isSpaceRoutePath,
  shouldForceCategoriesViewMode,
} from "./mainLayoutViewMode";
import { MobileDownloadBanner } from "./MobileDownloadBanner";
import { getIsDesktopUiPreview } from "app-contracts/env";
import { getGuestNaturePage } from "./guestNaturePages";
import { SidebarToggleContext } from "./SidebarToggleContext";
import { useTranslation } from "app-contracts/i18n/react";
import { useRegisterAppHotkeyAction } from "app/settings/hotkeyRuntimeBridge";
import {
  ArrowLeft as LuArrowLeft,
  PanelLeftClose as LuPanelLeftClose,
  PanelLeftOpen as LuPanelLeftOpen,
} from "lucide-react";
import "./layout.css";
import "./sidebarContextToggle.css";

// 页脚只出现在内容型路由，懒加载避免拖累工作区首屏
// GuestPageChrome stays lazy-only: eager import races layout unit tests (mock.restore timing)
// 引游客 chrome 模块（不含创建入口），访客首页因此不必下载登录态菜单依赖。
const GuestPageChrome = lazy(() =>
  import("./GuestPageChrome").then((module) => ({
    default: module.GuestPageChrome,
  })),
);
const SiteFooter = lazy(() => import("./SiteFooter"));
const GlobalHotkeysRuntime = lazy(() => import("./GlobalHotkeysRuntime"));
const chatSidebarImport = () => import("chat/web/ChatSidebar");
const ChatSidebar = lazy(chatSidebarImport);
// life 包在公开集不存在；cloudLazy 用变量路径绕过 esbuild static resolution。
const LifeSidebar = cloudLazy("account/AccountSidebar", () => null);
// Desktop shell only: bell + avatar live in the sidebar footer instead of the topbar.
const SidebarUserSection = lazy(
  () => import("chat/web/sidebar/SidebarUserSection"),
);

// ChatSidebar 只在真正渲染时才加载（下方 lazy + 渲染条件）。
// 这里原本有一段模块顶层的无条件预取，会让访客下载永远渲染不到的侧栏 chunk（约 270KB）；
// 已移除：默认侧栏在满足条件的那次渲染就由 lazy 自行加载，无需额外预热。

const MIN_WIDTH = 200;
const MAX_WIDTH = 480;

interface RightSidebarSlotItem {
  id: string;
  content: React.ReactNode;
  requestedWidth: number | null;
  closeOnRouteChange: boolean;
  isDefault?: boolean;
}

const MainLayout: React.FC = () => {
  const location = useLocation();
  const isLoggedIn = useIsLoggedIn();
  const sidebarWidth = useSidebarWidth();
  const viewMode = useViewMode();
  const hasMounted = useHasMounted();

  const [isResizing, setIsResizing] = useState(false);
  const [isRightResizing, setIsRightResizing] = useState(false);
  const isMobile = useIsMobile(768);
  // Keep the first client render identical to SSR; media-query behavior starts after mount.
  const shouldRenderMobileLayout = hasMounted && isMobile;
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const isOpen = shouldRenderMobileLayout ? mobileDrawerOpen : sidebarWidth > 0;

  // Explore 窄视口：分类入口挪到内容区顶部横条，Context 列折叠成 Rail。
  const isCompactExploreViewport = useIsMobile(
    EXPLORE_COMPACT_CATEGORY_BAR_MAX_WIDTH,
  );
  const shouldFoldExploreContext = shouldFoldExploreContextColumn({
    pathname: location.pathname,
    isCompactViewport: isCompactExploreViewport,
    isMobile,
  });
  // 用户在窄视口里手动展开过：本地覆盖，不改持久化宽度。离开 explore / 视口变宽时复位。
  const [exploreContextExpanded, setExploreContextExpanded] = useState(false);

  const sidebarRef = useRef<HTMLElement | null>(null);
  const mainLayoutRef = useRef<HTMLDivElement | null>(null);
  const rightSidebarRef = useRef<HTMLElement | null>(null);
  const lastWidthRef = useRef(sidebarWidth);
  /** 用户主动折叠后，All-View 恢复 effect 不能把折叠态静默展开。 */
  const userCollapsedRef = useRef(false);
  const hasRestoredAllViewSidebar = useRef(false);
  const bodyOverflowRef = useRef<string | null>(null);

  const [rightSidebarSlots, setRightSidebarSlots] = useState<
    RightSidebarSlotItem[]
  >([]);

  const contentRowRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1200,
  );
  const isSidebarTransitioningRef = useRef(false);
  // The marker must live in React state: the same render that flips
  // railOnly/is-open rewrites the className attribute, which would wipe a
  // manually added classList flag and collapse the context column at t=0.
  const [isSidebarTransitioning, setIsSidebarTransitioning] = useState(false);
  const pendingContainerWidthRef = useRef<number | null>(null);
  /** 折叠请求中、尚未提交到 store 的侧栏宽度（用于连续点击时判断方向）。 */
  const pendingSidebarWidthRef = useRef<number | null>(null);
  /** 本次过渡的目标宽度：用于忽略上一次切换残留的 transitionend。 */
  const transitionTargetWidthRef = useRef<number | null>(null);
  const transitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitWidthRafRef = useRef<number | null>(null);
  const commitWidthTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const rightResizeRafRef = useRef<number | null>(null);
  const rightDragWidthRef = useRef<number | null>(null);

  const finishSidebarTransition = useCallback(() => {
    if (transitionTimerRef.current) {
      clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
    if (!isSidebarTransitioningRef.current) return;
    isSidebarTransitioningRef.current = false;
    setIsSidebarTransitioning(false);
    // 侧栏短动画结束一次收敛：应用动画期间暂缓的最新测量值
    if (pendingContainerWidthRef.current !== null) {
      const finalW = pendingContainerWidthRef.current;
      pendingContainerWidthRef.current = null;
      setContainerWidth(finalW);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (transitionTimerRef.current) {
        clearTimeout(transitionTimerRef.current);
        transitionTimerRef.current = null;
      }
      if (commitWidthTimerRef.current) {
        clearTimeout(commitWidthTimerRef.current);
        commitWidthTimerRef.current = null;
      }
      if (commitWidthRafRef.current !== null) {
        cancelAnimationFrame(commitWidthRafRef.current);
        commitWidthRafRef.current = null;
      }
      if (rightResizeRafRef.current !== null) {
        cancelAnimationFrame(rightResizeRafRef.current);
        rightResizeRafRef.current = null;
      }
    };
  }, []);

  const preferredWidth = useRightSidebarPreferredWidth();
  const navigationPlacement = useNavigationPlacement();
  const companionPlacement = useCompanionPlacement();

  /**
   * 只有「有内容」的槽位才算打开：显式 null / undefined / false / 空字符串都算空。
   *
   * 已知边界：内容组件自己在渲染时返回 null 无法在打开状态里静态识别（ReactNode
   * 与最终 DOM 之间没有可靠的契约）。这类「内容由组件决定」的槽位必须由所有者
   * 显式 closeSlot —— DialogPage 就是按进程数量决定开/关，不依赖这里兜底。
   */
  const isRenderableSlotContent = (content: React.ReactNode): boolean =>
    content !== null &&
    content !== undefined &&
    content !== false &&
    content !== "";

  const visibleRightSidebarSlots = useMemo(
    () =>
      rightSidebarSlots.filter((slot) => isRenderableSlotContent(slot.content)),
    [rightSidebarSlots],
  );

  const activeRequestedWidth = useMemo(() => {
    // 宽度只从「可见」槽位取，否则一个空槽位的 width 会覆盖真正有内容的那一格。
    const defaultSlot = visibleRightSidebarSlots.find(
      (s) => s.isDefault && s.requestedWidth != null,
    );
    if (defaultSlot?.requestedWidth != null) return defaultSlot.requestedWidth;
    for (const slot of visibleRightSidebarSlots) {
      if (slot.requestedWidth != null) return slot.requestedWidth;
    }
    return null;
  }, [visibleRightSidebarSlots]);

  const targetPreferred = activeRequestedWidth ?? preferredWidth;
  const geometry = resolveCompanionEffectiveWidth({
    preferredWidth: targetPreferred,
    containerWidth,
  });
  const effectiveWidth = geometry.effectiveWidth;

  const isRightOpen = visibleRightSidebarSlots.length > 0;
  const currentSlotId = useMemo(() => {
    const defaultSlot = visibleRightSidebarSlots.find((s) => s.isDefault);
    return defaultSlot ? defaultSlot.id : visibleRightSidebarSlots[0]?.id;
  }, [visibleRightSidebarSlots]);

  // 监听 contentRow 容器尺寸变化（Navigation 折叠/展开或窗口 resize），动态适配 effectiveWidth
  // 动画期间暂缓测量更新，避免 ResizeObserver 逐帧 setContainerWidth 带来的 React 重复渲染，动画结束一次收敛
  useEffect(() => {
    const el = contentRowRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = entry.contentRect.width;
        if (w > 0) {
          if (isSidebarTransitioningRef.current) {
            pendingContainerWidthRef.current = w;
          } else {
            setContainerWidth(w);
          }
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 监听侧栏宽度 transition 结束事件
  useEffect(() => {
    const el = sidebarRef.current;
    if (!el) return;
    const handleTransitionEnd = (e: TransitionEvent) => {
      if (e.target !== el || e.propertyName !== "width") return;
      // 连续切换时，上一次动画的 transitionend 可能先到：只在当前宽度已经
      // 落到本次目标宽度时才收敛，否则会把过渡标记提前摘掉、动画中途闪断。
      const target = transitionTargetWidthRef.current;
      const current = Number.parseFloat(el.style.width);
      if (target !== null && Number.isFinite(current) && current !== target) {
        return;
      }
      finishSidebarTransition();
    };
    el.addEventListener("transitionend", handleTransitionEnd);
    return () => {
      el.removeEventListener("transitionend", handleTransitionEnd);
    };
  }, [finishSidebarTransition]);

  useEffect(() => {
    if (sidebarWidth > 0) {
      lastWidthRef.current = sidebarWidth;
      // 任何程序性展开都视为用户已接受展开，清除折叠标记。
      userCollapsedRef.current = false;
    }
  }, [sidebarWidth]);

  // Wave A: viewMode 的 localStorage 读写已由 spaceUiStore 处理，
  // 这里不再手动 setItem / restore。初始值在 module store 创建时从 localStorage 读，
  // SSR-safe（window 不存在时默认 "all"）。

  const useAllViewSidebar = isAllViewRoutePath(location.pathname);
  const isSpaceRoute = isSpaceRoutePath(location.pathname);
  const shellMode = resolveRouteShellMode(location.pathname);
  const isLifeRoute = shellMode === "account";
  // 纯渲染/布局判据：真桌面壳与 `?desktop=1` 外观预览都要呈现桌面骨架。
  // 这里只决定 guest 页样式与侧栏是否渲染，不授予任何原生能力。
  const isDesktopApp = getIsDesktopUiPreview();
  // 登录后首页是工作区视图，不渲染页脚（法务入口在侧栏用户菜单）。
  const renderSiteFooter = shouldRenderSiteFooter(location.pathname, {
    isLoggedIn,
  });
  // Guest nature pages (home landing + auth entry pages) own their look:
  // topbar over the sky, nature palette, no app-canvas white.
  const guestNaturePage = getGuestNaturePage(location.pathname, {
    isLoggedIn,
    isDesktop: isDesktopApp,
  });
  const renderChatSidebar = shouldRenderChatSidebar({
    isLoggedIn,
    hasMounted,
    useAllViewSidebar,
    isLifeRoute,
    pathname: location.pathname,
    isDesktopApp,
  });

  useEffect(() => {
    if (shouldForceCategoriesViewMode(location.pathname, viewMode)) {
      setViewMode("categories");
    }
  }, [location.pathname, viewMode]);

  useEffect(() => {
    if (isMobile) return;
    if (!useAllViewSidebar) {
      hasRestoredAllViewSidebar.current = false;
      return;
    }
    if (sidebarWidth > 0 || hasRestoredAllViewSidebar.current) return;
    if (userCollapsedRef.current) return;
    hasRestoredAllViewSidebar.current = true;
    setSidebarWidth(lastWidthRef.current || DEFAULT_SIDEBAR_WIDTH);
  }, [isMobile, sidebarWidth, useAllViewSidebar]);

  const defaultSidebarContent = useAllViewSidebar ? (
    renderChatSidebar ? (
      <ChatErrorBoundary fallbackMessage="侧栏加载出错">
        <ChatSidebar />
      </ChatErrorBoundary>
    ) : null
  ) : isLifeRoute ? (
    <LifeSidebar />
  ) : renderChatSidebar ? (
    <ChatErrorBoundary fallbackMessage="侧栏加载出错">
      <ChatSidebar />
    </ChatErrorBoundary>
  ) : null;

  const sidebarContent = defaultSidebarContent;

  const hasSidebar = sidebarContent !== null;
  const { t } = useTranslation();
  const hasRail = false;
  const exploreContextFolded = false;
  const effectiveSidebarWidth = sidebarWidth;
  const railOnly = false;
  // 侧边栏开关是 shell 级控件：ChatSidebar 与 AccountSidebar 展开态均由自身顶栏提供收起按钮，
  // 收起到 0px（或移动端抽屉关闭态）时由 shell-sidebar-toggle 接管展开入口。
  const showShellSidebarToggle = hasSidebar && !isOpen;
  // 无侧栏聚焦路由（如 /recharge）在登录态或桌面端没有 GuestPageChrome，
  // 通过 shell-home-escape 提供返回首页入口。
  const showFocusedHomeEscape =
    !hasSidebar &&
    (isLoggedIn || isDesktopApp) &&
    shouldShowTopbarHomeButton({ pathname: location.pathname, hasMounted });
  const sidebarToggleLabel = isOpen
    ? t("collapseSidebar", "收起侧边栏")
    : t("expandSidebar", "展开侧边栏");

  const toggleSidebar = useCallback(() => {
    if (isMobile) {
      setMobileDrawerOpen((open) => !open);
      return;
    }
    // Explore 窄视口下「点一次就必须展开」有两种起点，两者都要覆盖：
    // ① store 宽度 > 0、但被派生折叠 —— 只要撤销本地覆盖，不动持久化宽度；
    // ② store 宽度本来就是 0（用户此前自己收起过）—— 派生折叠此时不成立，必须同时
    //    写回宽度；漏掉本地覆盖会立刻被下一次渲染派生折叠回去，表现为要点两次。
    const currentWidth =
      pendingSidebarWidthRef.current ??
      (exploreContextFolded ? 0 : sidebarWidth);
    const isOpening = currentWidth <= 0;
    if (shouldFoldExploreContext) {
      setExploreContextExpanded(isOpening);
    }
    if (exploreContextFolded) {
      return;
    }
    const newWidth = isOpening
      ? lastWidthRef.current || DEFAULT_SIDEBAR_WIDTH
      : 0;
    userCollapsedRef.current = !isOpening;

    const prefersReducedMotion =
      !isMobile &&
      typeof window !== "undefined" &&
      Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);

    if (!isMobile && !prefersReducedMotion) {
      isSidebarTransitioningRef.current = true;
      setIsSidebarTransitioning(true);
      if (transitionTimerRef.current) {
        clearTimeout(transitionTimerRef.current);
      }
      // 260ms 减速过渡 + 裕量，兜底收敛；兜底必须 > CSS 260ms；
      // transitionend 被目标宽度比较吞掉时（宽度未落到本次目标）由本定时器收尾，
      // 否则动画中途被摘掉 is-transitioning 会闪断
      transitionTimerRef.current = setTimeout(() => {
        finishSidebarTransition();
      }, 340);
      // 先让浏览器提交一帧「带过渡属性」的样式，再改宽度。宽度与过渡在同一帧
      // 生效时浏览器没有旧值可比较，动画不会发生（折叠看起来就是硬切）。
      pendingSidebarWidthRef.current = newWidth;
      // 折叠时 DOM 的目标宽度是 rail 的 52px（railOnly 时内联 width 取 52），
      // 不是 store 里的 0；记录错会让本次 transitionend 被当成残留事件丢弃。
      transitionTargetWidthRef.current = newWidth <= 0 ? 0 : newWidth;
      // 先提交一帧带过渡属性的样式再改宽度，动画才会发生；rAF 在后台标签页
      // 会被浏览器挂起，所以再加一个定时器兜底，保证折叠在任何情况下都生效。
      if (commitWidthRafRef.current !== null) {
        cancelAnimationFrame(commitWidthRafRef.current);
        commitWidthRafRef.current = null;
      }
      if (commitWidthTimerRef.current) {
        clearTimeout(commitWidthTimerRef.current);
        commitWidthTimerRef.current = null;
      }
      let committed = false;
      const commitWidth = () => {
        if (committed) return;
        committed = true;
        if (commitWidthRafRef.current !== null) {
          cancelAnimationFrame(commitWidthRafRef.current);
          commitWidthRafRef.current = null;
        }
        if (commitWidthTimerRef.current) {
          clearTimeout(commitWidthTimerRef.current);
          commitWidthTimerRef.current = null;
        }
        pendingSidebarWidthRef.current = null;
        setSidebarWidth(newWidth);
      };
      commitWidthRafRef.current = requestAnimationFrame(commitWidth);
      commitWidthTimerRef.current = setTimeout(commitWidth, 32);
      return;
    }

    setSidebarWidth(newWidth);
  }, [
    isMobile,
    hasRail,
    sidebarWidth,
    finishSidebarTransition,
    shouldFoldExploreContext,
    exploreContextFolded,
  ]);

  const openRightSidebar = useCallback(
    (content: React.ReactNode, options?: RightSidebarOptions) => {
      const slotId = options?.id ?? "default";
      setRightSidebarSlots((prev) => {
        const nextSlot: RightSidebarSlotItem = {
          id: slotId,
          content,
          requestedWidth: options?.width ?? null,
          closeOnRouteChange: options?.closeOnRouteChange ?? true,
          isDefault: true,
        };
        const idx = prev.findIndex((s) => s.isDefault || s.id === slotId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = nextSlot;
          return next;
        }
        return [nextSlot, ...prev];
      });
    },
    [],
  );

  const closeRightSidebar = useCallback(() => {
    setRightSidebarSlots([]);
  }, []);

  const openSlot = useCallback(
    (id: string, content: React.ReactNode, options?: RightSidebarOptions) => {
      setRightSidebarSlots((prev) => {
        const requestedWidth = options?.width ?? null;
        const closeOnRouteChange = options?.closeOnRouteChange ?? true;
        const idx = prev.findIndex((s) => s.id === id);
        if (idx >= 0) {
          const current = prev[idx];
          // 幂等：内容/宽度/关闭语义都没变时不写状态。调用方（如 dialog 的
          // effect）可能在每次渲染里重新 open，若这里无条件 setState，就会
          // 形成 state → context → effect → state 的自激循环。
          if (
            current.content === content &&
            current.requestedWidth === requestedWidth &&
            current.closeOnRouteChange === closeOnRouteChange
          ) {
            return prev;
          }
          const next = [...prev];
          next[idx] = {
            id,
            content,
            requestedWidth,
            closeOnRouteChange,
            isDefault: current.isDefault,
          };
          return next;
        }
        return [
          ...prev,
          { id, content, requestedWidth, closeOnRouteChange, isDefault: false },
        ];
      });
    },
    [],
  );

  const closeSlot = useCallback((id: string) => {
    setRightSidebarSlots((prev) =>
      // 同样要求幂等：不存在的槽位不产生新数组，避免无意义的 context 更新。
      prev.some((s) => s.id === id) ? prev.filter((s) => s.id !== id) : prev,
    );
  }, []);

  const currentDragWidthRef = useRef<number | null>(null);

  const { handlePointerDown: startResizing } = useDragResize({
    cursor: "col-resize",
    onStart: () => {
      if (isSidebarTransitioningRef.current) {
        finishSidebarTransition();
      }
      setIsResizing(true);
      currentDragWidthRef.current = sidebarRef.current
        ? Math.round(sidebarRef.current.getBoundingClientRect().width)
        : sidebarWidth;
    },
    onMove: (clientX) => {
      const rootEl = mainLayoutRef.current;
      const domRect = rootEl?.getBoundingClientRect();
      const rect =
        domRect && domRect.width > 0
          ? domRect
          : {
              left: 0,
              right: typeof window !== "undefined" ? window.innerWidth : 1200,
              width: typeof window !== "undefined" ? window.innerWidth : 1200,
            };
      const rawWidth = pointerXToNavigationWidth({
        clientX,
        containerRect: rect,
        placement: navigationPlacement,
      });
      const newWidth = Math.min(
        MAX_WIDTH,
        Math.max(MIN_WIDTH, Math.round(rawWidth)),
      );
      currentDragWidthRef.current = newWidth;
      if (sidebarRef.current) {
        sidebarRef.current.style.width = `${newWidth}px`;
        sidebarRef.current.style.setProperty(
          "--sidebar-shell-width",
          `${newWidth}px`,
        );
        rootEl?.style.setProperty("--sidebar-shell-width", `${newWidth}px`);
      }
    },
    onStop: () => {
      const finalWidth = currentDragWidthRef.current;
      currentDragWidthRef.current = null;
      if (sidebarRef.current) {
        sidebarRef.current.style.width = "";
        sidebarRef.current.style.removeProperty("--sidebar-shell-width");
        const rootEl = mainLayoutRef.current;
        rootEl?.style.removeProperty("--sidebar-shell-width");
        if (finalWidth !== null && !isNaN(finalWidth)) {
          lastWidthRef.current = finalWidth;
          setSidebarWidth(finalWidth);
        }
      }
      setIsResizing(false);
    },
  });

  const { handlePointerDown: startRightResizing } = useDragResize({
    cursor: "col-resize",
    onStart: () => {
      rightDragWidthRef.current = null;
      setIsRightResizing(true);
    },
    onMove: (clientX) => {
      if (rightResizeRafRef.current !== null) {
        cancelAnimationFrame(rightResizeRafRef.current);
      }
      rightResizeRafRef.current = requestAnimationFrame(() => {
        rightResizeRafRef.current = null;
        const rowEl = contentRowRef.current;
        const domRect = rowEl?.getBoundingClientRect();
        const rect =
          domRect && domRect.width > 0 && domRect.right > 0
            ? domRect
            : {
                // 兜底与 Navigation 侧一致：以视口为容器，left=0 保证 start placement 不静默错位
                left: 0,
                right: typeof window !== "undefined" ? window.innerWidth : 1200,
                width: typeof window !== "undefined" ? window.innerWidth : 1200,
              };
        const rawWidth = pointerXToCompanionWidth({
          clientX,
          containerRect: rect,
          placement: companionPlacement,
        });
        const { effectiveWidth: clamped } = resolveCompanionEffectiveWidth({
          preferredWidth: rawWidth,
          containerWidth: rect.width,
        });
        rightDragWidthRef.current = clamped;
        if (rightSidebarRef.current) {
          rightSidebarRef.current.style.width = `${clamped}px`;
        }
      });
    },
    onStop: () => {
      if (rightResizeRafRef.current !== null) {
        cancelAnimationFrame(rightResizeRafRef.current);
        rightResizeRafRef.current = null;
      }
      if (rightSidebarRef.current) {
        const parsedWidth = parseInt(rightSidebarRef.current.style.width, 10);
        const finalWidth =
          rightDragWidthRef.current ??
          (isNaN(parsedWidth) ? null : parsedWidth);
        rightDragWidthRef.current = null;
        rightSidebarRef.current.style.width = "";
        if (finalWidth !== null && !isNaN(finalWidth)) {
          setRightSidebarPreferredWidth(finalWidth);
          // 手动调整宽度后取消各槽位的显式宽度，避免继续压过用户偏好。
          setRightSidebarSlots((prev) =>
            prev.map((slot) => ({ ...slot, requestedWidth: null })),
          );
        }
      } else {
        rightDragWidthRef.current = null;
      }
      setIsRightResizing(false);
    },
  });

  const handleRightResizeKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "Home" ||
        e.key === "End"
      ) {
        e.preventDefault();
        let next = targetPreferred;
        const delta = resolveCompanionKeyboardDelta({
          key: e.key,
          placement: companionPlacement,
        });
        if (delta !== null) {
          next = targetPreferred + delta;
        } else if (e.key === "Home") {
          next = DEFAULT_RIGHT_SIDEBAR_WIDTH;
        } else if (e.key === "End") {
          next = geometry.maxWidth;
        }
        const { effectiveWidth: finalClamped } = resolveCompanionEffectiveWidth(
          {
            preferredWidth: next,
            containerWidth,
          },
        );
        setRightSidebarPreferredWidth(finalClamped);
        setRightSidebarSlots((prev) =>
          prev.map((slot) => ({ ...slot, requestedWidth: null })),
        );
      }
    },
    [companionPlacement, containerWidth, geometry.maxWidth, targetPreferred],
  );

  // 快捷键：Mod + B 切换左侧栏（通过全局快捷键中心注册，自动避让编辑器加粗与 macOS Ctrl+B）
  useRegisterAppHotkeyAction("nav.toggleSidebar", toggleSidebar, {
    enabled: hasSidebar,
  });

  const [hotkeysRuntimeReady, setHotkeysRuntimeReady] = useState(false);
  useEffect(() => {
    if (!hasMounted || typeof window === "undefined") return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) setHotkeysRuntimeReady(true);
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [hasMounted]);

  // A mobile drawer is transient. Never save its state over the desktop width.
  useEffect(() => {
    if (!isMobile) setMobileDrawerOpen(false);
  }, [isMobile]);

  // 离开 explore 或视口变宽后，本地展开覆盖作废：下次进窄视口 explore 重新折叠。
  useEffect(() => {
    if (!shouldFoldExploreContext) setExploreContextExpanded(false);
  }, [shouldFoldExploreContext]);

  // 路由切换时，如有需要自动关闭右侧栏；若处于侧栏动画中，立即收敛并清理
  useEffect(() => {
    if (isSidebarTransitioningRef.current) {
      finishSidebarTransition();
    }
    setRightSidebarSlots((prev) =>
      prev.filter((slot) => slot.closeOnRouteChange === false),
    );
  }, [location.pathname, finishSidebarTransition]);

  // 组件卸载时清理过渡兜底定时器
  useEffect(() => {
    return () => {
      if (transitionTimerRef.current) {
        clearTimeout(transitionTimerRef.current);
      }
    };
  }, []);

  // 移动端锁 body 滚动（仅在我们需要时改为 hidden，并在结束时恢复）
  useEffect(() => {
    const shouldLockScroll =
      isMobile && ((hasSidebar && isOpen) || isRightOpen);

    if (shouldLockScroll) {
      if (bodyOverflowRef.current == null) {
        bodyOverflowRef.current = document.body.style.overflow;
      }
      document.body.style.overflow = "hidden";
    } else if (bodyOverflowRef.current !== null) {
      document.body.style.overflow = bodyOverflowRef.current;
      bodyOverflowRef.current = null;
    }

    return () => {
      if (bodyOverflowRef.current !== null) {
        document.body.style.overflow = bodyOverflowRef.current;
        bodyOverflowRef.current = null;
      }
    };
  }, [isOpen, isMobile, hasSidebar, isRightOpen]);

  const placementClass =
    navigationPlacement === "end" ? "MainLayout--navigation-end" : "";

  const isDesktop = !shouldRenderMobileLayout;
  const sidebarToggleValue = useMemo(
    () => ({
      toggleSidebar,
      isOpen: hasSidebar ? isOpen && !exploreContextFolded : false,
      isDesktop,
      hasRail,
      // 折叠态开关已移入独立 44px 顶栏 .MainLayout__collapsedHeader，PageNavChrome 不再需要左侧让位空隙
      showShellToggle: false,
    }),
    [
      toggleSidebar,
      hasSidebar,
      isOpen,
      isDesktop,
      hasRail,
      exploreContextFolded,
    ],
  );

  const rightSidebarValue = useMemo(
    () => ({
      open: openRightSidebar,
      close: closeRightSidebar,
      openSlot,
      closeSlot,
      isOpen: isRightOpen,
      currentId: currentSlotId,
    }),
    [
      openRightSidebar,
      closeRightSidebar,
      openSlot,
      closeSlot,
      isRightOpen,
      currentSlotId,
    ],
  );

  return (
    <SidebarToggleContext.Provider value={sidebarToggleValue}>
      <RightSidebarContext.Provider value={rightSidebarValue}>
        <div
          ref={mainLayoutRef}
          className={`MainLayout ${placementClass} ${isResizing ? "is-resizing" : ""} ${guestNaturePage ? `MainLayout--guest-nature MainLayout--guest-${guestNaturePage}` : ""}`.trim()}
        >
          {/* 左侧常驻侧边栏 */}
          {hasSidebar && (
            <aside
              ref={sidebarRef}
              className={`MainLayout__sidebar ${isOpen ? "is-open" : ""} ${isSidebarTransitioning ? "is-transitioning" : ""}`}
              style={
                shouldRenderMobileLayout
                  ? undefined
                  : {
                      width: effectiveSidebarWidth,
                      ["--sidebar-shell-width" as any]: `${effectiveSidebarWidth || DEFAULT_SIDEBAR_WIDTH}px`,
                    }
              }
            >
              <div className="MainLayout__sidebarContent">{sidebarContent}</div>
              {isLoggedIn && (
                <Suspense fallback={null}>
                  <SidebarUserSection />
                </Suspense>
              )}
              {!shouldRenderMobileLayout && isOpen && (
                <div
                  className="MainLayout__resizeHandle"
                  data-hook="sidebar-resize-handle"
                  onPointerDown={startResizing}
                />
              )}
            </aside>
          )}

          {/* 中心区域：(Outlet 内容 + 右侧栏)；全局顶栏已删除 */}
          <div
            className={`MainLayout__center ${showShellSidebarToggle || (hasSidebar && shouldRenderMobileLayout) ? "MainLayout__center--sidebar-collapsed" : ""}`.trim()}
          >
            {/* shell 级侧边栏开关：收起态占独立轻量顶栏，避免滚动消息/头像与按钮重叠；
                移动端抽屉为 position: fixed 浮层，保持顶栏常驻避免开关抽屉时内容区跳动 44px */}
            {(showShellSidebarToggle || (hasSidebar && shouldRenderMobileLayout)) && (
              <div
                className="MainLayout__collapsedHeader"
                data-hook="shell-collapsed-header"
              >
                {showShellSidebarToggle && (
                  <button
                    type="button"
                    className="shell-sidebar-toggle"
                    data-hook="shell-sidebar-toggle"
                    onClick={toggleSidebar}
                    aria-label={sidebarToggleLabel}
                    aria-pressed={isOpen}
                  >
                    {isOpen ? (
                      <LuPanelLeftClose size={16} aria-hidden="true" />
                    ) : (
                      <LuPanelLeftOpen size={16} aria-hidden="true" />
                    )}
                  </button>
                )}
              </div>
            )}

            {/* 无侧栏聚焦页（如 /recharge）登录态回首页入口 */}
            {showFocusedHomeEscape && (
              <NavLink
                to="/"
                end
                className="shell-home-escape"
                data-hook="shell-home-escape"
                aria-label={t("home", "返回首页")}
                title={t("home", "返回首页")}
              >
                <LuArrowLeft size={15} aria-hidden="true" />
                <span>{t("home", "返回首页")}</span>
              </NavLink>
            )}

            {/* 游客页（首页 / 登录 / 定价 / 下载 / 法务）没有内容页头部，
              主题·语言·登录等全局入口由这里承载。 */}
            <Suspense fallback={null}>
              <GuestPageChrome />
            </Suspense>

            <div
              ref={contentRowRef}
              className={`MainLayout__contentRow ${companionPlacement === "start" ? "MainLayout__contentRow--companion-start" : ""}`.trim()}
            >
              {/* 中间主内容：这里滚动 */}
              <main className="MainLayout__main">
                <PageContentErrorBoundary>
                  <Suspense fallback={<PageLoading />}>
                    <Outlet />
                  </Suspense>
                </PageContentErrorBoundary>
                {renderSiteFooter && (
                  <Suspense fallback={null}>
                    <SiteFooter />
                  </Suspense>
                )}
              </main>

              {/* 右侧临时侧边栏：只挤压 Outlet */}
              <aside
                ref={rightSidebarRef}
                className={`MainLayout__rightSidebar ${isRightOpen ? "is-open" : ""} ${isRightResizing ? "is-right-resizing" : ""}`}
                style={
                  shouldRenderMobileLayout
                    ? undefined
                    : {
                        width: isRightOpen ? effectiveWidth : 0,
                      }
                }
                aria-hidden={!isRightOpen}
              >
                {!shouldRenderMobileLayout && isRightOpen && (
                  <div
                    className="MainLayout__rightResizeHandle"
                    role="separator"
                    tabIndex={0}
                    aria-orientation="vertical"
                    aria-valuenow={effectiveWidth}
                    aria-valuemin={geometry.minWidth}
                    aria-valuemax={geometry.maxWidth}
                    aria-label="调整侧边栏宽度"
                    onPointerDown={startRightResizing}
                    onKeyDown={handleRightResizeKeyDown}
                  />
                )}
                {visibleRightSidebarSlots.length > 0 && (
                  <div className="MainLayout__sidebarContent MainLayout__sidebarContent--right">
                    {visibleRightSidebarSlots.map((slot) => {
                      if (!slot.content) return null;
                      return (
                        <div
                          key={slot.id}
                          className="MainLayout__sidebarSlot"
                          data-slot-id={slot.id}
                        >
                          <Suspense
                            fallback={
                              <div className="MainLayout__sidebar-loading" />
                            }
                          >
                            {slot.content}
                          </Suspense>
                        </div>
                      );
                    })}
                  </div>
                )}
              </aside>
            </div>
          </div>

          {/* 移动端遮罩：任一侧栏打开就显示 */}
          {shouldRenderMobileLayout &&
            ((hasSidebar && isOpen) || isRightOpen) && (
              <button
                type="button"
                className="MainLayout__backdrop"
                aria-label="关闭侧栏"
                onClick={() => {
                  if (hasSidebar && isOpen) toggleSidebar();
                  if (isRightOpen) closeRightSidebar();
                }}
              />
            )}

          {/* 移动端悬浮客户端下载提示条 */}
          <MobileDownloadBanner />
          {/* E2：到账反馈全局化——支付后回到任意页面都能收到「+N 积分已到账」 */}
          <RechargeCreditWatcher />
          {hotkeysRuntimeReady ? (
            <Suspense fallback={null}>
              <GlobalHotkeysRuntime />
            </Suspense>
          ) : null}
        </div>
      </RightSidebarContext.Provider>
    </SidebarToggleContext.Provider>
  );
};

export default MainLayout;
