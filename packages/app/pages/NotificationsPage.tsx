import { useRouteStylesheet } from "render/web/useRouteStylesheet";
import ReadOnlyMarkdownContent from "render/web/ui/ReadOnlyMarkdownContent";
import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "app/i18n/react";
import { useNavigate, useSearchParams } from "app/routing";
import {
  Archive as LuArchive,
  ArchiveRestore as LuArchiveRestore,
  Bell as LuBell,
  Check as LuCheck,
  ChevronDown as LuChevronDown,
  ChevronUp as LuChevronUp,
  CircleX as LuCircleX,
  ExternalLink as LuExternalLink,
  GitPullRequest as LuGitPullRequest,
  LoaderCircle as LuLoaderCircle,
  MailOpen as LuMailOpen,
  ShieldAlert as LuShieldAlert,
  Trash2 as LuTrash2,
  Users as LuUsers,
} from "lucide-react";
import {
  type NotificationActionLink,
  sanitizeNotificationActionHref,
} from "app/notifications/model";
import {
  groupNotificationsBySubject,
  matchesNotificationTab,
  NOTIFICATION_INBOX_TABS,
  type NotificationInboxTab,
  type NotificationSubjectGroup,
  parseNotificationInboxTab,
  shouldCollapseNotificationBody,
} from "app/notifications/notificationGrouping";
import { useNotificationActions } from "app/notifications/useNotificationActions";
import {
  type AppNotification,
  useArchivedNotifications,
  useArchivedNotificationsHydrated,
  useNotifications,
  useUnreadNotificationCount,
} from "app/notifications/notificationStore";
import { useAppDispatch } from "app/store";
import { markDialogRead } from "create/space/markDialogReadThunk";
import "./NotificationsPage.css";

const getNotificationIcon = (item: AppNotification) => {
  if (item.category === "pr_ci") return <LuGitPullRequest size={16} aria-hidden="true" />;
  if (item.kind === "budget_exceeded" || item.category === "security") {
    return <LuShieldAlert size={16} aria-hidden="true" />;
  }
  if (item.kind === "agent_notice") return <LuBell size={16} aria-hidden="true" />;
  if (item.kind === "space_member_added") return <LuUsers size={16} aria-hidden="true" />;
  if (item.kind === "dialog_failed") return <LuCircleX size={16} aria-hidden="true" />;
  return <LuLoaderCircle size={16} aria-hidden="true" />;
};

const formatNotificationTime = (timestamp: number): string => {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString();
};

const TAB_LABEL_FALLBACKS: Record<NotificationInboxTab, string> = {
  all: "All",
  unread: "Unread",
  pr_ci: "PR & CI",
  agent: "Agent",
  system: "System",
  archived: "Archived",
};

