import { useRuntimeSnapshot } from "app/stateViews/runtime";
import { useRemoteServer } from "app-contracts/storeRuntimeServer";
import React, {
  useState,
  useCallback,
  useMemo,
  useRef,
  useEffect,
} from "react";
import {
  NavLink,
  useLocation,
  useNavigate,
  useSearchParams,
} from "app-contracts/routing";
import { useAppSelector } from "app/store";
import { useSpaceEvents } from "create/space/hooks/useSpaceEvents";
import { useTranslation } from "app-contracts/i18n/react";
import { sidebarStyles } from "./sidebarStyles";
import { withLiteralClass } from "./withLiteralClass";
import "./chatStylexEscapeHatch.css";
import "./sidebarSingleColumn.css";

import {
  Search as LuSearch,
  PanelLeftClose as LuPanelLeftClose,
  Compass as LuCompass,
  Clock as LuClock,
} from "lucide-react";
import {
  SidebarTypeFilter,
  DEFAULT_SIDEBAR_TYPE_FILTER,
  type SidebarTypeFilterId,
} from "./sidebar/SidebarTypeFilter";
import {
  resolveEffectiveSidebarType,
  applySidebarTypeToParams,
  readStoredSidebarType,
  writeStoredSidebarType,
} from "./sidebar/sidebarTypeQuery";
import { selectIdentityUserId } from "identity/selectors";
import { RemoteTasksGlobalEntry } from "./RemoteTasksGlobalEntry";
import { RunGraphAttentionEntry } from "./RunGraphAttentionEntry";
import { WorkDialogHistory } from "./WorkDialogHistory";
import { useSidebarToggleContext } from "render/layout/SidebarToggleContext";
import CreateMenuButton from "render/layout/CreateMenuButtonContainer";
import "render/layout/sidebarContextToggle.css";
import NoloHeadMark from "render/web/ui/NoloHeadMark";
import { projectHomeItems, type HomeScope } from "./homeScopeProjection";
import { buildDialogUrl } from "chat/dialog/dialogUrl";
import { extractActiveRouteKey } from "create/space/contentKeyUtils";
import { useMyContentItems } from "app/hooks/useMyContentItems";
import { resolveEffectiveHotkeyBinding } from "app/settings/appHotkeysContract";
import { formatCompactHotkeyBadge } from "app/settings/shortcutUtils";
import { useCustomHotkeysPreference } from "app/settings/userPreferencesStore";
import { SidebarCommandPalette } from "./sidebar/SidebarCommandPalette";
import { useCurrentSpaceFromEntity } from "create/space/useCurrentSpaceFromEntity";
import { useAgentUnreadSummaryLifecycle } from "./sidebar/useAgentUnreadSummary";

const readPreferredSidebarType = (
  userId: string | undefined,
): SidebarTypeFilterId =>
  readStoredSidebarType(userId) ?? DEFAULT_SIDEBAR_TYPE_FILTER;

