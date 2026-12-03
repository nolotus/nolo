import { useInsertionEffect } from "react";

declare global {
  interface Window {
    /**
     * cloud bun 构建（latest-assets.json 的 settingsCssMode=route）下由 SSR 注入的
     * settings.css route-style href；esbuild / desktop 构建没有这个全局。
     * 见 packages/server/render.tsx 的 ssrSettingsCssScript。
     */
    __NOLO_SETTINGS_CSS_HREF__?: string;
  }
}

const resolveSettingsCssHref = (): string | undefined => {
  if (typeof window === "undefined") return undefined;
  const href = window.__NOLO_SETTINGS_CSS_HREF__;
  return typeof href === "string" && href.length > 0 ? href : undefined;
};

const ensureStylesheetInHead = (href: string) => {
  if (typeof document === "undefined") return;
  if (document.head.querySelector(`link[rel="stylesheet"][href="${href}"]`)) {
    return;
  }

  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
};

/**
 * settings 样式的交付方式由构建形态决定，两种都不得闪烁或重复加载：
 *
 * - esbuild / desktop：settings.css 静态打进 entry CSS（packages/web/entryStyles.ts），
 *   SSR 不下发 link，本 hook 什么都不做——与拆分前完全一致。
 * - cloud bun：settings.css 不再进 entry CSS（由 scripts/dev/bunWebBuild.js 的 nolo-settings-route-css 插件排除），改走
 *   /public/route-styles/settings.css。hard load 由 SSR 的 syncStylesheets 同步下发
 *   （无闪烁）；客户端导航到 /settings 时由本 hook 按 SSR 注入的同一 href 插入 link，
 *   已存在则跳过，因此不会重复。首次客户端导航仍需一次网络获取（与 agent-form.css
 *   等既有 route-style 同级）；该文件带版本号，可走 immutable 缓存。
 */
export function useSettingsStylesheet() {
  useInsertionEffect(() => {
    const href = resolveSettingsCssHref();
    if (!href) return;
    ensureStylesheetInHead(href);
  }, []);
}