const NotificationsPage: React.FC = () => {
  useRouteStylesheet("workspace-pages.css");
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const dispatch = useAppDispatch();

  const activeNotifications = useNotifications();
  const archivedNotifications = useArchivedNotifications();
  const archivedHydrated = useArchivedNotificationsHydrated();
  const unreadCount = useUnreadNotificationCount();

  const {
    markIdsAsRead,
    markIdsAsUnread,
    markAllAsRead,
    archiveNotifications,
    archiveAllRead,
    unarchiveNotifications,
    deleteNotifications,
    loadArchivedNotifications,
    loadingArchived,
  } = useNotificationActions();

  const activeTab = parseNotificationInboxTab(searchParams.get("tab"));
  const [expandedBodyKeys, setExpandedBodyKeys] = useState<Record<string, boolean>>({});
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (activeTab === "archived" && !archivedHydrated) {
      void loadArchivedNotifications();
    }
  }, [activeTab, archivedHydrated, loadArchivedNotifications]);

  const readActiveCount = useMemo(
    () => activeNotifications.filter((item) => item.read).length,
    [activeNotifications],
  );

  const visibleGroups = useMemo<NotificationSubjectGroup[]>(() => {
    const source = activeTab === "archived" ? archivedNotifications : activeNotifications;
    const filtered = source.filter((item) => matchesNotificationTab(item, activeTab));
    return activeTab === "archived"
      ? filtered.map((item) => ({
          key: item.id,
          subjectKey: item.subjectKey,
          latest: item,
          items: [item],
          unreadCount: item.read ? 0 : 1,
          allIds: [item.id],
        }))
      : groupNotificationsBySubject(filtered);
  }, [activeNotifications, archivedNotifications, activeTab]);

  const handleSelectTab = (tab: NotificationInboxTab) => {
    const next = new URLSearchParams(searchParams);
    if (tab === "all") {
      next.delete("tab");
    } else {
      next.set("tab", tab);
    }
    setSearchParams(next, { replace: true });
  };

  const openHref = (rawHref?: string) => {
    const safeHref = sanitizeNotificationActionHref(rawHref);
    if (!safeHref) return;
    if (safeHref.startsWith("/")) {
      navigate(safeHref);
    } else {
      window.open(safeHref, "_blank", "noopener,noreferrer");
    }
  };

  const handleOpenGroup = (group: NotificationSubjectGroup) => {
    const item = group.latest;
    if (item.href) {
      openHref(item.href);
    }
    if (group.unreadCount > 0 && activeTab !== "archived") {
      void markIdsAsRead(group.allIds);
    }
    if (item.dialogId) {
      dispatch(markDialogRead({ dialogId: item.dialogId }));
    }
  };

  const renderActionLink = (action: NotificationActionLink, index: number) => {
    const safeHref = sanitizeNotificationActionHref(action.href);
    if (!safeHref) return null;
    const className = `NotificationsPage__actionLink ${
      action.variant === "primary" ? "is-primary" : ""
    }`;
    if (safeHref.startsWith("/")) {
      return (
        <button
          key={`${action.label}-${index}`}
          type="button"
          className={className}
          onClick={() => navigate(safeHref)}
        >
          <span>{action.label}</span>
        </button>
      );
    }
    return (
      <a
        key={`${action.label}-${index}`}
        className={className}
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span>{action.label}</span>
        <LuExternalLink size={12} aria-hidden="true" />
      </a>
    );
  };

  return (
    <div className="NotificationsPage">
      <div className="NotificationsPage__header">
        <div>
          <div className="NotificationsPage__eyebrow">
            {t("notifications.title", "Notifications")}
          </div>
          <h1 className="NotificationsPage__title">
            {t("notifications.centerTitle", "Your updates")}
          </h1>
          <p className="NotificationsPage__subtitle">
            {t(
              "notifications.centerSubtitle",
              "Persistent space and agent updates across devices.",
            )}
          </p>
        </div>
        <div className="NotificationsPage__toolbar">
          <button
            type="button"
            className="NotificationsPage__mark-all"
            onClick={() => void markAllAsRead()}
            disabled={unreadCount === 0}
          >
            <LuCheck size={14} aria-hidden="true" />
            <span>{t("notifications.markAllRead", "Mark all read")}</span>
          </button>
          <button
            type="button"
            className="NotificationsPage__mark-all"
            onClick={() => void archiveAllRead()}
            disabled={readActiveCount === 0}
          >
            <LuArchive size={14} aria-hidden="true" />
            <span>{t("notifications.archiveAllRead", "Archive read")}</span>
          </button>
        </div>
      </div>

      <div
        className="NotificationsPage__tabs"
        role="tablist"
        aria-label={t("notifications.filterTabs", "Notification filters")}
      >
        {NOTIFICATION_INBOX_TABS.map((tab) => {
          const isSelected = activeTab === tab;
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={isSelected}
              className={`NotificationsPage__tab ${isSelected ? "is-active" : ""}`}
              onClick={() => handleSelectTab(tab)}
            >
              <span>{t(`notifications.tabs.${tab}`, TAB_LABEL_FALLBACKS[tab])}</span>
              {tab === "unread" && unreadCount > 0 && (
                <span className="NotificationsPage__tabBadge">{unreadCount}</span>
              )}
            </button>
          );
        })}
      </div>

      {activeTab === "archived" && loadingArchived && visibleGroups.length === 0 ? (
        <div className="NotificationsPage__empty">
          <LuLoaderCircle size={18} aria-hidden="true" />
          <span>{t("notifications.loadingArchived", "Loading archived notifications...")}</span>
        </div>
      ) : visibleGroups.length === 0 ? (
        <div className="NotificationsPage__empty">
          <LuBell size={18} aria-hidden="true" />
          <span>
            {activeTab === "archived"
              ? t("notifications.emptyArchived", "No archived notifications")
              : t("notifications.empty", "No notifications yet")}
          </span>
        </div>
      ) : (
        <div className="NotificationsPage__list">
          {visibleGroups.map((group) => {
            const item = group.latest;
            const isUnread = group.unreadCount > 0 && activeTab !== "archived";
            const collapsible = shouldCollapseNotificationBody(item);
            const isBodyExpanded = Boolean(expandedBodyKeys[group.key]);
            const isTimelineExpanded = Boolean(expandedGroupKeys[group.key]);
            const previewText = item.summary || item.message;

            return (
              <article
                key={group.key}
                className={`NotificationsPage__card ${isUnread ? "is-unread" : ""}`}
              >
                <div className="NotificationsPage__cardTop">
                  <div className="NotificationsPage__itemIcon" aria-hidden="true">
                    {getNotificationIcon(item)}
                  </div>

                  <div className="NotificationsPage__itemMain">
                    <div className="NotificationsPage__itemTitleRow">
                      {item.href || item.dialogId ? (
                        <button
                          type="button"
                          className="NotificationsPage__itemTitleButton"
                          onClick={() => handleOpenGroup(group)}
                        >
                          <span className="NotificationsPage__itemTitle">{item.title}</span>
                        </button>
                      ) : (
                        <span className="NotificationsPage__itemTitle">{item.title}</span>
                      )}
                      {isUnread && (
                        <span className="NotificationsPage__itemDot" aria-hidden="true" />
                      )}
                      {group.items.length > 1 && (
                        <span className="NotificationsPage__groupBadge">
                          {t("notifications.groupCount", `${group.items.length} updates`, {
                            count: group.items.length,
                          })}
                        </span>
                      )}
                    </div>

                    {item.metrics && item.metrics.length > 0 && (
                      <div className="NotificationsPage__metrics">
                        {item.metrics.map((metric, idx) => (
                          <span
                            key={`${metric.label}-${idx}`}
                            className={`NotificationsPage__metricChip is-${metric.tone ?? "neutral"}`}
                          >
                            <span className="NotificationsPage__metricLabel">{metric.label}</span>
                            <span className="NotificationsPage__metricValue">{metric.value}</span>
                            {metric.delta && (
                              <span className="NotificationsPage__metricDelta">
                                {metric.delta}
                              </span>
                            )}
                          </span>
                        ))}
                      </div>
                    )}

                    {item.message && (
                      <div className="NotificationsPage__body">
                        {collapsible && !isBodyExpanded ? (
                          <div className="NotificationsPage__itemMessage is-collapsed">
                            {previewText}
                          </div>
                        ) : collapsible ? (
                          <ReadOnlyMarkdownContent
                            markdown={item.message}
                            className="NotificationsPage__markdown"
                            fallback={
                              <div className="NotificationsPage__itemMessage">
                                {item.message}
                              </div>
                            }
                          />
                        ) : (
                          <div className="NotificationsPage__itemMessage">{item.message}</div>
                        )}
                      </div>
                    )}

                    {(collapsible ||
                      (item.actions && item.actions.length > 0) ||
                      group.items.length > 1) && (
                      <div className="NotificationsPage__cardFooter">
                        {collapsible && (
                          <button
                            type="button"
                            className="NotificationsPage__textBtn"
                            onClick={() =>
                              setExpandedBodyKeys((prev) => ({
                                ...prev,
                                [group.key]: !prev[group.key],
                              }))
                            }
                          >
                            {isBodyExpanded ? (
                              <>
                                <LuChevronUp size={13} aria-hidden="true" />
                                <span>{t("notifications.collapse", "Collapse")}</span>
                              </>
                            ) : (
                              <>
                                <LuChevronDown size={13} aria-hidden="true" />
                                <span>{t("notifications.expand", "Show details")}</span>
                              </>
                            )}
                          </button>
                        )}

                        {group.items.length > 1 && (
                          <button
                            type="button"
                            className="NotificationsPage__textBtn"
                            onClick={() =>
                              setExpandedGroupKeys((prev) => ({
                                ...prev,
                                [group.key]: !prev[group.key],
                              }))
                            }
                          >
                            {isTimelineExpanded
                              ? t("notifications.hideTimeline", "Hide timeline")
                              : t(
                                  "notifications.showTimeline",
                                  `View all ${group.items.length} updates`,
                                  { count: group.items.length },
                                )}
                          </button>
                        )}

                        {item.actions?.map((action, idx) => renderActionLink(action, idx))}
                      </div>
                    )}

                    {isTimelineExpanded && group.items.length > 1 && (
                      <ul className="NotificationsPage__timeline">
                        {group.items.slice(1).map((sub) => (
                          <li key={sub.id} className="NotificationsPage__timelineItem">
                            <span className="NotificationsPage__timelineTitle">{sub.title}</span>
                            {sub.summary && (
                              <span className="NotificationsPage__timelineSummary">
                                {sub.summary}
                              </span>
                            )}
                            <span className="NotificationsPage__timelineTime">
                              {formatNotificationTime(sub.createdAt)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="NotificationsPage__cardMeta">
                    <div className="NotificationsPage__itemTime">
                      {formatNotificationTime(item.createdAt)}
                    </div>
                    <div className="NotificationsPage__cardActions">
                      {activeTab === "archived" ? (
                        <>
                          <button
                            type="button"
                            className="NotificationsPage__iconBtn"
                            title={t("notifications.unarchive", "Restore to inbox")}
                            aria-label={t("notifications.unarchive", "Restore to inbox")}
                            onClick={() => void unarchiveNotifications(group.allIds)}
                          >
                            <LuArchiveRestore size={14} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="NotificationsPage__iconBtn is-danger"
                            title={t("notifications.delete", "Remove")}
                            aria-label={t("notifications.delete", "Remove")}
                            onClick={() => void deleteNotifications(group.allIds)}
                          >
                            <LuTrash2 size={14} aria-hidden="true" />
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="NotificationsPage__iconBtn"
                            title={
                              isUnread
                                ? t("notifications.markRead", "Mark read")
                                : t("notifications.markUnread", "Mark unread")
                            }
                            aria-label={
                              isUnread
                                ? t("notifications.markRead", "Mark read")
                                : t("notifications.markUnread", "Mark unread")
                            }
                            onClick={() =>
                              void (isUnread
                                ? markIdsAsRead(group.allIds)
                                : markIdsAsUnread(group.allIds))
                            }
                          >
                            {isUnread ? (
                              <LuCheck size={14} aria-hidden="true" />
                            ) : (
                              <LuMailOpen size={14} aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            className="NotificationsPage__iconBtn"
                            title={t("notifications.archive", "Archive")}
                            aria-label={t("notifications.archive", "Archive")}
                            onClick={() => void archiveNotifications(group.allIds)}
                          >
                            <LuArchive size={14} aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default NotificationsPage;
