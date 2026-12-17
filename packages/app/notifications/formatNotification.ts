import { asOptionalFiniteNumber } from "core/optionalNumber";
import type { AppNotification } from "./notificationStore";
import {
  type AgentNoticeCategory,
  type NotificationActionLink,
  type NotificationFilterCategory,
  type NotificationMetricChip,
  type NotificationRecord,
  normalizeAgentNoticeCategory,
  normalizeNotificationActions,
  normalizeNotificationMetrics,
} from "./model";

type TranslateFn = (
  key: string,
  defaultValue?: string,
  options?: Record<string, unknown>
) => string;

export const normalizeNotificationTimestamp = (value: unknown): number => {
  const asNumber = asOptionalFiniteNumber(value);
  if (asNumber !== undefined) return asNumber;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
};

const getSpaceName = (record: NotificationRecord): string => {
  const candidate = record.payload?.spaceName;
  if (typeof candidate === "string" && candidate.trim()) return candidate;
  return record.spaceId ?? "space";
};

const getDialogTitle = (record: NotificationRecord, t: TranslateFn): string => {
  const candidate = record.payload?.dialogTitle;
  if (typeof candidate === "string" && candidate.trim()) return candidate;
  return t("notifications.dialogFallbackTitle", "Conversation");
};

const derivePlainSummary = (message: string, maxChars = 140): string => {
  const stripped = message
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^[-*+]\s+/gm, "")
    .replace(/[*_~>]/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
  if (stripped.length <= maxChars) return stripped;
  return `${stripped.slice(0, maxChars - 1).trimEnd()}…`;
};

const isLegacyCiAlert = (record: NotificationRecord): boolean => {
  if (record.notificationId.startsWith("ci-alert:")) return true;
  const payload = record.payload;
  if (!payload) return false;
  return (
    payload.kind === "ci-deploy" ||
    typeof payload.jobId === "string" ||
    payload.exitCode !== undefined
  );
};

const isLegacyGrowthDigest = (title: string, message: string): boolean => {
  const combined = `${title}\n${message}`;
  return /(增长日报|用户增长|growth\s*digest|活跃漏斗|新增用户)/i.test(combined);
};

const inferLegacyCiMetrics = (
  payload: Record<string, unknown> | undefined,
): NotificationMetricChip[] | undefined => {
  if (!payload) return undefined;
  const chips: NotificationMetricChip[] = [];
  if (typeof payload.target === "string" && payload.target.trim()) {
    chips.push({ label: "Target", value: payload.target.trim() });
  }
  if (typeof payload.status === "string" && payload.status.trim()) {
    const status = payload.status.trim();
    chips.push({
      label: "Status",
      value: status,
      tone: status === "success" ? "positive" : "negative",
    });
  }
  if (typeof payload.shortSha === "string" && payload.shortSha.trim()) {
    chips.push({ label: "Commit", value: payload.shortSha.trim() });
  }
  if (
    payload.exitCode !== undefined &&
    payload.exitCode !== null &&
    String(payload.exitCode).trim() !== "" &&
    String(payload.exitCode) !== "unknown"
  ) {
    const exitStr = String(payload.exitCode).trim();
    chips.push({
      label: "Exit",
      value: exitStr,
      tone: exitStr === "0" ? "positive" : "negative",
    });
  }
  return chips.length > 0 ? chips : undefined;
};

const inferLegacyCiSubjectKey = (record: NotificationRecord): string => {
  const payload = record.payload;
  const kind =
    typeof payload?.kind === "string" && payload.kind.trim()
      ? payload.kind.trim()
      : "deploy";
  const target =
    typeof payload?.target === "string" && payload.target.trim()
      ? payload.target.trim()
      : "";
  const shortSha =
    typeof payload?.shortSha === "string" && payload.shortSha.trim()
      ? payload.shortSha.trim()
      : "";
  return `ci:${kind}:${target || shortSha || record.notificationId}`;
};

const formatBudgetAmount = (value: unknown): string | null => {
  const num = asOptionalFiniteNumber(value);
  if (num === undefined) return null;
  return `$${num.toFixed(2)}`;
};

