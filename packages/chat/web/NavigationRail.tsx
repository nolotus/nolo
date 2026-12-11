import React, { useEffect, useRef, useState, Suspense, lazy } from "react";
import CreateMenuButton from "render/layout/CreateMenuButtonContainer";
import { useIsLoggedIn, useToken, useUserId } from "identity";
const SidebarUserSection = lazy(() => import("./sidebar/SidebarUserSection"));
import { NavLink, useLocation } from "app-contracts/routing";
import { useTranslation } from "app-contracts/i18n/react";
import { useCurrentServer } from "app-contracts/storeRuntimeServer";
import { resolveAvatarUrl } from "ai/agent/avatarUtils";
import { getShortcutMonogram, getShortcutPastelPalette } from "core/userShortcuts";
import ContentIcon, { normalizeContentIcon } from "render/contentIcon/ContentIcon";
import { House as LuHouse, Clock as LuClock, Compass as LuCompass, Search as LuSearch, Bot as LuBot, FileText as LuFileText, Table2 as LuTable2, LayoutGrid as LuLayoutGrid, MessageSquare as LuMessageSquare, Link as LuLink, Brain as LuBrain, Plug as LuPlug } from "lucide-react";
const McpQuickConnectDialog = lazy(() => import("./McpQuickConnectDialog"));
import { setViewMode } from "create/space/spaceCurrentStore";
import {
  configureQuickFavoriteSync,
  hydrateQuickFavoritesFromServer,
  useQuickFavorites,
  type QuickFavorite,
} from "./quickFavoriteStore";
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

const QUICK_ICONS = {
  agent: LuBot,
  page: LuFileText,
  table: LuTable2,
  app: LuLayoutGrid,
  dialog: LuMessageSquare,
} as const;

function RailShortcutIcon({
  item,
  currentServer,
}: {
  item: QuickFavorite;
  currentServer?: string | null;
}): React.JSX.Element {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [item.avatarFileId]);

  if (item.type === "agent") {
    const avatarUrl = !imgFailed
      ? resolveAvatarUrl(item.avatarFileId, currentServer ?? null)
      : null;
    if (avatarUrl) {
      return (
        <span className="navigation-v2-rail__icon">
          <img
            src={avatarUrl}
            alt=""
            aria-hidden="true"
            className="navigation-v2-rail__quick-avatar"
            onError={() => setImgFailed(true)}
          />
        </span>
      );
    }
    const palette = getShortcutPastelPalette(item.key);
    const monogram = getShortcutMonogram(item.title);
    return (
      <span className="navigation-v2-rail__icon">
        <span
          aria-hidden="true"
          data-hook="rail-agent-monogram"
          className="navigation-v2-rail__quick-monogram"
          style={{ backgroundColor: palette.bg, color: palette.fg }}
        >
          {monogram}
        </span>
      </span>
    );
  }

  const Icon = QUICK_ICONS[item.type as keyof typeof QUICK_ICONS] ?? LuLink;
  if (item.icon) {
    return (
      <span className="navigation-v2-rail__icon" data-hook="rail-content-icon">
        <ContentIcon icon={normalizeContentIcon(item.icon)} fallback={Icon} size={16} />
      </span>
    );
  }
  if (item.type === "app") {
    const palette = getShortcutPastelPalette(item.key);
    const monogram = getShortcutMonogram(item.title);
    return (
      <span className="navigation-v2-rail__icon">
        <span
          aria-hidden="true"
          data-hook="rail-app-monogram"
          className="navigation-v2-rail__quick-monogram"
          style={{ backgroundColor: palette.bg, color: palette.fg, borderRadius: 6 }}
        >
          {monogram}
        </span>
      </span>
    );
  }
  return (
    <span className="navigation-v2-rail__icon">
      <Icon size={16} aria-hidden="true" />
    </span>
  );
}

/**
 * Navigation V2 primary Rail.
 *
 * Every entry is a real route, so the highlighted item always matches the URL
 * (including /automations and /explore). Home additionally resets the scope back
 * to "all", mirroring the space switcher's "全部" action, so leaving a Space
 * never leaves the sidebar rendering a stale Space scope.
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
  const token = useToken();
  const currentServer = useCurrentServer();
  const promoted = useQuickFavorites(userId);
  const railDestination: RailView = resolveRailView(location.pathname);
  const { activeView: active, activeQuickKey } = resolveRailSelection({
    pathname: location.pathname,
    railView: railDestination,
    promoted,
    userId,
  });

  useEffect(() => {
    if (!isLoggedIn || !userId) {
      configureQuickFavoriteSync(null);
      return;
    }
    void hydrateQuickFavoritesFromServer({
      owner: userId,
      serverOrigin: currentServer,
      token,
    });
  }, [isLoggedIn, userId, currentServer, token]);

  // 从 Space 回到 Home：先让路由离开 Space，再把作用域切回 all，避免与
  // MainLayout 的 shouldForceCategoriesViewMode 在同一轮渲染里互相覆盖。
  const [mcpDialogOpen, setMcpDialogOpen] = useState(false);

  useEffect(() => {
    const onOpenMcp = () => setMcpDialogOpen(true);
    window.addEventListener("nolo:open-mcp-connect", onOpenMcp);
    return () => window.removeEventListener("nolo:open-mcp-connect", onOpenMcp);
  }, []);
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
      {promoted.map((item) => {
        const isQuickActive = activeQuickKey === item.key;
        return (
          <NavLink
            key={item.key}
            to={item.path}
            className="navigation-v2-rail__item navigation-v2-rail__item--quick"
            data-hook="rail-shortcut-item"
            data-shortcut-key={item.key}
            data-shortcut-type={item.type}
            title={item.title}
            aria-label={item.title}
            aria-current={isQuickActive ? "page" : undefined}
            data-active={isQuickActive ? "true" : undefined}
          >
            <RailShortcutIcon item={item} currentServer={currentServer} />
            <span className="navigation-v2-rail__quick-label">{item.title}</span>
          </NavLink>
        );
      })}
      {isLoggedIn && (
        <div className="navigation-v2-rail__footer">
          <div className="navigation-v2-rail__global-tools">
            <NavLink
              to="/memory"
              className="navigation-v2-rail__item"
              data-hook="rail-memory-entry"
              title={t("common:memory", "长期记忆")}
              aria-label={t("common:memory", "长期记忆")}
              data-active={location.pathname.startsWith("/memory") ? "true" : undefined}
            >
              <span className="navigation-v2-rail__icon"><LuBrain size={16} aria-hidden="true" /></span>
              <span className="navigation-v2-rail__label">{t("common:memoryShort", "记忆")}</span>
            </NavLink>
            <button
              type="button"
              className="navigation-v2-rail__item"
              data-hook="rail-mcp-connect"
              title={t("common:connectMcp", "接入 MCP")}
              aria-label={t("common:connectMcp", "接入 MCP")}
              onClick={() => setMcpDialogOpen(true)}
            >
              <span className="navigation-v2-rail__icon"><LuPlug size={16} aria-hidden="true" /></span>
              <span className="navigation-v2-rail__label">MCP</span>
            </button>
          </div>
          <Suspense fallback={null}><SidebarUserSection railCompact /></Suspense>
        </div>
      )}
      {mcpDialogOpen && (
        <Suspense fallback={null}>
          <McpQuickConnectDialog
            isOpen={mcpDialogOpen}
            onClose={() => setMcpDialogOpen(false)}
            serverOrigin={currentServer}
          />
        </Suspense>
      )}
    </nav>
  );
}
