import { useLastAssistantMessage } from "chat/messages/storeMessage";
// 文件路径: app/hooks/useNewMessageNotification.ts

import { useEffect, useRef } from "react";
import type { Message } from "chat/messages/types";
import { buildMessageTextPreview } from "chat/messages/extractTextFromContent";

import { getIsDesktopApp } from "app/utils/env";
import { sendDesktopNotify } from "app/notifications/desktopNotificationBridge";
import { resolveNotificationDelivery } from "app/notifications/notificationDeliveryPolicy";

const NOTIFICATION_TITLE = "有新的回复";

const buildBody = (msg?: Message, maxLen = 80): string =>
    msg ? buildMessageTextPreview(msg.content, maxLen) : "";

const canUseNotification = () =>
    typeof window !== "undefined" &&
    typeof Notification !== "undefined";

/**
 * 主动去请求一次权限，在用户点击某个“开启通知”开关时调用
 */
export const requestNotificationPermission = async () => {
    if (!canUseNotification()) return "unsupported" as const;
    if (Notification.permission === "granted") return "granted" as const;
    if (Notification.permission === "denied") return "denied" as const;
    const result = await Notification.requestPermission();
    return result;
};

const readVisibilityState = (): string | undefined =>
    typeof document !== "undefined" ? document.visibilityState : undefined;

/**
 * 窗口是否聚焦。桌面壳（CEF/Electrobun）最小化或失焦时 `hasFocus()` 为 false，
 * 而 `visibilityState` 未必跟着变成 hidden —— 所以桌面端必须两条信号一起看
 * （判定见 `app/notifications/notificationDeliveryPolicy.ts`）。
 * 环境拿不到 / 抛错时返回 `undefined`（未知：不参与判定，退化为只看 visibilityState）。
 */
const readHasFocus = (): boolean | undefined => {
    if (typeof document === "undefined") return undefined;
    if (typeof document.hasFocus !== "function") return undefined;
    try {
        return document.hasFocus();
    } catch {
        return undefined;
    }
};

/**
 * 在用户看不到消息时发送通知。
 *
 * 这是"新消息通知"的唯一入口，两个端在这里分流：
 * - 桌面壳（`getIsDesktopApp()`）→ host-message `nolo-desktop-notify`（原生通知，
 *   点击唤起主窗口由宿主负责，无 web 权限门）；
 * - web → 保持原来的 `new Notification` 行为与 `granted` 权限门。
 *
 * 语义：同一条消息只通知一次（`lastNotifiedIdRef`）。web 侧另带 `tag: message.id`
 * 用于通知合并；桌面壳侧由宿主按消息粒度展示，靠这个 id 去重即可，不重复发。
 */
export const useNewMessageNotification = () => {
    const lastAssistant = useLastAssistantMessage();
    const lastNotifiedIdRef = useRef<string | undefined>(undefined);

    useEffect(() => {
        if (!lastAssistant) return;

        const alreadyNotified = lastNotifiedIdRef.current === lastAssistant.id;

        // 防止对同一条消息反复通知
        const delivery = resolveNotificationDelivery({
            desktop: getIsDesktopApp(),
            visibilityState: readVisibilityState(),
            hasFocus: readHasFocus(),
            permission: canUseNotification() ? Notification.permission : undefined,
            alreadyNotified,
        });
        if (alreadyNotified) return;

        // 只看一次：即使这次因为"用户正看着"被抑制，之后也不再补弹旧消息。
        lastNotifiedIdRef.current = lastAssistant.id;

        if (delivery === "none") return;

        const body = buildBody(lastAssistant);
        if (!body) return;

        if (delivery === "desktop") {
            // 标题/正文上限（160/500）由宿主截断；点击唤起主窗口也是宿主负责。
            sendDesktopNotify({ title: NOTIFICATION_TITLE, body });
            return;
        }

        new Notification(NOTIFICATION_TITLE, {
            body,
            tag: lastAssistant.id, // 相同 tag 的通知会合并
        });
    }, [lastAssistant]);
};
