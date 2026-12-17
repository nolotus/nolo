import * as stylex from "@stylexjs/stylex";

/**
 * 侧边栏样式体系（sidebar.css → StyleX 1:1 迁出，2026-08-30）。
 * ChatSidebar, AllViewSidebar, CategorySection, SidebarUserSection, etc.
 *
 * 与原 CSS 保持 1:1：同一元素、同一声明、同值。
 * 运行时 :root 变量由 GlobalThemeController 注入，var(--global-*) 原样保留。
 */
/**
 * 侧边栏滚动区（.AllViewSidebar__scroll-area）内两个同级内容区块的共用水平内边距。
 *
 * scroll-area 自己已经吃了一层 `var(--sidebar-gutter)`；其下 `.AllViewSidebar__recent-content`
 * 与 `.AllViewSidebar__favorites-content` 必须再吃同一层，两块的行才落在同一条左边线上。
 * 单点定义：改这里两处一起变，不再出现「收藏行比最近行整体左移 8px」的漂移。
 */
export const sidebarScrollContentPadding = "4px var(--sidebar-gutter)" as const;

const portalDropdownEnter = stylex.keyframes({
  from: {
    opacity: 0,
    transform:
      "translate3d(var(--portal-dropdown-travel-x, 0px), var(--portal-dropdown-travel-y, var(--popover-travel, 6px)), 0) scale(0.96)",
  },
  to: {
    opacity: 1,
    transform: "translate3d(0, 0, 0) scale(1)",
  },
});

