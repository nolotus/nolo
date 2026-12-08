import React from "react";
import { Link, useNavigate } from "app-contracts/routing";
import { useTranslation } from "app-contracts/i18n/react";
import "render/layout/naturePalette.css";
import "./publicStatusPage.css";

export type PublicStatusKind =
  | "not_found"
  | "forbidden"
  | "unpublished"
  | "unavailable"
  | "network_error";

export interface PublicStatusPageProps {
  kind?: PublicStatusKind;
  code?: string;
  heading?: string;
  message?: string;
  onRetry?: () => void;
  showBackButton?: boolean;
}

const DEFAULT_META: Record<
  PublicStatusKind,
  { code: string; headingKey: string; headingFallback: string; messageKey: string; messageFallback: string }
> = {
  not_found: {
    code: "404",
    headingKey: "seo.notFound.heading",
    headingFallback: "Page not found",
    messageKey: "seo.notFound.message",
    messageFallback: "The page you are looking for does not exist or may have been moved.",
  },
  forbidden: {
    code: "403",
    headingKey: "statusPage.forbidden.heading",
    headingFallback: "Access denied",
    messageKey: "statusPage.forbidden.message",
    messageFallback: "You do not have permission to view this page.",
  },
  unpublished: {
    code: "404",
    headingKey: "statusPage.unpublished.heading",
    headingFallback: "Page unavailable",
    messageKey: "statusPage.unpublished.message",
    messageFallback: "This page is not publicly available or does not exist.",
  },
  unavailable: {
    code: "503",
    headingKey: "statusPage.unavailable.heading",
    headingFallback: "Temporarily unavailable",
    messageKey: "statusPage.unavailable.message",
    messageFallback: "The service is temporarily unavailable. Please try again shortly.",
  },
  network_error: {
    code: "OFFLINE",
    headingKey: "statusPage.networkError.heading",
    headingFallback: "Connection failed",
    messageKey: "statusPage.networkError.message",
    messageFallback: "Check your network connection and try again.",
  },
};

/**
 * 统一公开状态与错误页（404 / 无权限 / 未发布 / 暂时不可用 / 网络失败）。
 * 与产品站视觉一致（naturePalette 暖纸/墨色），移除突兀的 Ant Design 蓝色按钮，
 * 且不泄露未公开资源的真实存在性。
 */
const PublicStatusPage: React.FC<PublicStatusPageProps> = ({
  kind = "not_found",
  code,
  heading,
  message,
  onRetry,
  showBackButton = true,
}) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const defaults = DEFAULT_META[kind];

  return (
    <section className="public-status-page" aria-labelledby="public-status-heading">
      <div className="public-status-page__inner">
        <p className="public-status-page__code">{code ?? defaults.code}</p>
        <h1 id="public-status-heading" className="public-status-page__heading">
          {heading ?? t(defaults.headingKey, defaults.headingFallback)}
        </h1>
        <p className="public-status-page__message">
          {message ?? t(defaults.messageKey, defaults.messageFallback)}
        </p>
        <div className="public-status-page__actions">
          <Link to="/" className="public-status-page__btn public-status-page__btn--primary">
            {t("seo.notFound.backHome", "Back to Home")}
          </Link>
          {onRetry ? (
            <button
              type="button"
              className="public-status-page__btn public-status-page__btn--secondary"
              onClick={onRetry}
            >
              {t("statusPage.retry", "Try again")}
            </button>
          ) : (
            showBackButton && (
              <button
                type="button"
                className="public-status-page__btn public-status-page__btn--secondary"
                onClick={() => navigate(-1)}
              >
                {t("Go Back", "Go Back")}
              </button>
            )
          )}
        </div>
      </div>
    </section>
  );
};

export default PublicStatusPage;
