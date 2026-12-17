import { useRuntimeRemoteServer, useRuntimeSnapshot } from "app/stateViews/runtime";
import { useCallback, useEffect } from "react";
import { useTranslation } from "app/i18n/react";
import { useAppDispatch } from "app/store";
import { fetchUserDataThunk } from "database/actions/fetchUserData";
import { cacheMergedUserDataThunk } from "database/actions/cacheMergedUserData";
import { DataType } from "create/types";
import { mergeAndDedupUserData } from "database/userDataMerge";
import {
  dispatchRealtimeSyncEvent,
  handleDeviceRevokedForCurrentDevice,
  subscribeDeviceRevoked,
} from "database/sync/syncRealtimeBridge";
import {
  clearClientDeviceId,
  getOrCreateClientDeviceId,
  registerCurrentClientDevice,
} from "identity/clientDeviceId";
import { signOut } from "identity/actions";
import {
  NOTIFICATION_LIMIT,
  createNotificationRecord,
  type NotificationEventPayload,
  type NotificationRecord,
} from "app/notifications/model";
import {
  addNotification,
  clearNotificationStore,
  getNotificationStoreOwnerUserId,
  replaceNotifications,
  useNotificationsHydrated,
} from "app/notifications/notificationStore";
import {
  notificationRecordToAppNotification,
  normalizeNotificationTimestamp,
} from "app/notifications/formatNotification";
import { fetchRemoteNotificationsApi } from "app/notifications/notificationsApi";

const isNotificationRecord = (value: unknown): value is NotificationRecord => {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as NotificationRecord).notificationId === "string" &&
    typeof (value as NotificationRecord).userId === "string" &&
    typeof (value as NotificationRecord).dbKey === "string" &&
    typeof (value as NotificationRecord).kind === "string"
  );
};

const isNotificationEventPayload = (
  value: Record<string, unknown>
): value is NotificationEventPayload & Record<string, unknown> =>
  value.type === "notification.upsert" && isNotificationRecord(value.notification);

const loadRemoteNotifications = async ({
  serverOrigin,
  token,
}: {
  serverOrigin: string;
  token?: string;
}) => {
  const data = await fetchRemoteNotificationsApi({
    serverOrigin,
    token,
    limit: NOTIFICATION_LIMIT,
    includeArchived: false,
  });
  return { data: { data } };
};

const buildLegacySpaceMemberRecord = (
  event: Record<string, unknown>
): NotificationRecord | null => {
  const notificationId =
    typeof event.notificationId === "string" ? event.notificationId : null;
  const spaceId = typeof event.spaceId === "string" ? event.spaceId : null;
  const userId =
    typeof event.memberUserId === "string" ? event.memberUserId : null;
  if (!notificationId || !spaceId || !userId) return null;
  const createdAt = normalizeNotificationTimestamp(event.createdAt);
  return createNotificationRecord({
    userId,
    notificationId,
    kind: "space_member_added",
    createdAt,
    updatedAt: createdAt,
    href: `/space/${encodeURIComponent(spaceId)}`,
    spaceId,
    sourceUserId:
      typeof event.addedByUserId === "string" ? event.addedByUserId : undefined,
    payload: {
      role: event.role,
      spaceName:
        typeof event.spaceName === "string" ? event.spaceName : spaceId,
    },
  });
};

// 模块级 in-flight promise：多组件同一 render cycle 并发挂载时，
// hydrated flag 来不及翻 true，用此 promise 让第二个调用复用第一个的请求。
let hydrateInFlight: Promise<void> | null = null;
let lastRegisteredDeviceSessionKey: string | null = null;
let revokeCleanupInFlight: Promise<void> | null = null;

