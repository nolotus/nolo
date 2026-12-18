import { useRuntimeCurrentServer } from "app/stateViews/runtime";
import React, {
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "app-contracts/i18n/react";
import { useNavigate, useLocation } from "app-contracts/routing";
import { LEGAL_LINKS } from "app/constants/legalLinks";
import {
  Bell as LuBell,
  Settings as LuSettings,
  Brain as LuBrain,
  Plug as LuPlug,
  Plus as LuPlus,
  User as LuUser,
  LogIn as LuLogIn,
  LogOut as LuLogOut,
  Archive as LuArchive,
  Check as LuCheck,
  ArrowRight as LuArrowRight,
  CircleX as LuCircleX,
  LoaderCircle as LuLoaderCircle,
  Users as LuUsers,
  ChevronDown as LuChevronDown,
  ChartColumnBig as LuChartColumnBig,
  UserPlus as LuUserPlus,
  Flag as LuFlag,
  Scale as LuScale,
} from "lucide-react";

import {
  useAccountSessionService,
  useAppDispatch,
  useAppSelector,
} from "app/store";
import { useAccountProfileRefresh } from "app/hooks/useAccountProfileRefresh";
import {
  AppRoutePaths,
  QUICK_CHAT_FEEDBACK_LAUNCH_PATH,
} from "app/constants/routePaths";
import { useCurrentUser, useUserId, useAccounts } from "identity";
import { computePortalDropdownOrigin } from "render/web/ui/triggerOrigin";
import { cloudLazy } from "identity/cloudLazy";
import { selectIdentityUserBalance } from "identity/selectors";
import { read, selectById } from "database/dbSlice";
import { createUserKey } from "database/keys";
import { resolveAvatarUrl } from "ai/agent/avatarUtils";
import { Tooltip } from "render/web/ui/Tooltip";
import Avatar from "render/web/ui/Avatar";
import { DarkModeSwitch } from "app/theme/web/DarkModeSwitch";
import { useClickOutside } from "app/hooks/useClickOutside";
import { useIsMobile } from "app/hooks/useIsMobile";

import { useUserNotifications } from "app/hooks/useUserNotifications";
import { groupNotificationsBySubject } from "app/notifications/notificationGrouping";
import { useNotificationActions } from "app/notifications/useNotificationActions";
import {
  type AppNotification,
  useNotifications,
  useUnreadNotificationCount,
} from "app/notifications/notificationStore";
import { markDialogRead } from "create/space/markDialogReadThunk";
import { useExclusiveEscapeOverlay } from "app/settings/hotkeyRuntimeBridge";
import Button from "render/web/ui/Button";
// InviteRewards 在公开集不存在（life 包 cloud-only）；cloudLazy 用变量路径绕过 esbuild。
const InviteRewards = cloudLazy<{ isOpen: boolean; onClose: () => void }>(
  "account/web/InviteRewards",
  () => null,
);
import * as stylex from "@stylexjs/stylex";
import { sidebarStyles } from "../sidebarStyles";
import { withLiteralClass } from "../withLiteralClass";
import { SidebarUpdateButton } from "./SidebarUpdateButton";
import "../chatStylexEscapeHatch.css";

const getNotificationIcon = (item: AppNotification) => {
  if (item.kind === "agent_notice")
    return <LuBell size={15} aria-hidden="true" />;
  if (item.kind === "space_member_added")
    return <LuUsers size={15} aria-hidden="true" />;
  if (item.kind === "dialog_failed")
    return <LuCircleX size={15} aria-hidden="true" />;
  return <LuLoaderCircle size={15} aria-hidden="true" />;
};

const formatNotificationTime = (timestamp: number): string => {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString();
};

const PortalDropdown: React.FC<{
  isOpen: boolean;
  anchorRef: React.RefObject<HTMLElement>;
  children: React.ReactNode;
  className?: string;
  role?: string;
  /** Rail anchors are ~48px wide; give the portalled panel a usable minimum. */
  compact?: boolean;
}> = ({ isOpen, anchorRef, children, className, role, compact = false }) => {
  const [rect, setRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (isOpen && anchorRef.current) {
      setRect(anchorRef.current.getBoundingClientRect());
    }
  }, [isOpen, anchorRef]);

  if (!isOpen || !rect) return null;

  // Width follows the anchor, except in the compact Rail where that would clip
  // the panel down to the rail width. Clamp to the viewport so it never overflows.
  const rawWidth = Math.max(rect.width - 16, compact ? 280 : 0);
  const width = compact
    ? Math.max(0, Math.min(rawWidth, window.innerWidth - 16))
    : rawWidth;
  const left = Math.min(
    Math.max(8, compact ? rect.right + 8 : rect.left + 8),
    Math.max(8, window.innerWidth - width - 8),
  );
  // 锚点可能在视口顶部（移动抽屉）也可能在底部（桌面侧栏）：向空间更大的一侧展开，
  // 并给出 max-height，避免弹层整体跑出视口被裁（否则抽屉里的账号菜单会有一半在屏幕外）。
  const gap = 8;
  const spaceAbove = rect.top - gap * 2;
  const spaceBelow = window.innerHeight - rect.bottom - gap * 2;
  const openDownward = spaceBelow > spaceAbove;
  const availableSpace = openDownward ? spaceBelow : spaceAbove;
  const maxHeight = Math.max(
    0,
    Math.min(availableSpace, window.innerHeight - gap * 2),
  );
  const verticalStyle = openDownward
    ? { top: rect.bottom + gap, bottom: "auto" as const }
    : {
        bottom: compact
          ? Math.max(8, window.innerHeight - rect.bottom)
          : window.innerHeight - rect.top + gap,
        top: "auto" as const,
      };

  const { transformOrigin, travelX, travelY } = computePortalDropdownOrigin({
    anchorRect: { left: rect.left, right: rect.right, width: rect.width },
    panelLeft: left,
    panelWidth: width,
    openDownward,
    compact,
  });

  return createPortal(
    <div
      data-hook="chat-esc-user-dropdown"
      role={role}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      style={
        {
          position: "fixed",
          ...verticalStyle,
          left,
          width,
          maxHeight,
          overflowY: "auto",
          overflowX: "hidden",
          overscrollBehavior: "contain",
          transformOrigin,
          "--portal-dropdown-travel-x": travelX,
          "--portal-dropdown-travel-y": travelY,
        } as React.CSSProperties & Record<`--${string}`, string>
      }
      {...withLiteralClass(
        `SidebarUserSection__dropdown is-open ${compact ? "SidebarUserSection__dropdown--compact " : ""}${className || ""}`,
        sidebarStyles.sidebarUserSectionDropdown,
        sidebarStyles.sidebarUserSectionDropdownOpen,
        sidebarStyles.sidebarUserSectionDropdownPortalEnter,
        className?.includes("SidebarUserSection__dropdown--menu") &&
          sidebarStyles.sidebarUserSectionDropdownMenu,
      )}
    >
      {children}
    </div>,
    document.body,
  );
};

