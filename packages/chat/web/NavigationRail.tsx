import React, { useEffect, useRef, Suspense, lazy } from "react";
import CreateMenuButton from "render/layout/CreateMenuButtonContainer";
import { useIsLoggedIn } from "identity";
const SidebarUserSection = lazy(() => import("./sidebar/SidebarUserSection"));
import { NavLink, useLocation } from "app/routing";
import { useTranslation } from "app/i18n/react";
import { House as LuHouse, Clock as LuClock, Compass as LuCompass, Search as LuSearch, Bot as LuBot, FileText as LuFileText, Table2 as LuTable2, LayoutGrid as LuLayoutGrid, MessageSquare as LuMessageSquare, Link as LuLink } from "lucide-react";
import { setViewMode } from "create/space/spaceCurrentStore";
import { useUserId } from "identity";
import { useQuickFavorites } from "./quickFavoriteStore";
import {
  type RailView,
  RAIL_VIEW_PATHS,
  needsDeferredScopeReset,
  resolveRailSelection,
  resolveRailView,
} from "./navigationRailView";
import "./navigationRail.css";

/**
 * Rail 导航组的渲染顺序真值（只含顺序，不含 i18n / Icon）。
 * 动作组（新建、搜索）在上、位置稳定；导航组从「主页」出发：
 * 自动化（全局跨 Agent 自动化管理）紧随主页，探索（发现公共内容）在后。
 */
export const RAIL_NAV_ORDER = ["home", "automations", "explore"] as const;

/**
 * Navigation V2 primary Rail.
 *
 * Every entry is a real route, so the highlighted item always matches the URL
 * (including /automations, /explore, and /favorites, which are reachable from
 * elsewhere in the app). Home additionally resets the scope back to "all",
 * mirroring the space switcher's "全部" action, so leaving a Space never leaves
 * the sidebar rendering a stale Space scope.
 */
export function NavigationRail({
  headerSlot,
  projectScopeId,
}: {
  headerSlot?: React.ReactNode;
  projectScopeId?: string | null;
} = {}): React.JSX.Element {
  const { t } = useTranslation("space");
  const isLoggedIn = useIsLoggedIn();
  const location = useLocation();
  const userId = useUserId() ?? "";
  const promoted = useQuickFavorites(userId);
  const quickIcons = { agent: LuBot, page: LuFileText, table: LuTable2, app: LuLayoutGrid, dialog: LuMessageSquare } as const;
  const railDestination: RailView = resolveRailView(location.pathname);
  const { activeView: active, activeQuickKey } = resolveRailSelection({
    pathname: location.pathname,
    railView: railDestination,
    promoted,
    userId,
  });
  // 从 Space 回到 Home：先让路由离开 Space，再把作用域切回 all，避免与
  // MainLayout 的 shouldForceCategoriesViewMode 在同一轮渲染里互相覆盖。
  const pendingScopeReset = useRef(false);

  useEffect(() => {
    if (!pendingScopeReset.current) return;
    if (needsDeferredScopeReset(location.pathname)) return;
    pendingScopeReset.current = false;
    setViewMode("all");
  }, [location.pathname]);

  const handleHomeClick = () => {
    if (needsDeferredScopeReset(location.pathname)) {
      pendingScopeReset.current = true;
      return;
    }
    setViewMode("all");
  };

  // 每个 view 的文案 / 图标 / 目标：i18n 在渲染期调用，顺序真值来自 RAIL_NAV_ORDER。
  const itemMeta: Record<
    (typeof RAIL_NAV_ORDER)[number],
    {
      to: string;
      label: string;
      Icon: React.ComponentType<{
        size?: number;
        "aria-hidden"?: React.AriaAttributes["aria-hidden"];
      }>;
    }
  > = {
    home: {
      to: RAIL_VIEW_PATHS.home,
      label: t("common:home", "主页"),
      Icon: LuHouse,
    },
    automations: {
      to: RAIL_VIEW_PATHS.automations,
      label: t("common:agentAutomations", "自动化"),
      Icon: LuClock,
    },
    explore: {
      to: RAIL_VIEW_PATHS.explore,
      label: t("common:explorePlaza", "探索"),
      Icon: LuCompass,
    },
  };
  const items = RAIL_NAV_ORDER.map((view) => ({ view, ...itemMeta[view] }));

  return (
    <nav
      aria-label={t("common:mainNavigation", "主导航")}
      data-hook="navigation-v2-rail"
      className="navigation-v2-rail"
    >
      {headerSlot}
      {isLoggedIn && (
        <div className="navigation-v2-rail__create">
          <CreateMenuButton variant="sidebar" showLabel={false} projectScopeId={projectScopeId} />
        </div>
      )}
      <button type="button" className="navigation-v2-rail__item" title={t("common:search", "搜索")}
        aria-label={t("common:search", "搜索")} onClick={() => window.dispatchEvent(new Event("nolo:navigation-search"))}>
        <span className="navigation-v2-rail__icon"><LuSearch size={17} aria-hidden="true" /></span>
      </button>
      {items.map(({ view, to, label, Icon }) => {
        const isActive = active === view;
        return (
          <NavLink
            key={view}
            to={to}
            end
            title={label}
            aria-label={label}
            aria-current={isActive ? "page" : undefined}
            data-active={isActive ? "true" : undefined}
            className={`navigation-v2-rail__item${view === RAIL_NAV_ORDER[0] ? " navigation-v2-rail__item--group-start" : ""}`}
            onClick={view === "home" ? handleHomeClick : undefined}
          >
            <span className="navigation-v2-rail__icon"><Icon size={17} aria-hidden="true" /></span>
            <span className="navigation-v2-rail__label">{label}</span>
          </NavLink>
        );
      })}
      {promoted.map(item => {
        const Icon = quickIcons[item.type as keyof typeof quickIcons] ?? LuLink;
        const isQuickActive = activeQuickKey === item.key;
        return <NavLink key={item.key} to={item.path} className="navigation-v2-rail__item"
          title={item.title} aria-label={item.title}
          aria-current={isQuickActive ? "page" : undefined}
          data-active={isQuickActive ? "true" : undefined}>
          <span className="navigation-v2-rail__icon"><Icon size={16} aria-hidden="true" /></span>
        </NavLink>;
      })}
      {isLoggedIn && <div className="navigation-v2-rail__footer">
        <Suspense fallback={null}><SidebarUserSection railCompact /></Suspense>
      </div>}
    </nav>
  );
}
