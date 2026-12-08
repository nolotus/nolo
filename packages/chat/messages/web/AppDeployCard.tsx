// 文件路径: chat/messages/web/AppDeployCard.tsx
// 部署成功后在聊天中展示应用预览卡片（链接 + 内嵌 iframe）

import * as stylex from "@stylexjs/stylex";
import React, { useEffect, useMemo, useState } from "react";
import { useTranslation } from "app-contracts/i18n/react";
import {
  Bot as LuBot,
  ChevronDown as LuChevronDown,
  ChevronUp as LuChevronUp,
  ExternalLink as LuExternalLink,
  LoaderCircle as LuLoaderCircle,
  Monitor as LuMonitor,
} from "lucide-react";
import { useNavigate } from "app-contracts/routing";
import {
  buildAppEditorPath,
} from "app/constants/appEditor";
import { useOpenAppEditorPanel } from "app/actions/openAppEditorPanel";
import { resolveAppRouteKey } from "app/utils/appKeys";
import { resolvePreferredAppRuntimeUrl } from "app/utils/appRuntimeUrl";
import { asOptionalTrimmedString } from "core/optionalString";
import { appDeployCardStyles as styles } from "./appDeployCardStyles";
import { withLiteralClass } from "./toolMessageShared";
import "./messagesStylexEscapeHatch.css";
import { useChatDisplayContext } from "./ChatDisplayContext";

interface AppDeployCardProps {
  rawData: any;
  isError: boolean;
}

