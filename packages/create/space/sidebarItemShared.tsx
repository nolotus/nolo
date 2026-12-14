// sidebarItemShared.tsx
// Shared primitives for SidebarItemRow: icon size, content-type icon map,
// and pending attachment type resolution.
//
// View Transition names for card icon/title live in `app/viewTransitions`
// (`card-icon-*` / `card-title-*`). Space content cards and agent list/detail
// own those names. Sidebar rows intentionally do NOT set view-transition-name:
// when a detail page is open the active sidebar row stays mounted, and dual
// names for the same contentKey would 串场 / break the shared-element pair.

import { FileCode as LuFileCode, CalendarClock as LuCalendarClock } from "lucide-react";
import { SIDEBAR_TYPE_OUTLINE_ICONS } from "render/web/ui/sidebarTypeIcons";

export const ICON_SIZE = 16 as const;

// Content-type icons. A row's type identity must match the type switch
// (packages/chat/web/sidebar/SidebarTypeFilter.tsx), so the icons come from the
// shared source in `render/web/ui/sidebarTypeIcons` instead of a local icon
// set. `code` / `task` have no type-switch entry and keep their own meaning.
export const ITEM_ICONS = {
  dialog: SIDEBAR_TYPE_OUTLINE_ICONS.dialog,
  page: SIDEBAR_TYPE_OUTLINE_ICONS.page,
  image: SIDEBAR_TYPE_OUTLINE_ICONS.attachment,
  doc: SIDEBAR_TYPE_OUTLINE_ICONS.attachment,
  code: LuFileCode,
  file: SIDEBAR_TYPE_OUTLINE_ICONS.attachment,
  table: SIDEBAR_TYPE_OUTLINE_ICONS.table,
  agent: SIDEBAR_TYPE_OUTLINE_ICONS.agent,
  app: SIDEBAR_TYPE_OUTLINE_ICONS.app,
  task: LuCalendarClock,
} as const;

export type ItemType = keyof typeof ITEM_ICONS;

type PendingAttachmentType =
  | "dialog"
  | "page"
  | "table"
  | "agent"
  | "image"
  | "file"
  | "app";

const SIDEBAR_PENDING_TYPE_BY_ITEM_TYPE: Partial<Record<ItemType, PendingAttachmentType>> = {
  dialog: "dialog",
  page: "page",
  table: "table",
  agent: "agent",
  image: "image",
  file: "file",
  app: "app",
};

export const resolvePendingAttachmentType = (
  type: ItemType,
  fileCategory?: string | null
): PendingAttachmentType => {
  if (type === "file" && fileCategory === "image") return "image";
  return SIDEBAR_PENDING_TYPE_BY_ITEM_TYPE[type] ?? "page";
};
