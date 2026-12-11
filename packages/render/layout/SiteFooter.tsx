import React from "react";
import { useTranslation } from "app-contracts/i18n/react";
import { Link } from "app-contracts/routing";
import { LEGAL_LINKS } from "app/constants/legalLinks";
import { AppRoutePaths } from "app/constants/routePaths";
import NoloHeadMark from "render/web/ui/NoloHeadMark";
import "./siteFooter.css";
import "render/layout/naturePalette.css";

const SUPPORT_EMAIL = "s@nolotus.com";
const GITHUB_URL = "https://github.com/nolotus/nolo";
const X_URL = "https://x.com/nolodotchat";
const MAKER_URL = "https://nolotus.com";

/**
 * 共享站点页脚：克制安静，融入纸张底色，去掉生硬商业化口号，仅保留必要导航、开源/作者链接与法务信息。
 * 只在 shouldRenderSiteFooter 命中的内容型路由渲染，见 siteFooterRoutes.ts。
 */
const SiteFooter: React.FC = () => {
  const { t } = useTranslation();
  const year = new Date().getFullYear();

  return (
    <footer className="SiteFooter">
      <div className="SiteFooter__inner">
        <div className="SiteFooter__row">
          <Link to="/" className="SiteFooter__brandLink" aria-label="Nolo">
            <NoloHeadMark size={16} />
            <span className="SiteFooter__wordmark">Nolo</span>
          </Link>

          <nav className="SiteFooter__links" aria-label={t("footer.product", "产品与社区")}>
            <Link to="/" className="SiteFooter__link">
              {t("home", "首页")}
            </Link>
            <Link to="/pricing" className="SiteFooter__link">
              {t("topbar.pricing", "价格")}
            </Link>
            <Link to={AppRoutePaths.CLIENT_DOWNLOADS} className="SiteFooter__link">
              {t("downloadClient", "下载")}
            </Link>
            <a
              className="SiteFooter__link"
              href={GITHUB_URL}
              target="_blank"
              rel="noreferrer"
            >
              GitHub
            </a>
            <a
              className="SiteFooter__link"
              href={X_URL}
              target="_blank"
              rel="noreferrer"
            >
              @nolodotchat
            </a>
            <a
              className="SiteFooter__link"
              href={MAKER_URL}
              target="_blank"
              rel="noreferrer"
            >
              nolotus.com
            </a>
            <a className="SiteFooter__link" href={`mailto:${SUPPORT_EMAIL}`}>
              {SUPPORT_EMAIL}
            </a>
          </nav>
        </div>

        <div className="SiteFooter__meta">
          <nav className="SiteFooter__links SiteFooter__links--legal" aria-label={t("footer.legal", "法律条款")}>
            {LEGAL_LINKS.map((link) => (
              <Link key={link.to} to={link.to} className="SiteFooter__link SiteFooter__link--legal">
                {t(link.i18nKey, link.fallback)}
              </Link>
            ))}
          </nav>
          <p className="SiteFooter__copyright">
            © {year} Nolo
          </p>
        </div>
      </div>
    </footer>
  );
};

export default SiteFooter;
