import type { AppNotification } from "./notificationStore";

export type NotificationInboxTab =
  | "all"
  | "unread"
  | "pr_ci"
  | "agent"
  | "system"
  | "archived";

export const NOTIFICATION_INBOX_TABS: readonly NotificationInboxTab[] = [
  "all",
  "unread",
  "pr_ci",
  "agent",
  "system",
  "archived",
] as const;

export function parseNotificationInboxTab(raw: string | null | undefined): NotificationInboxTab {
  if (
    raw === "all" ||
    raw === "unread" ||
    raw === "pr_ci" ||
    raw === "agent" ||
    raw === "system" ||
    raw === "archived"
  ) {
    return raw;
  }
  return "all";
}

export function matchesNotificationTab(
  item: AppNotification,
  tab: NotificationInboxTab,
): boolean {
  const isArchived = Boolean(item.archived || item.record.archivedAt);
  if (tab === "archived") return isArchived;
  if (isArchived) return false;
  if (tab === "all") return true;
  if (tab === "unread") return !item.read;
  if (tab === "pr_ci") return item.category === "pr_ci";
  if (tab === "system") {
    return (
      item.category === "system" ||
      item.category === "security" ||
      item.kind === "space_member_added" ||
      item.kind === "budget_exceeded"
    );
  }
  // tab === "agent"
  const cat = item.category ?? "general";
  return (
    cat === "general" ||
    cat === "automation" ||
    cat === "growth_digest" ||
    cat === "feedback"
  );
}

export interface NotificationSubjectGroup {
  key: string;
  subjectKey?: string;
  latest: AppNotification;
  items: AppNotification[];
  unreadCount: number;
  allIds: string[];
}

export function groupNotificationsBySubject(
  items: AppNotification[],
): NotificationSubjectGroup[] {
  const groups: NotificationSubjectGroup[] = [];
  const bySubject = new Map<string, NotificationSubjectGroup>();

  for (const item of items) {
    const subjectKey =
      typeof item.subjectKey === "string" && item.subjectKey.trim().length > 0
        ? item.subjectKey.trim()
        : undefined;

    if (!subjectKey) {
      groups.push({
        key: item.id,
        latest: item,
        items: [item],
        unreadCount: item.read ? 0 : 1,
        allIds: [item.id],
      });
      continue;
    }

    const existing = bySubject.get(subjectKey);
    if (!existing) {
      const created: NotificationSubjectGroup = {
        key: `subject:${subjectKey}`,
        subjectKey,
        latest: item,
        items: [item],
        unreadCount: item.read ? 0 : 1,
        allIds: [item.id],
      };
      bySubject.set(subjectKey, created);
      groups.push(created);
    } else {
      existing.items.push(item);
      existing.allIds.push(item.id);
      if (!item.read) {
        existing.unreadCount += 1;
      }
    }
  }

  return groups;
}

const MARKDOWN_STRUCTURE_RE =
  /(^#{1,6}\s|^[-*+]\s|^\d+\.\s|\|[^\n]*\||```)/m;

export function shouldCollapseNotificationBody(item: AppNotification): boolean {
  const message = item.message?.trim();
  if (!message) return false;
  if (message.length > 200) return true;
  if (message.split("\n").length > 3) return true;
  return MARKDOWN_STRUCTURE_RE.test(message);
}