export function useUserNotifications() {
  const dispatch = useAppDispatch();
  const { t } = useTranslation();
  const { currentServer, currentToken, currentUserId } =
    useRuntimeSnapshot();
  const targetServer = useRuntimeRemoteServer();
  // 多个入口（侧栏用户菜单、页面头部的通知入口）会各自挂载此 hook，
  // 用 hydrated flag 去重，避免重复远端拉取。
  const hydrated = useNotificationsHydrated();

  const hydrateNotifications = useCallback(async () => {
    if (!currentUserId) {
      clearNotificationStore();
      return Promise.resolve();
    }
    const existingOwner = getNotificationStoreOwnerUserId();
    if (existingOwner && existingOwner !== currentUserId) {
      clearNotificationStore();
    }
    // 已为当前账号 hydrate 过则跳过远端拉取；SSE 实时事件仍会增量更新。
    if (hydrated && existingOwner === currentUserId) return Promise.resolve();
    // 多组件同一 render cycle 并发挂载时，hydrated flag 来不及在首个请求完成前
    // 翻 true，用模块级 in-flight promise 去重：第二个调用复用第一个的 promise。
    if (hydrateInFlight) return hydrateInFlight;

    hydrateInFlight = (async () => {
      let remoteSucceeded = false;
      let remoteRecords: NotificationRecord[] = [];
      if (targetServer) {
        try {
          const remoteRes = await loadRemoteNotifications({
            serverOrigin: targetServer,
            token: currentToken,
          });
          remoteRecords = remoteRes.data.data;
          remoteSucceeded = true;
        } catch (error) {
          console.warn(
            "[notifications] failed to load remote notifications",
            targetServer,
            error
          );
        }
      }

      let activeRecords: NotificationRecord[];
      if (remoteSucceeded) {
        // Remote active list is authoritative: do not union omitted local records
        // that may have been archived or soft-deleted on another device.
        activeRecords = remoteRecords
          .filter(isNotificationRecord)
          .filter((record) => !record.deletedAt && !record.archivedAt)
          .sort(
            (left, right) =>
              normalizeNotificationTimestamp(right.updatedAt) -
              normalizeNotificationTimestamp(left.updatedAt)
          )
          .slice(0, NOTIFICATION_LIMIT);
      } else {
        const localRecords = (await dispatch(
          fetchUserDataThunk({
            types: DataType.NOTIFICATION,
            userId: currentUserId,
          })
        ).unwrap()) as NotificationRecord[];
        activeRecords = mergeAndDedupUserData(localRecords, [])
          .filter(isNotificationRecord)
          .filter((record) => !record.deletedAt && !record.archivedAt)
          .sort(
            (left, right) =>
              normalizeNotificationTimestamp(right.updatedAt) -
              normalizeNotificationTimestamp(left.updatedAt)
          )
          .slice(0, NOTIFICATION_LIMIT);
      }

      if (activeRecords.length > 0) {
        await dispatch(
          cacheMergedUserDataThunk({ records: activeRecords as any })
        ).unwrap();
      }

      replaceNotifications(
        activeRecords.map((record) => notificationRecordToAppNotification(record, t as any)),
        currentUserId,
      );
    })().finally(() => {
      hydrateInFlight = null;
    });
  }, [currentToken, currentUserId, dispatch, targetServer, t, hydrated]);

  useEffect(() => {
    void hydrateNotifications().catch((error) => {
      console.warn("[notifications] failed to hydrate notifications", error);
    });
  }, [hydrateNotifications]);

  // A2-Thin Phase 6A: register/heartbeat stable client deviceId (deduped across mounts)
  // and immediately sign out + rotate deviceId on `device_revoked` / `401 DEVICE_REVOKED`.
  useEffect(() => {
    if (!currentUserId || !currentServer || !currentToken) return;
    let cancelled = false;
    const currentDeviceId = getOrCreateClientDeviceId();
    const sessionKey = `${currentServer}:${currentUserId}:${currentDeviceId}`;

    const executeSingleFlightRevokeSignOut = () => {
      if (revokeCleanupInFlight) return revokeCleanupInFlight;
      revokeCleanupInFlight = (async () => {
        // Rotate persisted deviceId so a future re-login does not reuse the permanently revoked ID
        clearClientDeviceId();
        lastRegisteredDeviceSessionKey = null;
        try {
          // `signOut()` runs `resetAuthScopedClientState` AND clears activeToken + AccountSessionCore
          await dispatch(signOut() as any);
        } catch (err) {
          console.warn("[deviceSession] failed to sign out after device revocation", err);
        }
      })().finally(() => {
        revokeCleanupInFlight = null;
      });
      return revokeCleanupInFlight;
    };

    const unsubRevoked = subscribeDeviceRevoked((ev) => {
      if (cancelled) return;
      void handleDeviceRevokedForCurrentDevice(ev, {
        currentDeviceId,
        onSignOut: executeSingleFlightRevokeSignOut,
      });
    });

    if (lastRegisteredDeviceSessionKey !== sessionKey) {
      lastRegisteredDeviceSessionKey = sessionKey;
      void registerCurrentClientDevice({
        serverOrigin: currentServer,
        token: currentToken,
        deviceId: currentDeviceId,
      }).then((res) => {
        if (cancelled) return;
        if (res.revoked) {
          void executeSingleFlightRevokeSignOut();
        } else if (!res.ok) {
          // Allow retry on next mount after transient failure
          if (lastRegisteredDeviceSessionKey === sessionKey) {
            lastRegisteredDeviceSessionKey = null;
          }
        }
      });
    }

    return () => {
      cancelled = true;
      unsubRevoked();
    };
  }, [currentServer, currentToken, currentUserId, dispatch]);

  useEffect(() => {
    if (!currentUserId || !currentServer) return;
    // 动态加载 subscribeSharedSse（纵深防御）：effect kernel 本就在懒加载
    // chunk（entry 静态包 1.79MB 零 effect，metafile 证实），但静态 import
    // 会让 Topbar chunk 与 effect chunk 之间的同步依赖边保留。改为挂载时
    // 动态拉起：通知 bell 未挂载时 effect 完全不加载；后续做包体积巡检时
    // 这条依赖边不应回填为静态 import。
    let disposed = false;
    let dispose: (() => void) | undefined;
    void (async () => {
      const { subscribeSharedSse } = await import("app/realtime/sharedSse");
      if (disposed) return;
      const channel = `user-${currentUserId}`;
      const deviceId = getOrCreateClientDeviceId();
      dispose = subscribeSharedSse({
        key: `${currentServer}:${channel}`,
        url: `${currentServer}/api/events/${channel}`,
        headers: currentToken
          ? { Authorization: `Bearer ${currentToken}`, "X-Nolo-Device-Id": deviceId }
          : undefined,
        onEvent: (event) => {
          if (dispatchRealtimeSyncEvent(event)) return;
          if (event?.type === "run_graph_node") {
            void import("chat/runGraph/runGraphClientStore")
              .then((mod) => mod.applyRunGraphStreamEvent(event, currentUserId))
              .catch(() => {});
            return;
          }
          let notificationRecord: NotificationRecord | null = null;
          if (isNotificationEventPayload(event)) {
            notificationRecord = event.notification;
          } else if (event.type === "space.member_added") {
            notificationRecord = buildLegacySpaceMemberRecord(event);
          }
          if (!notificationRecord) return;
          void (async () => {
            await dispatch(
              cacheMergedUserDataThunk({ records: [notificationRecord as any] })
            )
              .unwrap()
              .catch((error) => {
                console.warn(
                  "[notifications] failed to cache live notification",
                  error
                );
              });
            addNotification(
              notificationRecordToAppNotification(notificationRecord, t as any),
              { authoritative: true },
            );
          })();
        },
      });
    })().catch((error) => {
      // 版本更新后旧 chunk 404 / 弱网离线：动态 import 失败不应产生
      // 全局 unhandledrejection，通知订阅静默降级（轮询兜底见 hydrate）。
      console.warn("[notifications] failed to load sharedSse module", error);
    });

    return () => {
      disposed = true;
      dispose?.();
    };
  }, [currentServer, currentToken, currentUserId, dispatch, t]);
}