export const sidebarStyles = stylex.create({
  /* ── ChatSidebar Alignment System ── */
  chatSidebar: {
    "--sidebar-gutter": "8px",
    "--sidebar-row-pad": "8px",
    "--sidebar-icon-size": "20px",
    "--sidebar-gap-x": "8px",
    "--sidebar-row-height": "32px",
    display: "flex",
    flexDirection: "column",
    height: "100%",
    backgroundColor: "transparent",
    borderRightWidth: "1px",
    borderRightStyle: "solid",
    borderRightColor: "var(--borderSubtle)",
    fontSize: "var(--fontSize-base)",
    userSelect: "none",
    WebkitTapHighlightColor: "transparent",
  },

  workSpaceGroups: { minHeight: 0 },
  workSpaceHeader: {
    display: "flex",
    alignItems: "center",
    gap: "var(--sidebar-gap-x)",
    minHeight: "var(--sidebar-row-height)",
    paddingInline: "var(--sidebar-row-pad)",
    position: "sticky",
    top: 0,
    zIndex: 1,
    backgroundColor: "var(--backgroundSecondary)",
    fontSize: "var(--fontSize-sm)",
    fontWeight: 600,
    color: "var(--text)",
    ":hover": { backgroundColor: "var(--backgroundHover)" },
  },
  workSpaceToggle: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "var(--sidebar-icon-size)",
    height: "var(--sidebar-row-height)",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    cursor: "pointer",
  },
  workSpaceChevron: {
    transition: {
      default: "transform 0.18s ease",
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    transform: "rotate(0deg)",
  },
  workSpaceChevronExpanded: { transform: "rotate(90deg)" },
  workSpaceLabel: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: "inherit",
    textDecoration: "none",
    borderWidth: 0,
    backgroundColor: "transparent",
    padding: 0,
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
  },
  /** 空间标题行右侧的图标按钮：更多（…）与本地新建（+）共用同一几何与配色。 */
  workSpaceRowAction: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: "var(--sidebar-icon-size)",
    height: "var(--sidebar-icon-size)",
    borderWidth: 0,
    borderRadius: "4px",
    padding: 0,
    backgroundColor: "transparent",
    color: "var(--textTertiary)",
    cursor: "pointer",
    ":hover": {
      backgroundColor: "var(--backgroundTertiary)",
      color: "var(--text)",
    },
    ":focus-visible": {
      backgroundColor: "var(--backgroundTertiary)",
      color: "var(--text)",
    },
  },
  workSpaceBadge: {
    flexShrink: 0,
    minWidth: 18,
    height: 18,
    paddingInline: 5,
    borderRadius: "var(--radius-full)",
    fontSize: 11,
    lineHeight: "18px",
    textAlign: "center",
    color: "var(--textSecondary)",
    backgroundColor: "var(--backgroundSecondary)",
  },
  workSpaceFilterLabel: {
    color: "var(--textSecondary)",
    fontWeight: 500,
  },
  workSpaceFilterLabelActive: {
    color: "var(--primary)",
    fontWeight: 600,
  },
  workCategoryContents: { paddingInlineStart: "var(--sidebar-gap-x)" },
  /* 1. 顶栏 Block (探索 + 搜索) */
  topBar: {
    padding: "8px var(--sidebar-gutter) 4px",
    display: "flex",
    alignItems: "center",
    gap: "var(--sidebar-gap-x)",
    minWidth: 0,
    height: "40px",
    boxSizing: "border-box",
  },
  searchBtn: {
    boxSizing: "border-box",
    width: "var(--sidebar-header-control-size, 28px)",
    height: "var(--sidebar-header-control-size, 28px)",
    minHeight: "var(--sidebar-header-control-size, 28px)",
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 0,
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: "var(--sidebar-header-control-radius, var(--radius-md, 6px))",
    backgroundColor: "transparent",
    color: "var(--textSecondary, var(--textMuted))",
    cursor: "pointer",
    transition: "color 0.15s ease, background-color 0.15s ease",
    ":hover": {
      color: "var(--primary)",
      backgroundColor: "var(--hoverBg)",
    },
    ":focus-visible": {
      color: "var(--primary)",
      backgroundColor: "var(--hoverBg)",
      outline: "none",
    },
  },
  /* 自逃生舱 .ChatSidebar__header-wrapper--space 迁入（2026-08-31）
     No divider rule here on purpose: the Space switcher is the first control of
     the Context column, so a top border drew a stray horizontal line above it
     with nothing to separate. Separation below (view switch / type filter) is
     handled by their own spacing. */
  pinnedBlockWrapper: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
  },
  scrollArea: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    overflowX: "hidden",
    display: "flex",
    flexDirection: "column",
    padding: "4px var(--sidebar-gutter) 0",
    scrollbarWidth: "thin",
    overscrollBehavior: "contain",
  },
  /* Space 分支（Context 列不带 --fixed）的列表区：退出滚动角色，按内容自然高度参与列的
     文档流，整列成为唯一的滚动容器。与 scrollArea 一起用 stylex.props 叠加，后者覆盖前者的
     flex / min-height / overflow —— styleq 按「后传入的同名属性生效」合并，不是靠样式表顺序。

     为什么必须落在 StyleX、不能写进 navigationRail.css：StyleX 原子类的选择器带
     `:not(#\#)` 提权，特异性是 (a=2,b=1)；本文件里任何 `A > B` 形式的普通 class 规则只有
     (a=0,b=1)，哪怕选择器写得更长、也不带 !important，都会稳定输给原子类 —— 规则存在但
     永远不生效（本 PR 早先版本正是踩了这个坑，见 navigationContextStationary.source.test.ts
     的反死代码断言）。

     overflowX 与 overflowY 必须**同时**是 visible：只要有一个轴是 hidden/scroll/auto，
     CSS 的 overflow 联动规则会把另一个轴的 visible 计算成 auto，列表又变回滚动容器。
     横向溢出由 Context 列自身的 overflow-x: hidden 兜住，不需要列表区自己裁。 */

  /* ── SidebarVirtualizedScroller ── */
  scroller: {
    display: "block",
    // Stacking context for the fluid-hover highlight layer (rendered with
    // z-index:-1 inside this scroller, below the RAC row slots).
    position: "relative",
    zIndex: 0,
    padding: 0,
    margin: 0,
    overflow: "auto",
    contain: "style",
    scrollbarWidth: "none",
    flex: "1 1 auto",
    minHeight: 0,
    width: "100%",
    // 禁止在此设置 overscroll-behavior: contain —— 内层列表是嵌套在
    // AllViewSidebar__scroll-area 里的二级 scroll container，contain 会切断
    // scroll chaining：内容未撑满或滚到边界时 wheel 被整口吞掉，表现为
    // "鼠标悬停在列表上滚不动、必须先点一下"。保持默认 auto，让 wheel 在
    // 内层滚不动时沿 DOM 链冒泡给外层 scroll-area；外层仍带 contain，
    // 不会继续穿透到页面 body。
  },
  /* ── ChatSidebarEmptySearch ── */
  /* ── AllViewSidebar ── */
  allViewSidebar: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: "transparent",
    color: "var(--text)",
  },
  allViewRecentContent: {
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-1)",
    padding: sidebarScrollContentPadding,
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
  },
  /* 收藏区块容器：与 `.AllViewSidebar__recent-content` 同级、同 padding（共用常量），
     但不参与 flex 分配 —— 收藏块按内容高度占位，最近列表继续吃掉剩余高度。 */
  navRow: {
    display: "flex",
    alignItems: "center",
    gap: "var(--sidebar-gap-x)",
    minHeight: "var(--sidebar-row-height)",
    padding: "0 var(--sidebar-row-pad)",
    margin: "2px var(--sidebar-gutter)",
    borderRadius: "var(--radius-md)",
    backgroundColor: "transparent",
    color: "var(--textSecondary)",
    borderWidth: 0,
    borderStyle: "none",
    cursor: "pointer",
    transition: "background 0.15s ease, color 0.15s ease",
    textAlign: "left",
    width: "calc(100% - var(--sidebar-gutter) * 2)",
    boxSizing: "border-box",
    fontSize: "var(--fontSize-sm)",
    fontWeight: 500,
    textDecoration: "none",
    ":hover": {
      backgroundColor: "color-mix(in srgb, var(--text) 6%, transparent)",
      color: "var(--text)",
    },
    ":focus-visible": {
      backgroundColor: "color-mix(in srgb, var(--text) 6%, transparent)",
      color: "var(--text)",
      outline: "none",
    },
  },
  /* 自逃生舱 .ChatSidebar__add-category-row svg 迁入（2026-08-31） */

  /* ── SidebarTypeFilter ── */
  sidebarTypeFilterShell: {
    display: "flex",
    alignItems: "center",
    minHeight: "32px",
    margin: "2px var(--sidebar-gutter) 4px",
    padding: "0 2px",
    borderRadius: "var(--radius-md)",
    transition: "background 0.15s ease",
    ":hover": {
      backgroundColor: "var(--hoverBg)",
    },
  },
  sidebarTypeFilter: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    flex: 1,
    minWidth: 0,
  },
  sidebarTypeFilterDisabled: {
    opacity: 0.5,
    pointerEvents: "none",
  },
  sidebarTypeFilterButton: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: "24px",
    height: "24px",
    minWidth: "24px",
    padding: 0,
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: "var(--radius-sm)",
    backgroundColor: "transparent",
    color: "var(--textTertiary)",
    cursor: "pointer",
    transition: "background 0.15s ease, color 0.15s ease",
    ":hover": {
      backgroundColor: "var(--backgroundHover)",
      color: "var(--text)",
    },
  },
  sidebarTypeFilterButtonActive: {
    width: "auto",
    minWidth: "24px",
    padding: "0 7px",
    gap: "4px",
    backgroundColor: "var(--primaryGhost)",
    color: "var(--primary)",
    boxShadow:
      "inset 0 0 0 1px color-mix(in srgb, var(--primary) 20%, transparent)",
  },
  sidebarTypeFilterLabel: {
    fontSize: "11px",
    fontWeight: 600,
    lineHeight: 1,
    whiteSpace: "nowrap",
  },

  /* ── AllView item & list elements ── */
  allViewMenuLabel: {
    flex: 1,
    minWidth: 0,
    fontWeight: 600,
  },
  allViewSection: {
    display: "flex",
    alignItems: "center",
    minHeight: "44px",
    padding: "0 4px",
  },
  allViewSectionFill: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
  },
  allViewSectionHeader: {
    display: "flex",
    alignItems: "center",
    gap: "var(--space-3)",
    minWidth: 0,
    flex: 1,
    padding: "var(--space-2) 10px",
    backgroundColor: "transparent",
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: "var(--radius-md)",
    color: "var(--text)",
    cursor: "default",
    textAlign: "left",
  },
  allViewSectionState: {
    fontSize: "var(--fontSize-xs)",
    color: "var(--textTertiary)",
  },
  allViewSectionPreview: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    padding: "0 4px 0 16px",
    minHeight: 0,
  },
  allViewPreviewEmpty: {
    padding: "8px 10px",
    color: "var(--textTertiary)",
    fontSize: "var(--fontSize-sm)",
  },
  allViewEmptyState: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    padding: "48px 16px",
    color: "var(--textTertiary, #a1a1aa)",
    textAlign: "center",
  },
  allViewEmptyIcon: {
    marginBottom: "12px",
    opacity: 0.5,
  },
  allViewEmptyText: {
    fontSize: "13px",
  },
  allViewSearchGroup: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minHeight: 0,
  },
  allViewSearchGroupTitle: {
    padding: "8px 10px 4px",
    fontSize: "var(--fontSize-xs)",
    color: "var(--textTertiary)",
    fontWeight: 600,
    letterSpacing: "0.02em",
    textTransform: "uppercase",
  },
  allViewRecentList: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
  },

  /* ── SidebarSkeleton ── */
  sidebarSkeleton: {
    display: "flex",
    flexDirection: "column",
    gap: "var(--space-2)",
    padding: "var(--space-2) var(--sidebar-gutter)",
  },
  sidebarSkeletonItem: {
    display: "flex",
    alignItems: "center",
    gap: "var(--sidebar-gap-x)",
    height: "var(--sidebar-row-height)",
    padding: "0 var(--sidebar-row-pad)",
    borderRadius: "var(--radius-md)",
  },
  sidebarSkeletonIcon: {
    width: "var(--sidebar-icon-size)",
    height: "var(--sidebar-icon-size)",
    borderRadius: "var(--radius-sm)",
    backgroundColor: "var(--surfaceOverlay, var(--backgroundSecondary))",
    flexShrink: 0,
    animationName: "sidebarSkeletonPulse",
    animationDuration: "1.5s",
    animationIterationCount: "infinite",
    animationTimingFunction: "ease-in-out",
  },
  sidebarSkeletonText: {
    height: "12px",
    borderRadius: "var(--radius-xs)",
    backgroundColor: "var(--surfaceOverlay, var(--backgroundSecondary))",
    animationName: "sidebarSkeletonPulse",
    animationDuration: "1.5s",
    animationIterationCount: "infinite",
    animationTimingFunction: "ease-in-out",
    flex: 1,
  },

  /* ── SidebarUserSection ── */
  sidebarUserSection: {
    marginTop: "auto",
    padding: "6px var(--sidebar-gutter) 8px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: "var(--borderSubtle)",
    flexShrink: 0,
    position: "relative",
    backgroundColor: "transparent",
  },
  sidebarUserSectionRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "4px",
    minWidth: 0,
  },
  sidebarUserSectionCardWrap: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    minWidth: 0,
  },
  sidebarUserSectionProfile: {
    flex: 1,
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "4px 6px",
    marginLeft: "-6px",
    borderRadius: "var(--radius-md, 8px)",
    borderWidth: 0,
    borderStyle: "none",
    backgroundColor: "transparent",
    color: "var(--text)",
    cursor: "pointer",
    transition: "background 0.15s ease",
    textAlign: "left",
    font: "inherit",
    ":hover": {
      backgroundColor: "var(--backgroundHover)",
    },
  },
  sidebarUserSectionUsername: {
    fontSize: "var(--fontSize-sm)",
    fontWeight: 500,
    color: "var(--text)",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  sidebarUserSectionActions: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    flexShrink: 0,
  },
  sidebarUserSectionToolWrap: {
    position: "relative",
  },
  sidebarUserSectionToolBtn: {
    width: "28px",
    height: "28px",
    padding: 0,
    borderRadius: "var(--radius-md, 8px)",
    borderWidth: 0,
    borderStyle: "none",
    backgroundColor: "transparent",
    color: "var(--textSecondary, var(--textMuted))",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    transition: "color 0.15s ease, background 0.15s ease",
    position: "relative",
    ":hover": {
      backgroundColor: "var(--backgroundHover)",
      color: "var(--text)",
    },
  },
  sidebarUserSectionToolBtnActive: {
    backgroundColor: "var(--primaryGhost)",
    color: "var(--primary)",
  },
  sidebarUserSectionMenuToggle: {
    flexShrink: 0,
    width: "24px",
    height: "24px",
    borderWidth: 0,
    borderStyle: "none",
    borderRadius: "var(--radius-md, 8px)",
    backgroundColor: "transparent",
    color: "var(--textTertiary, var(--textMuted))",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    transition: "color 0.15s ease, background 0.15s ease",
    ":hover": {
      color: "var(--text)",
      backgroundColor: "var(--backgroundHover)",
    },
  },
  /* 自逃生舱 .SidebarUserSection__menu-toggle.is-open 迁入（2026-08-31） */
  sidebarUserSectionMenuToggleOpen: {
    backgroundColor: "var(--surfaceInteractiveHover, var(--backgroundHover))",
    color: "var(--text)",
  },
  /* 自逃生舱 .SidebarUserSection__menu-toggle-icon 迁入（2026-08-31） */
  sidebarUserSectionMenuToggleIcon: {
    transitionProperty: "transform",
    transitionDuration: "0.15s",
    transitionTimingFunction: "ease",
  },
  /* 自逃生舱 .SidebarUserSection__menu-toggle.is-open .SidebarUserSection__menu-toggle-icon 迁入 */
  sidebarUserSectionMenuToggleIconOpen: {
    transform: "rotate(180deg)",
  },
  sidebarUserSectionBadge: {
    position: "absolute",
    top: "-4px",
    right: "-6px",
    backgroundColor: "var(--red500, #ef4444)",
    color: "#fff",
    fontSize: "10px",
    fontWeight: "bold",
    minWidth: "16px",
    height: "16px",
    borderRadius: "var(--radius-xs)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "0 4px",
    boxShadow: "0 0 0 2px var(--surfaceSidebar, var(--background))",
  },
  sidebarUserSectionDropdown: {
    position: "absolute",
    bottom: "calc(100% + 8px)",
    left: "8px",
    right: "8px",
    minWidth: "unset",
    padding: "var(--popover-pad)",
    borderRadius: "var(--popover-radius)",
    backgroundColor: "var(--popover-bg)",
    backdropFilter: "blur(var(--popover-blur)) saturate(1.8)",
    WebkitBackdropFilter: "blur(var(--popover-blur)) saturate(1.8)",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "var(--popover-border)",
    boxShadow: "var(--popover-shadow)",
    opacity: 0,
    visibility: "hidden",
    transformOrigin: "bottom center",
    transform: "translateY(var(--popover-travel)) scale(0.97)",
    transition: {
      default:
        "opacity var(--popover-duration) var(--popover-ease), transform var(--popover-duration) var(--popover-ease), visibility var(--popover-duration)",
      "@media (prefers-reduced-motion: reduce)": "opacity 0.1s linear, visibility 0.1s linear",
    },
    zIndex: 1000,
    pointerEvents: "none",
    "@media (max-width: 768px)": {
      maxHeight: "72vh",
      overflowY: "auto",
      overscrollBehavior: "contain",
      WebkitOverflowScrolling: "touch",
    },
  },
  sidebarUserSectionDropdownOpen: {
    opacity: 1,
    visibility: "visible",
    transform: "translateY(0) scale(1)",
    pointerEvents: "auto",
  },
  sidebarUserSectionDropdownPortalEnter: {
    animationName: {
      default: portalDropdownEnter,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "var(--popover-duration, 0.18s)",
    animationTimingFunction: "var(--popover-ease, cubic-bezier(0.22, 1, 0.36, 1))",
    animationFillMode: "both",
  },
  sidebarUserSectionDropdownMenu: {
    minWidth: "250px",
  },
  workDialogShowMoreButton: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
    minHeight: "28px",
    marginTop: "var(--space-1)",
    padding: "4px var(--sidebar-row-pad)",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "var(--borderSubtle)",
    borderRadius: "var(--radius-sm)",
    backgroundColor: "transparent",
    color: "var(--textSecondary)",
    fontSize: "var(--fontSize-xs)",
    fontWeight: 500,
    cursor: "pointer",
    transition: "background-color 0.15s ease, color 0.15s ease",
    ":hover": {
      backgroundColor: "var(--backgroundHover)",
      color: "var(--text)",
    },
    ":focus-visible": {
      outline: "none",
      boxShadow: "0 0 0 2px var(--focusRing, var(--primary))",
    },
  },
});
