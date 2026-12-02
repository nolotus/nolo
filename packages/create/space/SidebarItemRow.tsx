// SidebarItemRow.tsx
// Lightweight visual row for use inside RAC ListBoxItem (virtualized sidebar).
// SidebarItem__content-icon--spinning is represented by styles.spinning.
// No NavLink, no self-managed keyboard/focus — RAC handles navigation via onAction.
// Context menu and action buttons retained.

import * as stylex from "@stylexjs/stylex";
import { sidebarItemStyles as styles } from "./sidebarItemStyles";
import "./SidebarItemStylexEscapeHatch.css";

import React, {
  useRef,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { NavLink } from "app/routing";
import { useAppDispatch, useAppSelector } from "app/store";
import { deleteDbKey } from "app/hooks/deleteDbKey";
import type { DeleteContentCommand } from "./components/useDeleteContentEntry";
import { useTranslation } from "app/i18n/react";
import {
  getSnapshot as getRecentlyCreatedSnapshot,
  isRecentlyCreated,
  subscribe as subscribeRecentlyCreated,
} from "chat/web/sidebar/recentlyCreatedStore";
import {
  ICON_SIZE,
  ITEM_ICONS,
  type ItemType,
} from "./sidebarItemShared";
import {
  attachmentIconForKind,
  attachmentMetaFromUnknown,
  isAttachmentRowType,
  resolveAttachmentIconKind,
} from "render/web/ui/attachmentTypeIcons";

import {
  LuLoaderCircle,
  LuFile,
  LuGripVertical,
  LuEllipsis,
  LuSquare,
  LuSquareCheck,
  LuPin,
  LuPinOff,
  LuChevronRight,
  LuChevronDown,
} from "react-icons/lu";

import { useUserId } from "identity";
import {
  selectCurrentSpaceId,
  selectDialogStatusFromEntity,

} from "create/space/spaceCurrentSelectors";
import { markDialogRead } from "create/space/markDialogReadThunk";
import { updateContentTitle } from "create/space/content/contentThunks";
// Wave B: dialog 实时状态已剥至 module store。
import {
  useDialogStatus,
  useIsDialogUnread,
  getUnreadDialogIds,
} from "create/space/spaceDialogStore";
import {
  buildRoutableContentPath,
  normalizeAppRouteId,
  resolveRoutableContentKey,
} from "create/space/contentKeyUtils";
import { buildAppDetailPath } from "app/constants/appEditor";
import { recordRecentVisit } from "app/hooks/useRecentlyOpened";
import {
  useActiveControllers,
} from "chat/dialog/dialogSlice";
import { extractCustomId } from "core/prefix";
import InlineEditInput from "render/web/ui/InlineEditInput";
import { parseDialogKey } from "database/dialogKey";
import { dialogSummaryStatus, dialogSummaryUnreadAt } from "app/utils/myContentItems";
import { selectEntities } from "database/dbSlice";
import AgentAvatar from "ai/agent/web/AgentAvatar";
import ContentIcon from "render/contentIcon/ContentIcon";

import DeleteContentButton from "./components/DeleteContentButton";
import { canDeleteSidebarItem } from "./canDeleteSidebarItem";
import { IconButton } from "./SidebarItemActions";
import { useCurrentSpaceId } from "create/space/spaceCurrentStore";

/** Props shared with SidebarItem — enough for visual rendering without NavLink/kb. */
export interface SidebarItemRowProps {
  contentKey: string;
  type: string;
  title: string;
  /**
   * 收藏分区专有：本地没有这条收藏的实体记录，`title` 只是按类型的标签。
   * 此时标题位画成类型标签（chip），与类型图标一起构成完整条目外观；
   * 这里不做任何加载——只是一个诚实的状态表达。
   */
  detailMissing?: boolean;
  /**
   * 收藏分区专有：收藏关系记录里带来的头像（displayAvatarFileId）。
   * 本地没有实体记录时用它画头像；没有则回退到类型图标。
   */
  avatarFileId?: string | null;
  /**
   * 附件元信息（仅文件行生效）：按 mime → fileCategory → 文件名扩展名解析
   * 具体文件类型图标。摘要行没有 entity 记录时也靠这三个字段显示正确图标。
   */
  mimeType?: string | null;
  fileCategory?: string | null;
  originalName?: string | null;
  categoryId?: string;
  spaceIdOverride?: string | null;
  sourceServerOrigin?: string;
  isActive: boolean;
  isMenuOpen: boolean;
  onToggleMenu: (key: string | null) => void;
  isSelectionMode?: boolean;
  isSelected?: boolean;
  onSelectItem?: (contentKey: string) => void;
  disableDrag?: boolean;
  /** Navigation-only row: no owner actions, editing, dragging or local visit/read writes. */
  readOnly?: boolean;
  /**
   * 是否可删除内容本体（自有内容）。默认与 `readOnly` 互补。
   * 他人内容即便有空间管理角色也不得删除本体：`readOnly=false` 但本标志为 false，
   * 行内删除按钮不渲染，「更多」菜单也只留非破坏动作。
   */
  canDeleteContent?: boolean;
  /** Compatibility flag: all summary rows now skip hydration; navigation still loads normally. */
  disableAutoRead?: boolean;
  /** style prop for outer div (e.g. height from ListLayout) */
  style?: React.CSSProperties;
  /** Report the more-button element so parent can host RAC Menu outside ListBox. */
  onMenuAnchorChange?: (contentKey: string, el: HTMLElement | null) => void;
  /**
   * External edit trigger: when this value changes and equals contentKey,
   * the row enters inline-edit mode. Use a counter (e.g. Date.now()) so the
   * same value can re-trigger after the user cancels and clicks edit again.
   */
  editSignal?: number;

  /** When true, shows a small pin indicator next to the title. */
  pinned?: boolean;

  /**
   * 「置顶 / 取消置顶」行内动作（原在「更多」菜单里）。未提供时不渲染该按钮。
   */
  pinAction?: { pinned: boolean; onToggle: () => void };

  /** Owner/local listing fallback only; SSE and hydrated entity fields take priority. */
  summaryStatus?: unknown;
  summaryUnreadAt?: unknown;
  /** 子对话数：父对话折叠的子对话数量。非空时显示折叠箭头 + 数量。 */
  childCount?: number;
  /** 父对话的子列表是否折叠。默认 true（折叠）。 */
  isChildCollapsed?: boolean;
  /** 点击折叠箭头时触发（切换展开/折叠）。 */
  onToggleChildCollapse?: () => void;
  /** 当为 true 时，此行作为子对话渲染（缩进 + 子样式）。 */
  isChildRow?: boolean;
  /** Hierarchy indentation; legacy callers keep their existing child styling. */
  depth?: 0 | 1 | 2;
  /** 显式未读指示（如 agent 行聚合其关联 dialog 的未读状态）。 */
  hasUnread?: boolean;
  /**
   * 汇总后代运行态：调用方把子对话 / 子 run 的运行中状态汇总到本行
   * （父行、agent 行）。只影响「运行」标记，不参与失败 / 未读 / 终态判定。
   */
  aggregatedRunning?: boolean;
}

const IMPORT_SOURCE_LABELS: Record<string, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  deepseek: "DeepSeek",
  grok: "Grok",
  gemini: "Gemini",
  nolo: "Nolo",
};

