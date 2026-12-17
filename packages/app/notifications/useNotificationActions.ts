import { useCallback, useState } from "react";
import { useTranslation } from "app/i18n/react";
import { useRuntimeRemoteServer, useRuntimeSnapshot } from "app/stateViews/runtime";
import { toast } from "app/utils/toast";
import { useAppDispatch } from "app/store";
import { write } from "database/dbSlice";
import { cacheMergedUserDataThunk } from "database/actions/cacheMergedUserData";
import type {
  NotificationsBatchAction,
  NotificationsBatchMutationInput,
  NotificationRecord,
} from "./model";
import { notificationRecordToAppNotification } from "./formatNotification";
import {
  fetchRemoteNotificationsApi,
  mutateNotificationsBatchApi,
} from "./notificationsApi";
import {
  type AppNotification,
  applyNotificationBatchLocally,
  getArchivedNotifications,
  getNotifications,
  getNotificationStoreStateSnapshot,
  replaceArchivedNotifications,
  restoreNotificationStoreStateSnapshot,
} from "./notificationStore";

export function useNotificationActions() {
  const dispatch = useAppDispatch();
  const { t } = useTranslation();
  const { currentToken, currentUserId } = useRuntimeSnapshot();
  const targetServer = useRuntimeRemoteServer();
  const [loadingArchived, setLoadingArchived] = useState(false);

  const persistLocalRecords = useCallback(
    async (records: NotificationRecord[]) => {
      if (records.length === 0) return;
      try {
        await dispatch(cacheMergedUserDataThunk({ records: records as any })).unwrap();
      } catch {
        // Non-fatal: remote authority already accepted the mutation.
      }
    },
    [dispatch],
  );

  const runBatchMutation = useCallback(
    async ({
      action,
      notificationIds,
      scope,
      errorMessage,
    }: {
      action: NotificationsBatchAction;
      notificationIds?: string[];
      scope?: "all_unread" | "all_read" | "all_active";
      errorMessage: string;
    }) => {
      const targetIds =
        notificationIds && notificationIds.length > 0
          ? Array.from(new Set(notificationIds))
          : scope
            ? getNotifications()
                .filter((item) => {
                  if (scope === "all_unread") return !item.read;
                  if (scope === "all_read") return item.read;
                  return true;
                })
                .map((item) => item.id)
            : [];

      if (targetIds.length === 0 && !scope) return;

      const snapshot = getNotificationStoreStateSnapshot();
      const now = Date.now();
      const updatedRecords = applyNotificationBatchLocally({
        action,
        notificationIds: targetIds,
        now,
      });

      if (targetServer) {
        const input: NotificationsBatchMutationInput = scope
          ? { action, scope }
          : { action, notificationIds: targetIds };
        try {
          await mutateNotificationsBatchApi({
            serverOrigin: targetServer,
            token: currentToken,
            input,
          });
          await persistLocalRecords(updatedRecords);
        } catch {
          restoreNotificationStoreStateSnapshot(snapshot);
          toast.error(errorMessage);
        }
        return;
      }

      // Offline / local-only fallback
      if (updatedRecords.length === 0) return;
      const results = await Promise.allSettled(
        updatedRecords.map((record) =>
          dispatch(
            write({
              customKey: record.dbKey,
              userId: record.userId,
              data: record,
            }),
          ).unwrap(),
        ),
      );
      if (results.some((result) => result.status === "rejected")) {
        restoreNotificationStoreStateSnapshot(snapshot);
        toast.error(errorMessage);
      }
    },
    [currentToken, dispatch, persistLocalRecords, targetServer],
  );

  const markAsRead = useCallback(
    async (item: AppNotification) => {
      if (item.read) return;
      await runBatchMutation({
        action: "read",
        notificationIds: [item.id],
        errorMessage: "Failed to mark notification as read.",
      });
    },
    [runBatchMutation],
  );

  const markIdsAsRead = useCallback(
    async (notificationIds: string[]) => {
      if (notificationIds.length === 0) return;
      await runBatchMutation({
        action: "read",
        notificationIds,
        errorMessage: "Failed to mark notifications as read.",
      });
    },
    [runBatchMutation],
  );

  const markIdsAsUnread = useCallback(
    async (notificationIds: string[]) => {
      if (notificationIds.length === 0) return;
      await runBatchMutation({
        action: "unread",
        notificationIds,
        errorMessage: "Failed to mark notifications as unread.",
      });
    },
    [runBatchMutation],
  );

  const markAllAsRead = useCallback(async () => {
    const unreadItems = getNotifications().filter((item) => !item.read);
    if (unreadItems.length === 0) return;
    await runBatchMutation({
      action: "read",
      scope: "all_unread",
      errorMessage: "Failed to mark notifications as read.",
    });
  }, [runBatchMutation]);

  const archiveNotifications = useCallback(
    async (notificationIds: string[]) => {
      if (notificationIds.length === 0) return;
      await runBatchMutation({
        action: "archive",
        notificationIds,
        errorMessage: "Failed to archive notifications.",
      });
    },
    [runBatchMutation],
  );

  const archiveAllRead = useCallback(async () => {
    const readItems = getNotifications().filter((item) => item.read);
    if (readItems.length === 0) return;
    await runBatchMutation({
      action: "archive",
      scope: "all_read",
      errorMessage: "Failed to archive read notifications.",
    });
  }, [runBatchMutation]);

  const unarchiveNotifications = useCallback(
    async (notificationIds: string[]) => {
      if (notificationIds.length === 0) return;
      const existingArchivedIds = new Set(getArchivedNotifications().map((i) => i.id));
      const ids = notificationIds.filter((id) => existingArchivedIds.has(id));
      if (ids.length === 0) return;
      await runBatchMutation({
        action: "unarchive",
        notificationIds: ids,
        errorMessage: "Failed to restore notifications.",
      });
    },
    [runBatchMutation],
  );

  const deleteNotifications = useCallback(
    async (notificationIds: string[]) => {
      if (notificationIds.length === 0) return;
      await runBatchMutation({
        action: "delete",
        notificationIds,
        errorMessage: "Failed to remove notifications.",
      });
    },
    [runBatchMutation],
  );

  const loadArchivedNotifications = useCallback(async () => {
    if (!currentUserId || !targetServer) {
      replaceArchivedNotifications([]);
      return;
    }
    setLoadingArchived(true);
    try {
      const records = await fetchRemoteNotificationsApi({
        serverOrigin: targetServer,
        token: currentToken,
        includeArchived: true,
      });
      const archivedOnly = records
        .filter((record) => !record.deletedAt && Boolean(record.archivedAt))
        .map((record) => notificationRecordToAppNotification(record, t as any));
      replaceArchivedNotifications(archivedOnly, currentUserId);
    } catch {
      toast.error("Failed to load archived notifications.");
    } finally {
      setLoadingArchived(false);
    }
  }, [currentToken, currentUserId, t, targetServer]);

  return {
    markAsRead,
    markIdsAsRead,
    markIdsAsUnread,
    markAllAsRead,
    archiveNotifications,
    archiveAllRead,
    unarchiveNotifications,
    deleteNotifications,
    loadArchivedNotifications,
    loadingArchived,
  };
}