export const McpQuickConnectDialog = React.lazy(
  () => import("../McpQuickConnectDialog"),
);

const SidebarUserSection: React.FC<{ railCompact?: boolean }> = ({
  railCompact = false,
}) => {
  const { t } = useTranslation(["common", "chat", "space"]);
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useAppDispatch();
  const accountSession = useAccountSessionService();
  const authUser = useCurrentUser();
  const isMobile = useIsMobile(768);

  const users = useAccounts();
  const currentUserId = useUserId();
  const balance = useAppSelector(selectIdentityUserBalance);
  const currentServer = useRuntimeCurrentServer();

  // --- 通知逻辑 ---
  useUserNotifications();
  const { markAsRead, markIdsAsRead, markAllAsRead, archiveNotifications } =
    useNotificationActions();
  const notifications = useNotifications();
  const unreadCount = useUnreadNotificationCount();
  const visibleNotificationGroups = useMemo(
    () => groupNotificationsBySubject(notifications).slice(0, 8),
    [notifications],
  );

  // --- 状态控制 ---
  const [bellOpen, setBellOpen] = useState(false);
  const [mcpDialogOpen, setMcpDialogOpen] = useState(false);

  useEffect(() => {
    const onOpenMcp = () => setMcpDialogOpen(true);
    window.addEventListener("nolo:open-mcp-connect", onOpenMcp);
    return () => window.removeEventListener("nolo:open-mcp-connect", onOpenMcp);
  }, []);
  const [menuOpen, setMenuOpen] = useState(false);
  const [liveProExpiresAt, setLiveProExpiresAt] = useState<number>(0);
  useEffect(() => {
    const onProUpdated = (evt: Event) => {
      const exp = Number(
        (evt as CustomEvent<{ proExpiresAt?: number }>).detail?.proExpiresAt ||
          0,
      );
      if (Number.isFinite(exp) && exp > 0) setLiveProExpiresAt(exp);
    };
    window.addEventListener("nolo:pro-updated", onProUpdated);
    return () => window.removeEventListener("nolo:pro-updated", onProUpdated);
  }, []);
  // MessageInputCore.tsx:981 惯例：spread 在前，className 显式合并字面类（防 clobber）。
  const menuToggleStyleProps = stylex.props(
    sidebarStyles.sidebarUserSectionMenuToggle,
    menuOpen && sidebarStyles.sidebarUserSectionMenuToggleOpen,
  );
  const menuToggleIconStyleProps = stylex.props(
    sidebarStyles.sidebarUserSectionMenuToggleIcon,
    menuOpen && sidebarStyles.sidebarUserSectionMenuToggleIconOpen,
  );
  const [inviteOpen, setInviteOpen] = useState(false);

  const sectionRef = useRef<HTMLDivElement>(null);
  const bellContainerRef = useRef<HTMLDivElement>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);

  // --- 外部点击关闭 ---
  useClickOutside(bellContainerRef as React.RefObject<HTMLElement>, () =>
    setBellOpen(false),
  );
  useClickOutside(menuContainerRef as React.RefObject<HTMLElement>, () =>
    setMenuOpen(false),
  );

  // ESC 独占浮层支持：仅在浮层真正展开时挂载，不误杀后台流式输出
  useExclusiveEscapeOverlay("sidebar-user-bell", bellOpen, () =>
    setBellOpen(false),
  );
  useExclusiveEscapeOverlay("sidebar-user-menu", menuOpen, () =>
    setMenuOpen(false),
  );

  // --- 用户数据加载 ---
  // Phase 5: profile refresh via the explicit AccountSessionService (see
  // useAccountProfileRefresh) — no identity/actions thunk dispatch.
  useAccountProfileRefresh();

  const profileKey = useMemo(
    () => (currentUserId ? createUserKey.profile(currentUserId) : null),
    [currentUserId],
  );

  useEffect(() => {
    if (!profileKey) return;
    dispatch(read({ dbKey: profileKey }) as any);
  }, [profileKey, dispatch]);

  const profile = useAppSelector((state) =>
    profileKey ? (selectById(state as any, profileKey) as any) : null,
  );

  const avatarUrl = useMemo(() => {
    if (!profile) return null;
    const anyProfile = profile as any;
    const avatarFromFile = resolveAvatarUrl(
      anyProfile.avatarFileId,
      currentServer,
    );
    if (avatarFromFile) return avatarFromFile;
    if (typeof anyProfile.avatar === "string" && anyProfile.avatar.trim()) {
      return anyProfile.avatar as string;
    }
    return null;
  }, [profile, currentServer]);

  // --- 用户菜单操作 ---
  const balanceValue = typeof balance === "number" ? balance : 0;
  const isLoadingBalance = typeof balance !== "number";
  const creditsValue = isLoadingBalance ? "..." : balanceValue.toFixed(2);
  const creditsUnit = t("chat:creditsUnit", "积分");

  const otherUsers = useMemo(
    () => users.filter((u: any) => u?.userId && u.userId !== currentUserId),
    [users, currentUserId],
  );

  const handleLoginOther = useCallback(() => navigate("/login"), [navigate]);
  const handleInvite = useCallback(() => setInviteOpen(true), []);
  const handleOpenLifeProfile = useCallback(() => {
    setMenuOpen(false);
    setBellOpen(false);
    navigate("/life");
  }, [navigate]);

  const handleOpenLifeUsage = useCallback(() => {
    setMenuOpen(false);
    setBellOpen(false);
    navigate("/life/usage");
  }, [navigate]);

  // 反馈入口从首页 quick-chat 芯片挪到这里：走 /chat?launch=feedback 直达反馈 agent。
  const handleFeedback = useCallback(() => {
    setMenuOpen(false);
    setBellOpen(false);
    navigate(QUICK_CHAT_FEEDBACK_LAUNCH_PATH);
  }, [navigate]);

  const handleOpenSettings = useCallback(() => {
    setMenuOpen(false);
    setBellOpen(false);
    const backgroundLocation =
      (location.state as { backgroundLocation?: typeof location } | null)
        ?.backgroundLocation ?? location;
    navigate("/settings/appearance", { state: { backgroundLocation } });
  }, [navigate, location]);

  const handleLogout = useCallback(() => {
    // Phase 2: 登出编排由 AccountSessionService 拥有；Redux 仅镜像 Core。
    accountSession?.signOut().then(() => navigate("/"));
  }, [accountSession, navigate]);

  const handleOpenNotificationItem = (
    item: AppNotification,
    idsToMarkRead?: string[],
  ) => {
    setBellOpen(false);
    if (idsToMarkRead && idsToMarkRead.length > 1) {
      void markIdsAsRead(idsToMarkRead);
    } else {
      void markAsRead(item);
    }
    if (item.dialogId) {
      dispatch(markDialogRead({ dialogId: item.dialogId }));
    }
    if (item.href) {
      navigate(item.href);
      return;
    }
    navigate(AppRoutePaths.NOTIFICATIONS);
  };

  if (!authUser) return null;

  return (
    <div
      ref={sectionRef}
      {...withLiteralClass(
        railCompact
          ? "SidebarUserSection navigation-v2-rail-account"
          : "SidebarUserSection",
        sidebarStyles.sidebarUserSection,
      )}
    >
      <div
        {...withLiteralClass(
          railCompact ? "navigation-v2-rail-account__row" : "",
          sidebarStyles.sidebarUserSectionRow,
        )}
      >
        {/* 左侧：头像进 Life，chevron 打开账号菜单 */}
        <div
          ref={menuContainerRef}
          {...withLiteralClass(
            railCompact ? "navigation-v2-rail-account__profile" : "",
            sidebarStyles.sidebarUserSectionCardWrap,
          )}
          style={railCompact ? undefined : { flex: 1, minWidth: 0 }}
        >
          <Tooltip
            content={
              railCompact
                ? t("openAccountMenu", "账号菜单")
                : t("goToProfile", "个人主页")
            }
            placement="top"
            disabled={isMobile}
          >
            <button
              type="button"
              onClick={
                railCompact
                  ? () => {
                      setMenuOpen((value) => !value);
                      setBellOpen(false);
                    }
                  : handleOpenLifeProfile
              }
              aria-haspopup={railCompact ? "menu" : undefined}
              aria-expanded={railCompact ? menuOpen : undefined}
              aria-label={
                railCompact
                  ? t("openAccountMenu", "账号菜单")
                  : t("goToProfile", "个人主页")
              }
              {...stylex.props(sidebarStyles.sidebarUserSectionProfile)}
            >
              <Avatar
                name={authUser.username}
                type="user"
                size="small"
                shape="full"
                src={avatarUrl || undefined}
              />
              {/* railCompact：通知合并到头像，未读角标贴在头像右上角 */}
              {railCompact && unreadCount > 0 && (
                <span
                  className="navigation-v2-rail-account__avatar-badge"
                  aria-hidden="true"
                >
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
              <span
                title={authUser.email || authUser.username}
                {...withLiteralClass(
                  railCompact ? "navigation-v2-rail-account__username" : "",
                  sidebarStyles.sidebarUserSectionUsername,
                )}
              >
                {authUser.email || authUser.username}
              </span>
            </button>
          </Tooltip>
          <button
            type="button"
            {...menuToggleStyleProps}
            className={[
              menuToggleStyleProps.className,
              "SidebarUserSection__menu-toggle",
              railCompact ? "navigation-v2-rail-account__chevron" : "",
              menuOpen ? "is-open" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={() => {
              setMenuOpen((prev) => !prev);
              setBellOpen(false);
            }}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={t("accountMenu", "账号菜单")}
          >
            <LuChevronDown
              size={14}
              aria-hidden="true"
              {...menuToggleIconStyleProps}
              className={[
                menuToggleIconStyleProps.className,
                "SidebarUserSection__menu-toggle-icon",
              ]
                .filter(Boolean)
                .join(" ")}
            />
          </button>
          {/* 用户菜单弹窗 - 向上展开 */}
          <PortalDropdown
            isOpen={menuOpen}
            anchorRef={sectionRef as React.RefObject<HTMLElement>}
            className="SidebarUserSection__dropdown--menu"
            role="menu"
            compact={railCompact}
          >
            {/* 身份余额 */}
            <div className="topbar-user-menu__header">
              <div
                className="topbar-user-menu__username"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "8px",
                }}
              >
                <span>{authUser.username}</span>
                {(() => {
                  const exp = Math.max(
                    liveProExpiresAt,
                    Number(
                      (authUser as { proExpiresAt?: unknown }).proExpiresAt ||
                        0,
                    ),
                  );
                  const isPro = Number.isFinite(exp) && exp > Date.now();
                  return (
                    <span
                      style={{
                        fontSize: "0.7rem",
                        fontWeight: 600,
                        padding: "2px 7px",
                        borderRadius: "999px",
                        background: isPro
                          ? "color-mix(in srgb, var(--primary) 16%, transparent)"
                          : "var(--backgroundTertiary, rgba(128,128,128,0.14))",
                        color: isPro
                          ? "var(--primary)"
                          : "var(--textSecondary)",
                      }}
                    >
                      {isPro
                        ? `PRO · ${new Date(exp).toISOString().slice(0, 10)}`
                        : "FREE"}
                    </span>
                  );
                })()}
              </div>
              {authUser.email && authUser.email !== authUser.username ? (
                <div className="topbar-user-menu__email" title={authUser.email}>
                  {authUser.email}
                </div>
              ) : null}
              <div className="topbar-user-menu__balance-row">
                <div className="topbar-user-menu__balance-copy">
                  <span className="topbar-user-menu__balance-label">
                    {creditsUnit}
                  </span>
                  <span
                    className={`topbar-user-menu__balance-value ${
                      !isLoadingBalance && balanceValue < 10 ? "is-low" : ""
                    }`}
                  >
                    {creditsValue}
                  </span>
                </div>
                <button
                  type="button"
                  className="topbar-user-menu__btn-add"
                  onClick={() => {
                    navigate("/recharge");
                    setMenuOpen(false);
                  }}
                >
                  <LuPlus size={10} strokeWidth={3} aria-hidden="true" />
                  <span>{t("recharge", "充值")}</span>
                </button>
              </div>
            </div>

            <div className="topbar-user-menu__divider" />

            <div className="topbar-user-menu__list">
              <button
                type="button"
                className="topbar-user-menu__item"
                onClick={() => {
                  navigate("/recharge?sku=pro_monthly");
                  setMenuOpen(false);
                }}
                style={{ color: "var(--primary)", fontWeight: 600 }}
              >
                <LuPlus size={14} aria-hidden="true" />
                <span>
                  {(() => {
                    const exp = Math.max(
                      liveProExpiresAt,
                      Number(
                        (authUser as { proExpiresAt?: unknown }).proExpiresAt ||
                          0,
                      ),
                    );
                    const isPro = Number.isFinite(exp) && exp > Date.now();
                    return isPro
                      ? t("pro.renew", "续费 Pro 会员")
                      : t("pro.upgrade", "升级 Pro 会员");
                  })()}
                </span>
              </button>
              {/* railCompact：独立铃铛已隐藏，通知列表入口移到账号菜单 */}
              {railCompact && (
                <button
                  type="button"
                  className="topbar-user-menu__item topbar-user-menu__item--notification"
                  onClick={() => {
                    setMenuOpen(false);
                    setBellOpen(true);
                  }}
                >
                  <LuBell size={14} aria-hidden="true" />
                  <span>{t("notifications.title", "通知")}</span>
                  {unreadCount > 0 && (
                    <span
                      className="topbar-user-menu__notification-count"
                      aria-hidden="true"
                    >
                      {unreadCount > 99 ? "99+" : unreadCount}
                    </span>
                  )}
                </button>
              )}
              <button
                type="button"
                className="topbar-user-menu__item"
                onClick={handleOpenLifeUsage}
              >
                <LuChartColumnBig size={14} aria-hidden="true" />
                <span>{t("usage_dashboard", "使用统计")}</span>
              </button>
              <button
                type="button"
                className="topbar-user-menu__item"
                data-hook="account-menu-memory"
                onClick={() => {
                  navigate("/memory");
                  setMenuOpen(false);
                }}
              >
                <LuBrain size={14} aria-hidden="true" />
                <span>{t("common:longTermMemory", "长期记忆")}</span>
              </button>
              <button
                type="button"
                className="topbar-user-menu__item"
                data-hook="account-menu-mcp"
                onClick={() => {
                  setMenuOpen(false);
                  setMcpDialogOpen(true);
                }}
              >
                <LuPlug size={14} aria-hidden="true" />
                <span>{t("common:connectMcp", "接入 MCP")}</span>
              </button>
            </div>

            {/* 切换账号 */}
            {otherUsers.length > 0 && (
              <>
                <div className="topbar-user-menu__divider" />
                <div className="topbar-user-menu__list">
                  {otherUsers.map(
                    (u: any) =>
                      u && (
                        <button
                          key={u.userId}
                          type="button"
                          className="topbar-user-menu__item"
                          onClick={() => {
                            void accountSession
                              ?.switchAccount(u.userId)
                              .catch(() => {});
                            setMenuOpen(false);
                          }}
                        >
                          <LuUser size={14} aria-hidden="true" />
                          <span>{u.username}</span>
                        </button>
                      ),
                  )}
                </div>
              </>
            )}

            <div className="topbar-user-menu__divider" />

            <div className="topbar-user-menu__preferences">
              <div className="topbar-user-menu__theme-row">
                <span className="topbar-user-menu__theme-label">
                  {t("settings.appearance.mode.title", "深色模式")}
                </span>
                <DarkModeSwitch compact />
              </div>
            </div>

            <div className="topbar-user-menu__divider" />

            {/* 功能菜单 */}
            <div className="topbar-user-menu__list">
              {railCompact && (
                <button
                  type="button"
                  className="topbar-user-menu__item"
                  onClick={handleOpenSettings}
                >
                  <LuSettings size={14} aria-hidden="true" />
                  <span>{t("settings.title", "设置")}</span>
                </button>
              )}
              <button
                type="button"
                className="topbar-user-menu__item"
                onClick={() => {
                  handleLoginOther();
                  setMenuOpen(false);
                }}
              >
                <LuLogIn size={14} aria-hidden="true" />
                <span>{t("loginOtherUser", "登录其他用户")}</span>
              </button>
              <button
                type="button"
                className="topbar-user-menu__item topbar-user-menu__item--invite"
                onClick={() => {
                  handleInvite();
                  setMenuOpen(false);
                }}
              >
                <LuUserPlus size={14} aria-hidden="true" />
                <span>{t("inviteFriend", "邀请朋友")}</span>
              </button>
              <button
                type="button"
                className="topbar-user-menu__item"
                onClick={handleFeedback}
              >
                <LuFlag size={14} aria-hidden="true" />
                <span>{t("quickChat.chipFeedbackAgent", "我想反馈")}</span>
              </button>

              <div className="topbar-user-menu__divider" />
              {/* 法务入口：工作区没有站点页脚，合规导航由这里承载 */}
              {LEGAL_LINKS.map((link) => (
                <button
                  key={link.to}
                  type="button"
                  className="topbar-user-menu__item"
                  onClick={() => {
                    setMenuOpen(false);
                    if (typeof window !== "undefined") {
                      window.location.assign(link.to);
                    }
                  }}
                >
                  <LuScale size={14} aria-hidden="true" />
                  <span>{t(link.i18nKey, link.fallback)}</span>
                </button>
              ))}

              <div className="topbar-user-menu__divider" />
              <button
                type="button"
                className="topbar-user-menu__item topbar-user-menu__item--logout"
                onClick={handleLogout}
              >
                <LuLogOut size={14} aria-hidden="true" />
                <span>{t("logout", "登出")}</span>
              </button>
            </div>
          </PortalDropdown>
        </div>

        {/* 右侧：操作按钮 */}
        <div
          {...withLiteralClass(
            railCompact ? "navigation-v2-rail-account__actions" : "",
            sidebarStyles.sidebarUserSectionActions,
          )}
        >
          {/* 更新（desktop only） */}
          <SidebarUpdateButton />
          {/* 设置 */}
          {!railCompact && (
            <Tooltip
              content={t("settings.title", "设置")}
              placement="top"
              disabled={isMobile}
            >
              <button
                type="button"
                onClick={handleOpenSettings}
                aria-label={t("settings.title", "设置")}
                {...stylex.props(sidebarStyles.sidebarUserSectionToolBtn)}
              >
                <LuSettings size={17} aria-hidden="true" />
              </button>
            </Tooltip>
          )}
          {/* 通知 */}
          <div
            ref={bellContainerRef}
            {...stylex.props(sidebarStyles.sidebarUserSectionToolWrap)}
          >
            <span
              className={
                railCompact ? "navigation-v2-rail-account__bell" : undefined
              }
            >
              <Tooltip
                content={t("notifications.title", "通知")}
                placement="top"
                disabled={isMobile}
              >
                <button
                  type="button"
                  onClick={() => {
                    setBellOpen((prev) => !prev);
                    setMenuOpen(false);
                  }}
                  aria-label={
                    unreadCount > 0
                      ? t("notifications.titleWithCount", {
                          count: unreadCount,
                          defaultValue: `通知，${unreadCount} 条未读`,
                        })
                      : t("notifications.title", "通知")
                  }
                  aria-expanded={bellOpen}
                  aria-haspopup="menu"
                  {...stylex.props(
                    sidebarStyles.sidebarUserSectionToolBtn,
                    bellOpen && sidebarStyles.sidebarUserSectionToolBtnActive,
                  )}
                >
                  <LuBell size={17} aria-hidden="true" />
                  {unreadCount > 0 && (
                    <span
                      aria-hidden="true"
                      {...stylex.props(sidebarStyles.sidebarUserSectionBadge)}
                    >
                      {unreadCount > 9 ? "9+" : unreadCount}
                    </span>
                  )}
                </button>
              </Tooltip>
            </span>

            {/* 通知弹窗 - 向上展开 */}
            <PortalDropdown
              isOpen={bellOpen}
              anchorRef={sectionRef as React.RefObject<HTMLElement>}
              role="menu"
              compact={railCompact}
            >
              <div className="topbar-notification__header">
                <div>
                  <div className="topbar-notification__title">
                    {t("notifications.title", "Notifications")}
                  </div>
                  <div className="topbar-notification__subtitle">
                    {t(
                      "notifications.subtitle",
                      "Recent updates relevant to you",
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="topbar-notification__mark-all"
                  onClick={() => void markAllAsRead()}
                  disabled={unreadCount === 0}
                >
                  <LuCheck size={13} aria-hidden="true" />
                  <span>{t("notifications.markAllRead", "Mark all read")}</span>
                </button>
              </div>

              {visibleNotificationGroups.length === 0 ? (
                <div className="topbar-notification__empty">
                  {t("notifications.empty", "No notifications yet")}
                </div>
              ) : (
                <div
                  className="topbar-notification__list"
                  style={{
                    maxHeight: "300px",
                    overflowY: "auto",
                    overscrollBehavior: "contain",
                  }}
                >
                  {visibleNotificationGroups.map((group) => {
                    const item = group.latest;
                    const isUnread = group.unreadCount > 0;
                    const preview = item.summary || item.message;
                    return (
                      <div
                        key={group.key}
                        className={`topbar-notification__item ${isUnread ? "is-unread" : ""}`}
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          gap: "8px",
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            handleOpenNotificationItem(
                              item,
                              isUnread ? group.allIds : undefined,
                            );
                          }}
                          style={{
                            display: "flex",
                            alignItems: "flex-start",
                            gap: "10px",
                            flex: 1,
                            minWidth: 0,
                            background: "none",
                            border: "none",
                            padding: 0,
                            color: "inherit",
                            textAlign: "left",
                            cursor: "pointer",
                          }}
                        >
                          <div className="topbar-notification__item-icon">
                            {getNotificationIcon(item)}
                          </div>
                          <div
                            className="topbar-notification__item-body"
                            style={{ minWidth: 0 }}
                          >
                            <div className="topbar-notification__item-title-row">
                              <span className="topbar-notification__item-title">
                                {item.title}
                              </span>
                              {isUnread && (
                                <span
                                  className="topbar-notification__item-dot"
                                  aria-hidden="true"
                                />
                              )}
                              {group.items.length > 1 && (
                                <span
                                  style={{ fontSize: "11px", opacity: 0.7 }}
                                >
                                  ({group.items.length})
                                </span>
                              )}
                            </div>
                            {preview && (
                              <div
                                className="topbar-notification__item-message"
                                style={{
                                  display: "-webkit-box",
                                  WebkitLineClamp: 2,
                                  WebkitBoxOrient: "vertical",
                                  overflow: "hidden",
                                  whiteSpace: "pre-wrap",
                                }}
                              >
                                {preview}
                              </div>
                            )}
                            <div className="topbar-notification__item-time">
                              {formatNotificationTime(item.createdAt)}
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          title={t("notifications.archive", "Archive")}
                          aria-label={t("notifications.archive", "Archive")}
                          onClick={(e) => {
                            e.stopPropagation();
                            void archiveNotifications(group.allIds);
                          }}
                          style={{
                            flex: "0 0 auto",
                            background: "none",
                            border: "none",
                            padding: "4px",
                            borderRadius: "6px",
                            color: "var(--textTertiary)",
                            cursor: "pointer",
                          }}
                        >
                          <LuArchive size={13} aria-hidden="true" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              <button
                type="button"
                className="topbar-notification__footer-link"
                onClick={() => {
                  setBellOpen(false);
                  navigate(AppRoutePaths.NOTIFICATIONS);
                }}
              >
                <span>
                  {t("notifications.viewAll", "View all notifications")}
                </span>
                <LuArrowRight size={14} aria-hidden="true" />
              </button>
            </PortalDropdown>
          </div>
        </div>
      </div>

      <InviteRewards isOpen={inviteOpen} onClose={() => setInviteOpen(false)} />
      {mcpDialogOpen && (
        <React.Suspense fallback={null}>
          <McpQuickConnectDialog
            isOpen={mcpDialogOpen}
            onClose={() => setMcpDialogOpen(false)}
          />
        </React.Suspense>
      )}
    </div>
  );
};

export default SidebarUserSection;