const AppDeployCard: React.FC<AppDeployCardProps> = ({ rawData, isError }) => {
  const { t } = useTranslation("chat");
  const navigate = useNavigate();
  const openEditorPanel = useOpenAppEditorPanel();
  const { compactDeployCards } = useChatDisplayContext();
  const [iframeOpen, setIframeOpen] = useState(() => !isError && !compactDeployCards);
  const [frameState, setFrameState] = useState<"loading" | "loaded">("loading");
  const [isSlow, setIsSlow] = useState(false);
  const hasRenderableData =
    !isError && !!rawData && typeof rawData === "object";
  const appUrl: string | undefined = hasRenderableData
    ? resolvePreferredAppRuntimeUrl({
        appId: typeof rawData?.appId === "string" ? rawData.appId : undefined,
        customUrl: typeof rawData?.customUrl === "string" ? rawData.customUrl : undefined,
        url:
          typeof rawData?.appUrl === "string"
            ? rawData.appUrl
            : typeof rawData?.url === "string"
              ? rawData.url
              : undefined,
      }) || undefined
    : undefined;
  const appServerOrigin = useMemo(() => {
    const serverOrigin = asOptionalTrimmedString(rawData?.serverOrigin);
    if (serverOrigin) {
      return serverOrigin;
    }
    const originUrl =
      typeof rawData?.appUrl === "string"
        ? rawData.appUrl
        : typeof rawData?.url === "string"
          ? rawData.url
          : appUrl;
    if (!originUrl) return undefined;
    try {
      return new URL(originUrl).origin;
    } catch {
      return undefined;
    }
  }, [appUrl, rawData?.appUrl, rawData?.serverOrigin, rawData?.url]);
  const appName: string = hasRenderableData
    ? rawData.userFriendlyName ?? rawData.name ?? "App"
    : "App";
  const appRouteKey = hasRenderableData
    ? resolveAppRouteKey(rawData.appKey, rawData.appId)
    : undefined;
  const previewCheck = hasRenderableData ? rawData.previewCheck : undefined;

  useEffect(() => {
    if (!iframeOpen || !appUrl) return;
    setFrameState("loading");
    setIsSlow(false);
    const timer = window.setTimeout(() => {
      setIsSlow(true);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [iframeOpen, appUrl]);

  const loadingMessage = useMemo(() => {
    if (frameState === "loaded") {
      return null;
    }
    if (previewCheck?.attempted && previewCheck.ready) {
      return "站点访问已经验证通过，正在加载聊天内预览…";
    }
    if (previewCheck?.attempted && !previewCheck.ready) {
      return "站点已发布，但首次冷启动可能稍慢，正在等待预览可见…";
    }
    if (previewCheck?.attempted === false) {
      return "站点已发布，当前地址为跨域预览，正在等待 iframe 自己完成加载…";
    }
    return "正在加载预览…";
  }, [frameState, previewCheck]);

  if (!hasRenderableData || !appUrl) return null;

  return (
    <div {...withLiteralClass("app-deploy-card", styles.card)}>
      <div
        data-hook="messages-esc-adc-header"
        {...withLiteralClass("adc-header", styles.header)}
      >
        <div {...stylex.props(styles.info)}>
          <LuMonitor
            size={15}
            {...stylex.props(styles.icon)}
            aria-hidden="true"
          />
          <span
            data-hook="messages-esc-adc-name"
            {...withLiteralClass("adc-name", styles.name)}
          >
            {appName}
          </span>
        </div>
        <div
          data-hook="messages-esc-adc-actions"
          {...withLiteralClass("adc-actions", styles.actions)}
        >
          <a
            data-hook="messages-esc-adc-btn"
            {...withLiteralClass("adc-btn adc-btn--link", styles.btn)}
            href={appUrl}
            target="_blank"
            rel="noopener noreferrer"
            title={t("app.openInTab", "在新标签页打开")}
          >
            <LuExternalLink size={13} aria-hidden="true" />
            <span>{t("app.open", "打开")}</span>
          </a>
          <button
            data-hook="messages-esc-adc-btn"
            {...withLiteralClass(`adc-btn adc-btn--preview ${iframeOpen ? "is-active" : ""}`, styles.btn)}
            onClick={() => setIframeOpen((v) => !v)}
            title={t("app.togglePreview", "切换预览")}
            type="button"
          >
            {iframeOpen ? (
              <LuChevronUp size={13} aria-hidden="true" />
            ) : (
              <LuChevronDown size={13} aria-hidden="true" />
            )}
            <span>{t("app.preview", "预览")}</span>
          </button>
          {appRouteKey && (
            <button
              data-hook="messages-esc-adc-btn messages-esc-adc-btn-editor"
              {...withLiteralClass("adc-btn adc-btn--editor", styles.btn)}
              onClick={() =>
                // 编辑 = 滑出右侧对象助手面板；没有右侧栏壳时退回整页编辑器。
                openEditorPanel(appRouteKey, () =>
                  navigate(buildAppEditorPath(appRouteKey, undefined, appServerOrigin))
                )
              }
              title={t("appEditor_chatMode_title", "对话编辑")}
              type="button"
            >
              <LuBot size={13} aria-hidden="true" />
              <span>{t("appEditor_chatMode_title", "对话编辑")}</span>
            </button>
          )}
          {appRouteKey && (
            <button
              data-hook="messages-esc-adc-btn messages-esc-adc-btn-full-editor"
              {...withLiteralClass("adc-btn adc-btn--editor", styles.btn)}
              onClick={() => navigate(buildAppEditorPath(appRouteKey, undefined, appServerOrigin))}
              title={t("appEditor_openFullEditor", "打开完整编辑器")}
              aria-label={t("appEditor_openFullEditor", "打开完整编辑器")}
              type="button"
            >
              <LuExternalLink size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {iframeOpen && (
        <div {...stylex.props(styles.frameWrapper)}>
          {loadingMessage && (
            <div
              {...stylex.props(styles.frameLoading)}
            >
              <LuLoaderCircle
                size={14}
                {...stylex.props(styles.spinner)}
                aria-hidden="true"
              />
              <div className="adc-loading-text">
                <div>{loadingMessage}</div>
                {isSlow && (
                  <div className="adc-loading-sub">
                    部署慢时通常不是失败，而是还在首轮构建 / 冷启动。
                  </div>
                )}
              </div>
            </div>
          )}
          <iframe
            src={appUrl}
            {...stylex.props(styles.frame)}
            title={appName}
            sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
            onLoad={() => setFrameState("loaded")}
          />
        </div>
      )}
    </div>
  );
};

export default AppDeployCard;