const ChatSidebar: React.FC = () => {
  const { t } = useTranslation("space");
  const [homeScope, setHomeScope] = useState<HomeScope>({ kind: "all" });

  const [searchParams, setSearchParams] = useSearchParams();
  const identityUserId = useAppSelector(selectIdentityUserId);
  const [preference, setPreference] = useState(() => ({
    userId: identityUserId,
    filter: readPreferredSidebarType(identityUserId),
  }));
  const preferredTypeFilter =
    preference.userId === identityUserId
      ? preference.filter
      : readPreferredSidebarType(identityUserId);
  const typeFilter = resolveEffectiveSidebarType(
    searchParams.toString(),
    preferredTypeFilter,
  );

  const handleTypeFilterChange = useCallback(
    (filter: SidebarTypeFilterId) => {
      setPreference({ userId: identityUserId, filter });
      writeStoredSidebarType(filter, identityUserId);
      setSearchParams((prev) => applySidebarTypeToParams(prev, filter));
    },
    [identityUserId, setSearchParams],
  );

  const customHotkeys = useCustomHotkeysPreference();
  const commandPaletteBadge = formatCompactHotkeyBadge(
    resolveEffectiveHotkeyBinding("nav.commandPalette", customHotkeys),
  );
  const [isCommandPaletteOpen, setCommandPaletteOpen] = useState(false);
  useEffect(() => {
    const openPalette = () => setCommandPaletteOpen(true);
    window.addEventListener("nolo:navigation-search", openPalette);
    return () =>
      window.removeEventListener("nolo:navigation-search", openPalette);
  }, []);

  const sidebarToggle = useSidebarToggleContext();
  const isDesktop = sidebarToggle?.isDesktop ?? false;
  const toggleSidebar = sidebarToggle?.toggleSidebar;

  const space = useCurrentSpaceFromEntity();
  const location = useLocation();
  const navigate = useNavigate();

  useSpaceEvents();

  const { items: allContentItems } = useMyContentItems();
  const runtimeSnapshot = useRuntimeSnapshot();
  const currentServer = useRemoteServer();
  const { unreadAgentKeys, unreadSummaryState } =
    useAgentUnreadSummaryLifecycle({
      userId: identityUserId,
      authToken: runtimeSnapshot.currentToken,
      serverOrigin: currentServer,
      items: allContentItems,
    });

  const lastScopeOwner = useRef(identityUserId);
  useEffect(() => {
    if (lastScopeOwner.current === identityUserId) return;
    lastScopeOwner.current = identityUserId;
    setHomeScope({ kind: "all" });
  }, [identityUserId]);

  const activeRouteKey = useMemo(
    () => extractActiveRouteKey(location.pathname),
    [location.pathname],
  );

  const handleSelectAttentionDialog = useCallback(
    (dialogId: string) => {
      navigate(buildDialogUrl(dialogId, space?.id, identityUserId));
    },
    [navigate, space?.id, identityUserId],
  );

  const remoteTasksGlobalEntry = useMemo(
    () =>
      identityUserId ? (
        <RemoteTasksGlobalEntry
          scope={{ userId: identityUserId }}
          dialogHref={(dialogId) =>
            buildDialogUrl(dialogId, space?.id, identityUserId)
          }
        />
      ) : null,
    [identityUserId, space?.id],
  );

  const scopedWorkItems = useMemo(
    () =>
      projectHomeItems(allContentItems, identityUserId ?? "", homeScope, {}),
    [allContentItems, identityUserId, homeScope],
  );

  const isSpaceRoute = Boolean(
    space?.id ||
    searchParams.get("spaceId") ||
    location.pathname.startsWith("/space"),
  );
  useEffect(() => {
    if (homeScope.kind !== "noSpace") return;
    if (isSpaceRoute) {
      setHomeScope({ kind: "all" });
    }
  }, [homeScope.kind, isSpaceRoute]);

  const homeScopeIndicator =
    homeScope.kind === "noSpace" ? (
      <button
        type="button"
        className="navigation-v2-home-scope"
        onClick={() => setHomeScope({ kind: "all" })}
        title={t("workspace_show_all", "清除空间外筛选，显示全部工作")}
        aria-label={t("workspace_show_all", "清除空间外筛选，显示全部工作")}
        data-hook="sidebar-no-space-clear"
      >
        <span>{t("workspace_unassociated", "空间外")}</span>
        <span aria-hidden="true">×</span>
      </button>
    ) : null;

  const isExploreActive =
    location.pathname === "/explore" ||
    location.pathname.startsWith("/explore/");
  const isAutomationsActive =
    location.pathname === "/automations" ||
    location.pathname.startsWith("/automations/");

  return (
    <div
      data-hook="chat-esc-sidebar"
      data-unread-summary-status={unreadSummaryState.status}
      data-unread-summary-error={unreadSummaryState.error ?? undefined}
      {...withLiteralClass("ChatSidebar", sidebarStyles.chatSidebar)}
    >
      {/* Top header: Brand (Home) + quiet Attention badge + single `+` Create CTA + desktop Collapse */}
      <div className="ChatSidebar__header">
        <NavLink
          to="/"
          end
          className="ChatSidebar__brand"
          data-hook="sidebar-brand-home"
          onClick={() => setHomeScope({ kind: "all" })}
          title={t("common:home", "主页")}
          aria-label={t("common:home", "主页")}
        >
          <NoloHeadMark size={20} />
          <span className="ChatSidebar__brand-name">Nolo</span>
        </NavLink>
        <div className="ChatSidebar__header-actions">
          {identityUserId && (
            <RunGraphAttentionEntry
              userId={identityUserId}
              activeRouteKey={activeRouteKey}
              onSelectDialog={handleSelectAttentionDialog}
            />
          )}
          <div className="ChatSidebar__create" data-hook="sidebar-create-entry">
            <CreateMenuButton variant="sidebar" showLabel={false} />
          </div>
          {isDesktop && toggleSidebar && (
            <button
              type="button"
              className="ChatSidebar__collapse-btn"
              onClick={toggleSidebar}
              title={t("common:collapseSidebar", "收起侧边栏")}
              aria-label={t("common:collapseSidebar", "收起侧边栏")}
              data-hook="sidebar-collapse-button"
            >
              <LuPanelLeftClose size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Full-width search & jump bar (⌘K) */}
      <div className="ChatSidebar__search-row">
        <button
          type="button"
          className="ChatSidebar__search-trigger"
          data-hook="sidebar-search-trigger"
          onClick={() => setCommandPaletteOpen(true)}
          aria-label={t("common:searchOrJump", "搜索或跳转")}
        >
          <LuSearch size={14} aria-hidden="true" />
          <span className="ChatSidebar__search-placeholder">
            {t("common:searchOrJump", "搜索或跳转…")}
          </span>
          {commandPaletteBadge ? (
            <kbd className="ChatSidebar__search-kbd">{commandPaletteBadge}</kbd>
          ) : null}
        </button>
      </div>

      {/* Compact 2-entry primary nav: Explore & Automations (main content navigates, sidebar stays stable) */}
      <nav
        className="ChatSidebar__nav"
        aria-label={t("common:primaryNavigation", "主导航")}
      >
        <NavLink
          to="/explore"
          className="ChatSidebar__nav-item"
          data-hook="sidebar-nav-explore"
          data-active={isExploreActive ? "true" : undefined}
          aria-current={isExploreActive ? "page" : undefined}
        >
          <LuCompass size={15} aria-hidden="true" />
          <span className="ChatSidebar__nav-label">
            {t("common:explorePlaza", "探索")}
          </span>
        </NavLink>
        <NavLink
          to="/automations"
          className="ChatSidebar__nav-item"
          data-hook="sidebar-nav-automations"
          data-active={isAutomationsActive ? "true" : undefined}
          aria-current={isAutomationsActive ? "page" : undefined}
        >
          <LuClock size={15} aria-hidden="true" />
          <span className="ChatSidebar__nav-label">
            {t("common:automations", "自动化")}
          </span>
        </NavLink>
      </nav>

      {/* Always-visible 1-click type filter bar (All / App / Table / Page / Agent / Dialog / Attachment) */}
      <div
        data-hook="sidebar-type-filter-bar"
        {...withLiteralClass(
          "ChatSidebar__type-filter-bar",
          sidebarStyles.sidebarTypeFilterShell,
        )}
      >
        <SidebarTypeFilter
          activeFilter={typeFilter}
          onChange={handleTypeFilterChange}
          ariaLabel={t("space:filter_by_type", "按类型过滤")}
        />
      </div>

      {homeScopeIndicator}

      {/* Scrollable workspace content */}
      <div className="ChatSidebar__work-content">
        <div style={{ display: "contents" }}>
          {homeScope.kind === "all" && remoteTasksGlobalEntry}
          <WorkDialogHistory
            homeScope={homeScope}
            onSelectHomeScope={setHomeScope}
            items={scopedWorkItems}
            userId={identityUserId ?? ""}
            enabled={homeScope.kind !== "project"}
            includeNonDialogs={typeFilter !== "dialog"}
            typeFilter={typeFilter}
            unreadAgentKeys={unreadAgentKeys}
          />
        </div>
      </div>

      <SidebarCommandPalette
        isOpen={isCommandPaletteOpen}
        onOpenChange={setCommandPaletteOpen}
      />
    </div>
  );
};

export default ChatSidebar;