export const notificationRecordToAppNotification = (
  record: NotificationRecord,
  t: TranslateFn
): AppNotification => {
  const readAt = record.readAt;
  const archived = asOptionalFiniteNumber(record.archivedAt) !== undefined;
  const base = {
    id: record.notificationId,
    kind: record.kind,
    createdAt: normalizeNotificationTimestamp(record.createdAt),
    updatedAt: normalizeNotificationTimestamp(record.updatedAt),
    read: asOptionalFiniteNumber(readAt) !== undefined,
    archived,
    href: record.href,
    dialogId: record.dialogId,
    spaceId: record.spaceId,
    record,
  } as const;

  if (record.kind === "space_member_added") {
    const spaceName = getSpaceName(record);
    const message = t(
      "notifications.spaceAddedMessage",
      'You were added to "{{spaceName}}"',
      { spaceName }
    );
    return {
      ...base,
      category: "system" satisfies NotificationFilterCategory,
      title: t("notifications.spaceAddedTitle", "You were added to a space"),
      message,
      summary: message,
    };
  }

  if (record.kind === "budget_exceeded") {
    const rawTitle = record.payload?.title;
    const rawMessage = record.payload?.message;
    const title =
      typeof rawTitle === "string" && rawTitle.trim()
        ? rawTitle.trim()
        : t("notifications.budgetExceededTitle", "Monthly budget exceeded");
    const message =
      typeof rawMessage === "string" && rawMessage.trim()
        ? rawMessage.trim()
        : t(
            "notifications.budgetExceededMessage",
            "Your usage has exceeded the configured budget threshold."
          );
    const metrics: NotificationMetricChip[] = [];
    if (typeof record.payload?.period === "string" && record.payload.period.trim()) {
      metrics.push({ label: "Period", value: record.payload.period.trim() });
    }
    const costText = formatBudgetAmount(record.payload?.cost);
    if (costText) {
      metrics.push({ label: "Cost", value: costText, tone: "negative" });
    }
    const thresholdText = formatBudgetAmount(record.payload?.threshold);
    if (thresholdText) {
      metrics.push({ label: "Threshold", value: thresholdText, tone: "warning" });
    }
    return {
      ...base,
      category: "system" satisfies NotificationFilterCategory,
      title,
      message,
      summary: derivePlainSummary(message),
      ...(metrics.length > 0 ? { metrics } : {}),
    };
  }

  if (record.kind === "agent_notice") {
    const rawTitle = record.payload?.title;
    const rawMessage = record.payload?.message;
    const title =
      typeof rawTitle === "string" && rawTitle.trim()
        ? rawTitle
        : t("notifications.agentNoticeTitle", "Agent notice");
    const message =
      typeof rawMessage === "string" && rawMessage.trim()
        ? rawMessage
        : t("notifications.agentNoticeMessage", "Your agent sent a notice");

    const explicitCategory = normalizeAgentNoticeCategory(record.payload?.category);
    const legacyCi = !explicitCategory && isLegacyCiAlert(record);
    const category: AgentNoticeCategory =
      explicitCategory ??
      (legacyCi
        ? "pr_ci"
        : isLegacyGrowthDigest(title, message)
          ? "growth_digest"
          : "general");

    const rawSummary = record.payload?.summary;
    const summary =
      typeof rawSummary === "string" && rawSummary.trim()
        ? rawSummary.trim()
        : derivePlainSummary(message);

    const metrics =
      normalizeNotificationMetrics(record.payload?.metrics) ??
      (legacyCi ? inferLegacyCiMetrics(record.payload) : undefined);

    const rawSubjectKey = record.payload?.subjectKey;
    const subjectKey =
      typeof rawSubjectKey === "string" && rawSubjectKey.trim()
        ? rawSubjectKey.trim()
        : legacyCi
          ? inferLegacyCiSubjectKey(record)
          : undefined;

    const actions: NotificationActionLink[] | undefined =
      normalizeNotificationActions(record.payload?.actions);

    return {
      ...base,
      category,
      title,
      message,
      summary,
      ...(metrics ? { metrics } : {}),
      ...(subjectKey ? { subjectKey } : {}),
      ...(actions ? { actions } : {}),
    };
  }

  const dialogTitle = getDialogTitle(record, t);
  const spaceName =
    typeof record.payload?.spaceName === "string" && record.payload.spaceName.trim()
      ? record.payload.spaceName
      : null;

  if (record.kind === "dialog_failed") {
    const message = spaceName
      ? t(
          "notifications.dialogFailedMessageWithSpace",
          '"{{title}}" failed in "{{spaceName}}"',
          { title: dialogTitle, spaceName }
        )
      : t(
          "notifications.dialogFailedMessage",
          '"{{title}}" failed',
          { title: dialogTitle }
        );
    return {
      ...base,
      category: "general" satisfies NotificationFilterCategory,
      title: t("notifications.dialogFailedTitle", "Agent run failed"),
      message,
      summary: message,
    };
  }

  const message = spaceName
    ? t(
        "notifications.dialogDoneMessageWithSpace",
        '"{{title}}" finished in "{{spaceName}}"',
        { title: dialogTitle, spaceName }
      )
    : t(
        "notifications.dialogDoneMessage",
        '"{{title}}" finished',
        { title: dialogTitle }
      );
  return {
    ...base,
    category: "general" satisfies NotificationFilterCategory,
    title: t("notifications.dialogDoneTitle", "Agent run finished"),
    message,
    summary: message,
  };
};
