import React, { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { useTranslation } from "app-contracts/i18n/react";
import { NavLink, useLocation } from "app-contracts/routing";
import { LogIn as LuLogIn, BadgeDollarSign as LuBadgeDollarSign, Download as LuDownload } from "lucide-react";

import { AppRoutePaths } from "app/constants/routePaths";
import NoloHeadMark from "render/web/ui/NoloHeadMark";
import ThemeToggleButton from "app/theme/web/ThemeToggleButton";
import { useIsLoggedIn } from "identity";
import { useHasMounted } from "app/hooks/useHasMounted";
import { getRouteDescriptor } from "./mainLayoutViewMode";
import {
  getGuestNaturePage,
  isContentObjectPath,
  shouldShowGuestBrandHome,
} from "./guestNaturePages";

// 语言切换器带 StyleX 样式（需编译产物），懒加载避免把 StyleX 运行时拖进
// 布局单测等无编译产物的环境。
const LanguageSwitcher = lazy(() => import("render/web/ui/LanguageSwitcher"));

const SCROLL_BORDER_THRESHOLD_PX = 4;

function readPrimaryScrollTop(): number {
  if (typeof window === "undefined" || typeof document === "undefined") return 0;
  const mainEl = document.querySelector(".MainLayout__main");
  const mainScroll = mainEl instanceof HTMLElement ? mainEl.scrollTop : 0;
  return Math.max(
    window.scrollY || 0,
    document.documentElement?.scrollTop || 0,
    document.body?.scrollTop || 0,
    mainScroll,
  );
}

/**
 * 游客右侧用户簇：主题 · 语言 · 登录；非内容路由额外保留「价格 / 下载客户端」。
 *
 * 这里刻意不引创建入口（CreateMenuButtonContainer）：游客永远看不到它，而访客
 * 首页会加载本模块。登录态的用户簇（创建入口，保持 eager）在 PageTopChrome.tsx，
 * 两条路径分开正是为了让访客不为登录态的菜单依赖付费；契约由
 * topbarGlobalActions.source.test.ts 分别守护。
 */
export const GuestUserChrome: React.FC<{ floating?: boolean }> = ({
  floating = false,
}) => {
  const { t } = useTranslation();
  const location = useLocation();
  const isLoggedIn = useIsLoggedIn();
  const hasMounted = useHasMounted();
  const isDesktopShell = useMemo(
    () =>
      typeof document !== "undefined" &&
      document.documentElement.dataset.noloDesktop === "1",
    [],
  );
  const descriptor = useMemo(
    () => getRouteDescriptor(location.pathname),
    [location.pathname],
  );
  const showGuestNavLinks =
    hasMounted &&
    descriptor.topbarMode !== "content" &&
    !isDesktopShell &&
    !isLoggedIn;

  return (
    <div
      className={`page-top-chrome__user page-top-chrome__user--guest${floating ? " is-floating" : ""}`.trim()}
    >
      {showGuestNavLinks && (
        <nav
          className="topbar__nav-group"
          aria-label={t("common.actions", "常用入口")}
        >
          <NavLink
            to="/pricing"
            className={({ isActive }) =>
              `topbar__nav-link ${isActive ? "is-active" : ""}`
            }
          >
            <LuBadgeDollarSign
              className="topbar__nav-icon"
              size={16}
              aria-hidden="true"
            />
            {t("topbar.pricing", "价格")}
          </NavLink>
          <NavLink
            to={AppRoutePaths.CLIENT_DOWNLOADS}
            className={({ isActive }) =>
              `topbar__nav-link topbar__nav-link--download-cta ${isActive ? "is-active" : ""}`
            }
          >
            <LuDownload
              className="topbar__nav-icon"
              size={16}
              aria-hidden="true"
            />
            {t("downloadClient", "下载客户端")}
          </NavLink>
        </nav>
      )}
      <ThemeToggleButton className="topbar__theme-toggle" />
      <Suspense fallback={null}>
        <LanguageSwitcher iconOnly />
      </Suspense>
      {/* display:contents hook so guest nature pages can quiet the
          NavListItem's primary-blue active state (it is active on /login). */}
      <span
        className={`topbar__guest-login ${location.pathname === AppRoutePaths.LOGIN ? "is-current" : ""}`.trim()}
      >
        <NavLink
          to={AppRoutePaths.LOGIN}
          className="topbar__nav-link"
          aria-label={t("login")}
        >
          <LuLogIn size={16} aria-hidden="true" />
          {t("login")}
        </NavLink>
      </span>
    </div>
  );
};

/**
 * 游客公开页左上角品牌入口（Nolo Logo + Wordmark，点击回首页）。
 * 首页、Pricing、Download、Login、Signup、Legal 共享此唯一入口，不复制 SVG。
 */
export const GuestBrandHome: React.FC = () => {
  const { t } = useTranslation();
  const location = useLocation();
  const isLoggedIn = useIsLoggedIn();
  const isDesktopShell =
    typeof document !== "undefined" &&
    document.documentElement.dataset.noloDesktop === "1";

  if (
    !shouldShowGuestBrandHome(location.pathname, {
      isLoggedIn,
      isDesktop: isDesktopShell,
    })
  ) {
    return null;
  }

  return (
    <NavLink
      to="/"
      end
      className={({ isActive }) =>
        `page-top-chrome__guest-home ${isActive ? "is-active" : ""}`.trim()
      }
      title={t("home", "首页")}
      aria-label={`Nolo — ${t("home", "首页")}`}
    >
      <NoloHeadMark size={26} />
      <span className="page-top-chrome__guest-home-brand">Nolo</span>
    </NavLink>
  );
};

/**
 * 共享公共 Header：覆盖首页 / Pricing / Download / Login / Signup / Legal 等公开页。
 * 未滚动前不显示底部分割线，页面向下滚动后才显现细横线。
 */
export const GuestPageChrome: React.FC = () => {
  const isLoggedIn = useIsLoggedIn();
  const hasMounted = useHasMounted();
  const location = useLocation();
  const [isScrolled, setIsScrolled] = useState(false);
  const isDesktopShell =
    hasMounted &&
    typeof document !== "undefined" &&
    document.documentElement.dataset.noloDesktop === "1";

  useEffect(() => {
    if (typeof window === "undefined") return;
    const syncScrolled = () => {
      const next = readPrimaryScrollTop() > SCROLL_BORDER_THRESHOLD_PX;
      setIsScrolled((prev) => (prev === next ? prev : next));
    };
    syncScrolled();
    window.addEventListener("scroll", syncScrolled, {
      capture: true,
      passive: true,
    });
    return () => {
      window.removeEventListener("scroll", syncScrolled, true);
    };
  }, [location.pathname]);

  if (isLoggedIn || isDesktopShell) return null;
  if (isContentObjectPath(location.pathname)) return null;

  const natureMode = getGuestNaturePage(location.pathname, {
    isLoggedIn,
    isDesktop: isDesktopShell,
  });

  return (
    <header
      className={`public-header${natureMode ? ` public-header--${natureMode}` : ""}${isScrolled ? " is-scrolled" : ""}`}
    >
      <div className="public-header__inner">
        <GuestBrandHome />
        <GuestUserChrome />
      </div>
    </header>
  );
};