function SidebarItemRow({
  contentKey,
  type,
  title,
  detailMissing,
  avatarFileId,
  mimeType,
  fileCategory,
  originalName,
  categoryId,
  spaceIdOverride,
  sourceServerOrigin,
  isActive,
  isMenuOpen,
  onToggleMenu,
  isSelectionMode,
  isSelected,
  onSelectItem,
  disableDrag,
  readOnly = false,
  canDeleteContent,
  style,
  onMenuAnchorChange,
  editSignal,
  pinAction,
  summaryStatus,
  summaryUnreadAt,
  childCount,
  isChildCollapsed = true,
  onToggleChildCollapse,
  isChildRow,
  depth,
  hasUnread,
  aggregatedRunning = false,
}: SidebarItemRowProps) {
  const { t } = useTranslation("space");
  const dispatch = useAppDispatch();
  // 删除命令：本文件是既有 Redux 消费端，由它把 deleteDbKey thunk 与 dispatch 绑成
  // 领域命令下传（DeleteContentButton / useDeleteContentEntry 自身不碰 Redux）。
  const runDelete = useCallback<DeleteContentCommand>(
    (input, spaceId, options) => dispatch(deleteDbKey(input, spaceId, options)),
    [dispatch]
  );
  const currentUserId = useUserId();
  const currentSpaceId = useCurrentSpaceId();

  useSyncExternalStore(
    subscribeRecentlyCreated,
    getRecentlyCreatedSnapshot,
    getRecentlyCreatedSnapshot
  );
  const isFlash = isRecentlyCreated(contentKey);

  // rename state (externalized for virtualized rows — survives as long as component mounted)
  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  // Floating controls (drag handle / inline actions / 92px link padding) reveal
  // on .SidebarItem:hover / [data-open] / :focus-within in the original CSS.
  // StyleX has no descendant + pseudo-class selectors, so we track the
  // equivalent states on the row container (onMouseEnter/Leave + onFocus/Blur
  // capture = focus-within) and drive visibility from props.
  const [isHovered, setIsHovered] = useState(false);
  const [isFocusWithin, setIsFocusWithin] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  // Row root element ref — used as the RAC Menu anchor for right-click /
  // Shift+F10 context-menu entry, reusing the same anchor+activeMenuKey
  // channel the "…" button uses (menu is hosted outside the ListBox by parent).
  const rowRef = useRef<HTMLDivElement>(null);

  const routeContentKey = resolveRoutableContentKey(contentKey, type, currentUserId ?? undefined);
  const effectiveSpaceId = spaceIdOverride ?? currentSpaceId;

  // entity for avatar/icon
  const entity = useAppSelector((state) => {
    return selectEntities(state)[routeContentKey];
  });

  // Summary rows never hydrate full entities. Cached decorations are optional;
  // navigation is responsible for loading the actual content.

  // dialog status for unread dot / status badge
  const dialogId = type === "dialog" ? extractCustomId(routeContentKey) : null;
  // Wave B: SSE 实时状态从 module store 读。
  const sseDialogStatus = useDialogStatus(dialogId);
  const sseIsUnread = useIsDialogUnread(dialogId);
  // 持久化来源：dialog 记录实体的 status / unreadAt。覆盖跨 space 与刷新后场景。
  const entityStatusSelector = useMemo(
    () => type === "dialog" ? selectDialogStatusFromEntity(routeContentKey) : null,
    [type, routeContentKey]
  );
  const entityDialogStatus = useAppSelector((state) =>
    entityStatusSelector ? entityStatusSelector(state) : undefined
  );
  const entityUnreadAt = dialogSummaryUnreadAt((entity as { unreadAt?: unknown } | undefined)?.unreadAt);
  const ownerId = parseDialogKey(routeContentKey)?.userId;
  const canUseSummary = type === "dialog" && !readOnly &&
    (ownerId === currentUserId || ownerId === "local");
  // The boolean hook subscribes; the existing map distinguishes unknown from false.
  const sseUnread = dialogId ? getUnreadDialogIds()[dialogId] : undefined;
  const dialogStatus = sseDialogStatus !== undefined ? sseDialogStatus
    : dialogSummaryStatus(entityDialogStatus) !== undefined ? dialogSummaryStatus(entityDialogStatus)
    : canUseSummary ? dialogSummaryStatus(summaryStatus) : undefined;
  const persistedUnreadAt = entityUnreadAt !== undefined ? entityUnreadAt
    : canUseSummary ? dialogSummaryUnreadAt(summaryUnreadAt) : undefined;
  const isUnread = canUseSummary && (sseUnread !== undefined ? sseIsUnread
    : typeof persistedUnreadAt === "number" && persistedUnreadAt > 0);

  // space event status (background/automation) OR live local generation loop.
  // Wave9: controllers live in dialogRuntimeStore — must use the hook to subscribe.
  const liveControllers = useActiveControllers(
    type === "dialog" && routeContentKey ? routeContentKey : "__sidebar_non_dialog__",
  );
  const isLiveGenerating =
    type === "dialog" &&
    !!routeContentKey &&
    Object.keys(liveControllers).length > 0;
  const isRunningDialog =
    type === "dialog" && (dialogStatus === "running" || isLiveGenerating);
  const isDoneDialog =
    type === "dialog" && dialogStatus === "done" && !isLiveGenerating;
  const isFailedDialog =
    type === "dialog" && dialogStatus === "failed" && !isLiveGenerating;
  const isAgentUnread = type === "agent" && Boolean(hasUnread);
  const showUnreadDot =
    (type === "dialog" && isUnread && !isActive) ||
    (isAgentUnread && !isActive);
  // 终态未读时，用居中状态点替换原数据类型 icon（running 用 spinner，done=蓝点，failed=红点）。
  // 已读恢复原 icon——不渲染此标记。
  const showStatusMark =
    type === "dialog" && isUnread && (isDoneDialog || isFailedDialog);
  const dialogStatusTone = isRunningDialog
    ? "running"
    : isFailedDialog
      ? "failed"
      : isDoneDialog
        ? "done"
        : undefined;
  // 运行标记与身份图标并存：图标 / 头像不再被 spinner 替换，运行态画在图标旁的
  // 独立标记上。aggregatedRunning 只影响运行标记，不参与失败 / 未读 / 终态判定。
  const showRunningBadge = isRunningDialog || aggregatedRunning === true;

  // 文件行图标：props 里的元信息优先，其次已缓存的 entity 元信息
  //（只读缓存，不触发 read），最后按行类型给通用语义。
  const attachmentIcon = useMemo(() => {
    if (!isAttachmentRowType(type)) return null;
    const propKind = resolveAttachmentIconKind({ mimeType, fileCategory, originalName });
    if (propKind !== "unknown") return attachmentIconForKind(propKind);
    const entityKind = resolveAttachmentIconKind(attachmentMetaFromUnknown(entity));
    if (entityKind !== "unknown") return attachmentIconForKind(entityKind);
    // image 行没有元信息时仍是图片语义；其余文件行用通用文件图标。
    return attachmentIconForKind(type === "image" ? "image" : "unknown");
  }, [type, mimeType, fileCategory, originalName, entity]);
  const Icon = attachmentIcon ?? ITEM_ICONS[type as ItemType] ?? LuFile;
  // agent 行画「自己的头像」：AgentAvatar 内部按
  // 「自定义头像 > model/provider 图标 > 默认头像」的完整优先链回落，
  // 列表不再统一画 Nolo 头标（Nolo 头标只属于类型切换）。
  // 未缓存的摘要行没有实体：保留收藏记录里已有的 avatarFileId，不额外 hydrate。
  const entityAvatarFileId =
    (entity as unknown as { avatarFileId?: string | null } | undefined)?.avatarFileId ?? null;
  const agentAvatarFileId = entityAvatarFileId ?? avatarFileId ?? null;
  const agentForAvatar = (
    entity
      ? {
          ...(entity as unknown as Record<string, unknown>),
          name: (entity as unknown as { name?: string }).name ?? title,
          avatarFileId: agentAvatarFileId,
        }
      : { name: title, avatarFileId: agentAvatarFileId }
  ) as {
    name?: string;
    avatarFileId?: string | null;
    model?: string;
    provider?: string;
    cliProvider?: string;
    authorityServer?: string | null;
    originServer?: string | null;
  };
  const displayTitle = title;

  // Route target for content Link (enables middle-click new-tab)
  const appRouteKey = type === "app" ? normalizeAppRouteId(contentKey) : null;
  const navLinkTarget = useMemo(() => {
    if (appRouteKey) {
      return buildAppDetailPath(appRouteKey, effectiveSpaceId);
    }
    return buildRoutableContentPath({
      contentKey,
      type,
      userId: currentUserId ?? undefined,
      spaceId: effectiveSpaceId,
    });
  }, [appRouteKey, contentKey, currentUserId, effectiveSpaceId, type]);

  const handleNavLinkClick = useCallback(
    (e: React.MouseEvent) => {
      // In selection mode the row is a selection target, not a navigation
      // link. Prevent the default NavLink navigation and skip the normal
      // recent-visit/mark-read side effects so both pinned and unpinned
      // batch rows behave consistently. Checkbox toggling stays owned by the
      // dedicated checkbox wrapper above.
      if (isSelectionMode) {
        e.preventDefault();
        return;
      }
      if (readOnly) return;
      if (dialogId) dispatch(markDialogRead({ dialogId, dialogKey: routeContentKey }));
      recordRecentVisit({ key: contentKey, type, title: displayTitle });
    },
    [isSelectionMode, readOnly, dialogId, dispatch, contentKey, type, displayTitle, routeContentKey]
  );


  const showContextMenu = type !== "app";
  const showMoreMenu = showContextMenu || type === "app";
  // 删除内容本体只对自有内容开放；他人内容即使可管理空间也不给这个入口。
  const canDeleteOwnedContent = canDeleteSidebarItem({
    type,
    readOnly,
    canDeleteContent,
  });
  const canEditInSpace = Boolean(effectiveSpaceId);
  const canMoveToSpace = type !== "app";
  // 「加入对话」已移入「更多」菜单；行内改为置顶按钮，可见性改由 pinAction 决定。
  const showInlineActions = Boolean(pinAction) || showContextMenu || type === "app";
  const isFileOrImage = type === "file" || type === "image";
  const showDownloadAction = isFileOrImage;
  const showSeparatorBeforeDelete = canEditInSpace || canMoveToSpace || isFileOrImage;

  // handlers

  const startEditing = useCallback(() => {
    if (readOnly) return;
    setIsEditing(true);
    setEditTitle(displayTitle);
  }, [displayTitle, readOnly]);

  const handleEditSubmit = useCallback(() => {
    setIsEditing(false);
    if (!readOnly && editTitle.trim() && editTitle !== displayTitle) {
      (dispatch as any)((updateContentTitle as any)({
        spaceId: effectiveSpaceId,
        // Space content is keyed by the raw contentKey, not the resolved db/route key.
        contentKey,
        title: editTitle.trim(),
      }));
    }
  }, [editTitle, displayTitle, dispatch, contentKey, effectiveSpaceId, readOnly]);


  // drag-and-drop handlers
  const handleDragStart = useCallback(
    (e: React.DragEvent) => {
      if (disableDrag || readOnly) {
        e.preventDefault();
        return;
      }
      setIsDragging(true);
      onToggleMenu(null);
      e.dataTransfer.setData("itemId", contentKey);
      e.dataTransfer.setData("sourceContainer", categoryId || "default");
      e.dataTransfer.setData("dragType", "item");
      e.dataTransfer.effectAllowed = "move";
    },
    [disableDrag, readOnly, contentKey, categoryId, onToggleMenu]
  );

  const handleDragEnd = useCallback(() => {
    setIsDragging(false);
  }, []);

  // Mouse right-click entry. Keyboard (Shift+F10 / ContextMenu key) does NOT
  // arrive here: focus sits on the ancestor ListBoxItem and its contextmenu
  // event never propagates down into this row, so SidebarVirtualizedList wires
  // that case at the ListBoxItem layer instead.
  // Reuses the same anchor + activeMenuKey channel as the "…" button: parent
  // hosts the RAC Menu outside the ListBox, so we only report the row root as
  // anchor and ask it to open this row's menu. We must NOT mount a MenuTrigger
  // inside the row (would push the submenu tree into the virtualizer collection
  // and crash with "Unsupported node type: submenutrigger" — see
  // SidebarItemMoreMenu.tsx top comment).
  const handleRowContextMenu = useCallback(
    (event: React.MouseEvent) => {
      // While inline-renaming, let the text input keep its native context menu
      // (cut/copy/paste) — don't hijack it.
      if (isEditing) return;
      if (readOnly) return;
      event.preventDefault();
      event.stopPropagation();
      onMenuAnchorChange?.(contentKey, rowRef.current);
      onToggleMenu(contentKey);
    },
    [isEditing, readOnly, contentKey, onMenuAnchorChange, onToggleMenu]
  );

  // Clear menu anchor when closed
  React.useEffect(() => {
    if (!isMenuOpen) {
      onMenuAnchorChange?.(contentKey, null);
    }
  }, [isMenuOpen, contentKey, onMenuAnchorChange]);

  React.useEffect(() => {
    if (readOnly) setIsEditing(false);
  }, [readOnly]);

  // External edit trigger from parent-hosted RAC Menu
  React.useEffect(() => {
    if (editSignal && editSignal > 0) {
      startEditing();
    }
  }, [editSignal, startEditing]);

  // outer div data attributes for CSS styling
  const dataAttrs = {
    "data-active": isActive || undefined,
    "data-editing": isEditing || undefined,
    "data-selection": isSelectionMode || undefined,
    "data-selected": isSelected || undefined,
    "data-dragging": isDragging || undefined,
    "data-open": isMenuOpen || undefined,
    // 供 .SidebarItem:not([data-unread]) 选择已读行，淡化 status-dot。
    "data-unread": showUnreadDot || undefined,
  } as const;

  // Floating controls reveal (union of original CSS conditions):
  //   .SidebarItem:hover / [data-open] / :focus-within  →  hover || isMenuOpen || isFocusWithin
  //   [data-dragging] overrides to hidden                →  !isDragging
  const controlsRevealed = (isHovered || isMenuOpen || isFocusWithin) && !isDragging;

  return (
    <>
      <div
        ref={rowRef}
        {...stylex.props(styles.item, isFlash && styles.flash, isActive && styles.active, isSelected && styles.selected, isDragging && styles.dragging, isMenuOpen && styles.open)}
        {...dataAttrs}
        style={depth === undefined ? style : { ...style, paddingInlineStart: 8 + depth * 14 }}
        data-hook="create-space-sidebar-row"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
        onFocusCapture={() => setIsFocusWithin(true)}
        onBlurCapture={(e) => {
          // focus-within：焦点在行内兄弟元素间转移时保持 true，完全离开行才 false
          // （否则 blur→focus 顺序会让控件闪现隐藏）。
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsFocusWithin(false);
          }
        }}
        onContextMenu={handleRowContextMenu}
      >
        {isSelectionMode ? (
          <button
            type="button"
            {...stylex.props(styles.selection)}
            onClick={() => onSelectItem?.(contentKey)}
            aria-label={isSelected ? "deselect" : "select"}
            aria-pressed={isSelected}
          >
            {isSelected ? (
              <LuSquareCheck
                size={ICON_SIZE}
                {...stylex.props(styles.selectionIcon)}
                aria-hidden="true"
              />
            ) : (
              <LuSquare
                size={ICON_SIZE}
                {...stylex.props(styles.selectionIcon)}
                aria-hidden="true"
              />
            )}
          </button>
        ) : (
          <div
            {...stylex.props(styles.iconWrapper, (readOnly || disableDrag) && styles.dragDisabled)}
            data-running={isRunningDialog || undefined}
            data-status={dialogStatusTone}
            data-unread={showUnreadDot || undefined}
            data-drag-disabled={readOnly || disableDrag || undefined}
            draggable={!readOnly && !disableDrag}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
          >
            {type === "agent" ? (
              <AgentAvatar
                // agent 行始终画自己的头像（自定义 > model/provider > 默认头像）。
                // 窗口外收藏没有本地实体时，用收藏关系记录里带来的头像 + 摘要标题。
                agent={agentForAvatar}
                size={ICON_SIZE}
                avatarSize="small"
                {...stylex.props(styles.avatar)}
              />
            ) : entity?.icon ? (
              <ContentIcon
                icon={entity.icon}
                fallback={Icon}
                size={ICON_SIZE}
                {...stylex.props(styles.icon, isActive && styles.iconActive)}
              />
            ) : (
              <Icon size={ICON_SIZE} {...stylex.props(styles.icon, isActive && styles.iconActive)} aria-hidden="true" />
            )}
            {showRunningBadge && (
              <span
                {...stylex.props(styles.statusBadge)}
                role="img"
                aria-label={t("statusRunning", "运行中")}
              >
                <LuLoaderCircle size={10} {...stylex.props(styles.spinning)} aria-hidden="true" />
              </span>
            )}
            {!showRunningBadge && showStatusMark && (
              <span
                {...stylex.props(
                  styles.statusMark,
                  styles.statusMarkOverlay,
                  dialogStatusTone === "failed" && styles.statusFailed,
                )}
                data-status={dialogStatusTone}
                role="img"
                aria-label={
                  dialogStatusTone === "failed" ? t("statusFailed", "运行失败") : t("statusDone", "已完成")
                }
              />
            )}
            {showUnreadDot && !showStatusMark && <span {...stylex.props(styles.unreadDot)} aria-hidden="true" />}
            <div {...stylex.props(styles.dragHandle, controlsRevealed && !disableDrag ? styles.dragVisible : styles.dragHidden)} aria-hidden="true">
              <LuGripVertical size={14} aria-hidden="true" />
            </div>
          </div>
        )}

        {isEditing && !readOnly ? (
          <div style={{ flex: 1, minWidth: 0 }}>
            <InlineEditInput
              inputRef={inputRef}
              className="create-space-sidebar-inline-edit-input"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              onBlur={handleEditSubmit}
              onKeyDown={(e) => {
                // Inline-edit keyboard events belong to the editor, not the
                // enclosing RAC ListBoxItem. Without stopping propagation, F2
                // bubbles up and re-triggers onItemRename → editSignal →
                // startEditing, which resets editTitle to displayTitle and
                // discards unsaved edits; Enter/Space/arrows also leak into
                // RAC collection activation/navigation. Enter submit and
                // Escape cancel still run below before the event continues.
                e.stopPropagation();
                if (e.key === "Enter") { e.preventDefault(); handleEditSubmit(); }
                else if (e.key === "Escape") { e.preventDefault(); setIsEditing(false); }
              }}
            />
          </div>
        ) : (
          <NavLink
            to={navLinkTarget}
            {...stylex.props(styles.link, controlsRevealed && styles.linkActions)}
            draggable={false}
            onClick={handleNavLinkClick}
          >
            {childCount ? (
              <button
                type="button"
                {...stylex.props(styles.childToggle)}
                aria-label={isChildCollapsed ? "展开子对话" : "折叠子对话"}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onToggleChildCollapse?.();
                }}
                aria-expanded={!isChildCollapsed}
              >
                {isChildCollapsed ? (
                  <LuChevronRight size={12} aria-hidden="true" />
                ) : (
                  <LuChevronDown size={12} aria-hidden="true" />
                )}
                <span {...stylex.props(styles.childCount)}>{childCount}</span>
              </button>
            ) : null}
            {detailMissing ? (
              <span
                {...stylex.props(styles.typeLabel, isActive && styles.typeLabelActive, isChildRow && styles.titleChild)}
                data-hook="create-space-sidebar-type-label"
                title={t("favoriteDetailMissingHint", "收藏项，打开后会显示标题")}
              >
                {displayTitle}
              </span>
            ) : (
              <>
                <span
                  {...stylex.props(styles.title, isActive && styles.titleActive, isChildRow && styles.titleChild)}
                  data-status={dialogStatusTone}
                  title={displayTitle}
                >
                  {displayTitle}
                </span>
                {type === "dialog" &&
                  typeof entity?.importMeta?.source === "string" &&
                  Object.hasOwn(IMPORT_SOURCE_LABELS, entity.importMeta.source) && (
                    <span
                      {...stylex.props(styles.importSourceBadge)}
                      data-import-source={entity.importMeta.source}
                    >
                      {IMPORT_SOURCE_LABELS[entity.importMeta.source]}
                    </span>
                  )}
              </>
            )}
          </NavLink>
        )}

        {!readOnly && !isEditing && !isSelectionMode && showInlineActions && (
          <div
            {...stylex.props(styles.actions, controlsRevealed && styles.actionsVisible, isDragging && styles.actionsDragging)}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {pinAction && (
              <IconButton
                onClick={(e) => {
                  e.stopPropagation();
                  pinAction.onToggle();
                }}
                icon={pinAction.pinned ? LuPinOff : LuPin}
                label={pinAction.pinned ? t("unpin") : t("pin")}
                title={pinAction.pinned ? t("unpin") : t("pin")}
                aria-pressed={pinAction.pinned}
              />
            )}
            {canDeleteOwnedContent && (
              <DeleteContentButton
                runDelete={runDelete}
                contentKey={contentKey}
                title={displayTitle}
                spaceIdOverride={effectiveSpaceId}
                sourceServerOrigin={sourceServerOrigin}
                className={stylex.props(styles.actionButton).className}
                aria-label={t("common:delete")}
                htmlTitle={t("common:delete")}
              />
            )}
            {showMoreMenu && (
              <IconButton
                buttonRef={(el) => {
                  menuButtonRef.current = el;
                  if (isMenuOpen) {
                    onMenuAnchorChange?.(contentKey, el);
                  }
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  const nextOpen = !isMenuOpen;
                  if (nextOpen) {
                    onMenuAnchorChange?.(contentKey, menuButtonRef.current);
                  } else {
                    onMenuAnchorChange?.(contentKey, null);
                  }
                  onToggleMenu(nextOpen ? contentKey : null);
                }}
                icon={LuEllipsis}
                label={t("moreActions")}
                title={t("moreActions")}
                aria-expanded={isMenuOpen}
                aria-haspopup="menu"
              />
            )}
          </div>
        )}
      </div>
    </>
  );
}

export default React.memo(SidebarItemRow);
