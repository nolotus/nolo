import { DataType } from "create/types";
import { createNotificationKey } from "database/keys";

export type NotificationKind =
  | "space_member_added"
  | "dialog_done"
  | "dialog_failed"
  | "agent_notice"
  | "budget_exceeded";

export type AgentNoticeCategory =
  | "general"
  | "pr_ci"
  | "automation"
  | "growth_digest"
  | "security"
  | "feedback";

export type NotificationFilterCategory = AgentNoticeCategory | "system";

export interface NotificationMetricChip {
  label: string;
  value: string;
  delta?: string;
  tone?: "neutral" | "positive" | "negative" | "warning";
}

export interface NotificationActionLink {
  label: string;
  href: string;
  variant?: "primary" | "secondary";
}

export interface AgentNoticePayload {
  title?: string;
  message?: string;
  severity?: "info" | "warning" | "error" | string;
  category?: AgentNoticeCategory;
  summary?: string;
  metrics?: NotificationMetricChip[];
  subjectKey?: string;
  actions?: NotificationActionLink[];
}

export type NotificationsBatchAction =
  | "read"
  | "unread"
  | "archive"
  | "unarchive"
  | "delete";

export type NotificationsBatchScope =
  | "all_unread"
  | "all_read"
  | "all_active";

export interface NotificationsBatchMutationInput {
  action: NotificationsBatchAction;
  notificationIds?: string[];
  scope?: NotificationsBatchScope;
}

export const MAX_NOTIFICATION_SUMMARY_CHARS = 280;
export const MAX_NOTIFICATION_SUBJECT_KEY_CHARS = 160;
export const MAX_NOTIFICATION_METRICS = 6;
export const MAX_NOTIFICATION_ACTIONS = 3;

const TRUSTED_NOTIFICATION_ACTION_HOSTS = new Set([
  "nolo.chat",
  "us.nolo.chat",
  "admin.nolo.chat",
  "admin.us.nolo.chat",
  "github.com",
]);

/**
 * Validates and normalizes notification action hrefs to prevent XSS / Open Redirect.
 * Allows only safe relative app paths ("/..." excluding "//" and "/\\") or
 * explicitly allowlisted HTTPS hosts.
 */
export function sanitizeNotificationActionHref(rawHref: unknown): string | null {
  if (typeof rawHref !== "string") return null;
  const trimmed = rawHref.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return null;
    if (/[\x00-\x1f\x7f]/.test(trimmed)) return null;
    try {
      const resolved = new URL(trimmed, "https://nolo.chat");
      if (resolved.origin !== "https://nolo.chat") return null;
    } catch {
      return null;
    }
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    const hostname = parsed.hostname.toLowerCase();
    if (!TRUSTED_NOTIFICATION_ACTION_HOSTS.has(hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizeAgentNoticeCategory(
  value: unknown,
): AgentNoticeCategory | undefined {
  if (
    value === "general" ||
    value === "pr_ci" ||
    value === "automation" ||
    value === "growth_digest" ||
    value === "security" ||
    value === "feedback"
  ) {
    return value;
  }
  return undefined;
}

export function normalizeNotificationMetrics(
  raw: unknown,
): NotificationMetricChip[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const chips: NotificationMetricChip[] = [];
  for (const item of raw) {
    if (chips.length >= MAX_NOTIFICATION_METRICS) break;
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === "string" ? rec.label.trim().slice(0, 48) : "";
    const value = typeof rec.value === "string" ? rec.value.trim().slice(0, 64) : "";
    if (!label || !value) continue;
    const delta =
      typeof rec.delta === "string" && rec.delta.trim()
        ? rec.delta.trim().slice(0, 32)
        : undefined;
    const tone =
      rec.tone === "neutral" ||
      rec.tone === "positive" ||
      rec.tone === "negative" ||
      rec.tone === "warning"
        ? rec.tone
        : undefined;
    chips.push({
      label,
      value,
      ...(delta ? { delta } : {}),
      ...(tone ? { tone } : {}),
    });
  }
  return chips.length > 0 ? chips : undefined;
}

export function normalizeNotificationActions(
  raw: unknown,
): NotificationActionLink[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const actions: NotificationActionLink[] = [];
  for (const item of raw) {
    if (actions.length >= MAX_NOTIFICATION_ACTIONS) break;
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === "string" ? rec.label.trim().slice(0, 48) : "";
    const href = sanitizeNotificationActionHref(rec.href);
    if (!label || !href) continue;
    const variant =
      rec.variant === "primary" || rec.variant === "secondary"
        ? rec.variant
        : undefined;
    actions.push({
      label,
      href,
      ...(variant ? { variant } : {}),
    });
  }
  return actions.length > 0 ? actions : undefined;
}

export interface NotificationRecord {
  dbKey: string;
  type: DataType.NOTIFICATION;
  userId: string;
  notificationId: string;
  kind: NotificationKind;
  createdAt: number;
  updatedAt: number;
  href?: string;
  spaceId?: string;
  dialogId?: string;
  sourceUserId?: string;
  readAt?: number | null;
  archivedAt?: number | null;
  payload?: Record<string, unknown>;
  deletedAt?: number | string;
  serverOrigin?: string;
}

export interface NotificationEventPayload {
  type: "notification.upsert";
  notification: NotificationRecord;
}

export const NOTIFICATION_LIMIT = 100;

export const createNotificationRecord = ({
  userId,
  notificationId,
  kind,
  createdAt,
  updatedAt = createdAt,
  href,
  spaceId,
  dialogId,
  sourceUserId,
  readAt,
  archivedAt,
  payload,
}: {
  userId: string;
  notificationId: string;
  kind: NotificationKind;
  createdAt: number;
  updatedAt?: number;
  href?: string;
  spaceId?: string;
  dialogId?: string;
  sourceUserId?: string;
  readAt?: number | null;
  archivedAt?: number | null;
  payload?: Record<string, unknown>;
}): NotificationRecord => ({
  dbKey: createNotificationKey.single(userId, notificationId),
  type: DataType.NOTIFICATION,
  userId,
  notificationId,
  kind,
  createdAt,
  updatedAt,
  ...(href ? { href } : {}),
  ...(spaceId ? { spaceId } : {}),
  ...(dialogId ? { dialogId } : {}),
  ...(sourceUserId ? { sourceUserId } : {}),
  ...(typeof readAt === "number" ? { readAt } : {}),
  ...(typeof archivedAt === "number" ? { archivedAt } : {}),
  ...(payload ? { payload } : {}),
});
